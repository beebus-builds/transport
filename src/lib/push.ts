import * as webpush from "web-push";
import { publicQuery } from "./db";
import { distanceMeters, etaMinutes, type LatLng } from "./geo";

/**
 * Web Push dispatch for "bus is N min away" alerts.
 *
 * There is no cron worker in this stack, so dispatch rides the traffic that
 * already exists: every accepted driver ping (see /api/positions) checks
 * nearby subscriptions. That keeps alerts flowing exactly when buses move,
 * with nothing extra to babysit on Vercel. Push is fully disabled until
 * VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are set (see .env.example).
 */

const ALERT_THROTTLE = "10 minutes"; // one alert per (subscription, vehicle)
const MAX_SUBSCRIPTIONS_SCANNED = 500;

let vapidConfigured = false;

export function pushConfigured(): boolean {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

function ensureVapid(): boolean {
  if (!pushConfigured()) return false;
  if (!vapidConfigured) {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || "mailto:transport@example.com",
      process.env.VAPID_PUBLIC_KEY as string,
      process.env.VAPID_PRIVATE_KEY as string
    );
    vapidConfigured = true;
  }
  return true;
}

export type BusPing = { vehicleId: string; label: string } & LatLng;

/**
 * Alert every subscriber whose stored location puts this bus within their
 * ETA threshold, throttled per (subscription, vehicle). Never throws:
 * a push failure must not break driver ingest.
 */
export async function dispatchBusPush(bus: BusPing): Promise<void> {
  try {
    if (!ensureVapid()) return;

    const subs = await publicQuery(
      `select id, endpoint, p256dh, auth, lat, lng, eta_minutes
         from push_subscriptions
        where lat is not null and lng is not null
        order by last_seen_at desc
        limit $1`,
      [MAX_SUBSCRIPTIONS_SCANNED]
    );
    if (subs.length === 0) return;

    const candidates = subs
      .map((s) => {
        const meters = distanceMeters({ lat: s.lat, lng: s.lng }, bus);
        return { sub: s, meters, eta: etaMinutes(meters) };
      })
      .filter((c) => c.eta <= Number(c.sub.eta_minutes || 5));

    await Promise.all(
      candidates.map(async ({ sub, meters, eta }) => {
        // Atomically claim the throttle slot: only the caller whose upsert
        // actually stamps a fresh row gets to send.
        const claimed = await publicQuery(
          `insert into push_alerts (subscription_id, vehicle_id, last_alerted_at)
           values ($1, $2, now())
           on conflict (subscription_id, vehicle_id) do update
             set last_alerted_at = now()
             where push_alerts.last_alerted_at < now() - interval '${ALERT_THROTTLE}'
           returning subscription_id`,
          [sub.id, bus.vehicleId]
        ).catch(() => []);
        if (claimed.length === 0) return;

        const dist =
          meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
        const payload = JSON.stringify({
          title:
            eta === 0
              ? `${bus.label} is arriving now`
              : `${bus.label} is ${eta} min away`,
          body: `${bus.label} · ${dist} from you`,
          icon: "/icons/icon-192.png",
          badge: "/icons/icon-192.png",
          tag: `bus-${bus.vehicleId}`,
          url: "/commuter",
        });

        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload,
            { TTL: 600, urgency: "high" }
          );
        } catch (err) {
          const status = (err as { statusCode?: number })?.statusCode;
          if (status === 404 || status === 410) {
            // Endpoint is gone for good — drop the subscription.
            await publicQuery(`delete from push_subscriptions where id = $1`, [
              sub.id,
            ]).catch(() => {});
          } else {
            console.warn(`[push] send failed (status ${status ?? "network"})`);
            // Transient failure: release the throttle claim so the next
            // ping (10s later) can retry instead of waiting out the window.
            await publicQuery(
              `delete from push_alerts
                where subscription_id = $1 and vehicle_id = $2`,
              [sub.id, bus.vehicleId]
            ).catch(() => {});
          }
        }
      })
    );
  } catch (err) {
    // Push is best-effort (ingest already succeeded) but never silently:
    // a broken VAPID config should be visible in server logs.
    console.error("[push] dispatch failed", err);
  }
}
