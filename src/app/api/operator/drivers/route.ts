import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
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

  const drivers = await withTenant(session.operatorId, (q) =>
    q(
      `select u.id, u.full_name, u.email, v.label as vehicle_label
       from users u
       left join vehicles v on v.id = u.vehicle_id
       where u.operator_id = $1 and u.role = 'driver'
       order by u.full_name`,
      [session.operatorId]
    )
  );

  return NextResponse.json({ drivers });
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

  try {
    const rows = await withTenant(session.operatorId, async (q) => {
      // RLS already scopes this to the caller's tenant, so a vehicle ID from
      // another operator simply returns nothing.
      if (vehicleId) {
        const owned = await q(`select 1 from vehicles where id = $1`, [vehicleId]);
        if (owned.length === 0) throw new Error("UNKNOWN_VEHICLE");
      }
      return q(
        `insert into users (operator_id, email, password_hash, full_name, role, vehicle_id)
         values ($1,$2,$3,$4,'driver',$5)
         returning id, full_name, email`,
        [session.operatorId, email, hashPassword(password), fullName, vehicleId]
      );
    });
    return NextResponse.json({ driver: rows[0] }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === "UNKNOWN_VEHICLE") {
      return NextResponse.json({ error: "Unknown vehicle" }, { status: 400 });
    }
    const message =
      err instanceof Error && /unique/i.test(err.message)
        ? "That email is already registered"
        : "Could not create driver";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
