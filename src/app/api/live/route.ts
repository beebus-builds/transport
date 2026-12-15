import { NextResponse } from "next/server";
import { publicLiveBuses } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public commuter feed: every active bus across every operator.
 * Reads `public_live_buses`, a deliberately narrow view (no fares, no driver
 * identity) that runs with the view owner's rights.
 */
export async function GET() {
  const rows = await publicLiveBuses();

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
