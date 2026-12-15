"use client";

import { useCallback, useEffect, useState } from "react";
import LiveMap from "@/components/Map";
import type { LiveBus } from "@/lib/geo";

type Vehicle = {
  id: string;
  label: string;
  plate: string | null;
  capacity: number;
  active: boolean;
  lat: number | null;
  lng: number | null;
  received_ts: string | null;
  driver_name: string | null;
};

type Driver = {
  id: string;
  full_name: string;
  email: string;
  vehicle_label: string | null;
};

type Stats = {
  vehicles: number;
  live: number;
  drivers: number;
  pingsToday: number;
  dataTodayKB: number;
};

function ageSeconds(ts: string | null): number | null {
  if (!ts) return null;
  const t = new Date(ts).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 1000));
}

function statusOf(age: number | null): { cls: string; text: string } {
  if (age == null) return { cls: "dead", text: "no data" };
  if (age < 45) return { cls: "live", text: age < 5 ? "live" : age + "s ago" };
  if (age < 180) return { cls: "stale", text: age + "s ago" };
  return { cls: "dead", text: "offline" };
}

export default function OperatorDashboard({
  operatorName,
  initialVehicles,
  initialDrivers,
  initialStats,
}: {
  operatorName: string;
  initialVehicles: Vehicle[];
  initialDrivers: Driver[];
  initialStats: Stats;
}) {
  const [vehicles, setVehicles] = useState<Vehicle[]>(initialVehicles);
  const [drivers, setDrivers] = useState<Driver[]>(initialDrivers);
  const [stats, setStats] = useState<Stats>(initialStats);

  const [busLabel, setBusLabel] = useState("");
  const [busPlate, setBusPlate] = useState("");
  const [busError, setBusError] = useState<string | null>(null);
  const [busBusy, setBusBusy] = useState(false);

  const [drvName, setDrvName] = useState("");
  const [drvEmail, setDrvEmail] = useState("");
  const [drvPassword, setDrvPassword] = useState("");
  const [drvVehicle, setDrvVehicle] = useState("");
  const [drvError, setDrvError] = useState<string | null>(null);
  const [drvBusy, setDrvBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [v, d, s] = await Promise.all([
        fetch("/api/operator/vehicles").then((r) => r.json()),
        fetch("/api/operator/drivers").then((r) => r.json()),
        fetch("/api/operator/stats").then((r) => r.json()),
      ]);
      if (Array.isArray(v.vehicles)) setVehicles(v.vehicles);
      if (Array.isArray(d.drivers)) setDrivers(d.drivers);
      if (typeof s.vehicles === "number") setStats(s);
    } catch {
      /* keep last known state */
    }
  }, []);

  useEffect(() => {
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [refresh]);

  const buses: LiveBus[] = vehicles
    .filter((v) => v.lat != null && v.lng != null)
    .map((v) => {
      const age = ageSeconds(v.received_ts) ?? 9999;
      return {
        vehicleId: v.id,
        label: v.label,
        lat: v.lat as number,
        lng: v.lng as number,
        ageSeconds: age,
      };
    })
    .filter((b) => b.ageSeconds < 900);

  async function addBus(e: React.FormEvent) {
    e.preventDefault();
    setBusBusy(true);
    setBusError(null);
    const res = await fetch("/api/operator/vehicles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: busLabel, plate: busPlate }),
    });
    const data = await res.json();
    setBusBusy(false);
    if (!res.ok) {
      setBusError(data.error ?? "Could not add bus");
      return;
    }
    setBusLabel("");
    setBusPlate("");
    refresh();
  }

  async function addDriver(e: React.FormEvent) {
    e.preventDefault();
    setDrvBusy(true);
    setDrvError(null);
    const res = await fetch("/api/operator/drivers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: drvName,
        email: drvEmail,
        password: drvPassword,
        vehicleId: drvVehicle || null,
      }),
    });
    const data = await res.json();
    setDrvBusy(false);
    if (!res.ok) {
      setDrvError(data.error ?? "Could not add driver");
      return;
    }
    setDrvName("");
    setDrvEmail("");
    setDrvPassword("");
    setDrvVehicle("");
    refresh();
  }

  return (
    <div className="dash">
      <aside className="sidebar">
        <div>
          <div className="muted" style={{ fontSize: 12, letterSpacing: ".1em" }}>
            OPERATOR
          </div>
          <h1 style={{ margin: "6px 0 0", fontSize: 20 }}>{operatorName}</h1>
        </div>

        <div className="stat-row">
          <div className="stat">
            <div className="k">Buses live</div>
            <div className="v mono">
              {stats.live}
              <small> / {stats.vehicles}</small>
            </div>
          </div>
          <div className="stat">
            <div className="k">Drivers</div>
            <div className="v mono">{stats.drivers}</div>
          </div>
          <div className="stat">
            <div className="k">Pings today</div>
            <div className="v mono">{stats.pingsToday}</div>
          </div>
          <div className="stat">
            <div className="k">Data today</div>
            <div className="v mono">
              {stats.dataTodayKB}
              <small> KB</small>
            </div>
          </div>
        </div>

        <div>
          <h2 className="section-title">Fleet</h2>
          <div className="list">
            {vehicles.length === 0 && (
              <div className="empty">No buses yet — add one below.</div>
            )}
            {vehicles.map((v) => {
              const st = statusOf(ageSeconds(v.received_ts));
              return (
                <div className="list-item" key={v.id}>
                  <div>
                    <div className="name">{v.label}</div>
                    <div className="meta">
                      {v.driver_name ?? "unassigned"}
                      {v.plate ? " · " + v.plate : ""}
                    </div>
                  </div>
                  <span className={`status ${st.cls}`}>
                    <span className="led" />
                    {st.text}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <form onSubmit={addBus}>
          <h2 className="section-title">Add a bus</h2>
          <div className="field">
            <label htmlFor="bus-label">Label</label>
            <input
              id="bus-label"
              className="input"
              placeholder="BUS-04"
              value={busLabel}
              onChange={(e) => setBusLabel(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="bus-plate">Plate</label>
            <input
              id="bus-plate"
              className="input"
              placeholder="BA 1 PA 0000"
              value={busPlate}
              onChange={(e) => setBusPlate(e.target.value)}
            />
          </div>
          {busError && <p className="error">{busError}</p>}
          <button className="btn btn-block" disabled={busBusy}>
            {busBusy ? "Adding…" : "Add bus"}
          </button>
        </form>

        <form onSubmit={addDriver}>
          <h2 className="section-title">Add a driver</h2>
          <div className="field">
            <label htmlFor="drv-name">Full name</label>
            <input
              id="drv-name"
              className="input"
              value={drvName}
              onChange={(e) => setDrvName(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="drv-email">Email</label>
            <input
              id="drv-email"
              className="input"
              type="email"
              value={drvEmail}
              onChange={(e) => setDrvEmail(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="drv-pass">Password (8+)</label>
            <input
              id="drv-pass"
              className="input"
              type="password"
              value={drvPassword}
              onChange={(e) => setDrvPassword(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="drv-vehicle">Assigned bus</label>
            <select
              id="drv-vehicle"
              className="input"
              value={drvVehicle}
              onChange={(e) => setDrvVehicle(e.target.value)}
            >
              <option value="">— none —</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          {drvError && <p className="error">{drvError}</p>}
          <button className="btn btn-block" disabled={drvBusy}>
            {drvBusy ? "Adding…" : "Add driver"}
          </button>
        </form>

        <div>
          <h2 className="section-title">Drivers</h2>
          <div className="list">
            {drivers.length === 0 && (
              <div className="empty">No drivers yet.</div>
            )}
            {drivers.map((d) => (
              <div className="list-item" key={d.id}>
                <div>
                  <div className="name">{d.full_name}</div>
                  <div className="meta">{d.email}</div>
                </div>
                <span className="meta">{d.vehicle_label ?? "—"}</span>
              </div>
            ))}
          </div>
        </div>
      </aside>

      <div className="map-wrap">
        <LiveMap buses={buses} />
      </div>
    </div>
  );
}
