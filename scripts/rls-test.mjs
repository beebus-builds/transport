import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

for (const line of fs.readFileSync(path.join(root, ".env.local"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const owner = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
const runtime = new pg.Client({
  connectionString: process.env.APP_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

await owner.connect();
await runtime.connect();

const results = [];
function check(name, ok, extra = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
}

// tenant A = the seeded operator
const aRes = await owner.query(
  `select id from operators where slug = 'nepal-yatayat'`
);
const aId = aRes.rows[0].id;

// tenant B = a second operator, created only for this test
const bRes = await owner.query(
  `insert into operators (name, slug) values ('Test Transit','test-transit')
   on conflict (slug) do update set name = excluded.name
   returning id`
);
const bId = bRes.rows[0].id;

async function scoped(opId, text, params = []) {
  await runtime.query("begin");
  await runtime.query("select set_config('app.operator_id', $1, true)", [opId]);
  const r = await runtime.query(text, params);
  await runtime.query("commit");
  return r.rows;
}

try {
  await owner.query(
    `insert into vehicles (operator_id, label) values ($1,'TEST-99')
     on conflict (operator_id,label) do nothing`,
    [bId]
  );

  // 1. no tenant set -> nothing visible
  await runtime.query("begin");
  const none = await runtime.query(`select count(*)::int as n from vehicles`);
  await runtime.query("commit");
  check("no tenant set sees zero rows", none.rows[0].n === 0, `${none.rows[0].n} rows`);

  // 2. tenant A sees only A's buses
  const aBuses = await scoped(aId, `select label from vehicles order by label`);
  const aLabels = aBuses.map((r) => r.label);
  check(
    "tenant A sees only its own buses",
    aLabels.length > 0 && !aLabels.includes("TEST-99"),
    aLabels.join(",")
  );

  // 3. tenant B sees only B's buses
  const bBuses = await scoped(bId, `select label from vehicles order by label`);
  const bLabels = bBuses.map((r) => r.label);
  check(
    "tenant B sees only its own buses",
    bLabels.length === 1 && bLabels[0] === "TEST-99",
    bLabels.join(",")
  );

  // 4. tenant B cannot read tenant A's users
  const bUsers = await scoped(bId, `select email from users`);
  check("tenant B sees no users from tenant A", bUsers.length === 0, `${bUsers.length}`);

  // 5. writing a row into another tenant is rejected by WITH CHECK
  let blocked = false;
  try {
    await runtime.query("begin");
    await runtime.query("select set_config('app.operator_id', $1, true)", [bId]);
    await runtime.query(
      `insert into vehicles (operator_id, label) values ($1,'HACK-1')`,
      [aId]
    );
    await runtime.query("commit");
  } catch {
    blocked = true;
    await runtime.query("rollback").catch(() => {});
  }
  check("cross-tenant insert is blocked", blocked);

  // 6. auth_lookup works before a tenant is known, and returns one row
  const lk = await runtime.query(`select email, role from auth_lookup($1)`, [
    "driver1@transport.app",
  ]);
  check(
    "auth_lookup returns exactly the requested user",
    lk.rows.length === 1 && lk.rows[0].role === "driver",
    JSON.stringify(lk.rows[0] ?? null)
  );

  // 7. auth_lookup does not leak on a miss
  const miss = await runtime.query(`select * from auth_lookup($1)`, ["nobody@example.com"]);
  check("auth_lookup returns nothing for unknown email", miss.rows.length === 0);

  // 8. runtime role still cannot bypass RLS by disabling it
  let cannotDisable = false;
  try {
    await runtime.query(`alter table vehicles disable row level security`);
  } catch {
    cannotDisable = true;
  }
  check("runtime role cannot alter RLS", cannotDisable);
} finally {
  await owner.query(`delete from operators where id = $1`, [bId]);
  await owner.end();
  await runtime.end();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} RLS checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
