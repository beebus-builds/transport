import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";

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
    select
      v.id, v.label, v.plate, v.capacity, v.active,
      lp.lat, lp.lng, lp.received_ts,
      u.full_name as driver_name
    from vehicles v
    left join lateral (
      select lat, lng, received_ts
      from positions p
      where p.vehicle_id = v.id
      order by p.device_ts desc
      limit 1
    ) lp on true
    left join users u on u.vehicle_id = v.id and u.role = 'driver'
    where v.operator_id = ${session.operatorId}
    order by v.label
  `) as Array<{
    id: string;
    label: string;
    plate: string | null;
    capacity: number;
    active: boolean;
    lat: number | null;
    lng: number | null;
    received_ts: string | null;
    driver_name: string | null;
  }>;

  return NextResponse.json({ vehicles: rows });
}

export async function POST(req: Request) {
  const session = await requireOperator();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { label?: string; plate?: string; capacity?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const label = (body.label ?? "").trim();
  if (!label) {
    return NextResponse.json({ error: "Label is required" }, { status: 400 });
  }
  const plate = (body.plate ?? "").trim() || null;
  const capacity =
    Number.isInteger(body.capacity) && Number(body.capacity) > 0
      ? Number(body.capacity)
      : 33;

  const sql = db();
  try {
    const rows = (await sql`
      insert into vehicles (operator_id, label, plate, capacity)
      values (${session.operatorId}, ${label}, ${plate}, ${capacity})
      returning id, label, plate, capacity, active
    `) as Array<unknown>;
    return NextResponse.json({ vehicle: rows[0] }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error && /unique/i.test(err.message)
        ? "A bus with that label already exists"
        : "Could not create bus";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
