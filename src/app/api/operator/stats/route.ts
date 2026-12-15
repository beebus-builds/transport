import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
import { requireOperatorSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rows = await withTenant(session.operatorId, (q) =>
    q(
      `select
         (select count(*)::int from vehicles
            where operator_id = $1 and active) as vehicles,
         (select count(distinct vehicle_id)::int from positions
            where operator_id = $1
              and received_ts > now() - interval '15 minutes') as live,
         (select count(*)::int from users
            where operator_id = $1 and role = 'driver' and active) as drivers,
         (select count(*)::int from positions
            where operator_id = $1
              and received_ts > now() - interval '24 hours') as pings_today`,
      [session.operatorId]
    )
  );

  const s = rows[0] ?? {
    vehicles: 0,
    live: 0,
    drivers: 0,
    pings_today: 0,
  };

  const bytesPerPing = 298; // payload + HTTP overhead
  const estimatedBytes = (s.pings_today ?? 0) * bytesPerPing;

  return NextResponse.json({
    vehicles: s.vehicles ?? 0,
    live: s.live ?? 0,
    drivers: s.drivers ?? 0,
    pingsToday: s.pings_today ?? 0,
    dataTodayKB: Math.round((estimatedBytes / 1024) * 10) / 10,
  });
}
