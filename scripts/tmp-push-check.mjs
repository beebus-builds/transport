import fs from "node:fs";
import pg from "pg";
for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const c = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await c.connect();
const subs = await c.query(
  "select left(endpoint, 60) as ep, lat, lng, eta_minutes from push_subscriptions order by created_at"
);
const alerts = await c.query("select count(*)::int as n from push_alerts");
console.log("SUBS", JSON.stringify(subs.rows));
console.log("ALERTS", JSON.stringify(alerts.rows));
await c.end();
