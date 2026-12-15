import { Pool } from "@neondatabase/serverless";

let pool: Pool | null = null;

/**
 * Runtime pool. Connects as the restricted `app_runtime` role, NOT the owner —
 * table owners bypass Row Level Security, so the owner connection would silently
 * disable every policy.
 */
function getPool(): Pool {
  if (pool) return pool;
  const url = process.env.APP_DATABASE_URL;
  if (!url) throw new Error("APP_DATABASE_URL is not set");
  pool = new Pool({ connectionString: url, max: 5 });
  return pool;
}

export type QueryFn = (text: string, params?: any[]) => Promise<any[]>;

/**
 * Run a unit of work as one tenant.
 *
 * Opens a transaction, stamps `app.operator_id` transaction-locally, then runs
 * the callback. Every RLS policy reads that setting, so even a query that
 * forgets a `where operator_id = …` cannot cross tenants.
 */
export async function withTenant<T>(
  operatorId: string,
  fn: (q: QueryFn) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.operator_id', $1, true)", [
      operatorId,
    ]);
    const q: QueryFn = async (text, params = []) => {
      const res = await client.query(text, params);
      return res.rows;
    };
    const out = await fn(q);
    await client.query("commit");
    return out;
  } catch (err) {
    try {
      await client.query("rollback");
    } catch {
      /* connection already broken */
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Login lookup. Controlled SECURITY DEFINER function — see db/schema.sql. */
export async function authLookup(email: string): Promise<any | null> {
  const res = await getPool().query("select * from auth_lookup($1)", [email]);
  return res.rows[0] ?? null;
}

/** Public commuter feed: every active bus, no tenant scope by design. */
export async function publicLiveBuses(): Promise<any[]> {
  const res = await getPool().query(
    `select vehicle_id, label, lat, lng, age_seconds
     from public_live_buses
     order by label`
  );
  return res.rows;
}
