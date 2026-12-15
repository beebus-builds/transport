import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import { resolveSession } from "@/lib/session";
import { withTenant } from "@/lib/db";
import OperatorDashboard from "./OperatorDashboard";

export const dynamic = "force-dynamic";

export default async function OperatorPage() {
  const session = await resolveSession();
  if (!session) redirect("/login");
  if (session.role !== "operator") redirect("/driver");

  const data = await withTenant(session.operatorId, async (q) => {
    const opRows = await q(
      `select name from operators where id = $1 limit 1`,
      [session.operatorId]
    );

    const vehicleRows = await q(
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
    );

    const driverRows = await q(
      `select u.id, u.full_name, u.email, u.phone, u.vehicle_id,
              v.label as vehicle_label, u.active,
              u.must_change_password, u.created_at, u.last_login_at,
              c.full_name as created_by_name
       from users u
       left join vehicles v on v.id = u.vehicle_id
       left join users c on c.id = u.created_by
       where u.operator_id = $1 and u.role = 'driver'
       order by u.active desc, u.full_name`,
      [session.operatorId]
    );

    const statRows = await q(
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
    );

    return {
      operatorName: opRows[0]?.name ?? "Operator",
      vehicles: vehicleRows,
      drivers: driverRows,
      stats: statRows[0] ?? {},
    };
  });

  const s = data.stats;

  return (
    <>
      <TopBar session={session} />
      <OperatorDashboard
        operatorName={data.operatorName}
        initialVehicles={data.vehicles as never[]}
        initialDrivers={data.drivers as never[]}
        initialStats={{
          vehicles: s.vehicles ?? 0,
          live: s.live ?? 0,
          drivers: s.drivers ?? 0,
          pingsToday: s.pings_today ?? 0,
          dataTodayKB:
            Math.round((((s.pings_today ?? 0) * 298) / 1024) * 10) / 10,
        }}
      />
    </>
  );
}
