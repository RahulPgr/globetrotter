import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { getDb, saveDb } from "./db.js";
import { hashPassword, verifyPassword } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const app = express();
app.disable("x-powered-by");

const CATEGORIES = ["transport", "stay", "food", "activities"];
const ACTIVITY_CATEGORIES = ["sightseeing", "transit", "stay", "food", "activities"];
const CAP_SHARES = { transport: 0.35, stay: 0.3, food: 0.2, activities: 0.15 };

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()",
  );
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
  );
  if (req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});
const LOCAL_ORIGINS = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
  ...(process.env.CLIENT_ORIGIN || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
]);
app.use(
  "/api",
  cors((req, callback) => {
    const origin = req.headers.origin;
    let allowed = !origin || LOCAL_ORIGINS.has(origin);
    if (!allowed && origin) {
      try {
        // Same-origin only: Origin host must equal the Host header.
        allowed = new URL(origin).host === req.headers.host;
      } catch {
        allowed = false;
      }
    }
    if (allowed) {
      callback(null, {
        origin: true,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
      });
    } else {
      const error = new Error("CORS policy denied");
      error.statusCode = 403;
      callback(error);
    }
  }),
);
app.use(express.json({ limit: "256kb" }));

// --- Input validation helpers ---
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const cleanStr = (v, max) =>
  String(v ?? "")
    .trim()
    .slice(0, max);
const validDate = (v) => DATE_RE.test(v || "") && !Number.isNaN(Date.parse(v));
const validMoney = (v) =>
  Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 10000000;
const safeCover = (v) => {
  const url = cleanStr(v, 500);
  return /^https:\/\//i.test(url)
    ? url
    : "https://images.unsplash.com/photo-1488646953014-85cb44e25828?auto=format&fit=crop&w=1400&q=80";
};
const cleanTags = (v) =>
  Array.isArray(v)
    ? v
        .filter((t) => typeof t === "string")
        .map((t) => cleanStr(t, 30))
        .filter(Boolean)
        .slice(0, 10)
    : [];

// Login/register rate limit (per instance; slows brute force on demo).
const authAttempts = new Map();
function rateLimitAuth(req, res, next) {
  const key = `${req.ip || "unknown"}:${cleanStr((req.body || {}).email, 120).toLowerCase()}`;
  const now = Date.now();
  const hits = (authAttempts.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (hits.length >= 12) {
    return res
      .status(429)
      .json({ message: "Too many attempts. Wait a few minutes and try again." });
  }
  hits.push(now);
  authAttempts.set(key, hits);
  if (authAttempts.size > 5000) authAttempts.clear();
  next();
}

const uid = (p) => `${p}_${crypto.randomBytes(8).toString("hex")}`;
const fail = (res, status, message) => res.status(status).json({ message });
const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  avatarUrl: u.avatarUrl || "",
});

// Stateless signed tokens: Vercel serverless instances each have their own
// ephemeral /tmp DB, so DB-backed sessions randomly 401 on another instance.
// An HMAC-signed token validates identically on every instance.
const AUTH_SECRET =
  process.env.AUTH_SECRET || "globetrotter-demo-secret-set-AUTH_SECRET-in-prod";
const b64url = (buf) => Buffer.from(buf).toString("base64url");
function signToken(user) {
  const payload = b64url(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 7 * 24 * 3600,
    }),
  );
  const sig = crypto
    .createHmac("sha256", AUTH_SECRET)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}
function verifyToken(token) {
  const [payload, sig] = String(token || "").split(".");
  if (!payload || !sig) return null;
  const expected = crypto
    .createHmac("sha256", AUTH_SECRET)
    .update(payload)
    .digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!data.sub || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}
function authUser(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const claims = verifyToken(token);
  if (!claims) return null;
  const db = getDb();
  // Demo/seed users exist on every instance; a freshly registered user may
  // not exist in this instance's ephemeral DB yet — trust the signed claims.
  return (
    db.users.find((u) => u.id === claims.sub) || {
      id: claims.sub,
      name: claims.name || "Traveller",
      email: claims.email || "",
      avatarUrl: "",
    }
  );
}
function requireAuth(req, res, next) {
  req.user = authUser(req);
  if (!req.user) return fail(res, 401, "Please sign in to continue.");
  next();
}
function optionalAuth(req, _res, next) {
  req.user = authUser(req);
  next();
}

function tripRole(db, trip, user) {
  if (!user) return null;
  const member = db.members.find(
    (m) => m.tripId === trip.id && m.userId === user.id && m.status === "active",
  );
  return member ? member.role : null;
}
function canRead(db, trip, user) {
  return trip.isPublic || Boolean(tripRole(db, trip, user));
}
function canEdit(db, trip, user) {
  const role = tripRole(db, trip, user);
  return role === "owner" || role === "editor";
}
function loadTrip(req, res, mode = "read") {
  const db = getDb();
  const trip = db.trips.find((t) => t.id === req.params.id);
  if (!trip) {
    fail(res, 404, "Trip not found.");
    return null;
  }
  if (mode === "read" && !canRead(db, trip, req.user)) {
    fail(res, 403, "This trip is private.");
    return null;
  }
  if (mode === "edit" && !canEdit(db, trip, req.user)) {
    fail(res, 403, "You need editor access for this trip.");
    return null;
  }
  if (mode === "owner" && tripRole(db, trip, req.user) !== "owner") {
    fail(res, 403, "Only the trip organizer can do this.");
    return null;
  }
  return { db, trip };
}

function tripSummary(db, trip, user) {
  const stops = db.stops
    .filter((s) => s.tripId === trip.id)
    .sort((a, b) => a.orderIndex - b.orderIndex);
  const days =
    Math.round((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1;
  const memberCount = db.members.filter(
    (m) => m.tripId === trip.id && m.status === "active",
  ).length;
  const owner = db.users.find((u) => u.id === trip.ownerId);
  return {
    ...trip,
    stops: stops.map((s) => s.cityName),
    days,
    memberCount,
    ownerName: owner ? owner.name : "GlobeTrotter",
    myRole: tripRole(db, trip, user),
    perPerson: Math.round(trip.totalBudget / Math.max(1, memberCount)),
  };
}

function budgetFor(db, trip) {
  const memberIds = db.members
    .filter((m) => m.tripId === trip.id && m.status === "active" && m.userId)
    .map((m) => m.userId);
  const categories = CATEGORIES.map((category) => {
    const cap = Math.round(trip.totalBudget * CAP_SHARES[category]);
    const acts = db.activities.filter(
      (a) => a.tripId === trip.id && categoryOf(a.category) === category,
    );
    const estimated = acts.reduce((sum, a) => sum + (a.estimatedCost || 0), 0);
    const actualFromActivities = acts.reduce((sum, a) => sum + (a.actualCost || 0), 0);
    const expenseTotal = db.expenses
      .filter((e) => e.tripId === trip.id && e.category === category)
      .reduce((sum, e) => sum + e.amount, 0);
    const actual = Math.max(actualFromActivities, expenseTotal);
    const pct = cap ? Math.round((actual / cap) * 100) : 0;
    return {
      category,
      cap,
      estimated,
      actual,
      pct,
      alert: pct >= 80,
      over: actual > cap,
    };
  });
  const totalEstimated = categories.reduce((s, c) => s + c.estimated, 0);
  const totalActual = categories.reduce((s, c) => s + c.actual, 0);

  // Who owes whom from shared expenses.
  const balances = {};
  memberIds.forEach((id) => (balances[id] = 0));
  db.expenses
    .filter((e) => e.tripId === trip.id)
    .forEach((e) => {
      const split = (e.splitAmong || []).filter((id) => id in balances);
      if (!split.length || !(e.paidBy in balances)) return;
      balances[e.paidBy] += e.amount;
      split.forEach((id) => (balances[id] -= e.amount / split.length));
    });
  const nameOf = (id) => {
    const u = db.users.find((x) => x.id === id);
    return u ? u.name : "Member";
  };
  const debtors = Object.entries(balances)
    .filter(([, v]) => v < -0.5)
    .map(([id, v]) => ({ id, amount: -v }));
  const creditors = Object.entries(balances)
    .filter(([, v]) => v > 0.5)
    .map(([id, v]) => ({ id, amount: v }));
  const settlements = [];
  let di = 0;
  let ci = 0;
  while (di < debtors.length && ci < creditors.length) {
    const pay = Math.min(debtors[di].amount, creditors[ci].amount);
    settlements.push({
      from: debtors[di].id,
      fromName: nameOf(debtors[di].id),
      to: creditors[ci].id,
      toName: nameOf(creditors[ci].id),
      amount: Math.round(pay),
    });
    debtors[di].amount -= pay;
    creditors[ci].amount -= pay;
    if (debtors[di].amount < 0.5) di += 1;
    if (creditors[ci].amount < 0.5) ci += 1;
  }
  return {
    totalBudget: trip.totalBudget,
    totalEstimated,
    totalActual,
    remaining: trip.totalBudget - totalActual,
    memberCount: Math.max(1, memberIds.length),
    perPersonBudget: Math.round(trip.totalBudget / Math.max(1, memberIds.length)),
    categories,
    balances: Object.entries(balances).map(([userId, amount]) => ({
      userId,
      name: nameOf(userId),
      amount: Math.round(amount),
    })),
    settlements,
  };
}
function categoryOf(activityCategory) {
  if (activityCategory === "transit") return "transport";
  if (activityCategory === "sightseeing") return "activities";
  return activityCategory;
}

function fullTrip(db, trip, user) {
  return {
    trip: tripSummary(db, trip, user),
    stops: db.stops
      .filter((s) => s.tripId === trip.id)
      .sort((a, b) => a.orderIndex - b.orderIndex),
    activities: db.activities
      .filter((a) => a.tripId === trip.id)
      .sort((a, b) =>
        `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`),
      ),
    members: db.members
      .filter((m) => m.tripId === trip.id)
      .map((m) => {
        const u = db.users.find((x) => x.id === m.userId);
        const isCrew = Boolean(tripRole(db, trip, user));
        // Never expose member emails to guests/public viewers.
        return {
          id: m.id,
          tripId: m.tripId,
          userId: m.userId,
          role: m.role,
          status: m.status,
          name: u ? u.name : "Invited traveller",
          ...(isCrew ? { email: m.email } : {}),
        };
      }),
    expenses: db.expenses.filter((e) => e.tripId === trip.id),
    packing: db.packing.filter((p) => p.tripId === trip.id),
    budget: budgetFor(db, trip),
  };
}

function shiftDate(dateStr, days) {
  const date = new Date(`${dateStr}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const daysBetween = (from, to) =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000,
  );
// After a reorder, lay stops back-to-back from the trip start, preserving each
// stop's duration (next arrival = previous departure, same-day travel as in the
// seed). Activities tied to a stop shift by the same delta as their stop.
function resyncStopDates(db, trip) {
  const ordered = db.stops
    .filter((s) => s.tripId === trip.id)
    .sort((a, c) => a.orderIndex - c.orderIndex);
  let cursor = trip.startDate;
  for (const stop of ordered) {
    const duration = Math.max(0, daysBetween(stop.arrivalDate, stop.departureDate));
    const delta = daysBetween(stop.arrivalDate, cursor);
    stop.arrivalDate = cursor;
    stop.departureDate = shiftDate(cursor, duration);
    if (delta !== 0) {
      db.activities
        .filter((a) => a.tripId === trip.id && a.stopId === stop.id)
        .forEach((a) => {
          a.date = shiftDate(a.date, delta);
        });
    }
    cursor = stop.departureDate;
  }
  if (ordered.length) trip.endDate = ordered[ordered.length - 1].departureDate;
}
function overlaps(a, b) {
  // Overnight stays span the whole evening; they never "conflict" with plans.
  if (a.category === "stay" || b.category === "stay") return false;
  return a.date === b.date && a.startTime < b.endTime && b.startTime < a.endTime;
}

// ---------- Health & discovery ----------
app.get("/api/health", (_req, res) =>
  res.json({
    ok: true,
    message: "GlobeTrotter backend is running",
    timestamp: new Date().toISOString(),
  }),
);

app.get("/api/discover", optionalAuth, (req, res) => {
  const db = getDb();
  const { search = "", maxBudget, maxDays, tag } = req.query;
  let trips = db.trips
    .filter((t) => t.isPublic)
    .map((t) => tripSummary(db, t, req.user));
  if (search) {
    const q = String(search).toLowerCase();
    trips = trips.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.stops.join(" ").toLowerCase().includes(q) ||
        t.tags.join(" ").includes(q),
    );
  }
  if (maxBudget) trips = trips.filter((t) => t.totalBudget <= Number(maxBudget));
  if (maxDays) trips = trips.filter((t) => t.days <= Number(maxDays));
  if (tag === "under-10000") trips = trips.filter((t) => t.totalBudget <= 10000);
  else if (tag === "weekend") trips = trips.filter((t) => t.days <= 3);
  else if (tag === "5-day") trips = trips.filter((t) => t.days >= 5);
  else if (tag) trips = trips.filter((t) => t.tags.includes(tag));
  res.json({ trips });
});

// ---------- Auth ----------
app.post("/api/auth/register", rateLimitAuth, (req, res) => {
  const db = getDb();
  const { name, email, password } = req.body || {};
  const cleanEmail = String(email || "")
    .trim()
    .toLowerCase();
  if (
    !cleanStr(name, 80) ||
    !EMAIL_RE.test(cleanEmail) ||
    !password ||
    String(password).length < 8 ||
    String(password).length > 128
  ) {
    return fail(
      res,
      400,
      "A name, valid email and an 8+ character password are required.",
    );
  }
  if (db.users.some((u) => u.email === cleanEmail)) {
    return fail(res, 409, "An account with this email already exists.");
  }
  const user = {
    id: uid("user"),
    name: cleanStr(name, 80),
    email: cleanEmail,
    avatarUrl: "",
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  // Claim pending invites for this email.
  db.members.forEach((m) => {
    if (m.status === "invited" && m.email === cleanEmail) {
      m.userId = user.id;
      m.status = "active";
    }
  });
  const token = signToken(user);
  saveDb();
  res.status(201).json({ user: publicUser(user), token });
});

app.post("/api/auth/login", rateLimitAuth, (req, res) => {
  const db = getDb();
  const { email, password } = req.body || {};
  const user = db.users.find(
    (u) =>
      u.email ===
      String(email || "")
        .trim()
        .toLowerCase(),
  );
  const DUMMY_HASH = "scrypt:00000000000000000000000000000000:" + "0".repeat(128);
  if (!verifyPassword(password || "", user ? user.passwordHash : DUMMY_HASH) || !user) {
    return fail(res, 401, "Incorrect email or password.");
  }
  const token = signToken(user);
  saveDb();
  res.json({ user: publicUser(user), token });
});

app.get("/api/auth/me", requireAuth, (req, res) =>
  res.json({ user: publicUser(req.user) }),
);

// ---------- Trips ----------
app.get("/api/trips/mine", requireAuth, (req, res) => {
  const db = getDb();
  const myTripIds = new Set(
    db.members
      .filter((m) => m.userId === req.user.id && m.status === "active")
      .map((m) => m.tripId),
  );
  const trips = db.trips
    .filter((t) => myTripIds.has(t.id))
    .map((t) => tripSummary(db, t, req.user));
  res.json({ trips });
});

app.post("/api/trips", requireAuth, (req, res) => {
  const db = getDb();
  const b = req.body || {};
  if (
    !cleanStr(b.title, 120) ||
    !validDate(b.startDate) ||
    !validDate(b.endDate) ||
    b.endDate < b.startDate ||
    (b.totalBudget !== undefined && !validMoney(b.totalBudget))
  ) {
    return fail(
      res,
      400,
      "A title, valid dates (end after start) and a sensible budget are required.",
    );
  }
  const trip = {
    id: uid("trip"),
    ownerId: req.user.id,
    title: cleanStr(b.title, 120),
    description: cleanStr(b.description, 600),
    cover: safeCover(b.cover),
    startDate: b.startDate,
    endDate: b.endDate,
    totalBudget: Number(b.totalBudget) || 20000,
    isPublic: Boolean(b.isPublic),
    season: ["winter", "summer", "monsoon", "spring"].includes(b.season)
      ? b.season
      : "winter",
    tags: cleanTags(b.tags),
    clonedFrom: null,
    createdAt: new Date().toISOString(),
  };
  db.trips.push(trip);
  db.members.push({
    id: uid("member"),
    tripId: trip.id,
    userId: req.user.id,
    email: req.user.email,
    role: "owner",
    status: "active",
  });
  const cityStops = (Array.isArray(b.stops) ? b.stops.slice(0, 20) : []).filter(
    (city) => cleanStr(city, 80),
  );
  const tripDays = Math.max(
    0,
    Math.round((Date.parse(trip.endDate) - Date.parse(trip.startDate)) / 86400000),
  );
  cityStops.forEach((city, i) => {
    // Split the trip sequentially: each stop departs the day the next arrives.
    const from = Math.floor((tripDays * i) / cityStops.length);
    const to =
      i === cityStops.length - 1
        ? tripDays
        : Math.floor((tripDays * (i + 1)) / cityStops.length);
    db.stops.push({
      id: uid("stop"),
      tripId: trip.id,
      cityName: cleanStr(city, 80),
      arrivalDate: shiftDate(trip.startDate, from),
      departureDate: shiftDate(trip.startDate, Math.max(from, to)),
      orderIndex: i,
      notes: "",
    });
  });
  saveDb();
  res.status(201).json(fullTrip(db, trip, req.user));
});

app.get("/api/trips/:id", optionalAuth, (req, res) => {
  const loaded = loadTrip(req, res, "read");
  if (!loaded) return;
  res.json(fullTrip(loaded.db, loaded.trip, req.user));
});

app.get("/api/share/:id", optionalAuth, (req, res) => {
  const db = getDb();
  const trip = db.trips.find((t) => t.id === req.params.id);
  if (!trip || !trip.isPublic) return fail(res, 404, "This shared trip is not public.");
  res.json(fullTrip(db, trip, req.user));
});

app.patch("/api/trips/:id", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const b = req.body || {};
  if (b.title !== undefined && cleanStr(b.title, 120))
    trip.title = cleanStr(b.title, 120);
  if (b.description !== undefined) trip.description = cleanStr(b.description, 600);
  if (b.cover !== undefined) trip.cover = safeCover(b.cover);
  if (b.startDate !== undefined && validDate(b.startDate)) trip.startDate = b.startDate;
  if (b.endDate !== undefined && validDate(b.endDate)) trip.endDate = b.endDate;
  if (trip.endDate < trip.startDate) {
    return fail(res, 400, "End date must be after start date.");
  }
  if (["winter", "summer", "monsoon", "spring"].includes(b.season)) {
    trip.season = b.season;
  }
  if (b.totalBudget !== undefined)
    trip.totalBudget = validMoney(b.totalBudget)
      ? Number(b.totalBudget)
      : trip.totalBudget;
  if (b.isPublic !== undefined) {
    if (tripRole(db, trip, req.user) !== "owner") {
      return fail(res, 403, "Only the organizer can publish or unpublish.");
    }
    trip.isPublic = Boolean(b.isPublic);
  }
  if (Array.isArray(b.tags)) trip.tags = cleanTags(b.tags);
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

app.delete("/api/trips/:id", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "owner");
  if (!loaded) return;
  const { db, trip } = loaded;
  db.trips = db.trips.filter((t) => t.id !== trip.id);
  ["stops", "activities", "members", "expenses", "packing"].forEach((key) => {
    db[key] = db[key].filter((row) => row.tripId !== trip.id);
  });
  saveDb();
  res.json({ ok: true });
});

app.post("/api/trips/:id/clone", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "read");
  if (!loaded) return;
  const { db, trip } = loaded;
  const newStart = validDate((req.body || {}).startDate)
    ? req.body.startDate
    : trip.startDate;
  const delta = Math.round((new Date(newStart) - new Date(trip.startDate)) / 86400000);
  const clone = {
    ...trip,
    id: uid("trip"),
    ownerId: req.user.id,
    title: `${trip.title} (Remix)`,
    startDate: shiftDate(trip.startDate, delta),
    endDate: shiftDate(trip.endDate, delta),
    isPublic: false,
    clonedFrom: trip.id,
    createdAt: new Date().toISOString(),
  };
  db.trips.push(clone);
  db.members.push({
    id: uid("member"),
    tripId: clone.id,
    userId: req.user.id,
    email: req.user.email,
    role: "owner",
    status: "active",
  });
  const stopIdMap = {};
  db.stops
    .filter((s) => s.tripId === trip.id)
    .forEach((s) => {
      const copy = {
        ...s,
        id: uid("stop"),
        tripId: clone.id,
        arrivalDate: shiftDate(s.arrivalDate, delta),
        departureDate: shiftDate(s.departureDate, delta),
      };
      stopIdMap[s.id] = copy.id;
      db.stops.push(copy);
    });
  db.activities
    .filter((a) => a.tripId === trip.id)
    .forEach((a) => {
      db.activities.push({
        ...a,
        id: uid("activity"),
        tripId: clone.id,
        stopId: stopIdMap[a.stopId] || a.stopId,
        date: shiftDate(a.date, delta),
        actualCost: null,
        votes: [],
        suggestedBy: req.user.id,
      });
    });
  db.packing
    .filter((p) => p.tripId === trip.id)
    .forEach((p) =>
      db.packing.push({ ...p, id: uid("pack"), tripId: clone.id, checked: false }),
    );
  saveDb();
  res.status(201).json(fullTrip(db, clone, req.user));
});

// ---------- Stops ----------
app.post("/api/trips/:id/stops", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const b = req.body || {};
  if (!cleanStr(b.cityName, 80)) return fail(res, 400, "City name is required.");
  const existing = db.stops
    .filter((s) => s.tripId === trip.id)
    .sort((a, c) => a.orderIndex - c.orderIndex);
  // Default: day after the last stop departs, for 2 days, capped at trip end.
  const lastDeparture = existing.length
    ? existing[existing.length - 1].departureDate
    : null;
  const defaultArrival = lastDeparture ? shiftDate(lastDeparture, 1) : trip.startDate;
  const defaultDeparture =
    defaultArrival <= trip.endDate
      ? shiftDate(defaultArrival, 2) <= trip.endDate
        ? shiftDate(defaultArrival, 2)
        : trip.endDate
      : shiftDate(defaultArrival, 2);
  const arrivalDate = validDate(b.arrivalDate) ? b.arrivalDate : defaultArrival;
  const departureDate = validDate(b.departureDate) ? b.departureDate : defaultDeparture;
  if (departureDate < arrivalDate)
    return fail(res, 400, "Departure date must be on or after arrival date.");
  const warnings = [];
  for (const s of existing) {
    if (arrivalDate < s.departureDate && departureDate > s.arrivalDate)
      warnings.push(
        `Dates overlap with ${s.cityName} — you can't be in two places at once.`,
      );
  }
  if (lastDeparture && arrivalDate > shiftDate(lastDeparture, 1))
    warnings.push(
      `There's a gap after ${existing[existing.length - 1].cityName} — some nights have no stop.`,
    );
  const stop = {
    id: uid("stop"),
    tripId: trip.id,
    cityName: cleanStr(b.cityName, 80),
    arrivalDate,
    departureDate,
    orderIndex: existing.length,
    notes: cleanStr(b.notes, 300),
  };
  db.stops.push(stop);
  saveDb();
  res.status(201).json({ stop, warnings });
});

app.patch("/api/trips/:id/stops/:stopId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const stop = db.stops.find((s) => s.id === req.params.stopId && s.tripId === trip.id);
  if (!stop) return fail(res, 404, "Stop not found.");
  const b = req.body || {};
  if (b.cityName !== undefined && cleanStr(b.cityName, 80))
    stop.cityName = cleanStr(b.cityName, 80);
  if (validDate(b.arrivalDate)) stop.arrivalDate = b.arrivalDate;
  if (validDate(b.departureDate)) stop.departureDate = b.departureDate;
  if (b.notes !== undefined) stop.notes = cleanStr(b.notes, 300);
  let datesResynced = false;
  if (b.move === "up" || b.move === "down") {
    const ordered = db.stops
      .filter((s) => s.tripId === trip.id)
      .sort((a, c) => a.orderIndex - c.orderIndex);
    const idx = ordered.findIndex((s) => s.id === stop.id);
    const swapIdx = b.move === "up" ? idx - 1 : idx + 1;
    if (swapIdx >= 0 && swapIdx < ordered.length) {
      const other = ordered[swapIdx];
      [stop.orderIndex, other.orderIndex] = [other.orderIndex, stop.orderIndex];
      resyncStopDates(db, trip);
      datesResynced = true;
    }
  }
  saveDb();
  res.json({ ...fullTrip(db, trip, req.user), datesResynced });
});

app.delete("/api/trips/:id/stops/:stopId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const exists = db.stops.some(
    (s) => s.id === req.params.stopId && s.tripId === trip.id,
  );
  if (!exists) return fail(res, 404, "Stop not found.");
  db.stops = db.stops.filter(
    (s) => !(s.id === req.params.stopId && s.tripId === trip.id),
  );
  db.activities = db.activities.filter(
    (a) => !(a.stopId === req.params.stopId && a.tripId === trip.id),
  );
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

// ---------- Activities ----------
app.post("/api/trips/:id/activities", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const b = req.body || {};
  if (
    !cleanStr(b.title, 140) ||
    !validDate(b.date) ||
    !TIME_RE.test(b.startTime || "") ||
    !TIME_RE.test(b.endTime || "") ||
    b.endTime <= b.startTime ||
    (b.estimatedCost !== undefined &&
      b.estimatedCost !== "" &&
      !validMoney(b.estimatedCost))
  ) {
    return fail(
      res,
      400,
      "Title, valid date and start/end times (end after start) are required.",
    );
  }
  const activity = {
    id: uid("activity"),
    tripId: trip.id,
    stopId:
      db.stops.find((s) => s.id === b.stopId && s.tripId === trip.id)?.id ||
      (db.stops.find((s) => s.tripId === trip.id) || {}).id ||
      null,
    title: cleanStr(b.title, 140),
    category: ACTIVITY_CATEGORIES.includes(b.category) ? b.category : "activities",
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    estimatedCost: Number(b.estimatedCost) || 0,
    actualCost:
      b.actualCost === "" || b.actualCost == null ? null : Number(b.actualCost),
    votes: [],
    suggestedBy: req.user.id,
    status: b.status === "suggested" ? "suggested" : "confirmed",
  };
  const conflicts = db.activities.filter(
    (a) => a.tripId === trip.id && overlaps(a, activity),
  );
  db.activities.push(activity);
  saveDb();
  res.status(201).json({
    activity,
    conflictWarning: conflicts.length
      ? `Overlaps with "${conflicts[0].title}" (${conflicts[0].startTime}–${conflicts[0].endTime}).`
      : null,
  });
});

app.patch("/api/trips/:id/activities/:activityId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const activity = db.activities.find(
    (a) => a.id === req.params.activityId && a.tripId === trip.id,
  );
  if (!activity) return fail(res, 404, "Activity not found.");
  const b = req.body || {};
  if (b.title !== undefined && cleanStr(b.title, 140))
    activity.title = cleanStr(b.title, 140);
  if (ACTIVITY_CATEGORIES.includes(b.category)) activity.category = b.category;
  if (validDate(b.date)) activity.date = b.date;
  if (TIME_RE.test(b.startTime || "")) activity.startTime = b.startTime;
  if (TIME_RE.test(b.endTime || "")) activity.endTime = b.endTime;
  if (activity.endTime <= activity.startTime) {
    return fail(res, 400, "End time must be after start time.");
  }
  if (["confirmed", "suggested"].includes(b.status)) activity.status = b.status;
  if (db.stops.some((st) => st.id === b.stopId && st.tripId === trip.id)) {
    activity.stopId = b.stopId;
  }
  if (b.estimatedCost !== undefined)
    activity.estimatedCost = validMoney(b.estimatedCost)
      ? Number(b.estimatedCost)
      : activity.estimatedCost;
  if (b.actualCost !== undefined) {
    activity.actualCost =
      b.actualCost === "" || b.actualCost === null ? null : Number(b.actualCost);
  }
  const conflicts = db.activities.filter(
    (a) => a.tripId === trip.id && a.id !== activity.id && overlaps(a, activity),
  );
  saveDb();
  res.json({
    ...fullTrip(db, trip, req.user),
    conflictWarning: conflicts.length
      ? `Overlaps with "${conflicts[0].title}" (${conflicts[0].startTime}–${conflicts[0].endTime}).`
      : null,
  });
});

app.delete("/api/trips/:id/activities/:activityId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  db.activities = db.activities.filter(
    (a) => !(a.id === req.params.activityId && a.tripId === trip.id),
  );
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

app.post("/api/trips/:id/activities/:activityId/vote", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "read");
  if (!loaded) return;
  const { db, trip } = loaded;
  if (!tripRole(db, trip, req.user)) return fail(res, 403, "Join this trip to vote.");
  const activity = db.activities.find(
    (a) => a.id === req.params.activityId && a.tripId === trip.id,
  );
  if (!activity) return fail(res, 404, "Activity not found.");
  const idx = activity.votes.indexOf(req.user.id);
  if (idx >= 0) activity.votes.splice(idx, 1);
  else activity.votes.push(req.user.id);
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

// ---------- Members / invites ----------
app.post("/api/trips/:id/members", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "owner");
  if (!loaded) return;
  const { db, trip } = loaded;
  const email = String((req.body || {}).email || "")
    .trim()
    .toLowerCase();
  const role = ["editor", "viewer"].includes((req.body || {}).role)
    ? req.body.role
    : "editor";
  if (!EMAIL_RE.test(email)) return fail(res, 400, "A valid email is required.");
  if (db.members.some((m) => m.tripId === trip.id && m.email === email)) {
    return fail(res, 409, "This person is already on the trip.");
  }
  const existing = db.users.find((u) => u.email === email);
  const member = {
    id: uid("member"),
    tripId: trip.id,
    userId: existing ? existing.id : null,
    email,
    role,
    status: existing ? "active" : "invited",
  };
  db.members.push(member);
  saveDb();
  res.status(201).json({
    member,
    message: existing
      ? `${existing.name} added as ${role}.`
      : `Invite saved for ${email} — they'll join automatically when they register with this email.`,
    ...fullTrip(db, trip, req.user),
  });
});

app.delete("/api/trips/:id/members/:memberId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "owner");
  if (!loaded) return;
  const { db, trip } = loaded;
  const member = db.members.find(
    (m) => m.id === req.params.memberId && m.tripId === trip.id,
  );
  if (member && member.role === "owner")
    return fail(res, 400, "The organizer cannot be removed.");
  if (!member) return fail(res, 404, "Member not found.");
  db.members = db.members.filter(
    (m) => !(m.id === req.params.memberId && m.tripId === trip.id),
  );
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

// ---------- Expenses ----------
app.post("/api/trips/:id/expenses", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const b = req.body || {};
  if (!cleanStr(b.title, 140) || !(Number(b.amount) > 0) || !validMoney(b.amount)) {
    return fail(res, 400, "Expense title and a positive amount are required.");
  }
  const memberIds = db.members
    .filter((m) => m.tripId === trip.id && m.status === "active" && m.userId)
    .map((m) => m.userId);
  const expense = {
    id: uid("expense"),
    tripId: trip.id,
    title: cleanStr(b.title, 140),
    category: CATEGORIES.includes(b.category) ? b.category : "activities",
    amount: Number(b.amount),
    paidBy: memberIds.includes(b.paidBy) ? b.paidBy : req.user.id,
    splitAmong: (() => {
      const picked = Array.isArray(b.splitAmong)
        ? b.splitAmong.filter((id) => memberIds.includes(id))
        : [];
      return picked.length ? [...new Set(picked)] : memberIds;
    })(),
    date: validDate(b.date) ? b.date : new Date().toISOString().slice(0, 10),
  };
  db.expenses.push(expense);
  saveDb();
  res.status(201).json({ expense, ...fullTrip(db, trip, req.user) });
});

app.delete("/api/trips/:id/expenses/:expenseId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  db.expenses = db.expenses.filter(
    (e) => !(e.id === req.params.expenseId && e.tripId === trip.id),
  );
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

// ---------- Packing ----------
function packingSuggestions(db, trip) {
  const days =
    Math.round((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1;
  const text = db.activities
    .filter((a) => a.tripId === trip.id)
    .map((a) => a.title.toLowerCase())
    .join(" ");
  const items = [
    ["Government ID + tickets", "Documents"],
    ["Phone charger + power bank", "Tech"],
    [`${Math.min(days + 1, 10)} sets of clothes`, "Clothing"],
    ["Toiletries kit", "Essentials"],
    ["Basic medicines", "Health"],
    ["Reusable water bottle", "Essentials"],
  ];
  if (trip.season === "winter")
    items.push(["Warm jacket", "Clothing"], ["Thermal innerwear", "Clothing"]);
  if (trip.season === "summer")
    items.push(["Sunscreen SPF 50", "Health"], ["Cap + sunglasses", "Clothing"]);
  if (trip.season === "monsoon")
    items.push(
      ["Raincoat / umbrella", "Clothing"],
      ["Waterproof shoe covers", "Clothing"],
    );
  if (/trek|waterfall|snow|fort|walk|hike/.test(text)) {
    items.push(
      ["Trekking / walking shoes", "Gear"],
      ["Day backpack", "Gear"],
      ["Energy bars", "Food"],
    );
  }
  if (/beach|boat|houseboat|lake|snorkel/.test(text)) {
    items.push(
      ["Swimwear", "Clothing"],
      ["Waterproof phone pouch", "Gear"],
      ["Flip-flops", "Clothing"],
    );
  }
  if (/drive|road|expressway|cab/.test(text)) {
    items.push(
      ["Driving licence + vehicle papers", "Documents"],
      ["Offline maps downloaded", "Tech"],
    );
  }
  return items;
}

app.post("/api/trips/:id/packing/generate", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const existing = new Set(
    db.packing.filter((p) => p.tripId === trip.id).map((p) => p.label.toLowerCase()),
  );
  packingSuggestions(db, trip).forEach(([label, category]) => {
    if (!existing.has(label.toLowerCase())) {
      db.packing.push({
        id: uid("pack"),
        tripId: trip.id,
        label,
        category,
        checked: false,
        auto: true,
      });
    }
  });
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

app.post("/api/trips/:id/packing", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const label = cleanStr((req.body || {}).label, 120);
  if (!label) return fail(res, 400, "Item label is required.");
  db.packing.push({
    id: uid("pack"),
    tripId: trip.id,
    label,
    category: cleanStr((req.body || {}).category, 40) || "Custom",
    checked: false,
    auto: false,
  });
  saveDb();
  res.status(201).json(fullTrip(db, trip, req.user));
});

app.patch("/api/trips/:id/packing/:itemId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const item = db.packing.find(
    (p) => p.id === req.params.itemId && p.tripId === trip.id,
  );
  if (!item) return fail(res, 404, "Packing item not found.");
  item.checked = Boolean((req.body || {}).checked);
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

app.delete("/api/trips/:id/packing/:itemId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  db.packing = db.packing.filter(
    (p) => !(p.id === req.params.itemId && p.tripId === trip.id),
  );
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

// ---------- Static frontend (local / non-Vercel) ----------
const distPath = path.resolve(__dirname, "..", "frontend", "dist");
if (fs.existsSync(path.join(distPath, "index.html"))) {
  app.use(express.static(distPath, { index: false }));
  app.use((req, res, next) => {
    if (
      req.method !== "GET" ||
      req.path.startsWith("/api/") ||
      path.extname(req.path)
    ) {
      return next();
    }
    return res.sendFile(path.join(distPath, "index.html"));
  });
}
app.use("/api", (_req, res) => fail(res, 404, "Endpoint not found."));
app.use((error, _req, res, _next) => {
  if (error.type === "entity.parse.failed" || error.statusCode === 400) {
    return fail(res, 400, "Invalid request data.");
  }
  if (error.statusCode === 403) return fail(res, 403, "Request not allowed.");
  if (error.type === "entity.too.large") return fail(res, 413, "Request too large.");
  console.error(error);
  return fail(res, 500, "Something went wrong. Please try again.");
});
