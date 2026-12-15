import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const session = await getSession();
  if (!session || session.role !== "driver" || !session.vehicleId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { action?: string; tripId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const sql = db();

  if (body.action === "start") {
    // close any dangling shift for this driver
    await sql`
      update trips set status = 'ended', ended_at = now()
      where driver_id = ${session.uid} and status = 'running'
    `;
    const rows = (await sql`
      insert into trips (operator_id, vehicle_id, driver_id)
      values (${session.operatorId}, ${session.vehicleId}, ${session.uid})
      returning id
    `) as Array<{ id: string }>;
    return NextResponse.json({ tripId: rows[0].id });
  }

  if (body.action === "stop") {
    if (body.tripId) {
      await sql`
        update trips set status = 'ended', ended_at = now()
        where id = ${body.tripId} and driver_id = ${session.uid}
      `;
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
