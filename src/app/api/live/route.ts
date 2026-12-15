import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public commuter feed: every active bus across every operator.
 * Reads the `public_live_buses` view — no fares, no driver identity.
 */
export async function GET() {
  const sql = db();
  const rows = (await sql`
    select vehicle_id, label, lat, lng, age_seconds
    from public_live_buses
    order by label
  `) as Array<{
    vehicle_id: string;
    label: string;
    lat: number;
    lng: number;
    age_seconds: number;
  }>;

  return NextResponse.json({
    now: Date.now(),
    buses: rows.map((r) => ({
      vehicleId: r.vehicle_id,
      label: r.label,
      lat: r.lat,
      lng: r.lng,
      ageSeconds: r.age_seconds,
    })),
  });
}
