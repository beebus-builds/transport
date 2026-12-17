import { NextResponse } from "next/server";
import { withTenant } from "@/lib/db";
import { requireOperatorSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Operator tenant's recent tickets + 24h fare stats. */
export async function GET() {
  const session = await requireOperatorSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await withTenant(session.operatorId, async (q) => {
    const tickets = await q(
      `select t.id, t.code, t.status, t.holder_name, t.holder_phone,
              t.price::float8 as price, t.currency, t.valid_from,
              t.valid_until, t.used_at, t.created_at,
              fp.name as product_name, v.label as vehicle_label
         from fare_tickets t
         join fare_products fp on fp.id = t.product_id
         left join vehicles v on v.id = t.vehicle_id
        where t.operator_id = $1
        order by t.created_at desc
        limit 100`,
      [session.operatorId]
    );
    const statsRows = await q(
      `select
         count(*) filter (where created_at > now() - interval '24 hours')::int as issued_24h,
         count(*) filter (where status = 'used' and used_at > now() - interval '24 hours')::int as used_24h,
         coalesce(sum(price) filter (where status = 'used' and used_at > now() - interval '24 hours'), 0)::float8 as revenue_24h,
         count(*) filter (where status = 'active' and valid_until > now())::int as active_now
       from fare_tickets
       where operator_id = $1`,
      [session.operatorId]
    );
    return { tickets, stats: statsRows[0] ?? {} };
  });

  return NextResponse.json({
    tickets: result.tickets.map((t: any) => ({
      id: t.id,
      code: t.code,
      status: t.status,
      holderName: t.holder_name,
      holderPhone: t.holder_phone,
      price: Number(t.price),
      currency: t.currency,
      productName: t.product_name,
      vehicleLabel: t.vehicle_label,
      validFrom: t.valid_from,
      validUntil: t.valid_until,
      usedAt: t.used_at,
      createdAt: t.created_at,
    })),
    stats: {
      issued24h: Number(result.stats.issued_24h ?? 0),
      used24h: Number(result.stats.used_24h ?? 0),
      revenue24h: Number(result.stats.revenue_24h ?? 0),
      activeNow: Number(result.stats.active_now ?? 0),
    },
  });
}
