import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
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

  const vehicles = await withTenant(session.operatorId, (q) =>
    q(
      `select
         v.id, v.label, v.plate, v.capacity, v.active,
         lp.lat, lp.lng, lp.received_ts,
         d.full_name as driver_name
       from vehicles v
       left join lateral (
         select lat, lng, received_ts
         from positions p
         where p.vehicle_id = v.id
         order by p.device_ts desc
         limit 1
       ) lp on true
       left join lateral (
         select full_name
         from users u
         where u.vehicle_id = v.id and u.role = 'driver'
         order by u.full_name
         limit 1
       ) d on true
       where v.operator_id = $1
       order by v.label`,
      [session.operatorId]
    )
  );

  return NextResponse.json({ vehicles });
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

  try {
    const rows = await withTenant(session.operatorId, (q) =>
      q(
        `insert into vehicles (operator_id, label, plate, capacity)
         values ($1,$2,$3,$4)
         returning id, label, plate, capacity, active`,
        [session.operatorId, label, plate, capacity]
      )
    );
    return NextResponse.json({ vehicle: rows[0] }, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error && /unique/i.test(err.message)
        ? "A bus with that label already exists"
        : "Could not create bus";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}
