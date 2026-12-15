import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
import { resolveSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const session = await resolveSession();
  if (!session || session.role !== "driver") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.mustChangePassword) {
    return NextResponse.json(
      { error: "password_change_required" },
      { status: 403 }
    );
  }
  if (!session.vehicleId) {
    return NextResponse.json(
      { error: "no_vehicle_assigned" },
      { status: 403 }
    );
  }

  let body: { action?: string; tripId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (body.action === "start") {
    const tripId = await withTenant(session.operatorId, async (q) => {
      await q(
        `update trips set status = 'ended', ended_at = now()
         where driver_id = $1 and status = 'running'`,
        [session.uid]
      );
      const rows = await q(
        `insert into trips (operator_id, vehicle_id, driver_id)
         values ($1,$2,$3) returning id`,
        [session.operatorId, session.vehicleId, session.uid]
      );
      return rows[0].id as string;
    });
    return NextResponse.json({ tripId });
  }

  if (body.action === "stop") {
    if (body.tripId) {
      await withTenant(session.operatorId, async (q) => {
        await q(
          `update trips set status = 'ended', ended_at = now()
           where id = $1 and driver_id = $2`,
          [body.tripId, session.uid]
        );
      });
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
