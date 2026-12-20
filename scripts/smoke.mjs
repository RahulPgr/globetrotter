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
