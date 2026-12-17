import { NextResponse } from "next/server";
import { withTenant, consumeToken } from "@/lib/db";
import { resolveSession } from "@/lib/session";
import { dispatchBusPush } from "@/lib/push";
import { distanceMeters } from "@/lib/geo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Payload = {
  lat?: number;
  lng?: number;
  accuracy?: number;
  speed?: number;
  seq?: number;
  tripId?: string | null;
  ts?: number;
};

export async function POST(req: Request) {
  // Live session: a deactivated/reassigned driver (session_version bump)
  // or an operator drops out here on the very next ping.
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

  // Per-vehicle token bucket: burst 20, sustained 0.2/s (12 per minute).
  // Expected load is 6/min, so this only trips on a runaway loop or abuse,
  // while still absorbing a replayed offline queue.
  const limit = await consumeToken(`pos:${session.vehicleId}`, 20, 0.2);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "rate_limited", retryAfterMs: limit.retryAfterMs },
      {
        status: 429,
        headers: {
          "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000) || 1),
        },
      }
    );
  }

  let body: Payload;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return NextResponse.json({ error: "Invalid latitude" }, { status: 400 });
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    return NextResponse.json({ error: "Invalid longitude" }, { status: 400 });
  }

  const accuracy = Number.isFinite(body.accuracy) ? Number(body.accuracy) : null;
  const speed = Number.isFinite(body.speed) ? Number(body.speed) : null;
  const seq = Number.isInteger(body.seq) ? Number(body.seq) : 0;
  const tripId =
    typeof body.tripId === "string" && body.tripId.length > 0
      ? body.tripId
      : null;
  const deviceTs = Number.isFinite(body.ts)
    ? new Date(Number(body.ts)).toISOString()
    : new Date().toISOString();

  let vehicleLabel = "Your bus";
  await withTenant(session.operatorId, async (q) => {
    const vehicleRows = await q(
      `select label, route_id from vehicles where id = $1 limit 1`,
      [session.vehicleId]
    );
    if (vehicleRows[0]?.label) vehicleLabel = vehicleRows[0].label;
    const routeId = (vehicleRows[0]?.route_id as string | null) ?? null;

    // Historical travel-time sample from the previous ping for this bus.
    // Only consecutive movement (2–120s, 15m–3km, plausible city speed) is
    // useful; gaps from tunnels/offline shifts are ignored. The weekday/hour
    // are Kathmandu local time, matching the ETA engine's clock.
    const prevRows = await q(
      `select lat, lng,
              extract(epoch from ($2::timestamptz - device_ts))::float8 as dt_s
         from positions
        where vehicle_id = $1 and device_ts < $2::timestamptz
        order by device_ts desc
        limit 1`,
      [session.vehicleId, deviceTs]
    );
    const prev = prevRows[0];
    if (prev) {
      const dt = Number(prev.dt_s);
      const meters = distanceMeters(
        { lat: Number(prev.lat), lng: Number(prev.lng) },
        { lat, lng }
      );
      if (dt >= 2 && dt <= 120 && meters >= 15 && meters <= 3000) {
        const speedKmh = meters / 1000 / (dt / 3600);
        if (speedKmh >= 2 && speedKmh <= 90) {
          await q(
            `insert into travel_time_samples
               (operator_id, vehicle_id, route_id, day_of_week, hour_of_day,
                distance_m, duration_s, speed_kmh)
             values ($1, $2, $3,
                     extract(dow from $4::timestamptz at time zone 'Asia/Kathmandu')::smallint,
                     extract(hour from $4::timestamptz at time zone 'Asia/Kathmandu')::smallint,
                     $5, $6, $7)`,
            [
              session.operatorId,
              session.vehicleId,
              routeId,
              deviceTs,
              meters,
              dt,
              speedKmh,
            ]
          );
        }
      }
    }

    await q(
      `insert into positions
         (operator_id, vehicle_id, driver_id, trip_id, lat, lng, accuracy, speed, seq, device_ts)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        session.operatorId,
        session.vehicleId,
        session.uid,
        tripId,
        lat,
        lng,
        accuracy,
        speed,
        seq,
        deviceTs,
      ]
    );
  });

  // Commuter push alerts ride this ping: no cron worker to babysit, and
  // alerts fire exactly when a bus actually moves. Best-effort only —
  // dispatchBusPush never throws, so ingest latency/outcome is unaffected
  // in substance (a handful of nearby subscribers, throttled per bus).
  await dispatchBusPush({
    vehicleId: session.vehicleId,
    label: vehicleLabel,
    lat,
    lng,
  });

  return NextResponse.json({ ok: true });
}
