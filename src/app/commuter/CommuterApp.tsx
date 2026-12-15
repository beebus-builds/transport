"use client";

import { useEffect, useState } from "react";
import LiveMap from "@/components/Map";
import { distanceMeters, etaMinutes, type LatLng, type LiveBus } from "@/lib/geo";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

type NotifyState = "off" | "on" | "busy" | "denied";

export default function CommuterApp() {
  const [buses, setBuses] = useState<LiveBus[]>([]);
  const [me, setMe] = useState<LatLng | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // Connection staleness: when polls start failing (PWA offline, tunnel,
  // dead spot) the last bus list must age honestly instead of freezing.
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [online, setOnline] = useState(true);
  const [notifySupported, setNotifySupported] = useState(false);
  const [notify, setNotify] = useState<NotifyState>("off");
  const [notifyError, setNotifyError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        setBuses(Array.isArray(data.buses) ? data.buses : []);
        setLastOkAt(Date.now());
      } catch {
        /* keep last known buses; staleness below explains them */
      } finally {
        if (alive) {
          setLoaded(true);
          setRefreshing(false);
          setNow(Date.now());
        }
      }
    }
    poll();
    const id = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const handleRefresh = () => {
    setRefreshing(true);
    fetch("/api/live", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        setBuses(Array.isArray(data.buses) ? data.buses : []);
        setLastOkAt(Date.now());
      })
      .catch(() => {})
      .finally(() => {
        setLoaded(true);
        setRefreshing(false);
        setNow(Date.now());
      });
  };

  useEffect(() => {
    if (!("geolocation" in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => setMe({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, []);

  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  // Web Push: supported only where the SW, PushManager and a configured
  // VAPID key all exist. The button simply doesn't render otherwise.
  useEffect(() => {
    const supported =
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window &&
      !!VAPID_PUBLIC_KEY;
    setNotifySupported(supported);
    if (!supported) return;
    if (Notification.permission === "denied") setNotify("denied");
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (sub) setNotify("on");
      })
      .catch(() => {});
  }, []);

  // Keep the server-side subscription's location current: alerts are
  // matched against where the rider actually is.
  useEffect(() => {
    if (notify !== "on" || !me) return;
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (!sub) return;
        return fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subscription: sub.toJSON(),
            lat: me.lat,
            lng: me.lng,
            etaMinutes: 5,
          }),
        });
      })
      .catch(() => {});
  }, [me, notify]);

  async function toggleNotify() {
    if (notify === "busy" || !VAPID_PUBLIC_KEY) return;
    setNotifyError(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();

      if (notify === "on" && existing) {
        const endpoint = existing.endpoint;
        await existing.unsubscribe().catch(() => {});
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint }),
        }).catch(() => {});
        setNotify("off");
        return;
      }

      setNotify("busy");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setNotify(permission === "denied" ? "denied" : "off");
        return;
      }
      const sub =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        }));
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          lat: me?.lat ?? null,
          lng: me?.lng ?? null,
          etaMinutes: 5,
        }),
      });
      if (!res.ok) throw new Error("subscribe failed");
      setNotify("on");
    } catch {
      setNotify("off");
      setNotifyError("Couldn't enable alerts on this device. Try again in a moment.");
    }
  }

  const extraAgeSeconds = lastOkAt ? Math.max(0, (now - lastOkAt) / 1000) : 0;
  const connectionStale = !online || extraAgeSeconds > 15;

  return (
    <main className="commuter" id="main-content">
      <div className="map-wrap">
        <LiveMap buses={buses} me={me} />
      </div>
      <div className="sheet">
        <div className="sheet-head">
          <h1 aria-live="polite">
            {buses.length === 0
              ? "Waiting for buses"
              : buses.length === 1
                ? "1 bus on the map"
                : `${buses.length} buses on the map`}
          </h1>
          {buses.length > 0 && (
            <span className="live-badge">
              <span className="dot" aria-hidden="true" />
              Live
            </span>
          )}
          <button
            className="btn btn-sm"
            onClick={handleRefresh}
            disabled={refreshing}
            title="Refresh bus positions"
            aria-label="Refresh bus positions"
            aria-busy={refreshing}
          >
            {refreshing ? "↻" : "⟳"}
          </button>
        </div>

        {connectionStale && (
          <p className="hint" style={{ color: "var(--warn)", margin: "0 0 10px" }}>
            Connection lost — showing last known bus positions, which will
            refresh automatically when you&apos;re back online.
          </p>
        )}

        {notifySupported && (
          <div style={{ marginBottom: 12 }}>
            <button
              className="btn btn-sm"
              onClick={toggleNotify}
              disabled={notify === "busy"}
              aria-pressed={notify === "on"}
            >
              {notify === "busy"
                ? "…"
                : notify === "on"
                  ? "🔔 Alerts on — tap to turn off"
                  : "🔔 Notify me when a bus is close"}
            </button>
            {notify === "on" && (
              <span className="hint" style={{ marginLeft: 8 }}>
                alerting at ≤ 5 min away
              </span>
            )}
            {notify === "denied" && (
              <p className="hint mt-4" style={{ color: "var(--warn)" }}>
                Notifications are blocked for this site — allow them in your
                browser settings to get bus alerts.
              </p>
            )}
            {notifyError && (
              <p className="hint mt-4" style={{ color: "var(--warn)" }}>
                {notifyError}
              </p>
            )}
          </div>
        )}

        {loaded && buses.length === 0 && (
          <p className="empty">
            No buses are reporting right now. Check back in a moment.
          </p>
        )}

        {buses.length > 0 && (
          <div className="list" style={{ marginBottom: 8 }}>
            {buses.map((b) => {
              const meters = me
                ? distanceMeters(me, { lat: b.lat, lng: b.lng })
                : null;
              const eta = meters == null ? null : etaMinutes(meters);
              // Age keeps counting while disconnected; ageSeconds alone
              // would freeze at whatever the last good poll said.
              const age = b.ageSeconds + extraAgeSeconds;
              const fresh = age < 15;

              return (
                <div
                  className={"bus-card" + (fresh ? "" : " stale")}
                  key={b.vehicleId}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="id">
                      {b.label}
                      {!fresh && (
                        <span style={{ color: "var(--warn)", marginLeft: 6 }}>
                (stale)
              </span>
                      )}
                    </div>
                    <div className="meta">
                      {age < 10
                        ? "live now"
                        : Math.round(age) + "s ago"}
                      {meters != null
                        ? " · " +
                          (meters < 1000
                            ? Math.round(meters) + " m"
                            : (meters / 1000).toFixed(1) + " km")
                        : ""}
                    </div>
                  </div>
                  <div className="eta" style={{ textAlign: "right" }}>
                    <div className="v">
                      {eta == null ? "—" : eta}
                      {!fresh && (
                        <span style={{ color: "var(--warn)", marginLeft: 4 }}>
                            (stale)
                          </span>
                      )}
                    </div>
                    <div className="u">min</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!me && buses.length > 0 && (
          <p className="hint mt-4">
            Allow location access to see arrival times from where you are.
          </p>
        )}
      </div>
    </main>
  );
}