import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSession, hashPassword } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireOperator() {
  const session = await getSession();
  if (!session || session.role !== "operator") return null;
  return session;
}

export async function GET() {
  const session = await requireOperator();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = db();
  const rows = (await sql`
    select u.id, u.full_name, u.email, u.created_at, v.label as vehicle_label
    from users u
    left join vehicles v on v.id = u.vehicle_id
    where u.operator_id = ${session.operatorId} and u.role = 'driver'
    order by u.full_name
  `) as Array<{
    id: string;
    full_name: string;
    email: string;
    created_at: string;
    vehicle_label: string | null;
  }>;

  return NextResponse.json({ drivers: rows });
}

export async function POST(req: Request) {
  const session = await requireOperator();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: {
    fullName?: string;
    email?: string;
    password?: string;
    vehicleId?: string | null;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const fullName = (body.fullName ?? "").trim();
  const email = (body.email ?? "").trim().toLowerCase();
  const password = body.password ?? "";

  if (!fullName || !email || password.length < 8) {
    return NextResponse.json(
      { error: "Name, email and a password of 8+ characters are required" },
      { status: 400 }
    );
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Invalid email" }, { status: 400 });
  }

  const vehicleId =
    typeof body.vehicleId === "string" && body.vehicleId.length > 0
      ? body.vehicleId
      : null;

  const sql = db();

  // a driver may only be assigned a vehicle in the caller's own tenant
  if (vehicleId) {
    const owned = (await sql`
      select 1 from vehicles
      where id = ${vehicleId} and operator_id = ${session.operatorId}
      limit 1
    `) as Array<unknown>;
    if (owned.length === 0) {
      return NextResponse.json({ error: "Unknown vehicle" }, { status: 400 });
    }
  }

  try {
    const rows = (await sql`
      insert into users (operator_id, email, password_hash, full_name, role, vehicle_id)
      values (${session.operatorId}, ${email}, ${hashPassword(password)}, ${fullName},
              'driver', ${vehicleId})
      returning id, full_name, email
    `) as Array<unknown>;
    return NextResponse.json({ driver: rows[0] }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error && /unique/i.test(err.message)
        ? "That email is already registered"
        : "Could not create driver";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
