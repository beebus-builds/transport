"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@/lib/auth";
import { DRIVER_CAN, DRIVER_CANNOT } from "@/lib/permissions";

// Check if we're running in a Capacitor-native shell.
const IS_CAPACITOR = typeof window !== "undefined" && !!((window as any).Capacitor);

const SEND_EVERY_MS = 10_000;
const MIN_MOVE_M = 8;
const KEEPALIVE_MS = 60_000;
const OVERHEAD = 250;

// Offline queue for positions that couldn't be sent
const QUEUE_KEY = "transport-position-queue-v1";
const QUEUE_MAX = 300;
const QUEUE_MAX_AGE_MS = 15 * 60_000;

type QueuedPing = { body: string; ts: number };

function loadQueue(): QueuedPing[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is QueuedPing => !!p && typeof p.body === "string" && typeof p.ts === "number"
    );
  } catch {
    return [];
  }
}

function haversine(a: number, b: number, c: number, d: number): number {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (c - a) * r;
  const dLng = (d - b) * r;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export default function DriverApp({
  session,
  vehicleLabel,
}: {
  session: Session;
  vehicleLabel: string;
}) {
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<"idle" | "on" | "err">("idle");
  const [statusText, setStatusText] = useState("Not sharing");
  const [pings, setPings] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [queued, setQueued] = useState(0);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  const watchId = useRef<number | null>(null);
  const lastQueuedAt = useRef(0);
  const lastQueuedPos = useRef<{ lat: number; lng: number } | null>(null);
  const seq = useRef(0);
  const tripId = useRef<string | null>(null);
  const runningRef = useRef(false);
  const queueRef = useRef<QueuedPing[] | null>(null);
  const locationWatchId = useRef<string | null>(null);
  const pwTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (queueRef.current === null) {
    queueRef.current = loadQueue();
  }

  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  useEffect(() => {
    setMustChangePassword(Boolean(session.mustChangePassword));
  }, [session]);

  const persistQueue = () => {
    const q = queueRef.current ?? [];
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
    } catch {}
    setQueued(q.length);
  };

  const flushQueue = async () => {
    const q = queueRef.current;
    if (!q || q.length === 0) return;

    const head = q[0];
    if (Date.now() - head.ts > QUEUE_MAX_AGE_MS) {
      q.shift();
      persistQueue();
      return;
    }

    try {
      const res = await fetch("/api/positions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: head.body,
        keepalive: true,
      });

      if (res.status === 429) return;
      if (!res.ok) return;

      q.shift();
      setPings((n) => n + 1);
      setBytes((b) => b + head.body.length + OVERHEAD);
      persistQueue();
    } catch {
      // Network error, retry later
    }
  };

  const send = (lat: number, lng: number, acc: number | null) => {
    const t = Date.now();

    if (t - lastQueuedAt.current < SEND_EVERY_MS) return;
    if (lastQueuedPos.current) {
      const moved = haversine(
        lastQueuedPos.current.lat,
        lastQueuedPos.current.lng,
        lat,
        lng
      );
      if (moved < MIN_MOVE_M && t - lastQueuedAt.current < KEEPALIVE_MS) return;
    }

    lastQueuedAt.current = t;
    lastQueuedPos.current = { lat, lng };

    seq.current += 1;
    const body = JSON.stringify({
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
      accuracy: acc,
      seq: seq.current,
      tripId: tripId.current,
      ts: t,
    });

    queueRef.current?.push({ body, ts: t });
    while (queueRef.current!.length > QUEUE_MAX || (queueRef.current!.length > 0 && t - queueRef.current![0].ts > QUEUE_MAX_AGE_MS)) {
      queueRef.current!.shift();
    }
    persistQueue();
    setAccuracy(acc);
    flushQueue();
    setStatus("on");
    setStatusText("Sharing · live");
  };

  const startBackgroundLocation = () => {
    if (!IS_CAPACITOR) {
      setStatus("err");
      setStatusText("Capacitor shell required for background GPS");
      return;
    }

    const Geolocation = (window as any).Capacitor.Plugins.Geolocation;

    Geolocation.checkPermissions().then((status: any) => {
      if (status.location === "denied") {
        setStatus("err");
        setStatusText("Location permission denied — open Settings");
        return;
      }
      if (status.background === "granted") {
        startCapacitorWatch(Geolocation);
      } else {
        setStatus("err");
        setStatusText("Enable 'Allow all the time' location in Settings");
      }
    }).catch((e: any) => {
      setStatus("err");
      setStatusText("Location permission error: " + e?.message || "unknown");
    });
  };

  const startCapacitorWatch = (Geolocation: any) => {
    locationWatchId.current = Geolocation.watchPosition(
      {
        enableBackgroundLocation: true,
        intervals: 10_000,
        distanceFilter: 8,
      },
      (position: any) => {
        if (!runningRef.current) return;
        send(position.coords.latitude, position.coords.longitude, position.coords.accuracy);
      },
      (error: any) => {
        console.error("Location error:", error);
        setStatus("err");
        setStatusText("GPS error — " + (error?.message || "unknown"));
      }
    );
  };

  const startBrowserLocation = () => {
    if (!("geolocation" in navigator)) {
      setStatus("err");
      setStatusText("No GPS on this device");
      return;
    }

    watchId.current = navigator.geolocation.watchPosition(
      (pos) => {
        send(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
        setStatusText("Sharing · live");
      },
      (e) => {
        setStatus("err");
        setStatusText(
          e.code === 1 ? "Location permission denied" : "GPS unavailable"
        );
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
  };

  async function beginShift() {
    try {
      const res = await fetch("/api/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start" }),
      });
      const data = await res.json();
      if (res.ok && data.tripId) tripId.current = data.tripId;
    } catch {}
  }

  async function start() {
    runningRef.current = true;
    setRunning(true);
    setStartedAt(Date.now());
    setStatus("on");
    setStatusText("Starting GPS…");
    await beginShift();
    await flushQueue();

    if (IS_CAPACITOR) {
      startBackgroundLocation();
    } else {
      startBrowserLocation();
    }
  }

  async function stop() {
    if (!IS_CAPACITOR && watchId.current != null) {
      navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
    }

    runningRef.current = false;
    setRunning(false);
    setStatus("idle");
    setStatusText("Stopped");

    // Best-effort final flush
    const id = tripId.current;
    tripId.current = null;
    if (id) {
      await fetch("/api/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", tripId: id }),
      }).catch(() => {});
    }

    if (IS_CAPACITOR && locationWatchId.current) {
      const Geolocation = (window as any).Capacitor.Plugins.Geolocation;
      await Geolocation?.clearWatch?.(locationWatchId.current);
      locationWatchId.current = null;
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwBusy(true);
    setPwError(null);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPwError(data.error ?? "Could not change password");
        setPwBusy(false);
        return;
      }
      // Cookie reissued, so reload to pick up new session
      window.location.href = "/driver";
    } catch {
      setPwError("Network error");
      setPwBusy(false);
    }
  }

  // Clear stale error on password change
  useEffect(() => {
    if (mustChangePassword) {
      setPwError(null);
      if (pwTimeout.current) clearTimeout(pwTimeout.current);
    }
  }, [mustChangePassword]);

  const elapsed = startedAt ? (now - startedAt) / 1000 : 0;
  const projectedBytes = elapsed > 45 && bytes > 0 ? (bytes / elapsed) * (8 * 3600) : null;

  return (
    <div className="driver">
      <div>
        <div className="muted" style={{ fontSize: 12, letterSpacing: ".1em" }}>
          {vehicleLabel}{IS_CAPACITOR && " (native)"}
        </div>
        <h1 style={{ margin: "6px 0 0", fontSize: 22 }}>
          {session.name}
        </h1>
      </div>

      {mustChangePassword && (
        <form onSubmit={changePassword} className="notice-box">
          <div className="name">Set your own password first</div>
          <p className="hint" style={{ margin: 0 }}>
            Your operator handed you a temporary password. Replace it now —
            broadcasting stays locked until you do.
          </p>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="cur-pass">Temporary password</label>
            <input
              id="cur-pass"
              className="input"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="new-pass">New password (8+)</label>
            <input
              id="new-pass"
              className="input"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </div>
          {pwError && <p className="error">{pwError}</p>}
          <button className="btn btn-primary btn-block" disabled={pwBusy}>
            {pwBusy ? "Changing…" : "Set password & continue"}
          </button>
        </form>
      )}

      {!hasVehicle(session) && !mustChangePassword && (
        <div className="notice-box">
          <div className="name">No bus assigned yet</div>
          <p className="hint" style={{ margin: 0 }}>
            Your operator has not assigned a bus to you. Ask them to assign one
            from the operator console.
          </p>
        </div>
      )}

      <div className={`pill ${status === "on" ? "on" : status === "err" ? "err" : ""}`}>
        <span className="dot" />
        {statusText}
        {queued > 0 && <span style={{ marginLeft: 6 }}>{queued} queued</span>}
      </div>

      <button
        className={`big-btn ${running ? "stop" : "out"} ${!canBroadcast(session, mustChangePassword) && "disabled"}`}
        onClick={running ? stop : start}
        disabled={!running && !canBroadcast(session, mustChangePassword)}
      >
        {running ? "STOP" : "START"}
      </button>

      <div className="stat-row">
        <div className="stat">
          <div className="k">Pings sent</div>
          <div className="v mono">{pings}</div>
        </div>
        <div className="stat">
          <div className="k">Data used</div>
          <div className="v mono">
            {(bytes / 1024).toFixed(1)}
            <small> KB</small>
          </div>
        </div>
        {running && startedAt && (
          <>
            <div className="stat">
              <div className="k">Shift duration</div>
              <div className="v mono">
                {Math.floor(elapsed / 3600)}h {Math.floor((elapsed % 3600) / 60)}m{" "}
                <small style={{ color: "var(--muted)" }}>elapsed</small>
              </div>
            </div>
            <div className="stat">
              <div className="k">Est. data cost</div>
              <div className="v mono">
                {projectedBytes == null
                  ? "—"
                  : projectedBytes > 1024 * 1024
                    ? (projectedBytes / 1024 / 1024).toFixed(1) + " MB"
                    : Math.round(projectedBytes / 1024) + " KB"}
              </div>
            </div>
          </>
        )}
        <div className="stat">
          <div className="k">Live pings</div>
          <div className="v mono">
            {accuracy == null ? "—" : Math.round(accuracy) + " m"}
          </div>
        </div>
      </div>

      <p className="hint">
        Keep this screen open while driving — it stays awake while sharing,
        and any pings lost to a dead spot are queued and sent automatically
        when signal returns. Data used by the driver is{" "}
        <strong style={{ color: "var(--text)" }}>zero cost</strong> — the
        operator&apos;s SIM covers it. A full shift uses under 1 MB.
      </p>

      {!running && canBroadcast(session, mustChangePassword) && (
        <button className="btn btn-block" onClick={() => {
          // Demo mode only for non-Capacitor builds
          if (!IS_CAPACITOR) {
            alert("Demo mode: Simulating GPS broadcast.\n\nIn production, the Capacitor shell provides always-on tracking.");
          }
        }}>
          {IS_CAPACITOR
            ? "Installed with always-on GPS"
            : "Run demo bus (screen lock will pause GPS)"}
        </button>
      )}

      <details className="perm-box">
        <summary className="name" style={{ fontSize: 13, cursor: "pointer" }}>
          Your permissions on this account
        </summary>
        <ul className="perm-list can" style={{ marginTop: 8 }}>
          {DRIVER_CAN.map((p) => (
            <li key={p.id}>
              {p.label} — <span className="muted">{p.detail}</span>
            </li>
          ))}
        </ul>
        <ul className="perm-list cannot">
          {DRIVER_CANNOT.map((p) => (
            <li key={p.id}>
              {p.label} — {p.detail}
            </li>
          ))}
        </ul>
        {IS_CAPACITOR && (
          <p className="hint" style={{ marginTop: 8 }}>
            <strong>Capacitor shell active:</strong> Background location enabled.
          </p>
        )}
      </details>
    </div>
  );
}

function hasVehicle(session: Session): boolean {
  return Boolean(session.vehicleId);
}

function canBroadcast(session: Session, mustChangePassword: boolean): boolean {
  return hasVehicle(session) && !mustChangePassword;
}