import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import OperatorDashboard from "./OperatorDashboard";

export const dynamic = "force-dynamic";

export default async function OperatorPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (session.role !== "operator") redirect("/driver");

  const sql = db();
  const [opRows, vehicleRows, driverRows, statRows] = await Promise.all([
    sql`select name from operators where id = ${session.operatorId} limit 1`,
    sql`
      select
        v.id, v.label, v.plate, v.capacity, v.active,
        lp.lat, lp.lng, lp.received_ts,
        u.full_name as driver_name
      from vehicles v
      left join lateral (
        select lat, lng, received_ts from positions p
        where p.vehicle_id = v.id order by p.device_ts desc limit 1
      ) lp on true
      left join users u on u.vehicle_id = v.id and u.role = 'driver'
      where v.operator_id = ${session.operatorId}
      order by v.label
    `,
    sql`
      select u.id, u.full_name, u.email, v.label as vehicle_label
      from users u
      left join vehicles v on v.id = u.vehicle_id
      where u.operator_id = ${session.operatorId} and u.role = 'driver'
      order by u.full_name
    `,
    sql`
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
    `,
  ]);

  const operatorName =
    (opRows as Array<{ name: string }>)[0]?.name ?? "Operator";
  const s = (statRows as Array<{ vehicles: number; live: number; drivers: number; pings_today: number }>)[0];

  return (
    <>
      <TopBar session={session} />
      <OperatorDashboard
        operatorName={operatorName}
        initialVehicles={vehicleRows as never[]}
        initialDrivers={driverRows as never[]}
        initialStats={{
          vehicles: s?.vehicles ?? 0,
          live: s?.live ?? 0,
          drivers: s?.drivers ?? 0,
          pingsToday: s?.pings_today ?? 0,
          dataTodayKB: Math.round(((s?.pings_today ?? 0) * 298) / 1024 * 10) / 10,
        }}
      />
    </>
  );
}
