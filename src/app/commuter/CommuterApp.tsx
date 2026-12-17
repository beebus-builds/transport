"use client";

import { useEffect, useRef, useState } from "react";
import { Bell, RefreshCw, Search } from "lucide-react";
import LiveMap from "@/components/Map";
import { distanceMeters, etaMinutes, type LatLng, type LiveBus } from "@/lib/geo";
import FaresPanel from "./FaresPanel";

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
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"all" | "live" | "stale">("all");
  const [followId, setFollowId] = useState<string | null>(null);
  const [view, setView] = useState<"buses" | "fares">("buses");
  const meRef = useRef<LatLng | null>(null);
  const pollRef = useRef<() => void>(() => {});

  useEffect(() => {
    meRef.current = me;
  }, [me]);

  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const loc = meRef.current;
        const url = loc
          ? `/api/live?lat=${loc.lat}&lng=${loc.lng}`
          : "/api/live";
        const res = await fetch(url, { cache: "no-store" });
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
    pollRef.current = () => {
      void poll();
    };
    poll();
    const id = setInterval(poll, 5000);
    return () => {
      alive = false;
      pollRef.current = () => {};
      clearInterval(id);
    };
  }, []);

  const handleRefresh = () => {
    setRefreshing(true);
    const loc = meRef.current;
    const url = loc ? `/api/live?lat=${loc.lat}&lng=${loc.lng}` : "/api/live";
    fetch(url, { cache: "no-store" })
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
      (pos) => {
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        meRef.current = loc;
        setMe(loc);
        pollRef.current();
      },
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

  // Departure-board ordering: soonest bus first when we know where the
  // rider is, otherwise freshest first. Then the search/tab filters.
  const rows = buses
    .map((b) => {
      const meters = me
        ? distanceMeters(me, { lat: b.lat, lng: b.lng })
        : typeof b.distanceMeters === "number"
          ? b.distanceMeters
          : null;
      const eta =
        typeof b.etaMinutes === "number"
          ? b.etaMinutes
          : meters == null
            ? null
            : etaMinutes(meters);
      const age = b.ageSeconds + extraAgeSeconds;
      return { b, meters, eta, age, fresh: age < 15 };
    })
    .sort((x, y) => {
      if (x.eta != null && y.eta != null) return x.eta - y.eta || x.age - y.age;
      if (x.eta != null) return -1;
      if (y.eta != null) return 1;
      return x.age - y.age;
    })
    .filter((r) => (tab === "all" ? true : tab === "live" ? r.fresh : !r.fresh))
    .filter((r) =>
      query.trim()
        ? r.b.label.toLowerCase().includes(query.trim().toLowerCase())
        : true
    );
  const liveCount = buses.filter(
    (b) => b.ageSeconds + extraAgeSeconds < 15
  ).length;

  return (
    <main className="commuter" id="main-content">
      <div className="map-wrap">
        <LiveMap buses={buses} me={me} followId={followId} />
      </div>
      <div className="sheet">
        <div className="sheet-head">
          <div>
            <h1>
              {view === "fares"
                ? "Tickets & fares"
                : me
                  ? "Buses near you"
                  : "Live buses"}
            </h1>
            <p className="hint" aria-live="polite" style={{ margin: "3px 0 0" }}>
              {view === "fares"
                ? "Reserve a ticket, pay on board, show the code to your driver"
                : buses.length === 0
                  ? "Waiting for the first bus to report"
                  : `${buses.length} bus${buses.length === 1 ? "" : "es"} reporting · updates every 5s`}
            </p>
          </div>
          {view === "buses" && (
            <button
              className="icon-btn"
              onClick={handleRefresh}
              disabled={refreshing}
              title="Refresh bus positions"
              aria-label="Refresh bus positions"
              aria-busy={refreshing}
            >
              <RefreshCw size={18} className={refreshing ? "spinning" : undefined} />
            </button>
          )}
        </div>

        <div
          className="segmented"
          role="group"
          aria-label="Commuter view"
          style={{ marginBottom: 14 }}
        >
          <button
            type="button"
            aria-pressed={view === "buses"}
            onClick={() => setView("buses")}
          >
            Live buses
            <span className="count">{buses.length}</span>
          </button>
          <button
            type="button"
            aria-pressed={view === "fares"}
            onClick={() => setView("fares")}
          >
            Tickets &amp; fares
          </button>
        </div>

        {view === "fares" ? (
          <FaresPanel />
        ) : (
          <>
        {buses.length > 0 && (
          <>
            <div className="search-field" style={{ marginBottom: 10 }}>
              <Search size={16} aria-hidden="true" />
              <input
                className="input"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by bus label, e.g. BUS-01"
                aria-label="Search buses by label"
              />
            </div>
            <div className="segmented" role="group" aria-label="Filter buses" style={{ marginBottom: 14 }}>
              {(
                [
                  ["all", "All", buses.length],
                  ["live", "Live", liveCount],
                  ["stale", "Stale", buses.length - liveCount],
                ] as const
              ).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={tab === value}
                  onClick={() => setTab(value)}
                >
                  {label}
                  <span className="count">{count}</span>
                </button>
              ))}
            </div>
          </>
        )}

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
              <Bell size={16} aria-hidden="true" />
              {notify === "busy"
                ? "Turning alerts on…"
                : notify === "on"
                  ? "Alerts on — tap to turn off"
                  : "Notify me when a bus is close"}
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

        {buses.length > 0 && rows.length === 0 && (
          <p className="empty">
            No buses match{query ? ` “${query}”` : ""} in this filter.
          </p>
        )}

        {rows.length > 0 && (
          <div>
            <div className="board-cols" aria-hidden="true">
              <span>Bus</span>
              <span />
              <span>Status</span>
              <span className="r">ETA</span>
            </div>
            {rows.map(({ b, meters, eta, age, fresh }) => {
              const following = followId === b.vehicleId;
              return (
                <button
                  type="button"
                  key={b.vehicleId}
                  className={"dep-row" + (fresh ? "" : " stale-row")}
                  aria-pressed={following}
                  aria-label={`${b.label}, ${
                    fresh ? "live" : "stale"
                  }${eta != null ? `, about ${eta} minutes away` : ""}. ${
                    following ? "Stop following" : "Follow on map"
                  }`}
                  onClick={() =>
                    setFollowId(following ? null : b.vehicleId)
                  }
                >
                  <span
                    className={"line-badge" + (fresh ? "" : " stale")}
                  >
                    {b.label}
                  </span>
                  <span>
                    <span className="label" style={{ display: "block" }}>
                      {b.label}
                      {following && (
                        <span className="hint" style={{ marginLeft: 8 }}>
                          following
                        </span>
                      )}
                    </span>
                    <span className="sub" style={{ display: "block" }}>
                      {age < 10 ? "live now" : `${Math.round(age)}s ago`}
                      {meters != null
                        ? " · " +
                          (meters < 1000
                            ? `${Math.round(meters)} m away`
                            : `${(meters / 1000).toFixed(1)} km away`)
                        : ""}
                      {b.routeName ? ` · ${b.routeName}` : ""}
                    </span>
                  </span>
                  <span className="state">
                    {following ? "Following" : fresh ? "Live" : "Stale"}
                  </span>
                  <span
                    title={
                      b.etaSource
                        ? `ETA source: ${b.etaSource}${
                            b.nearestStop ? ` · nearest stop ${b.nearestStop}` : ""
                          }`
                        : undefined
                    }
                  >
                    <span className="eta-v" style={{ display: "block" }}>
                      {eta == null ? "—" : eta}
                    </span>
                    <span className="eta-u" style={{ display: "block" }}>
                      {eta == null
                        ? ""
                        : b.etaSource === "schedule"
                          ? "sched"
                          : "min"}
                    </span>
                  </span>
                </button>
              );
            })}
            <p className="hint mt-4">
              Tap a bus to follow it on the map.
            </p>
          </div>
        )}

        {!me && buses.length > 0 && (
          <p className="hint mt-4">
            Allow location access to see arrival times from where you are.
          </p>
        )}
          </>
        )}
      </div>
    </main>
  );
}