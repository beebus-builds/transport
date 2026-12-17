// GTFS-lite importer (routes, stops, route stop offsets, trip timetables).
//
// Usage:
//   node scripts/gtfs-import.mjs --operator nepal-yatayat --dir ./gtfs
//
// Reads standard GTFS text files from --dir (routes.txt, stops.txt, trips.txt,
// stop_times.txt, calendar.txt; calendar_dates.txt is used when present).
// Admin script: connects with DATABASE_URL (owner) like db:push / db:seed.
// Only the subset needed by the ETA engine is imported; shape IDs
// (route_id/trip_id/stop_id) are mapped into our UUID schema by natural keys.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function loadEnv() {
  const file = path.join(root, ".env.local");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
loadEnv();

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith(`--${name}=`));
  return inline ? inline.slice(name.length + 3) : fallback;
}

const operatorSlug = arg("operator", "nepal-yatayat");
const dir = path.resolve(arg("dir", "."));

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set (.env.local)");
  process.exit(1);
}
if (!fs.existsSync(dir)) {
  console.error(`GTFS directory not found: ${dir}`);
  process.exit(1);
}

/** Minimal RFC-4180 CSV parser (quoted fields, embedded commas/newlines). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((v) => v !== "")) rows.push(row);
  }
  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = (r[i] ?? "").trim();
    });
    return obj;
  });
}

function readTable(name) {
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) return [];
  return parseCsv(fs.readFileSync(file, "utf8"));
}

function parseGtfsTime(raw) {
  if (!raw) return null;
  const m = raw.match(/^(\d+):(\d{2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const routes = readTable("routes.txt");
const stops = readTable("stops.txt");
const trips = readTable("trips.txt");
const stopTimes = readTable("stop_times.txt");
const calendar = readTable("calendar.txt");
const calendarDates = readTable("calendar_dates.txt");

if (routes.length === 0 || stops.length === 0 || trips.length === 0) {
  console.error(
    "Need at least routes.txt, stops.txt and trips.txt in the GTFS directory"
  );
  process.exit(1);
}

const dayNames = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const serviceMask = new Map();
for (const c of calendar) {
  let mask = 0;
  dayNames.forEach((day, i) => {
    if (c[day] === "1") mask |= 1 << i;
  });
  serviceMask.set(c.service_id, mask || 127);
}
for (const t of trips) {
  if (!serviceMask.has(t.service_id)) serviceMask.set(t.service_id, 127);
}
// calendar_dates: exception_type 1 adds, 2 removes (best-effort per date).
for (const cd of calendarDates) {
  if (!cd.date || cd.date.length !== 8) continue;
  const [y, m, d] = [
    Number(cd.date.slice(0, 4)),
    Number(cd.date.slice(4, 6)) - 1,
    Number(cd.date.slice(6, 8)),
  ];
  const dow = new Date(Date.UTC(y, m, d)).getUTCDay();
  const cur = serviceMask.get(cd.service_id) ?? 0;
  if (cd.exception_type === "1") serviceMask.set(cd.service_id, cur | (1 << dow));
  if (cd.exception_type === "2") serviceMask.set(cd.service_id, cur & ~(1 << dow));
}

const timesByTrip = new Map();
for (const st of stopTimes) {
  if (!timesByTrip.has(st.trip_id)) timesByTrip.set(st.trip_id, []);
  timesByTrip.get(st.trip_id).push(st);
}
for (const arr of timesByTrip.values()) {
  arr.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();

await client.query("begin");
try {
  const op = await client.query(
    `select id, name from operators where slug = $1 limit 1`,
    [operatorSlug]
  );
  if (!op.rows[0]) throw new Error(`Unknown operator slug "${operatorSlug}"`);
  const operatorId = op.rows[0].id;

  const routeIdByGtfs = new Map();
  for (const r of routes) {
    const shortName = r.route_short_name || r.route_id;
    const longName = r.route_long_name || null;
    const res = await client.query(
      `insert into transit_routes (operator_id, short_name, long_name)
       values ($1, $2, $3)
       on conflict (operator_id, short_name) do update
         set long_name = coalesce(excluded.long_name, transit_routes.long_name),
             active = true
       returning id`,
      [operatorId, shortName, longName]
    );
    routeIdByGtfs.set(r.route_id, res.rows[0].id);
  }

  const stopIdByGtfs = new Map();
  for (const s of stops) {
    const lat = Number(s.stop_lat);
    const lng = Number(s.stop_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const res = await client.query(
      `insert into transit_stops (operator_id, name, lat, lng)
       values ($1, $2, $3, $4)
       on conflict (operator_id, name) do update
         set lat = excluded.lat, lng = excluded.lng
       returning id`,
      [operatorId, s.stop_name || s.stop_id, lat, lng]
    );
    stopIdByGtfs.set(s.stop_id, res.rows[0].id);
  }

  let tripCount = 0;
  let stopTimeCount = 0;
  for (const t of trips) {
    const routeId = routeIdByGtfs.get(t.route_id);
    if (!routeId) continue;
    const arr = timesByTrip.get(t.trip_id) ?? [];
    const firstSec = arr
      .map((st) => parseGtfsTime(st.departure_time || st.arrival_time))
      .find((v) => v != null);
    if (firstSec == null) continue;
    const startMin = Math.floor(firstSec / 60) % 1440;
    const direction = Number(t.direction_id) === 1 ? 1 : 0;
    const mask = serviceMask.get(t.service_id) ?? 127;

    await client.query(
      `insert into transit_trips (route_id, direction, day_mask, start_min)
       values ($1, $2, $3, $4)
       on conflict (route_id, direction, day_mask, start_min) do nothing`,
      [routeId, direction, mask, startMin]
    );

    let seq = 0;
    for (const st of arr) {
      const stopId = stopIdByGtfs.get(st.stop_id);
      const sec = parseGtfsTime(st.departure_time || st.arrival_time);
      if (!stopId || sec == null) continue;
      const offsetMin = Math.max(0, Math.round((sec - firstSec) / 60));
      await client.query(
        `insert into transit_route_stops
           (route_id, stop_id, direction, sequence, offset_min)
         values ($1, $2, $3, $4, $5)
         on conflict (route_id, direction, sequence) do update
           set stop_id = excluded.stop_id,
               offset_min = excluded.offset_min`,
        [routeId, stopId, direction, seq, offsetMin]
      );
      seq++;
      stopTimeCount++;
    }
    tripCount++;
  }

  await client.query("commit");
  console.log(`Imported into ${op.rows[0].name} (${operatorSlug}):`);
  console.log(`  routes: ${routeIdByGtfs.size}, stops: ${stopIdByGtfs.size}`);
  console.log(`  trips/timetable rows: ${tripCount}, stop calls: ${stopTimeCount}`);
} catch (err) {
  await client.query("rollback").catch(() => {});
  console.error("Import failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
