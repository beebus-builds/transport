import { NextResponse } from "next/server";
import { publicEtaInputs, publicLiveBuses } from "@/lib/db";
import { estimateFleetEta } from "@/lib/eta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Schedule + historical travel-time ETA for one bus (or the whole live fleet)
 * from a rider's coordinates:
 *   GET /api/eta?lat=27.7172&lng=85.3240[&vehicleId=<uuid>]
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const lat = Number(url.searchParams.get("lat"));
  const lng = Number(url.searchParams.get("lng"));
  if (
    !url.searchParams.has("lat") ||
    !url.searchParams.has("lng") ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    !Number.isFinite(lng) ||
    lng < -180 ||
    lng > 180
  ) {
    return NextResponse.json(
      { error: "Valid lat and lng query parameters are required" },
      { status: 400 }
    );
  }

  const vehicleId = url.searchParams.get("vehicleId");
  const rows = await publicLiveBuses();
  const selected = vehicleId
    ? rows.filter((r) => r.vehicle_id === vehicleId)
    : rows;
  if (vehicleId && selected.length === 0) {
    return NextResponse.json({ error: "Bus not found" }, { status: 404 });
  }

  const inputs = await publicEtaInputs();
  const etas = estimateFleetEta(
    selected.map((r) => ({
      vehicleId: r.vehicle_id,
      lat: r.lat,
      lng: r.lng,
      ageSeconds: r.age_seconds,
      operatorId: r.operator_id,
      routeId: r.route_id,
      routeName: r.route_short_name,
    })),
    { lat, lng },
    inputs
  );

  const buses = selected.map((r) => {
    const eta = etas.get(r.vehicle_id);
    return {
      vehicleId: r.vehicle_id,
      label: r.label,
      lat: r.lat,
      lng: r.lng,
      ageSeconds: r.age_seconds,
      routeId: r.route_id ?? null,
      routeName: r.route_short_name ?? null,
      etaMinutes: eta?.etaMinutes ?? null,
      etaSource: eta?.source ?? null,
      distanceMeters: eta?.distanceMeters ?? null,
      nearestStop: eta?.routeStop ?? null,
    };
  });

  return NextResponse.json({
    now: Date.now(),
    buses,
    ...(vehicleId ? { bus: buses[0] } : {}),
  });
}
