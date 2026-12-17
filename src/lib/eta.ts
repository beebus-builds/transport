import { distanceMeters, type LatLng } from "@/lib/geo";

/**
 * Schedule + historical-travel-time ETA engine.
 *
 * Inputs come from the public views (routes/stops, timetables, speed profile
 * learned from consecutive driver pings) plus the live bus position and the
 * rider's location. When a route is assigned we walk the route polyline from
 * the bus's projection to the stop nearest the rider; otherwise we fall back
 * to the direct distance. Travel speed is the operator's observed speed for
 * this weekday/hour (last 28 days), with a time-of-day city fallback.
 *
 * A stale bus (no ping for > 60s) cannot be trusted for a live projection, so
 * its ETA switches to the next scheduled departure at the rider's nearest stop.
 */

export type EtaSource = "schedule" | "history" | "schedule+history" | "estimate";

export type EtaResult = {
  etaMinutes: number;
  source: EtaSource;
  distanceMeters: number;
  routeStop?: string;
};

export type EtaBus = {
  vehicleId: string;
  lat: number;
  lng: number;
  ageSeconds: number;
  operatorId?: string | null;
  routeId?: string | null;
  routeName?: string | null;
};

export type RouteStopRow = {
  route_id: string;
  direction: number;
  sequence: number;
  offset_min: number;
  stop_id: string;
  stop_name: string;
  lat: number;
  lng: number;
};

export type TransitTripRow = {
  route_id: string;
  direction: number;
  day_mask: number;
  start_min: number;
};

export type SpeedProfileRow = {
  operator_id: string;
  day_of_week: number;
  hour_of_day: number;
  avg_speed_kmh: number;
  samples: number;
};

export type EtaInputs = {
  stops: RouteStopRow[];
  trips: TransitTripRow[];
  speeds: SpeedProfileRow[];
};

type Clock = { day: number; hour: number; minuteOfDay: number };

const NEPAL_TZ = "Asia/Kathmandu";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function localClock(nowMs: number): Clock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NEPAL_TZ,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const day = Math.max(0, DAYS.indexOf(get("weekday")));
  const hour = Number(get("hour")) || 0;
  const minute = Number(get("minute")) || 0;
  return { day, hour, minuteOfDay: hour * 60 + minute };
}

/** Time-of-day fallback speed (km/h) when no history exists yet. */
export function defaultSpeedKmh(hour: number): number {
  if (hour >= 8 && hour < 11) return 14; // morning peak
  if (hour >= 17 && hour < 20) return 13; // evening peak
  if (hour >= 21 || hour < 6) return 24; // quiet night roads
  return 19;
}

function weightedSpeed(rows: SpeedProfileRow[]): number | null {
  let total = 0;
  let weight = 0;
  for (const r of rows) {
    const s = Number(r.samples) || 0;
    const v = Number(r.avg_speed_kmh);
    if (s <= 0 || !Number.isFinite(v) || v <= 0) continue;
    total += v * s;
    weight += s;
  }
  if (weight < 3) return null;
  return Math.min(55, Math.max(5, total / weight));
}

function historicalSpeed(
  operatorId: string | null | undefined,
  clock: Clock,
  speeds: SpeedProfileRow[]
): { speedKmh: number; fromHistory: boolean; samples: number } {
  const usable = speeds.filter((s) => Number.isFinite(Number(s.avg_speed_kmh)));
  const exact = operatorId
    ? usable.filter(
        (s) =>
          s.operator_id === operatorId &&
          Number(s.day_of_week) === clock.day &&
          Number(s.hour_of_day) === clock.hour
      )
    : [];
  const exactSpeed = weightedSpeed(exact);
  if (exactSpeed != null) {
    return {
      speedKmh: exactSpeed,
      fromHistory: true,
      samples: exact.reduce((n, s) => n + Number(s.samples || 0), 0),
    };
  }

  const sameOperatorNear = operatorId
    ? usable.filter(
        (s) =>
          s.operator_id === operatorId &&
          Number(s.day_of_week) === clock.day &&
          Math.abs(Number(s.hour_of_day) - clock.hour) <= 1
      )
    : [];
  const nearSpeed = weightedSpeed(sameOperatorNear);
  if (nearSpeed != null) {
    return {
      speedKmh: nearSpeed,
      fromHistory: true,
      samples: sameOperatorNear.reduce((n, s) => n + Number(s.samples || 0), 0),
    };
  }

  const operatorAny = operatorId
    ? usable.filter((s) => s.operator_id === operatorId)
    : [];
  const opSpeed = weightedSpeed(operatorAny);
  if (opSpeed != null) {
    return {
      speedKmh: opSpeed,
      fromHistory: true,
      samples: operatorAny.reduce((n, s) => n + Number(s.samples || 0), 0),
    };
  }

  return {
    speedKmh: defaultSpeedKmh(clock.hour),
    fromHistory: false,
    samples: 0,
  };
}

function stopRowsByDirection(
  routeId: string,
  stops: RouteStopRow[]
): Map<number, RouteStopRow[]> {
  const byDir = new Map<number, RouteStopRow[]>();
  for (const s of stops) {
    if (s.route_id !== routeId) continue;
    const dir = Number(s.direction) || 0;
    const arr = byDir.get(dir) ?? [];
    arr.push(s);
    byDir.set(dir, arr);
  }
  for (const arr of byDir.values()) {
    arr.sort((a, b) => Number(a.sequence) - Number(b.sequence));
  }
  return byDir;
}

type Projection = {
  progressM: number;
  routeLengthM: number;
  progressAtStops: number[];
};

function projectOnRoute(routeStops: RouteStopRow[], bus: LatLng): Projection {
  const n = routeStops.length;
  const progressAtStops: number[] = new Array(n).fill(0);
  if (n === 0) return { progressM: 0, routeLengthM: 0, progressAtStops };
  if (n === 1) {
    return {
      progressM: 0,
      routeLengthM: 0,
      progressAtStops,
    };
  }

  let cum = 0;
  let bestDist = Infinity;
  let bestProgress = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = routeStops[i];
    const b = routeStops[i + 1];
    const segLen = distanceMeters(
      { lat: Number(a.lat), lng: Number(a.lng) },
      { lat: Number(b.lat), lng: Number(b.lng) }
    );
    progressAtStops[i] = cum;

    // Local metric approximation around segment start for projection.
    const latRad = (Number(a.lat) * Math.PI) / 180;
    const mPerLat = 111_320;
    const mPerLng = 111_320 * Math.cos(latRad);
    const ax = 0;
    const ay = 0;
    const bx = (Number(b.lng) - Number(a.lng)) * mPerLng;
    const by = (Number(b.lat) - Number(a.lat)) * mPerLat;
    const px = (bus.lng - Number(a.lng)) * mPerLng;
    const py = (bus.lat - Number(a.lat)) * mPerLat;
    const segSq = bx * bx + by * by;
    const t =
      segSq > 0
        ? Math.min(1, Math.max(0, ((px - ax) * bx + (py - ay) * by) / segSq))
        : 0;
    const cx = ax + t * bx;
    const cy = ay + t * by;
    const d = Math.hypot(px - cx, py - cy);
    if (d < bestDist) {
      bestDist = d;
      bestProgress = cum + t * segLen;
    }
    cum += segLen;
  }
  progressAtStops[n - 1] = cum;
  return {
    progressM: bestProgress,
    routeLengthM: cum,
    progressAtStops,
  };
}

function scheduledWaitAtStop(
  routeId: string,
  direction: number,
  stopOffsetMin: number,
  clock: Clock,
  trips: TransitTripRow[]
): number | null {
  let best: number | null = null;
  for (const t of trips) {
    if (t.route_id !== routeId || Number(t.direction) !== direction) continue;
    const mask = Number(t.day_mask) || 0;
    const startMin = Number(t.start_min) || 0;
    for (let addDay = 0; addDay <= 1; addDay++) {
      const day = (clock.day + addDay) % 7;
      if (!(mask & (1 << day))) continue;
      const arrival = startMin + stopOffsetMin + addDay * 1440;
      const wait = arrival - clock.minuteOfDay;
      if (wait < -1) continue;
      if (best == null || wait < best) best = Math.max(0, wait);
    }
  }
  return best;
}

type RouteCandidate = {
  routeStop: RouteStopRow;
  pathM: number;
  scoreM: number;
};

function bestRouteCandidate(
  routeId: string,
  rider: LatLng,
  bus: LatLng,
  stops: RouteStopRow[]
): RouteCandidate | null {
  const byDir = stopRowsByDirection(
    routeId,
    stops.filter((s) => s.route_id === routeId)
  );
  let best: RouteCandidate | null = null;
  for (const [direction, dirStops] of byDir) {
    if (dirStops.length < 2) continue;
    const projection = projectOnRoute(dirStops, bus);
    let riderIdx = 0;
    let riderDist = Infinity;
    dirStops.forEach((s, i) => {
      const d = distanceMeters(rider, {
        lat: Number(s.lat),
        lng: Number(s.lng),
      });
      if (d < riderDist) {
        riderDist = d;
        riderIdx = i;
      }
    });

    let stop: RouteStopRow = dirStops[riderIdx];
    let stopProgress = projection.progressAtStops[riderIdx] ?? 0;
    let pathM = stopProgress - projection.progressM;
    let walkM = riderDist;

    if (pathM < -150) {
      // The bus already passed the rider's nearest stop in this direction.
      // Look for an upcoming stop after the bus that is still near the rider;
      // if none is close, skip this direction (direct-distance fallback).
      let altIdx = -1;
      let altDist = Infinity;
      for (let i = 0; i < dirStops.length; i++) {
        const sp = projection.progressAtStops[i] ?? 0;
        if (sp < projection.progressM) continue;
        const d = distanceMeters(rider, {
          lat: Number(dirStops[i].lat),
          lng: Number(dirStops[i].lng),
        });
        if (d < altDist) {
          altDist = d;
          altIdx = i;
        }
      }
      if (altIdx < 0 || altDist > 1200) continue;
      stop = dirStops[altIdx];
      stopProgress = projection.progressAtStops[altIdx] ?? 0;
      pathM = Math.max(0, stopProgress - projection.progressM);
      walkM = altDist;
    }

    const candidate: RouteCandidate = {
      routeStop: stop,
      pathM: Math.max(0, pathM),
      // Slight preference for the stop that is closer to the rider.
      scoreM: Math.max(0, pathM) + walkM * 0.15,
    };
    if (!best || candidate.scoreM < best.scoreM) best = candidate;
  }
  return best;
}

export function estimateBusEta(
  bus: EtaBus,
  rider: LatLng,
  inputs: EtaInputs,
  nowMs = Date.now()
): EtaResult {
  const busPoint = { lat: Number(bus.lat), lng: Number(bus.lng) };
  const directM = distanceMeters(busPoint, rider);
  const clock = localClock(nowMs);
  const speed = historicalSpeed(bus.operatorId ?? null, clock, inputs.speeds);
  const sourceFromSpeed: EtaSource = speed.fromHistory ? "history" : "estimate";

  if (directM < 120) {
    return {
      etaMinutes: 0,
      source: sourceFromSpeed,
      distanceMeters: Math.round(directM),
    };
  }

  let routePathM: number | null = null;
  let routeStop: RouteStopRow | null = null;
  if (bus.routeId) {
    const candidate = bestRouteCandidate(bus.routeId, rider, busPoint, inputs.stops);
    if (candidate) {
      routePathM = candidate.pathM;
      routeStop = candidate.routeStop;
    }
  }

  // Stale live position: prefer the next scheduled departure at the rider's
  // nearest stop on this route rather than extrapolating a frozen bus.
  if (Number(bus.ageSeconds) > 60 && bus.routeId && routeStop) {
    const sched = scheduledWaitAtStop(
      bus.routeId,
      Number(routeStop.direction) || 0,
      Number(routeStop.offset_min) || 0,
      clock,
      inputs.trips
    );
    if (sched != null) {
      return {
        etaMinutes: Math.max(1, Math.round(sched)),
        source: "schedule",
        distanceMeters: Math.round(directM),
        routeStop: routeStop.stop_name,
      };
    }
  }

  const pathM = routePathM != null && routePathM > 0 ? routePathM : directM;
  const minutes = (pathM / 1000 / speed.speedKmh) * 60;
  let etaMinutes = Math.max(1, Math.round(minutes));
  if (pathM < 120) etaMinutes = 1;

  let source: EtaSource = sourceFromSpeed;
  if (routeStop && bus.routeId) {
    const sched = scheduledWaitAtStop(
      bus.routeId,
      Number(routeStop.direction) || 0,
      Number(routeStop.offset_min) || 0,
      clock,
      inputs.trips
    );
    if (sched != null && speed.fromHistory) source = "schedule+history";
  }

  return {
    etaMinutes,
    source,
    distanceMeters: Math.round(directM),
    ...(routeStop ? { routeStop: routeStop.stop_name } : {}),
  };
}

export function estimateFleetEta(
  buses: EtaBus[],
  rider: LatLng | null,
  inputs: EtaInputs,
  nowMs = Date.now()
): Map<string, EtaResult> {
  const out = new Map<string, EtaResult>();
  if (!rider) return out;
  for (const bus of buses) {
    try {
      out.set(bus.vehicleId, estimateBusEta(bus, rider, inputs, nowMs));
    } catch {
      // A malformed route row must not take down the live feed.
    }
  }
  return out;
}
