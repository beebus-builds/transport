import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const BASE = process.env.BASE || "http://localhost:3011";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

for (const line of fs.readFileSync(path.join(root, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
}

const owner = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await owner.connect();
async function reset() {
  const r = await owner.query(
    `delete from rate_limits where key like 'pos:%' or key like 'login:%'`
  );
  return r.rowCount;
}

async function login(email, password) {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const raw = res.headers.get("set-cookie");
  return { status: res.status, cookie: raw ? raw.split(";")[0] : null };
}

await reset();

const drv = await login("driver1@transport.app", "transport123");
if (!drv.cookie) {
  console.error("could not sign in as driver");
  await owner.end();
  process.exit(1);
}

// ---- ingest limiter: burst 20, refill 0.2/s --------------------------------
// Fire concurrently so elapsed time (and therefore refill) is negligible.
const N = 40;
const responses = await Promise.all(
  Array.from({ length: N }, (_, i) =>
    fetch(BASE + "/api/positions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: drv.cookie },
      body: JSON.stringify({ lat: 27.7172, lng: 85.324, seq: i }),
    })
  )
);
const statuses = responses.map((r) => r.status);
const ok200 = statuses.filter((s) => s === 200).length;
const rl429 = statuses.filter((s) => s === 429).length;

check("ingest admits a burst up to capacity", ok200 >= 15, `${ok200}/${N} accepted`);
check("ingest caps the flood", ok200 <= 28, `${ok200} accepted (capacity 20)`);
check("ingest rejects the overflow", rl429 >= 12, `${rl429} rejected with 429`);
check(
  "ingest returns only 200 or 429",
  statuses.every((s) => s === 200 || s === 429),
  [...new Set(statuses)].join(",")
);

const first429 = responses.find((r) => r.status === 429);
const retryAfter = first429?.headers.get("retry-after") ?? null;
check("429 includes Retry-After", !!retryAfter, retryAfter ?? "missing");

// ---- login limiter: per account (burst 10) + per IP (burst 100) -----------
await reset();
const loginStatuses = [];
for (let i = 0; i < 15; i++) {
  const r = await login("driver1@transport.app", "definitely-wrong");
  loginStatuses.push(r.status);
}
const l401 = loginStatuses.filter((s) => s === 401).length;
const l429 = loginStatuses.filter((s) => s === 429).length;

check("login rejects wrong passwords", l401 >= 8, `${l401} returned 401`);
check("login throttles brute force on one account", l429 >= 1, `${l429} returned 429`);

// The important one: a locked-out account must not lock out everyone else
// behind the same NAT / depot wifi.
const other = await login("driver2@transport.app", "transport123");
check(
  "throttling one account leaves other accounts usable",
  other.status === 200,
  String(other.status)
);

// Depot scale = many *distinct* drivers from one IP at shift start. The per-IP
// bucket must be loose enough that this is not a self-inflicted outage.
await reset();
let depotNotThrottled = 0;
for (let i = 0; i < 60; i++) {
  const r = await login(`depot-driver-${i}@transport.app`, "x");
  if (r.status !== 429) depotNotThrottled++;
}
check(
  "60 distinct accounts from one IP are not throttled",
  depotNotThrottled === 60,
  `${depotNotThrottled}/60`
);

// The per-IP bucket still exists and still fires under a real spray. Send a
// flood large enough that refill (1/s) cannot keep up with it.
await reset();
const spray = await Promise.all(
  Array.from({ length: 400 }, (_, i) => login(`nobody${i}@transport.app`, "x"))
);
const spray429 = spray.filter((r) => r.status === 429).length;
check(
  "per-IP bucket stops account spraying",
  spray429 >= 50,
  `${spray429} of 400 rejected`
);

// ---- cleanup: release the buckets so later runs are not poisoned ----------
const cleared = await reset();
await owner.end();
console.log(`cleaned ${cleared} rate-limit rows`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} rate-limit checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
