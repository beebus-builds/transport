import { NextResponse } from "next/server";
import { withTenant, consumeToken } from "@/lib/db";
import { hashPassword, setSession, verifyPassword } from "@/lib/auth";
import { resolveSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Change the signed-in user's own password.
 *
 * This is the second half of the operator→driver handover: the operator
 * hands over a temporary password, the driver signs in with it, and this
 * endpoint replaces it. On success must_change_password is cleared and
 * session_version is bumped — every *other* cookie for this account (e.g.
 * anyone who saw the temporary password) stops working immediately, and
 * the caller gets a fresh cookie at the new version.
 */
export async function POST(req: Request) {
  const session = await resolveSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limit = await consumeToken(`pwchange:${session.uid}`, 5, 0.05);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Try again shortly." },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000) || 1),
        },
      }
    );
  }

  let body: { currentPassword?: string; newPassword?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const currentPassword = body.currentPassword ?? "";
  const newPassword = body.newPassword ?? "";
  if (!currentPassword || newPassword.length < 8) {
    return NextResponse.json(
      { error: "Current password and a new password of 8+ characters are required" },
      { status: 400 }
    );
  }
  if (newPassword === currentPassword) {
    return NextResponse.json(
      { error: "New password must differ from the current one" },
      { status: 400 }
    );
  }

  const newVersion = await withTenant(session.operatorId, async (q) => {
    const rows = await q(
      `select password_hash from users where id = $1 limit 1`,
      [session.uid]
    );
    if (!rows[0] || !verifyPassword(currentPassword, rows[0].password_hash)) {
      throw new Error("BAD_CURRENT_PASSWORD");
    }
    const updated = await q(
      `update users
          set password_hash = $2,
              must_change_password = false,
              session_version = session_version + 1,
              updated_at = now()
        where id = $1
        returning session_version`,
      [session.uid, hashPassword(newPassword)]
    );
    return Number(updated[0].session_version) as number;
  }).catch((err) => {
    if (err instanceof Error && err.message === "BAD_CURRENT_PASSWORD") {
      return null;
    }
    throw err;
  });

  if (newVersion === null) {
    return NextResponse.json(
      { error: "Current password is incorrect" },
      { status: 401 }
    );
  }

  await setSession({
    ...session,
    mustChangePassword: false,
    sessionVersion: newVersion,
  });

  return NextResponse.json({ ok: true });
}
