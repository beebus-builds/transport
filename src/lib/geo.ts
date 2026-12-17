export type LatLng = { lat: number; lng: number };

export type LiveBus = {
  vehicleId: string;
  label: string;
  lat: number;
  lng: number;
  ageSeconds: number;
  routeId?: string | null;
  routeName?: string | null;
  routeLongName?: string | null;
  etaMinutes?: number | null;
  etaSource?: "schedule" | "history" | "schedule+history" | "estimate" | null;
  distanceMeters?: number | null;
  nearestStop?: string | null;
};

/** Great-circle distance in metres. */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/**
 * Naive ETA. Replace with a schedule + historical engine later.
 * Assumes an average city speed.
 */
export function etaMinutes(meters: number, kmh = 18): number {
  if (meters < 120) return 0;
  return Math.max(1, Math.round((meters / 1000 / kmh) * 60));
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  return distanceMeters(a, b);
}
