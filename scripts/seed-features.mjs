// Seed demo schedule + fare products for the seeded "Nepal Yatayat" tenant.
// Idempotent: safe to re-run after db:push. Owner connection (DATABASE_URL).
//   node scripts/seed-features.mjs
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
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set (.env.local)");
  process.exit(1);
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
await client.query("begin");
try {
  const op = await client.query(
    `select id from operators where slug = 'nepal-yatayat' limit 1`
  );
  if (!op.rows[0]) throw new Error("Run npm run db:seed first");
  const operatorId = op.rows[0].id;

  const route = await client.query(
    `insert into transit_routes (operator_id, short_name, long_name)
     values ($1, 'R1', 'Ratnapark – Kalanki')
     on conflict (operator_id, short_name) do update
       set long_name = excluded.long_name, active = true
     returning id`,
    [operatorId]
  );
  const routeId = route.rows[0].id;

  const stops = [
    ["Ratnapark", 27.7062, 85.3165],
    ["Sundhara", 27.7022, 85.3128],
    ["Tripureshwor", 27.6965, 85.3148],
    ["Kalimati", 27.6992, 85.3045],
    ["Kalanki", 27.6942, 85.2818],
  ];
  const stopIds = [];
  for (const [name, lat, lng] of stops) {
    const s = await client.query(
      `insert into transit_stops (operator_id, name, lat, lng)
       values ($1, $2, $3, $4)
       on conflict (operator_id, name) do update
         set lat = excluded.lat, lng = excluded.lng
       returning id`,
      [operatorId, name, lat, lng]
    );
    stopIds.push(s.rows[0].id);
  }

  const offsetsOut = [0, 4, 10, 16, 24];
  const offsetsIn = [0, 7, 12, 17, 23];
  for (const [direction, offsets, order] of [
    [0, offsetsOut, stops.map((_, i) => i)],
    [1, offsetsIn, stops.map((_, i) => i).reverse()],
  ]) {
    for (let seq = 0; seq < order.length; seq++) {
      await client.query(
        `insert into transit_route_stops
           (route_id, stop_id, direction, sequence, offset_min)
         values ($1, $2, $3, $4, $5)
         on conflict (route_id, direction, sequence) do update
           set stop_id = excluded.stop_id, offset_min = excluded.offset_min`,
        [routeId, stopIds[order[seq]], direction, seq, offsets[seq]]
      );
    }
    // Every 20 minutes, 06:00–21:00 local, daily (bit 0 = Sunday … 6 = Saturday).
    for (let start = 360; start <= 1260; start += 20) {
      await client.query(
        `insert into transit_trips (route_id, direction, day_mask, start_min)
         values ($1, $2, 127, $3)
         on conflict (route_id, direction, day_mask, start_min) do nothing`,
        [routeId, direction, start]
      );
    }
  }

  // Assign the seeded demo buses to the demo route if they exist.
  await client.query(
    `update vehicles set route_id = $1
      where operator_id = $2 and label in ('BUS-01', 'BUS-02') and route_id is null`,
    [routeId, operatorId]
  );

  const fares = [
    ["SINGLE", "Single ride", "One trip on any route — valid 2 hours from issue.", 20, "NPR", 120],
    ["DAY", "Day pass", "Unlimited rides for the rest of the day.", 100, "NPR", 1440],
    ["WEEK", "Weekly pass", "Seven days of unlimited rides on the network.", 500, "NPR", 10080],
  ];
  for (const [code, name, description, price, currency, validity] of fares) {
    await client.query(
      `insert into fare_products
         (operator_id, code, name, description, price, currency, validity_minutes)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (operator_id, code) do update
         set name = excluded.name,
             description = excluded.description,
             price = excluded.price,
             currency = excluded.currency,
             validity_minutes = excluded.validity_minutes,
             active = true`,
      [operatorId, code, name, description, price, currency, validity]
    );
  }

  await client.query("commit");
  console.log("Seeded demo route R1, stops, timetable, and fare products.");
} catch (err) {
  await client.query("rollback").catch(() => {});
  console.error("Seed failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await client.end();
}
