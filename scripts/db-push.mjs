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
if (!process.env.APP_DB_PASSWORD) {
  console.error("APP_DB_PASSWORD is not set (.env.local)");
  process.exit(1);
}
const pw = process.env.APP_DB_PASSWORD;
if (!/^[A-Za-z0-9_-]+$/.test(pw)) {
  console.error("APP_DB_PASSWORD must be alphanumeric (it is interpolated into DDL)");
  process.exit(1);
}

const schema = fs.readFileSync(path.join(root, "db", "schema.sql"), "utf8");

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

await client.connect();
console.log("connected");

await client.query(schema);
console.log("schema applied");

// ---------- runtime role ----------------------------------------------------
// A non-owner role is the whole point: PostgreSQL bypasses RLS for table
// owners, so the app must NOT connect as the owner.
await client.query(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'app_runtime') then
      create role app_runtime login nosuperuser nocreatedb nocreaterole nobypassrls;
    end if;
  end $$;
`);
await client.query(`alter role app_runtime with login password '${pw}'`);
console.log("role app_runtime ready");

await client.query(`
  grant usage on schema public to app_runtime;
  grant select, insert, update, delete on all tables in schema public to app_runtime;
  grant usage, select on all sequences in schema public to app_runtime;
  grant execute on function auth_lookup(text) to app_runtime;
  grant execute on function public_issue_ticket(uuid, text, text, text) to app_runtime;
  grant execute on function public_ticket_lookup(text) to app_runtime;
  alter default privileges in schema public
    grant select, insert, update, delete on tables to app_runtime;
  alter default privileges in schema public
    grant usage, select on sequences to app_runtime;
`);
console.log("grants applied");

const check = await client.query(`
  select
    (select count(*)::int from pg_policies
       where schemaname = 'public' and tablename in
         ('operators','vehicles','users','trips','positions')) as policies,
    (select rowsecurity from pg_tables
       where schemaname = 'public' and tablename = 'vehicles') as vehicles_rls,
    (select rolbypassrls from pg_roles where rolname = 'app_runtime') as runtime_bypasses_rls
`);
console.log("rls check:", JSON.stringify(check.rows[0]));

await client.end();
