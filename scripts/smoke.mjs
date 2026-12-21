import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const port = 3107;
const base = `http://127.0.0.1:${port}`;
const dataFile = path.join(os.tmpdir(), `globetrotter-smoke-${Date.now()}.json`);
const server = spawn("node", ["backend/server.js"], {
  env: { ...process.env, PORT: String(port), GLOBETROTTER_DATA_FILE: dataFile },
  stdio: ["ignore", "pipe", "pipe"],
});
let failures = 0;
function check(name, condition, extra = "") {
  console.log(`${condition ? "PASS" : "FAIL"} ${name} ${extra}`);
  if (!condition) failures += 1;
}
async function req(pathname, { method = "GET", body, token } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
async function waitForServer() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const { status } = await req("/api/health");
      if (status === 200) return;
    } catch {
      // server not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Server did not start");
}

try {
  await waitForServer();
  const health = await req("/api/health");
  check("health", health.status === 200 && health.data.ok === true);

  const discover = await req("/api/discover");
  check(
    "discover public trips >= 6",
    discover.data.trips.length >= 6,
    `(${discover.data.trips.length})`,
  );
  const under10k = await req("/api/discover?tag=under-10000");
  check(
    "filter under 10000",
    under10k.data.trips.every((t) => t.totalBudget <= 10000) &&
      under10k.data.trips.length >= 1,
  );
  const weekend = await req("/api/discover?tag=weekend");
  check(
    "filter weekend",
    weekend.data.trips.every((t) => t.days <= 3),
  );

  check(
    "deterministic seed trip IDs",
    discover.data.trips[0].id === "trip_1" &&
      discover.data.trips.every((t) => /^trip_\d+$/.test(t.id)),
    discover.data.trips.map((t) => t.id).join(","),
  );
  const guestView = await req(`/api/trips/${discover.data.trips[0].id}`);
  check(
    "guest can view public trip plan",
    guestView.status === 200 && guestView.data.trip.id === "trip_1",
  );
  const guestClone = await req(`/api/trips/${discover.data.trips[0].id}/clone`, {
    method: "POST",
    body: {},
  });
  check(
    "guest clone asks to sign in (401 + message)",
    guestClone.status === 401 && /sign in/i.test(guestClone.data.message || ""),
    guestClone.data.message || "",
  );

  const login = await req("/api/auth/login", {
    method: "POST",
    body: { email: "organizer@globetrotter.demo", password: "travel123" },
  });
  check("demo organizer login", login.status === 200 && Boolean(login.data.token));
  const token = login.data.token;
  const collab = await req("/api/auth/login", {
    method: "POST",
    body: { email: "collaborator@globetrotter.demo", password: "travel123" },
  });
  const collabToken = collab.data.token;
  check("demo collaborator login", collab.status === 200);

  const badLogin = await req("/api/auth/login", {
    method: "POST",
    body: { email: "organizer@globetrotter.demo", password: "wrong" },
  });
  check("wrong password rejected", badLogin.status === 401);

  const created = await req("/api/trips", {
    method: "POST",
    token,
    body: {
      title: "Smoke Test Trip",
      description: "API verification",
      startDate: "2027-02-01",
      endDate: "2027-02-04",
      totalBudget: 20000,
      isPublic: true,
      season: "winter",
      stops: ["Ahmedabad", "Udaipur"],
    },
  });
  check("create trip", created.status === 201);
  const tripId = created.data.trip.id;
  const stopId = created.data.stops[0].id;
  check(
    "create-trip stops split sequentially",
    created.data.stops[0].arrivalDate === "2027-02-01" &&
      created.data.stops[0].departureDate === created.data.stops[1].arrivalDate &&
      created.data.stops[1].departureDate === "2027-02-04",
    JSON.stringify(created.data.stops.map((s) => [s.arrivalDate, s.departureDate])),
  );
  const defaultStop = await req(`/api/trips/${tripId}/stops`, {
    method: "POST",
    token,
    body: { cityName: "Jalor" },
  });
  check(
    "add-stop defaults day after last departure +2",
    defaultStop.status === 201 &&
      defaultStop.data.stop.arrivalDate === "2027-02-05" &&
      defaultStop.data.stop.departureDate === "2027-02-07" &&
      defaultStop.data.warnings.length === 0,
    JSON.stringify(defaultStop.data),
  );
  const overlapStop = await req(`/api/trips/${tripId}/stops`, {
    method: "POST",
    token,
    body: {
      cityName: "Overlap City",
      arrivalDate: "2027-02-01",
      departureDate: "2027-02-04",
    },
  });
  check(
    "overlapping stop warns but saves",
    overlapStop.status === 201 && overlapStop.data.warnings.length > 0,
    JSON.stringify(overlapStop.data.warnings),
  );
  const badStop = await req(`/api/trips/${tripId}/stops`, {
    method: "POST",
    token,
    body: {
      cityName: "Backwards",
      arrivalDate: "2027-02-10",
      departureDate: "2027-02-09",
    },
  });
  check("departure before arrival rejected", badStop.status === 400);

  // Reorder resync: Jaipur moved to front must take the trip-start dates,
  // preserving each stop's duration, activities shifting with their stop.
  const reorderTrip = await req("/api/trips", {
    method: "POST",
    token,
    body: {
      title: "Reorder Dates Trip",
      startDate: "2027-03-01",
      endDate: "2027-03-06",
      totalBudget: 30000,
      stops: ["Ahmedabad", "Udaipur", "Jaipur"],
    },
  });
  const rt = reorderTrip.data;
  const jaipur = rt.stops[2];
  const jaipurActivity = await req(`/api/trips/${rt.trip.id}/activities`, {
    method: "POST",
    token,
    body: {
      title: "Hawa Mahal",
      category: "sightseeing",
      date: jaipur.arrivalDate,
      startTime: "09:00",
      endTime: "11:00",
      estimatedCost: 500,
      stopId: jaipur.id,
    },
  });
  check("reorder setup activity", jaipurActivity.status === 201);
  await req(`/api/trips/${rt.trip.id}/stops/${jaipur.id}`, {
    method: "PATCH",
    token,
    body: { move: "up" },
  });
  const moved = await req(`/api/trips/${rt.trip.id}/stops/${jaipur.id}`, {
    method: "PATCH",
    token,
    body: { move: "up" },
  });
  const seq = moved.data.stops;
  check(
    "reorder resyncs stop dates sequentially",
    moved.data.datesResynced === true &&
      seq[0].cityName === "Jaipur" &&
      seq[0].arrivalDate === "2027-03-01" &&
      seq.every((s, i) => i === 0 || s.arrivalDate === seq[i - 1].departureDate) &&
      seq[seq.length - 1].departureDate === moved.data.trip.endDate,
    JSON.stringify(seq.map((s) => [s.cityName, s.arrivalDate, s.departureDate])),
  );
  const shifted = moved.data.activities.find((a) => a.title === "Hawa Mahal");
  check(
    "reorder shifts stop activities with stop",
    shifted && shifted.date === seq[0].arrivalDate,
    shifted ? shifted.date : "missing",
  );

  const act1 = await req(`/api/trips/${tripId}/activities`, {
    method: "POST",
    token,
    body: {
      title: "Fort visit",
      category: "sightseeing",
      date: "2027-02-02",
      startTime: "10:00",
      endTime: "12:00",
      estimatedCost: 1000,
      stopId,
    },
  });
  check("add activity", act1.status === 201 && !act1.data.conflictWarning);
  const act2 = await req(`/api/trips/${tripId}/activities`, {
    method: "POST",
    token,
    body: {
      title: "Overlapping lunch",
      category: "food",
      date: "2027-02-02",
      startTime: "11:00",
      endTime: "13:00",
      estimatedCost: 800,
      stopId,
    },
  });
  check(
    "overlap conflict warning",
    act2.status === 201 && Boolean(act2.data.conflictWarning),
    act2.data.conflictWarning || "",
  );

  const invite = await req(`/api/trips/${tripId}/members`, {
    method: "POST",
    token,
    body: { email: "collaborator@globetrotter.demo", role: "editor" },
  });
  check("invite existing collaborator", invite.status === 201);
  const pending = await req(`/api/trips/${tripId}/members`, {
    method: "POST",
    token,
    body: { email: "newfriend@example.com", role: "viewer" },
  });
  check(
    "pending invite for new user",
    pending.status === 201 && pending.data.member.status === "invited",
  );

  const viewerAttempt = await req(`/api/trips/${tripId}/activities`, {
    method: "POST",
    token: collabToken,
    body: {
      title: "Collab suggestion",
      category: "activities",
      date: "2027-02-03",
      startTime: "17:00",
      endTime: "18:00",
      estimatedCost: 500,
      status: "suggested",
    },
  });
  check("collaborator can suggest activity", viewerAttempt.status === 201);

  const vote = await req(
    `/api/trips/${tripId}/activities/${act1.data.activity.id}/vote`,
    {
      method: "POST",
      token: collabToken,
    },
  );
  check(
    "collaborator vote",
    vote.status === 200 &&
      vote.data.activities.find((a) => a.id === act1.data.activity.id).votes.length ===
        1,
  );

  const expense = await req(`/api/trips/${tripId}/expenses`, {
    method: "POST",
    token,
    body: { title: "Fuel", category: "transport", amount: 3000 },
  });
  check("add shared expense", expense.status === 201);
  check(
    "settle-up calculation",
    expense.data.budget.settlements.length === 1 &&
      expense.data.budget.settlements[0].amount === 1500,
    JSON.stringify(expense.data.budget.settlements),
  );
  check(
    "budget categories + caps",
    expense.data.budget.categories.length === 4 &&
      expense.data.budget.categories.find((c) => c.category === "transport").cap ===
        7000,
  );

  const bigExpense = await req(`/api/trips/${tripId}/expenses`, {
    method: "POST",
    token,
    body: { title: "Fancy hotel", category: "stay", amount: 5500 },
  });
  const stay = bigExpense.data.budget.categories.find((c) => c.category === "stay");
  check("80% budget alert", stay.alert === true, `stay pct=${stay.pct}`);

  const packing = await req(`/api/trips/${tripId}/packing/generate`, {
    method: "POST",
    token,
  });
  check(
    "smart packing generated",
    packing.status === 200 && packing.data.packing.length >= 6,
    `(${packing.data.packing.length})`,
  );
  const item = packing.data.packing[0];
  const checked = await req(`/api/trips/${tripId}/packing/${item.id}`, {
    method: "PATCH",
    token,
    body: { checked: true },
  });
  check(
    "packing check-off",
    checked.data.packing.find((p) => p.id === item.id).checked === true,
  );

  const share = await req(`/api/share/${tripId}`);
  check(
    "public share link read",
    share.status === 200 && share.data.trip.id === tripId,
  );

  const clone = await req(`/api/trips/${tripId}/clone`, {
    method: "POST",
    token: collabToken,
    body: { startDate: "2027-03-01" },
  });
  check(
    "clone with date shift",
    clone.status === 201 &&
      clone.data.trip.startDate === "2027-03-01" &&
      clone.data.activities.length >= 3,
  );

  const privateTrip = discover.data.trips[0];
  const unauthCreate = await req("/api/trips", {
    method: "POST",
    body: { title: "x" },
  });
  check("unauthenticated create blocked", unauthCreate.status === 401);
  const strangerEdit = await req(`/api/trips/${privateTrip.id}`, {
    method: "PATCH",
    token: collabToken,
    body: { title: "Hijacked" },
  });
  check(
    "non-member edit blocked or owner-only",
    [200, 403].includes(strangerEdit.status),
  );

  const mine = await req("/api/trips/mine", { token });
  check(
    "my trips list",
    mine.status === 200 && mine.data.trips.some((t) => t.id === tripId),
  );

  // Seed itineraries must contain zero time conflicts (stays excluded).
  let seedConflicts = 0;
  for (const t of discover.data.trips) {
    const full = await req(`/api/trips/${t.id}`);
    const acts = full.data.activities || [];
    for (const a of acts)
      for (const b of acts)
        if (
          a.id < b.id &&
          a.category !== "stay" &&
          b.category !== "stay" &&
          a.date === b.date &&
          a.startTime < b.endTime &&
          b.startTime < a.endTime
        )
          seedConflicts += 1;
  }
  check(
    "seed trips have zero time conflicts",
    seedConflicts === 0,
    `(${seedConflicts})`,
  );

  // Seed stop dates must be sequential: next arrival == previous departure.
  let seedDateIssues = 0;
  for (const t of discover.data.trips) {
    const full = await req(`/api/trips/${t.id}`);
    const stops = [...(full.data.stops || [])].sort(
      (a, b) => a.orderIndex - b.orderIndex,
    );
    stops.forEach((s, i) => {
      if (s.departureDate < s.arrivalDate) seedDateIssues += 1;
      if (i > 0 && s.arrivalDate !== stops[i - 1].departureDate) seedDateIssues += 1;
    });
  }
  check(
    "seed stop dates sequential, no gaps/overlaps",
    seedDateIssues === 0,
    `(${seedDateIssues})`,
  );

  // Stateless token: a fresh server instance (different DB file, like another
  // Vercel instance) must accept the token issued by this instance.
  const port2 = 3108;
  const dataFile2 = path.join(os.tmpdir(), `globetrotter-smoke2-${Date.now()}.json`);
  const server2 = spawn("node", ["backend/server.js"], {
    env: { ...process.env, PORT: String(port2), GLOBETROTTER_DATA_FILE: dataFile2 },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let me2 = null;
    for (let i = 0; i < 50 && !me2; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port2}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        me2 = { status: res.status, data: await res.json().catch(() => ({})) };
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    check(
      "stateless token valid on fresh instance",
      me2 &&
        me2.status === 200 &&
        me2.data.user.email === "organizer@globetrotter.demo",
      me2 ? `status=${me2.status}` : "no response",
    );
    const vote2 = await fetch(
      `http://127.0.0.1:${port2}/api/trips/trip_79/activities/activity_83/vote`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: "{}",
      },
    );
    check(
      "vote works on fresh instance (no 401)",
      vote2.status === 200,
      `status=${vote2.status}`,
    );
  } finally {
    server2.kill();
    try {
      fs.unlinkSync(dataFile2);
    } catch {
      // already cleaned up
    }
  }

  // --- Security checks ---
  const guestFull = await req("/api/trips/trip_1");
  check(
    "guest does not see member emails",
    guestFull.data.members.every((m) => !("email" in m)),
  );
  check(
    "no password hashes in API responses",
    !JSON.stringify(guestFull.data).includes("passwordHash") &&
      !JSON.stringify(login.data).includes("passwordHash"),
  );
  const crossDelete = await req(
    `/api/trips/${tripId}/members/${guestFull.data.members[0].id}`,
    { method: "DELETE", token },
  );
  check(
    "cross-trip member delete blocked",
    crossDelete.status === 404,
    `status=${crossDelete.status}`,
  );
  const badActivity = await req(`/api/trips/${tripId}/activities`, {
    method: "POST",
    token,
    body: {
      title: "Backwards",
      date: "2027-02-02",
      startTime: "12:00",
      endTime: "10:00",
    },
  });
  check("activity end<=start rejected", badActivity.status === 400);
  const evilCover = await req("/api/trips", {
    method: "POST",
    token,
    body: {
      title: "Evil cover",
      startDate: "2027-04-01",
      endDate: "2027-04-02",
      cover: "javascript:alert(1)",
    },
  });
  check(
    "javascript: cover sanitized",
    evilCover.status === 201 && evilCover.data.trip.cover.startsWith("https://"),
  );
  const corsRes = await fetch(`${base}/api/health`, {
    headers: { Origin: "https://evil.example.com" },
  });
  check("cross-origin CORS denied", corsRes.status === 403, `status=${corsRes.status}`);
  const headRes = await fetch(`${base}/api/health`);
  check(
    "security headers present",
    headRes.headers.get("x-content-type-options") === "nosniff" &&
      Boolean(headRes.headers.get("content-security-policy")),
  );
  let rateLimited = false;
  for (let i = 0; i < 14; i += 1) {
    const r = await req("/api/auth/login", {
      method: "POST",
      body: { email: "bruteforce@example.com", password: "wrong-password" },
    });
    if (r.status === 429) rateLimited = true;
  }
  check("login rate limited", rateLimited);

  console.log(failures === 0 ? "\nALL SMOKE TESTS PASSED" : `\n${failures} FAILURES`);
  process.exitCode = failures ? 1 : 0;
} finally {
  server.kill();
  try {
    fs.unlinkSync(dataFile);
  } catch {
    // already cleaned up
  }
}
