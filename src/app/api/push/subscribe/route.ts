import { NextResponse } from "next/server";
import { consumeToken, clientIp, publicQuery } from "@/lib/db";
import { pushConfigured } from "@/lib/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = {
  subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  lat?: unknown;
  lng?: unknown;
  etaMinutes?: unknown;
};

function shortString(v: unknown, max: number): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= max ? v : null;
}

/**
 * Store (or refresh) a commuter's Web Push subscription. Public like the
 * commuter surface itself; the endpoint is the capability secret. Rate
 * limited per IP so the table cannot be sprayed with junk subscriptions.
 */
export async function POST(req: Request) {
  if (!pushConfigured()) {
    return NextResponse.json({ error: "push_not_configured" }, { status: 503 });
  }

  const limit = await consumeToken(`pushsub:${clientIp(req)}`, 20, 1 / 60);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000) || 0) } }
    );
  }

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const endpoint = shortString(body.subscription?.endpoint, 2048);
  const p256dh = shortString(body.subscription?.keys?.p256dh, 512);
  const auth = shortString(body.subscription?.keys?.auth, 512);
  if (!endpoint || !p256dh || !auth || !/^https?:\/\//.test(endpoint)) {
    return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });
  }

  // Reject junk keys at the door: p256dh must be a 65-byte uncompressed
  // P-256 point (0x04 prefix) and auth a real secret (16+ bytes). Browsers
  // always send valid keys; anything else could never encrypt a payload.
  const p256dhBytes = Buffer.from(p256dh, "base64url");
  const authBytes = Buffer.from(auth, "base64url");
  if (
    p256dhBytes.length !== 65 ||
    p256dhBytes[0] !== 0x04 ||
    authBytes.length < 16
  ) {
    return NextResponse.json({ error: "Invalid subscription keys" }, { status: 400 });
  }

  const lat =
    body.lat == null ? null : Number(body.lat);
  const lng =
    body.lng == null ? null : Number(body.lng);
  if (
    (lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
    (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180)) ||
    (lat === null) !== (lng === null)
  ) {
    return NextResponse.json({ error: "Invalid location" }, { status: 400 });
  }

  const etaRaw = Number(body.etaMinutes);
  const etaMinutes =
    Number.isInteger(etaRaw) && etaRaw >= 1 && etaRaw <= 30 ? etaRaw : 5;

  await publicQuery(
    `insert into push_subscriptions (endpoint, p256dh, auth, lat, lng, eta_minutes)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (endpoint) do update set
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       lat = coalesce(excluded.lat, push_subscriptions.lat),
       lng = coalesce(excluded.lng, push_subscriptions.lng),
       eta_minutes = excluded.eta_minutes,
       updated_at = now(),
       last_seen_at = now()`,
    [endpoint, p256dh, auth, lat, lng, etaMinutes]
  );

  return NextResponse.json({ ok: true });
}
