import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session || session.role !== "operator") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = db();
  const rows = (await sql`
    select
      (select count(*)::int from vehicles
        where operator_id = ${session.operatorId} and active) as vehicles,
      (select count(distinct vehicle_id)::int from positions
        where operator_id = ${session.operatorId}
          and received_ts > now() - interval '15 minutes') as live,
      (select count(*)::int from users
        where operator_id = ${session.operatorId} and role = 'driver') as drivers,
      (select count(*)::int from positions
        where operator_id = ${session.operatorId}
          and received_ts > now() - interval '24 hours') as pings_today
  `) as Array<{
    vehicles: number;
    live: number;
    drivers: number;
    pings_today: number;
  }>;

  const s = rows[0] ?? {
    vehicles: 0,
    live: 0,
    drivers: 0,
    pings_today: 0,
  };

  // ~298 bytes on the wire per ping (payload + HTTP overhead)
  const bytesPerPing = 298;
  const estimatedBytes = s.pings_today * bytesPerPing;

  return NextResponse.json({
    vehicles: s.vehicles,
    live: s.live,
    drivers: s.drivers,
    pingsToday: s.pings_today,
    dataTodayKB: Math.round((estimatedBytes / 1024) * 10) / 10,
  });
}
