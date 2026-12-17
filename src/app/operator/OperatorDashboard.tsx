"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Bus, Database, Search, Users } from "lucide-react";
import LiveMap from "@/components/Map";
import type { LiveBus } from "@/lib/geo";
import FaresConsole from "./FaresConsole";
import {
  buildHandoverMessage,
  DRIVER_CAN,
  DRIVER_CANNOT,
  HANDOVER_STEPS,
} from "@/lib/permissions";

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
  phone: string | null;
  vehicle_id: string | null;
  vehicle_label: string | null;
  active: boolean;
  must_change_password: boolean;
  created_at: string;
  created_by_name: string | null;
  last_login_at: string | null;
};

type Stats = {
  vehicles: number;
  live: number;
  drivers: number;
  pingsToday: number;
  dataTodayKB: number;
};

type Handover = {
  driverName: string;
  email: string;
  phone: string | null;
  vehicleLabel: string | null;
  temporaryPassword: string | null;
  generated: boolean;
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

/** Client-side twin of generateTemporaryPassword (server does the same
 *  when the field is left blank) — unambiguous, readable-aloud alphabet. */
function randomTemporaryPassword(length = 14): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const buf = new Uint32Array(length);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => alphabet[n % alphabet.length]).join("");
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
  const [drvPhone, setDrvPhone] = useState("");
  const [drvPassword, setDrvPassword] = useState("");
  const [drvVehicle, setDrvVehicle] = useState("");
  const [drvError, setDrvError] = useState<string | null>(null);
  const [drvBusy, setDrvBusy] = useState(false);

  const [handover, setHandover] = useState<Handover | null>(null);
  const [copied, setCopied] = useState(false);
  const [fleetQuery, setFleetQuery] = useState("");
  const [driverBusyId, setDriverBusyId] = useState<string | null>(null);
  const [driverActionError, setDriverActionError] = useState<string | null>(null);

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
    const typedPassword = drvPassword;
    const res = await fetch("/api/operator/drivers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: drvName,
        email: drvEmail,
        phone: drvPhone || null,
        // Blank = server generates a one-time temporary password.
        password: typedPassword || undefined,
        vehicleId: drvVehicle || null,
      }),
    });
    const data = await res.json();
    setDrvBusy(false);
    if (!res.ok) {
      setDrvError(data.error ?? "Could not add driver");
      return;
    }
    // Show the handover exactly once: the server-generated temporary
    // password (if any) or the one the operator just typed.
    const generated: string | null = data.handover?.temporaryPassword ?? null;
    setHandover({
      driverName: data.driver?.full_name ?? drvName,
      email: data.driver?.email ?? drvEmail,
      phone: data.driver?.phone ?? (drvPhone || null),
      vehicleLabel: data.handover?.assignedVehicleLabel ?? null,
      temporaryPassword: generated ?? (typedPassword || null),
      generated: generated != null,
    });
    setCopied(false);
    setDrvName("");
    setDrvEmail("");
    setDrvPhone("");
    setDrvPassword("");
    setDrvVehicle("");
    refresh();
  }

  async function patchDriver(
    driverId: string,
    patch: Record<string, unknown>,
    opts?: { isReset?: boolean }
  ) {
    setDriverBusyId(driverId);
    setDriverActionError(null);
    const res = await fetch("/api/operator/drivers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ driverId, ...patch }),
    });
    const data = await res.json();
    setDriverBusyId(null);
    if (!res.ok) {
      setDriverActionError(data.error ?? "Could not update driver");
      return;
    }
    if (opts?.isReset) {
      const d = data.driver as Driver | undefined;
      const generated: string | null =
        data.handover?.temporaryPassword ?? null;
      setHandover({
        driverName: d?.full_name ?? "Driver",
        email: d?.email ?? "",
        phone: d?.phone ?? null,
        vehicleLabel: data.handover?.assignedVehicleLabel ?? d?.vehicle_label ?? null,
        temporaryPassword: generated,
        generated: generated != null,
      });
      setCopied(false);
    }
    refresh();
  }

  async function copyHandover() {
    if (!handover || !handover.temporaryPassword) return;
    const text = buildHandoverMessage(
      {
        fullName: handover.driverName,
        email: handover.email,
        phone: handover.phone,
        vehicleLabel: handover.vehicleLabel,
      },
      handover.temporaryPassword,
      window.location.origin
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* clipboard unavailable — the panel text can be read/copied manually */
    }
  }

  return (
    <main className="dash" id="main-content">
      <aside className="sidebar" aria-label="Fleet controls">
        <div className="sidebar-head">
          <div className="kicker">Operator console</div>
          <h1>{operatorName}</h1>
        </div>

        <div className="stat-row">
          <div className="stat">
            <div className="stat-top">
              <div className="k">Buses live</div>
              <Bus size={17} aria-hidden="true" />
            </div>
            <div className="v mono">
              {stats.live}
              <small> / {stats.vehicles}</small>
            </div>
            <div className="stat-sub">reporting in the last 15 min</div>
          </div>
          <div className="stat">
            <div className="stat-top">
              <div className="k">Drivers</div>
              <Users size={17} aria-hidden="true" />
            </div>
            <div className="v mono">{drivers.filter((d) => d.active).length}</div>
            <div className="stat-sub">active accounts</div>
          </div>
          <div className="stat">
            <div className="stat-top">
              <div className="k">Pings today</div>
              <Activity size={17} aria-hidden="true" />
            </div>
            <div className="v mono">{stats.pingsToday}</div>
            <div className="stat-sub">position reports, 24h</div>
          </div>
          <div className="stat">
            <div className="stat-top">
              <div className="k">Data today</div>
              <Database size={17} aria-hidden="true" />
            </div>
            <div className="v mono">
              {stats.dataTodayKB}
              <small> KB</small>
            </div>
            <div className="stat-sub">driver SIM usage, est.</div>
          </div>
        </div>

        <div className="panel">
          <h2 className="section-title">Fleet</h2>
          {vehicles.length > 3 && (
            <div className="search-field" style={{ marginBottom: 10 }}>
              <Search size={16} aria-hidden="true" />
              <input
                className="input"
                type="search"
                value={fleetQuery}
                onChange={(e) => setFleetQuery(e.target.value)}
                placeholder="Filter buses or drivers…"
                aria-label="Filter fleet list"
              />
            </div>
          )}
          <div className="list">
            {vehicles.length === 0 && (
              <div className="empty">No buses yet — add one below.</div>
            )}
            {vehicles
              .filter((v) => {
                const q = fleetQuery.trim().toLowerCase();
                if (!q) return true;
                return (
                  v.label.toLowerCase().includes(q) ||
                  (v.driver_name ?? "").toLowerCase().includes(q) ||
                  (v.plate ?? "").toLowerCase().includes(q)
                );
              })
              .map((v) => {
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
            {vehicles.length > 0 &&
              !vehicles.some(
                (v) =>
                  v.label.toLowerCase().includes(fleetQuery.trim().toLowerCase()) ||
                  (v.driver_name ?? "")
                    .toLowerCase()
                    .includes(fleetQuery.trim().toLowerCase()) ||
                  (v.plate ?? "")
                    .toLowerCase()
                    .includes(fleetQuery.trim().toLowerCase())
              ) && (
                <div className="empty">
                  No buses match “{fleetQuery.trim()}”.
                </div>
              )}
          </div>
        </div>

        <form onSubmit={addBus} className="panel">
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

        {handover && (
          <div className="handover-box" role="status">
            <div className="name" style={{ marginBottom: 6 }}>
              Hand this to {handover.driverName}
            </div>
            <div className="handover-row">
              <span className="meta">Sign in</span>
              <code>{window.location.origin}/login</code>
            </div>
            <div className="handover-row">
              <span className="meta">Email</span>
              <code>{handover.email}</code>
            </div>
            {handover.phone && (
              <div className="handover-row">
                <span className="meta">Phone</span>
                <code>{handover.phone}</code>
              </div>
            )}
            <div className="handover-row">
              <span className="meta">Assigned bus</span>
              <code>{handover.vehicleLabel ?? "none yet — driver cannot broadcast"}</code>
            </div>
            <div className="handover-row">
              <span className="meta">Temporary password</span>
              <code>{handover.temporaryPassword ?? "(the one you typed)"}</code>
            </div>
            <p className="hint" style={{ margin: "8px 0" }}>
              Shown once only
              {handover.generated ? " (server-generated)" : ""}. Hand it over
              in person or by phone — not a group chat. The driver must set
              their own password at first sign-in before they can broadcast.
              Lost it? Use <strong>Reset password</strong> below.
            </p>
            <div className="row-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={copyHandover}
                disabled={!handover.temporaryPassword}
              >
                {copied ? "Copied ✓" : "Copy handover message"}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setHandover(null)}
              >
                Done
              </button>
            </div>
          </div>
        )}

        <form onSubmit={addDriver} className="panel">
          <h2 className="section-title">Create a driver account</h2>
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
            <label htmlFor="drv-email">Email (sign-in ID)</label>
            <input
              id="drv-email"
              className="input"
              type="email"
              autoComplete="off"
              value={drvEmail}
              onChange={(e) => setDrvEmail(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="drv-phone">Phone (optional)</label>
            <input
              id="drv-phone"
              className="input"
              type="tel"
              autoComplete="off"
              placeholder="+977 98XXXXXXXX"
              value={drvPhone}
              onChange={(e) => setDrvPhone(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="drv-pass">Temporary password</label>
            <div className="row-actions" style={{ alignItems: "stretch" }}>
              <input
                id="drv-pass"
                className="input"
                type="text"
                autoComplete="off"
                placeholder="Leave blank to auto-generate"
                value={drvPassword}
                onChange={(e) => setDrvPassword(e.target.value)}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setDrvPassword(randomTemporaryPassword())}
              >
                Generate
              </button>
            </div>
            <span className="hint">
              The driver must replace this at first sign-in. Blank = the
              server generates one and shows it once after creation.
            </span>
          </div>
          <div className="field">
            <label htmlFor="drv-vehicle">Assigned bus</label>
            <select
              id="drv-vehicle"
              className="input"
              value={drvVehicle}
              onChange={(e) => setDrvVehicle(e.target.value)}
            >
              <option value="">— none yet (can sign in, cannot broadcast) —</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                  {v.driver_name ? ` (now: ${v.driver_name})` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="perm-box">
            <div className="name" style={{ fontSize: 13, marginBottom: 6 }}>
              Rights handed over on creation
            </div>
            <ul className="perm-list can">
              {DRIVER_CAN.map((p) => (
                <li key={p.id}>{p.label}</li>
              ))}
            </ul>
            <ul className="perm-list cannot">
              {DRIVER_CANNOT.map((p) => (
                <li key={p.id}>{p.label}</li>
              ))}
            </ul>
          </div>

          {drvError && <p className="error">{drvError}</p>}
          <button className="btn btn-block" disabled={drvBusy}>
            {drvBusy ? "Creating…" : "Create driver account"}
          </button>
        </form>

        <div className="panel">
          <h2 className="section-title">Drivers</h2>
          {driverActionError && <p className="error">{driverActionError}</p>}
          <div className="list">
            {drivers.length === 0 && (
              <div className="empty">No drivers yet.</div>
            )}
            {drivers.map((d) => (
              <div
                className={`list-item list-item-col${d.active ? "" : " inactive"}`}
                key={d.id}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                    <span className="avatar" aria-hidden="true">
                      {d.full_name
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((w) => w[0]?.toUpperCase())
                        .join("") || "?"}
                    </span>
                    <div>
                    <div className="name">{d.full_name}</div>
                    <div className="meta">
                      {d.email}
                      {d.phone ? " · " + d.phone : ""}
                    </div>
                    <div className="meta">
                      {d.vehicle_label ?? "no bus assigned"}
                      {d.created_by_name ? ` · created by ${d.created_by_name}` : ""}
                      {d.last_login_at
                        ? ` · last sign-in ${new Date(d.last_login_at).toLocaleDateString()}`
                        : " · never signed in"}
                    </div>
                    </div>
                  </div>
                  <span className="row-actions">
                    {d.must_change_password && (
                      <span className="badge warn">must set password</span>
                    )}
                    <span className={`badge ${d.active ? "on" : "off"}`}>
                      {d.active ? "active" : "deactivated"}
                    </span>
                  </span>
                </div>
                <div className="row-actions" style={{ marginTop: 8 }}>
                  <select
                    className="input driver-bus-select"
                    aria-label={`Assigned bus for ${d.full_name}`}
                    value={d.vehicle_id ?? ""}
                    disabled={driverBusyId === d.id}
                    onChange={(e) =>
                      patchDriver(d.id, {
                        vehicleId: e.target.value || null,
                      })
                    }
                  >
                    <option value="">— no bus —</option>
                    {vehicles.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={driverBusyId === d.id}
                    onClick={() =>
                      patchDriver(d.id, { resetPassword: true }, { isReset: true })
                    }
                  >
                    Reset password
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={driverBusyId === d.id}
                    onClick={() =>
                      patchDriver(d.id, { active: !d.active })
                    }
                  >
                    {driverBusyId === d.id
                      ? "…"
                      : d.active
                        ? "Deactivate"
                        : "Reactivate"}
                  </button>
                </div>
              </div>
            ))}
          </div>
          <ol className="handover-steps">
            {HANDOVER_STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </div>

        <FaresConsole />
      </aside>

      <div className="map-wrap">
        <LiveMap buses={buses} />
      </div>
    </main>
  );
}
