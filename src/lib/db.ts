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

/**
 * Cross-tenant infrastructure query (push subscriptions/alerts, like
 * rate_limits). Those tables carry no operator_id by design and their RLS
 * policies are permissive; only app_runtime holds grants, so the pool being
 * the restricted role is still the enforcement. Single statements only —
 * callers needing a transaction use withTenant.
 */
export async function publicQuery(text: string, params: any[] = []): Promise<any[]> {
  const res = await getPool().query(text, params);
  return res.rows;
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

export type LimitResult = { ok: boolean; retryAfterMs: number };

/**
 * Token-bucket rate limit, atomic in a single upsert.
 *
 * `capacity` is the burst size; `refillPerSec` is the sustained rate. Tokens
 * are topped up by elapsed wall-clock time, so a burst drains the bucket and
 * then requests are paced at the refill rate.
 *
 * Shared across instances because the counter lives in Postgres.
 */
export async function consumeToken(
  key: string,
  capacity: number,
  refillPerSec: number
): Promise<LimitResult> {
  const pool = getPool();
  const { rows } = await pool.query(
    `insert into rate_limits (key, tokens, updated_at)
     values ($1, $2::float8 - 1, now())
     on conflict (key) do update
       set tokens = least(
             $2::float8,
             rate_limits.tokens
               + extract(epoch from (now() - rate_limits.updated_at)) * $3::float8
           ) - 1,
           updated_at = now()
     returning tokens`,
    [key, capacity, refillPerSec]
  );

  const tokens = Number(rows[0].tokens);

  // Opportunistic garbage collection so the table stays bounded. Cheap and
  // fire-and-forget; a stale key is at worst one extra row.
  if (Math.random() < 0.01) {
    pool
      .query(`delete from rate_limits where updated_at < now() - interval '1 hour'`)
      .catch(() => {});
  }

  if (tokens > 0) return { ok: true, retryAfterMs: 0 };
  const waitSec = (1 - tokens) / refillPerSec;
  return { ok: false, retryAfterMs: Math.ceil(waitSec * 1000) };
}

/** Best-effort client IP behind Vercel's proxy. */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}
