import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSeed } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function dataFilePath() {
  if (process.env.GLOBETROTTER_DATA_FILE) return process.env.GLOBETROTTER_DATA_FILE;
  if (process.env.VERCEL) return "/tmp/globetrotter-db.json";
  return path.join(__dirname, "data", "db.json");
}

let db = null;

export function getDb() {
  if (db) return db;
  const file = dataFilePath();
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (
        parsed &&
        parsed.seedVersion === 4 &&
        [
          "users",
          "trips",
          "stops",
          "activities",
          "members",
          "expenses",
          "packing",
        ].every((key) => Array.isArray(parsed[key])) &&
        parsed.trips.length
      ) {
        db = parsed;
        return db;
      }
    }
  } catch {
    // Corrupted/empty file: fall through to a fresh seed.
  }
  db = buildSeed();
  saveDb();
  return db;
}

export function saveDb() {
  if (!db) return;
  const file = dataFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Unique temp name: concurrent saves must not rename each other's file.
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file);
}

export function resetDbForTests() {
  db = null;
}
