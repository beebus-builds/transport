import { NextResponse } from "next/server";
import { authLookup } from "@/lib/db";
import { setSession, verifyPassword } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

  const u = await authLookup(email);
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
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
