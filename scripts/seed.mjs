import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scryptSync, randomBytes } from "node:crypto";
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

function hashPassword(pw) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${scryptSync(pw, salt, 64).toString("hex")}`;
}

const PASSWORD = "transport123";

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

await client.connect();

// operator
const op = await client.query(
  `insert into operators (name, slug, timezone)
   values ($1, $2, $3)
   on conflict (slug) do update set name = excluded.name
   returning id`,
  ["Nepal Yatayat", "nepal-yatayat", "Asia/Kathmandu"]
);
const operatorId = op.rows[0].id;

// vehicles
const vehicleSpecs = [
  ["BUS-01", "BA 1 PA 1234", 33],
  ["BUS-02", "BA 1 PA 5678", 33],
  ["BUS-03", "BA 1 PA 9012", 24],
];
const vehicleIds = {};
for (const [label, plate, capacity] of vehicleSpecs) {
  const v = await client.query(
    `insert into vehicles (operator_id, label, plate, capacity)
     values ($1, $2, $3, $4)
     on conflict (operator_id, label) do update set plate = excluded.plate
     returning id`,
    [operatorId, label, plate, capacity]
  );
  vehicleIds[label] = v.rows[0].id;
}

// users
const userSpecs = [
  ["operator@transport.app", "Operator Admin", "operator", null],
  ["driver1@transport.app", "Ram Bahadur", "driver", vehicleIds["BUS-01"]],
  ["driver2@transport.app", "Sita Gurung", "driver", vehicleIds["BUS-02"]],
];
for (const [email, name, role, vehicleId] of userSpecs) {
  await client.query(
    `insert into users (operator_id, email, password_hash, full_name, role, vehicle_id)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (email) do update
       set full_name = excluded.full_name,
           role = excluded.role,
           vehicle_id = excluded.vehicle_id,
           password_hash = excluded.password_hash`,
    [operatorId, email, hashPassword(PASSWORD), name, role, vehicleId]
  );
}

await client.end();

console.log("seeded");
console.log("  operator  operator@transport.app / " + PASSWORD);
console.log("  driver    driver1@transport.app / " + PASSWORD + "  (BUS-01)");
console.log("  driver    driver2@transport.app / " + PASSWORD + "  (BUS-02)");
