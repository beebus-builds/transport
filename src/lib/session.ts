import { getSession, type Session } from "@/lib/auth";
import { withTenant } from "@/lib/db";

/**
 * Live session resolution.
 *
 * The JWT cookie alone is *not* trusted for authorisation decisions:
 * role, vehicle assignment, active flag and must_change_password are
 * re-read from the database on every call, and the cookie's
 * sessionVersion must still match users.session_version.
 *
 * That is what makes the operator's rights over a driver account real:
 * deactivating the account, reassigning the bus, or resetting the password
 * takes effect on the very next request — the driver's 30-day cookie
 * cannot outlive the operator's decision.
 *
 * Server-only (imports the DB pool). Pages/API routes use this; the
 * cosmetic TopBar on public pages keeps using the plain JWT.
 *
 * Returns null when there is no cookie, the user is gone/inactive, or the
 * session was revoked. Database errors propagate (routes already need the
 * DB immediately afterwards).
 */
export async function resolveSession(): Promise<Session | null> {
  const jwt = await getSession();
  if (!jwt) return null;

  const rows = await withTenant(jwt.operatorId, (q) =>
    q(
      `select id, email, full_name, role, operator_id, vehicle_id,
              active, session_version, must_change_password
         from users
        where id = $1
        limit 1`,
      [jwt.uid]
    )
  );
  const u = rows[0];
  if (!u || !u.active) return null;
  if (Number(u.session_version) !== (jwt.sessionVersion ?? 0)) return null;

  return {
    uid: u.id,
    email: u.email,
    name: u.full_name,
    role: u.role,
    operatorId: u.operator_id,
    vehicleId: u.vehicle_id ?? null,
    sessionVersion: Number(u.session_version),
    mustChangePassword: Boolean(u.must_change_password),
  };
}

/** Operator-only guard built on the live session. */
export async function requireOperatorSession(): Promise<Session | null> {
  const session = await resolveSession();
  if (!session || session.role !== "operator") return null;
  return session;
}
