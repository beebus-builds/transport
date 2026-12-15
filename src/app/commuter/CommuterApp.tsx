"use client";

import { useEffect, useState } from "react";
import LiveMap from "@/components/Map";
import { distanceMeters, etaMinutes, type LatLng, type LiveBus } from "@/lib/geo";

export default function CommuterApp() {
  const [buses, setBuses] = useState<LiveBus[]>([]);
  const [me, setMe] = useState<LatLng | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    async function poll() {
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        const data = await res.json();
        if (!alive) return;
        setBuses(Array.isArray(data.buses) ? data.buses : []);
      } catch {
        /* ignore */
      } finally {
        if (alive) setLoaded(true);
      }
    }
    poll();
    const id = setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!("geolocation" in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => setMe({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, []);

  return (
    <div className="commuter">
      <div className="map-wrap">
        <LiveMap buses={buses} me={me} />
      </div>
      <div className="sheet">
        <h1 className="section-title" style={{ marginBottom: 12 }}>
          {buses.length === 0
            ? "Waiting for buses"
            : buses.length === 1
              ? "1 bus on the map"
              : `${buses.length} buses on the map`}
        </h1>

        {loaded && buses.length === 0 && (
          <p className="empty">
            No buses are reporting right now. Check back in a moment.
          </p>
        )}

        {buses.map((b) => {
          const meters = me
            ? distanceMeters(me, { lat: b.lat, lng: b.lng })
            : null;
          const eta = meters == null ? null : etaMinutes(meters);
          return (
            <div className="bus-card" key={b.vehicleId}>
              <div>
                <div className="id">{b.label}</div>
                <div className="meta">
                  {b.ageSeconds < 10
                    ? "live now"
                    : Math.round(b.ageSeconds) + "s ago"}
                  {meters != null
                    ? " · " +
                      (meters < 1000
                        ? Math.round(meters) + " m"
                        : (meters / 1000).toFixed(1) + " km")
                    : ""}
                </div>
              </div>
              <div className="eta">
                <div className="v">{eta == null ? "—" : eta}</div>
                <div className="u">min</div>
              </div>
            </div>
          );
        })}

        {!me && buses.length > 0 && (
          <p className="hint mt-4">
            Allow location access to see arrival times from where you are.
          </p>
        )}
      </div>
    </div>
  );
}
