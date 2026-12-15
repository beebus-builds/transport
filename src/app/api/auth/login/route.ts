import { NextResponse } from "next/server";
import { authLookup, consumeToken, clientIp, withTenant } from "@/lib/db";
import { setSession, verifyPassword } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function tooMany(retryAfterMs: number) {
  return NextResponse.json(
    { error: "Too many attempts. Try again shortly." },
    {
      status: 429,
      headers: { "Retry-After": String(Math.ceil(retryAfterMs / 1000) || 1) },
    }
  );
}

export async function POST(req: Request) {
  let body: { email?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";
  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 }
    );
  }

  // Two independent buckets, because one is not enough on its own:
  //
  //   • per account — tight (burst 10, 6/min). Stops brute force against one
  //     account even if the attacker rotates IPs.
  //   • per IP      — loose (burst 100, 60/min). Stops one host spraying many
  //     accounts, while still letting a depot, a school or a carrier-NAT block
  //     sign in dozens of drivers at shift start without tripping it.
  //
  // Keying on IP alone would be a self-inflicted outage in exactly the places
  // this product runs.
  const ip = clientIp(req);
  const [accountLimit, ipLimit] = await Promise.all([
    consumeToken(`login:acct:${email}`, 10, 0.1),
    consumeToken(`login:ip:${ip}`, 100, 1),
  ]);
  if (!accountLimit.ok) return tooMany(accountLimit.retryAfterMs);
  if (!ipLimit.ok) return tooMany(ipLimit.retryAfterMs);

  const u = await authLookup(email);
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 }
    );
  }

  // Best-effort audit stamp; a failed update must never block sign-in.
  try {
    await withTenant(u.operator_id, (q) =>
      q(
        `update users set last_login_at = now(), updated_at = now()
          where id = $1`,
        [u.id]
      )
    );
  } catch {
    /* ignore */
  }

  const mustChangePassword = Boolean(u.must_change_password);
  await setSession({
    uid: u.id,
    email: u.email,
    name: u.full_name,
    role: u.role,
    operatorId: u.operator_id,
    vehicleId: u.vehicle_id,
    sessionVersion: Number(u.session_version ?? 0),
    mustChangePassword,
  });

  return NextResponse.json({ role: u.role, mustChangePassword });
}
