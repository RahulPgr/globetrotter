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
if (process.env.VERCEL) app.set("trust proxy", 1);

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
  ...(process.env.VERCEL || process.env.NODE_ENV === "production"
    ? []
    : [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
      ]),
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
// Only strings (and finite numbers) are text; objects/arrays/booleans are not
// silently stringified into "[object Object]" titles or ₹1 budgets.
const cleanStr = (v, max) =>
  (typeof v === "string"
    ? v
    : typeof v === "number" && Number.isFinite(v)
      ? String(v)
      : ""
  )
    .trim()
    .slice(0, max);
// Strict calendar date: 2027-02-30 must not roll over to March, and absurd
// years (0001 / 9999) are rejected so trip lengths stay sane.
const validDate = (v) => {
  if (typeof v !== "string" || !DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  if (y < 2000 || y > 2100) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
};
const validMoney = (v) => {
  if (typeof v !== "number" && typeof v !== "string") return false;
  if (typeof v === "string" && !/^-?\d+(\.\d+)?$/.test(v.trim())) return false;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 10000000;
};
const roundPaise = (v) => Math.round(Number(v) * 100) / 100;
const DEFAULT_COVER =
  "https://images.unsplash.com/photo-1488646953014-85cb44e25828?auto=format&fit=crop&w=1400&q=80";
const safeCover = (v) => {
  const url = cleanStr(v, 500);
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.includes(".")
      ? url
      : DEFAULT_COVER;
  } catch {
    return DEFAULT_COVER;
  }
};
const cleanTags = (v) =>
  Array.isArray(v)
    ? [
        ...new Set(
          v
            .filter((t) => typeof t === "string")
            .map((t) => cleanStr(t, 30).toLowerCase())
            .filter(Boolean),
        ),
      ].slice(0, 10)
    : [];

// Login/register rate limit (per instance; slows brute force on demo).
const authAttempts = new Map();
function rateLimitAuth(req, res, next) {
  const key = `${req.ip || "unknown"}:${cleanStr((req.body || {}).email, 120).toLowerCase()}`;
  req.authRateKey = key;
  const now = Date.now();
  const hits = (authAttempts.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
  authAttempts.set(key, hits);
  if (hits.length >= 12) {
    return res
      .status(429)
      .json({ message: "Too many attempts. Wait a few minutes and try again." });
  }
  next();
}
// Only failed attempts count, so legitimate repeated sign-ins never lock a
// user out; a successful sign-in clears the counter.
function noteAuthFailure(req) {
  if (!req.authRateKey) return;
  const hits = authAttempts.get(req.authRateKey) || [];
  hits.push(Date.now());
  authAttempts.set(req.authRateKey, hits);
  if (authAttempts.size > 5000) authAttempts.clear();
}
function clearAuthFailures(req) {
  if (req.authRateKey) authAttempts.delete(req.authRateKey);
}
// Generous write limiter: stops clone/create spam loops without affecting
// normal clicking (600 writes / 10 min per IP).
const writeAttempts = new Map();
function rateLimitWrites(req, res, next) {
  if (req.method === "GET" || req.path.startsWith("/auth/")) return next();
  const key = req.ip || "unknown";
  const now = Date.now();
  const hits = (writeAttempts.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (hits.length >= 600) {
    return res
      .status(429)
      .json({ message: "Too many changes in a short time. Wait a few minutes." });
  }
  hits.push(now);
  writeAttempts.set(key, hits);
  if (writeAttempts.size > 5000) writeAttempts.clear();
  next();
}
app.use("/api", rateLimitWrites);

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
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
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
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof data.sub !== "string" ||
      !data.sub ||
      typeof data.exp !== "number" ||
      data.exp < nowSec ||
      (typeof data.iat === "number" && data.iat > nowSec + 60)
    )
      return null;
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
  const user = db.users.find((u) => u.id === claims.sub) || {
    id: claims.sub,
    name: claims.name || "Traveller",
    email: claims.email || "",
    avatarUrl: "",
  };
  // Claim pending invites for this verified email. Registration claims them
  // too, but an account created on another serverless instance (or before
  // the invite was sent) only ever logs in here — without this, the invite
  // would never activate.
  if (user.email) {
    let claimed = false;
    db.members.forEach((m) => {
      if (m.status === "invited" && m.email === user.email.toLowerCase()) {
        m.userId = user.id;
        m.status = "active";
        claimed = true;
      }
    });
    if (claimed) saveDb();
  }
  return user;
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

function budgetFor(db, trip, includeSettlements = true) {
  const memberIds = db.members
    .filter((m) => m.tripId === trip.id && m.status === "active" && m.userId)
    .map((m) => m.userId);
  // Category caps must sum exactly to the (rounded) total budget: give the
  // rounding remainder to the largest-share categories first.
  const roundedBudget = Math.round(trip.totalBudget);
  const caps = {};
  let capAssigned = 0;
  CATEGORIES.forEach((category) => {
    caps[category] = Math.floor(roundedBudget * CAP_SHARES[category]);
    capAssigned += caps[category];
  });
  for (const category of [...CATEGORIES].sort(
    (a, b) => CAP_SHARES[b] - CAP_SHARES[a],
  )) {
    if (capAssigned >= roundedBudget) break;
    caps[category] += 1;
    capAssigned += 1;
  }
  const categories = CATEGORIES.map((category) => {
    const cap = caps[category];
    const acts = db.activities.filter(
      (a) => a.tripId === trip.id && categoryOf(a.category) === category,
    );
    const estimated = acts.reduce((sum, a) => sum + (a.estimatedCost || 0), 0);
    const actualFromActivities = acts.reduce((sum, a) => sum + (a.actualCost || 0), 0);
    const expenseTotal = db.expenses
      .filter((e) => e.tripId === trip.id && e.category === category)
      .reduce((sum, e) => sum + e.amount, 0);
    const actual = Math.max(actualFromActivities, expenseTotal);
    const pct = cap ? Math.round((actual / cap) * 100) : actual > 0 ? 100 : 0;
    return {
      category,
      cap,
      estimated: roundPaise(estimated),
      actual: roundPaise(actual),
      pct,
      // Exact comparison: 79.6% displays as 80% but must not alert yet.
      alert: cap > 0 && actual >= cap * 0.8,
      over: actual > cap,
    };
  });
  const totalEstimated = categories.reduce((s, c) => s + c.estimated, 0);
  const totalActual = categories.reduce((s, c) => s + c.actual, 0);

  // Who owes whom from shared expenses, in integer paise so a ₹100 split
  // 3 ways settles to the exact paisa (33.34 + 33.33 + 33.33) instead of
  // rounding each share to whole rupees and losing money. Participants who
  // were later removed from the trip keep their balance — removing a member
  // must not erase debts.
  const balances = {};
  memberIds.forEach((id) => (balances[id] = 0));
  db.expenses
    .filter((e) => e.tripId === trip.id)
    .forEach((e) => {
      const split = [...new Set(e.splitAmong || [])].filter(Boolean);
      if (!split.length || !e.paidBy) return;
      const amountPaise = Math.round(e.amount * 100);
      if (!(e.paidBy in balances)) balances[e.paidBy] = 0;
      balances[e.paidBy] += amountPaise;
      const baseShare = Math.floor(amountPaise / split.length);
      let remainder = amountPaise - baseShare * split.length;
      split.forEach((id) => {
        if (!(id in balances)) balances[id] = 0;
        balances[id] -= baseShare + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder -= 1;
      });
    });
  const nameOf = (id) => {
    const u = db.users.find((x) => x.id === id);
    return u ? u.name : "Member";
  };
  const debtors = Object.entries(balances)
    .filter(([, v]) => v < 0)
    .map(([id, v]) => ({ id, amount: -v }));
  const creditors = Object.entries(balances)
    .filter(([, v]) => v > 0)
    .map(([id, v]) => ({ id, amount: v }));
  const settlements = [];
  let di = 0;
  let ci = 0;
  while (di < debtors.length && ci < creditors.length) {
    const pay = Math.min(debtors[di].amount, creditors[ci].amount);
    if (pay > 0) {
      settlements.push({
        from: debtors[di].id,
        fromName: nameOf(debtors[di].id),
        to: creditors[ci].id,
        toName: nameOf(creditors[ci].id),
        amount: pay / 100,
      });
    }
    debtors[di].amount -= pay;
    creditors[ci].amount -= pay;
    if (debtors[di].amount === 0) di += 1;
    if (creditors[ci].amount === 0) ci += 1;
  }
  return {
    totalBudget: trip.totalBudget,
    totalEstimated: roundPaise(totalEstimated),
    totalActual: roundPaise(totalActual),
    remaining: roundPaise(trip.totalBudget - totalActual),
    memberCount: Math.max(1, memberIds.length),
    perPersonBudget: Math.round(trip.totalBudget / Math.max(1, memberIds.length)),
    categories,
    // Settlements/balances are crew-only; public viewers see category totals.
    balances: includeSettlements
      ? Object.entries(balances).map(([userId, amount]) => ({
          userId,
          name: nameOf(userId),
          amount: amount / 100,
        }))
      : [],
    settlements: includeSettlements ? settlements : [],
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
    // Shared expenses (who paid what) are crew-only, even on public trips.
    expenses: tripRole(db, trip, user)
      ? db.expenses.filter((e) => e.tripId === trip.id)
      : [],
    packing: db.packing.filter((p) => p.tripId === trip.id),
    budget: budgetFor(db, trip, Boolean(tripRole(db, trip, user))),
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
  const search =
    typeof req.query.search === "string" ? req.query.search.slice(0, 120) : "";
  const { maxBudget, maxDays, tag } = req.query;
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
        t.tags.join(" ").toLowerCase().includes(q),
    );
  }
  // Invalid filter values are ignored rather than emptying the results.
  if (maxBudget && Number.isFinite(Number(maxBudget)) && Number(maxBudget) >= 0)
    trips = trips.filter((t) => t.totalBudget <= Number(maxBudget));
  if (maxDays && Number.isFinite(Number(maxDays)) && Number(maxDays) > 0)
    trips = trips.filter((t) => t.days <= Number(maxDays));
  if (tag === "under-10000") trips = trips.filter((t) => t.totalBudget <= 10000);
  else if (tag === "weekend") trips = trips.filter((t) => t.days <= 3);
  else if (tag === "5-day") trips = trips.filter((t) => t.days >= 5);
  else if (typeof tag === "string" && tag)
    trips = trips.filter((t) => t.tags.includes(tag.toLowerCase()));
  res.json({ trips });
});

// ---------- Auth ----------
app.post("/api/auth/register", rateLimitAuth, (req, res) => {
  const db = getDb();
  const { name, email, password } = req.body || {};
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (
    typeof name !== "string" ||
    !cleanStr(name, 80) ||
    cleanEmail.length > 120 ||
    !EMAIL_RE.test(cleanEmail) ||
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  ) {
    noteAuthFailure(req);
    return fail(
      res,
      400,
      "A name, valid email and an 8+ character password are required.",
    );
  }
  if (db.users.some((u) => u.email === cleanEmail)) {
    noteAuthFailure(req);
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
  clearAuthFailures(req);
  saveDb();
  res.status(201).json({ user: publicUser(user), token });
});

app.post("/api/auth/login", rateLimitAuth, (req, res) => {
  const db = getDb();
  const { email, password } = req.body || {};
  const user =
    typeof email === "string"
      ? db.users.find((u) => u.email === email.trim().toLowerCase())
      : null;
  const DUMMY_HASH = "scrypt:00000000000000000000000000000000:" + "0".repeat(128);
  if (
    typeof password !== "string" ||
    !verifyPassword(password, user ? user.passwordHash : DUMMY_HASH) ||
    !user
  ) {
    noteAuthFailure(req);
    return fail(res, 401, "Incorrect email or password.");
  }
  const token = signToken(user);
  clearAuthFailures(req);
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
    typeof b.title !== "string" ||
    !cleanStr(b.title, 120) ||
    !validDate(b.startDate) ||
    !validDate(b.endDate) ||
    b.endDate < b.startDate ||
    daysBetween(b.startDate, b.endDate) > 1096 ||
    (b.totalBudget !== undefined && !validMoney(b.totalBudget)) ||
    (b.isPublic !== undefined && typeof b.isPublic !== "boolean")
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
    // An explicit ₹0 budget stays ₹0; only an absent budget defaults.
    totalBudget:
      b.totalBudget === undefined ? 20000 : roundPaise(Number(b.totalBudget)),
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
    (city) => typeof city === "string" && cleanStr(city, 80),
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
  // Validate everything before mutating: a rejected PATCH must leave the
  // trip untouched (previously fields changed even on 400/403 responses).
  if (b.isPublic !== undefined) {
    if (typeof b.isPublic !== "boolean")
      return fail(res, 400, "isPublic must be true or false.");
    if (tripRole(db, trip, req.user) !== "owner") {
      return fail(res, 403, "Only the organizer can publish or unpublish.");
    }
  }
  if (b.title !== undefined && (typeof b.title !== "string" || !cleanStr(b.title, 120)))
    return fail(res, 400, "Title cannot be empty.");
  if (b.startDate !== undefined && !validDate(b.startDate))
    return fail(res, 400, "Invalid start date.");
  if (b.endDate !== undefined && !validDate(b.endDate))
    return fail(res, 400, "Invalid end date.");
  const nextStart = b.startDate !== undefined ? b.startDate : trip.startDate;
  const nextEnd = b.endDate !== undefined ? b.endDate : trip.endDate;
  if (nextEnd < nextStart) return fail(res, 400, "End date must be after start date.");
  if (daysBetween(nextStart, nextEnd) > 1096)
    return fail(res, 400, "Trips can be at most 3 years long.");
  if (b.totalBudget !== undefined && !validMoney(b.totalBudget))
    return fail(res, 400, "Invalid budget.");
  if (
    b.season !== undefined &&
    !["winter", "summer", "monsoon", "spring"].includes(b.season)
  )
    return fail(res, 400, "Invalid season.");
  if (b.title !== undefined) trip.title = cleanStr(b.title, 120);
  if (b.description !== undefined) trip.description = cleanStr(b.description, 600);
  if (b.cover !== undefined) trip.cover = safeCover(b.cover);
  trip.startDate = nextStart;
  trip.endDate = nextEnd;
  if (b.season !== undefined) trip.season = b.season;
  if (b.totalBudget !== undefined) trip.totalBudget = roundPaise(Number(b.totalBudget));
  if (b.isPublic !== undefined) trip.isPublic = b.isPublic;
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
  // Cloning makes you owner of the copy (free to publish it), so a private
  // trip may only be cloned by its organizer — otherwise a viewer could
  // clone a private trip and publish the copy.
  if (!trip.isPublic && tripRole(db, trip, req.user) !== "owner") {
    return fail(res, 403, "Only the organizer can clone a private trip.");
  }
  const newStart = validDate((req.body || {}).startDate)
    ? req.body.startDate
    : trip.startDate;
  const delta = Math.round((new Date(newStart) - new Date(trip.startDate)) / 86400000);
  const clone = {
    ...trip,
    id: uid("trip"),
    ownerId: req.user.id,
    title: (trip.title.endsWith(" (Remix)")
      ? trip.title
      : `${trip.title} (Remix)`
    ).slice(0, 120),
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
        stopId: stopIdMap[a.stopId] || null,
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
  if (typeof b.cityName !== "string" || !cleanStr(b.cityName, 80))
    return fail(res, 400, "City name is required.");
  if (
    (b.arrivalDate !== undefined &&
      b.arrivalDate !== "" &&
      !validDate(b.arrivalDate)) ||
    (b.departureDate !== undefined &&
      b.departureDate !== "" &&
      !validDate(b.departureDate))
  )
    return fail(res, 400, "Invalid stop dates.");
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
    orderIndex: existing.length
      ? Math.max(...existing.map((x) => x.orderIndex)) + 1
      : 0,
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
  if (
    b.cityName !== undefined &&
    (typeof b.cityName !== "string" || !cleanStr(b.cityName, 80))
  )
    return fail(res, 400, "City name cannot be empty.");
  if (b.arrivalDate !== undefined && !validDate(b.arrivalDate))
    return fail(res, 400, "Invalid arrival date.");
  if (b.departureDate !== undefined && !validDate(b.departureDate))
    return fail(res, 400, "Invalid departure date.");
  const nextArrival = b.arrivalDate !== undefined ? b.arrivalDate : stop.arrivalDate;
  const nextDeparture =
    b.departureDate !== undefined ? b.departureDate : stop.departureDate;
  if (nextDeparture < nextArrival)
    return fail(res, 400, "Departure date must be on or after arrival date.");
  if (b.cityName !== undefined) stop.cityName = cleanStr(b.cityName, 80);
  stop.arrivalDate = nextArrival;
  stop.departureDate = nextDeparture;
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
  // Reindex so orderIndex stays 0..n-1 (gaps caused duplicate indexes and
  // broken reordering after the next stop was added).
  db.stops
    .filter((s) => s.tripId === trip.id)
    .sort((a, c) => a.orderIndex - c.orderIndex)
    .forEach((s, i) => (s.orderIndex = i));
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
    typeof b.title !== "string" ||
    !cleanStr(b.title, 140) ||
    !validDate(b.date) ||
    !TIME_RE.test(b.startTime || "") ||
    !TIME_RE.test(b.endTime || "") ||
    b.endTime <= b.startTime ||
    (b.estimatedCost !== undefined &&
      b.estimatedCost !== "" &&
      b.estimatedCost !== null &&
      !validMoney(b.estimatedCost)) ||
    (b.actualCost !== undefined &&
      b.actualCost !== "" &&
      b.actualCost !== null &&
      !validMoney(b.actualCost))
  ) {
    return fail(
      res,
      400,
      "Title, valid date and start/end times (end after start) are required.",
    );
  }
  // An explicitly supplied stop must belong to this trip; silently filing
  // the activity under a different city hides user/API mistakes.
  let stopId = null;
  if (b.stopId) {
    const stop = db.stops.find((s) => s.id === b.stopId && s.tripId === trip.id);
    if (!stop) return fail(res, 400, "That stop does not belong to this trip.");
    stopId = stop.id;
  } else {
    const first = db.stops
      .filter((s) => s.tripId === trip.id)
      .sort((a, c) => a.orderIndex - c.orderIndex)[0];
    stopId = first ? first.id : null;
  }
  const activity = {
    id: uid("activity"),
    tripId: trip.id,
    stopId,
    title: cleanStr(b.title, 140),
    category: ACTIVITY_CATEGORIES.includes(b.category) ? b.category : "activities",
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    estimatedCost:
      b.estimatedCost === "" || b.estimatedCost == null
        ? 0
        : roundPaise(Number(b.estimatedCost)),
    actualCost:
      b.actualCost === "" || b.actualCost == null
        ? null
        : roundPaise(Number(b.actualCost)),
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
  // Validate the merged result before mutating anything.
  if (b.title !== undefined && (typeof b.title !== "string" || !cleanStr(b.title, 140)))
    return fail(res, 400, "Title cannot be empty.");
  if (b.date !== undefined && !validDate(b.date))
    return fail(res, 400, "Invalid date.");
  if (b.startTime !== undefined && !TIME_RE.test(b.startTime || ""))
    return fail(res, 400, "Invalid start time.");
  if (b.endTime !== undefined && !TIME_RE.test(b.endTime || ""))
    return fail(res, 400, "Invalid end time.");
  const nextStart = b.startTime !== undefined ? b.startTime : activity.startTime;
  const nextEnd = b.endTime !== undefined ? b.endTime : activity.endTime;
  if (nextEnd <= nextStart) return fail(res, 400, "End time must be after start time.");
  if (
    b.stopId !== undefined &&
    b.stopId !== null &&
    !db.stops.some((st) => st.id === b.stopId && st.tripId === trip.id)
  )
    return fail(res, 400, "That stop does not belong to this trip.");
  if (
    b.estimatedCost !== undefined &&
    b.estimatedCost !== "" &&
    b.estimatedCost !== null &&
    !validMoney(b.estimatedCost)
  )
    return fail(res, 400, "Invalid estimated cost.");
  if (
    b.actualCost !== undefined &&
    b.actualCost !== "" &&
    b.actualCost !== null &&
    !validMoney(b.actualCost)
  )
    return fail(res, 400, "Invalid actual cost.");
  if (b.title !== undefined) activity.title = cleanStr(b.title, 140);
  if (ACTIVITY_CATEGORIES.includes(b.category)) activity.category = b.category;
  if (b.date !== undefined) activity.date = b.date;
  activity.startTime = nextStart;
  activity.endTime = nextEnd;
  if (["confirmed", "suggested"].includes(b.status)) activity.status = b.status;
  if (b.stopId !== undefined) activity.stopId = b.stopId;
  if (b.estimatedCost !== undefined)
    activity.estimatedCost =
      b.estimatedCost === "" || b.estimatedCost === null
        ? 0
        : roundPaise(Number(b.estimatedCost));
  if (b.actualCost !== undefined) {
    activity.actualCost =
      b.actualCost === "" || b.actualCost === null
        ? null
        : roundPaise(Number(b.actualCost));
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
  if (
    !db.activities.some((a) => a.id === req.params.activityId && a.tripId === trip.id)
  )
    return fail(res, 404, "Activity not found.");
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
  const role = tripRole(db, trip, req.user);
  if (role !== "owner" && role !== "editor")
    return fail(res, 403, "Only collaborators can vote on suggestions.");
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
  const rawEmail = (req.body || {}).email;
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  const requestedRole = (req.body || {}).role;
  if (requestedRole !== undefined && !["editor", "viewer"].includes(requestedRole))
    return fail(res, 400, "Role must be editor or viewer.");
  const role = requestedRole || "editor";
  if (email.length > 120 || !EMAIL_RE.test(email))
    return fail(res, 400, "A valid email is required.");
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
  // Their votes go with them; expense balances intentionally stay (debts
  // don't vanish when someone leaves the crew list).
  if (member.userId) {
    db.activities.forEach((a) => {
      if (a.tripId === trip.id)
        a.votes = (a.votes || []).filter((id) => id !== member.userId);
    });
  }
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

// ---------- Expenses ----------
app.post("/api/trips/:id/expenses", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  const b = req.body || {};
  const amount = validMoney(b.amount) ? roundPaise(Number(b.amount)) : 0;
  if (typeof b.title !== "string" || !cleanStr(b.title, 140) || amount < 0.01) {
    return fail(res, 400, "Expense title and a positive amount are required.");
  }
  if (b.date !== undefined && b.date !== "" && !validDate(b.date))
    return fail(res, 400, "Invalid expense date.");
  const memberIds = db.members
    .filter((m) => m.tripId === trip.id && m.status === "active" && m.userId)
    .map((m) => m.userId);
  if (b.paidBy && !memberIds.includes(b.paidBy))
    return fail(res, 400, "Payer must be an active trip member.");
  let splitAmong = memberIds;
  if (Array.isArray(b.splitAmong) && b.splitAmong.length) {
    if (b.splitAmong.some((id) => !memberIds.includes(id)))
      return fail(res, 400, "Split members must be active trip members.");
    splitAmong = [...new Set(b.splitAmong)];
  }
  const expense = {
    id: uid("expense"),
    tripId: trip.id,
    title: cleanStr(b.title, 140),
    category: CATEGORIES.includes(b.category) ? b.category : "activities",
    amount,
    paidBy: b.paidBy || req.user.id,
    splitAmong,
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
  if (!db.expenses.some((e) => e.id === req.params.expenseId && e.tripId === trip.id))
    return fail(res, 404, "Expense not found.");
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
  const existingItems = db.packing.filter((p) => p.tripId === trip.id);
  const existing = new Set(existingItems.map((p) => p.label.toLowerCase()));
  packingSuggestions(db, trip).forEach(([label, category]) => {
    // "N sets of clothes" changes with trip length; update the existing
    // item instead of adding a second clothes entry on regeneration.
    if (/sets of clothes$/.test(label)) {
      const clothes = existingItems.find((p) => /sets of clothes$/i.test(p.label));
      if (clothes) {
        clothes.label = label;
        return;
      }
    }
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
  const label =
    typeof (req.body || {}).label === "string" ? cleanStr(req.body.label, 120) : "";
  if (!label) return fail(res, 400, "Item label is required.");
  if (
    db.packing.some(
      (p) => p.tripId === trip.id && p.label.toLowerCase() === label.toLowerCase(),
    )
  )
    return fail(res, 409, "That item is already on the packing list.");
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
  if (typeof (req.body || {}).checked !== "boolean")
    return fail(res, 400, "checked must be true or false.");
  item.checked = req.body.checked;
  saveDb();
  res.json(fullTrip(db, trip, req.user));
});

app.delete("/api/trips/:id/packing/:itemId", requireAuth, (req, res) => {
  const loaded = loadTrip(req, res, "edit");
  if (!loaded) return;
  const { db, trip } = loaded;
  if (!db.packing.some((p) => p.id === req.params.itemId && p.tripId === trip.id))
    return fail(res, 404, "Packing item not found.");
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
      req.path === "/api" ||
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
  if (error.type === "entity.too.large" || error.statusCode === 413)
    return fail(res, 413, "Request too large.");
  if (error.type === "entity.parse.failed" || error.statusCode === 400) {
    return fail(res, 400, "Invalid request data.");
  }
  if (error.statusCode === 403) return fail(res, 403, "Request not allowed.");
  console.error(error);
  return fail(res, 500, "Something went wrong. Please try again.");
});
