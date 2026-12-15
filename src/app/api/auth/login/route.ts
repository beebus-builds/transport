import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { setSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: { email?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const email = (body.email ?? "").trim();
  const password = body.password ?? "";
  if (!email || !password) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 }
    );
  }

  const sql = db();
  const rows = (await sql`
    select id, email, password_hash, full_name, role, operator_id, vehicle_id, active
    from users
    where lower(email) = lower(${email})
    limit 1
  `) as Array<{
    id: string;
    email: string;
    password_hash: string;
    full_name: string;
    role: "operator" | "driver";
    operator_id: string;
    vehicle_id: string | null;
    active: boolean;
  }>;

  const u = rows[0];
  if (!u || !u.active) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 }
    );
  }

  const { verifyPassword } = await import("@/lib/auth");
  if (!verifyPassword(password, u.password_hash)) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 }
    );
  }

  await setSession({
    uid: u.id,
    email: u.email,
    name: u.full_name,
    role: u.role,
    operatorId: u.operator_id,
    vehicleId: u.vehicle_id,
  });

  return NextResponse.json({ role: u.role });
}
