import { NextResponse } from "next/server";
import { publicEtaInputs, publicLiveBuses } from "@/lib/db";
import { estimateFleetEta } from "@/lib/eta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public commuter feed: every active bus across every operator.
 * Reads `public_live_buses`, a deliberately narrow view (no driver identity,
 * no revenue) that runs with the view owner's rights.
 *
 * When `lat` & `lng` are supplied, each bus also carries an ETA computed from
 * its route geometry, the operator's historical travel times and the timetable
 * (see src/lib/eta.ts).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const latRaw = Number(url.searchParams.get("lat"));
  const lngRaw = Number(url.searchParams.get("lng"));
  const rider =
    url.searchParams.has("lat") &&
    url.searchParams.has("lng") &&
    Number.isFinite(latRaw) &&
    latRaw >= -90 &&
    latRaw <= 90 &&
    Number.isFinite(lngRaw) &&
    lngRaw >= -180 &&
    lngRaw <= 180
      ? { lat: latRaw, lng: lngRaw }
      : null;

  const rows = await publicLiveBuses();
  const buses = rows.map((r) => ({
    vehicleId: r.vehicle_id as string,
    label: r.label as string,
    lat: r.lat as number,
    lng: r.lng as number,
    ageSeconds: r.age_seconds as number,
    routeId: (r.route_id as string | null) ?? null,
    routeName: (r.route_short_name as string | null) ?? null,
    routeLongName: (r.route_long_name as string | null) ?? null,
  }));

  if (!rider) {
    return NextResponse.json({ now: Date.now(), buses });
  }

  const inputs = await publicEtaInputs();
  const etaByBus = estimateFleetEta(
    rows.map((r) => ({
      vehicleId: r.vehicle_id,
      lat: r.lat,
      lng: r.lng,
      ageSeconds: r.age_seconds,
      operatorId: r.operator_id,
      routeId: r.route_id,
      routeName: r.route_short_name,
    })),
    rider,
    inputs
  );
  const now = Date.now();

  return NextResponse.json({
    now,
    buses: buses.map((b) => {
      const eta = etaByBus.get(b.vehicleId);
      return eta
        ? {
            ...b,
            etaMinutes: eta.etaMinutes,
            etaSource: eta.source,
            distanceMeters: eta.distanceMeters,
            ...(eta.routeStop ? { nearestStop: eta.routeStop } : {}),
          }
        : b;
    }),
  });
}
