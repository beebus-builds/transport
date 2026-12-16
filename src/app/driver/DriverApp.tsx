"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Database,
  Navigation,
  Play,
  RadioTower,
  Square,
  Timer,
} from "lucide-react";
import type { Session } from "@/lib/auth";
import { DRIVER_CAN, DRIVER_CANNOT } from "@/lib/permissions";

const SEND_EVERY_MS = 10_000;
const MIN_MOVE_M = 8;
const KEEPALIVE_MS = 60_000;
const OVERHEAD = 250; // approx HTTP/TLS bytes per request

// Offline queue: pings that cannot be delivered are persisted and replayed
// in order when connectivity returns. Entries older than 15 min are useless
// for a live map and are dropped rather than replayed.
const QUEUE_KEY = "transport-position-queue-v1";
const QUEUE_MAX = 300;
const QUEUE_MAX_AGE_MS = 15 * 60_000;

type QueuedPing = { body: string; ts: number };

function loadQueue(): QueuedPing[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is QueuedPing =>
        !!p && typeof p.body === "string" && typeof p.ts === "number"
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
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  const watchId = useRef<number | null>(null);
  const demoTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastQueuedAt = useRef(0);
  const lastQueuedPos = useRef<{ lat: number; lng: number } | null>(null);
  const seq = useRef(0);
  const tripId = useRef<string | null>(null);
  const runningRef = useRef(false);
  const flushing = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeLock = useRef<WakeLockSentinel | null>(null);

  // Lazily restored once (localStorage does not exist during SSR).
  const queueRef = useRef<QueuedPing[] | null>(null);
  if (queueRef.current === null) {
    queueRef.current = loadQueue();
  }

  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  const persistQueue = useCallback(() => {
    const q = queueRef.current ?? [];
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
    } catch {
      /* storage full/blocked — in-memory queue still works this session */
    }
    setQueued(q.length);
  }, []);

  // Deliver queued pings oldest-first. A 429 means the server token bucket
  // is exhausted: keep the queue intact and retry after Retry-After instead
  // of discarding positions (the live tick simply waits its turn).
  const flushQueue = useCallback(async () => {
    if (flushing.current) return;
    const q = queueRef.current;
    if (!q || q.length === 0) return;
    flushing.current = true;
    try {
      while (q.length > 0) {
        const head = q[0];
        if (Date.now() - head.ts > QUEUE_MAX_AGE_MS) {
          q.shift();
          continue;
        }
        let res: Response;
        try {
          res = await fetch("/api/positions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: head.body,
            keepalive: true,
          });
        } catch {
          if (runningRef.current) {
            setStatus("err");
            setStatusText("No signal — retrying");
          }
          break;
        }
        if (res.status === 429) {
          const retryAfterS = Number(res.headers.get("Retry-After")) || 5;
          if (retryTimer.current) clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(
            () => void flushQueue(),
            Math.min(Math.max(retryAfterS * 1000, 2000), 30000)
          );
          break;
        }
        if (!res.ok) {
          if (runningRef.current) {
            setStatus("err");
            setStatusText("No signal — retrying");
          }
          break;
        }
        q.shift();
        setPings((n) => n + 1);
        setBytes((b) => b + head.body.length + OVERHEAD);
        if (runningRef.current) setStatus("on");
        persistQueue();
      }
    } finally {
      flushing.current = false;
      persistQueue();
    }
  }, [persistQueue]);

  const send = useCallback(
    (lat: number, lng: number, acc: number | null) => {
      seq.current += 1;
      const ts = Date.now();
      const body = JSON.stringify({
        lat: Number(lat.toFixed(5)),
        lng: Number(lng.toFixed(5)),
        accuracy: acc,
        seq: seq.current,
        tripId: tripId.current,
        ts,
      });
      const q = queueRef.current;
      if (q) {
        q.push({ body, ts });
        // Prune stale entries and cap the queue, oldest first.
        while (q.length > QUEUE_MAX || (q.length > 0 && ts - q[0].ts > QUEUE_MAX_AGE_MS)) {
          q.shift();
        }
        persistQueue();
      }
      setAccuracy(acc);
      void flushQueue();
    },
    [flushQueue, persistQueue]
  );

  // Keep the screen awake while sharing so the OS does not suspend GPS/JS
  // when the driver pockets the phone with the screen on… it still suspends
  // on lock (see README) — this removes the idle-timeout case.
  const acquireWakeLock = useCallback(async () => {
    try {
      if (document.visibilityState !== "visible") return;
      wakeLock.current = await navigator.wakeLock?.request("screen");
    } catch {
      /* not supported / denied — sharing still works */
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
  }, []);

  const onPosition = useCallback(
    (pos: GeolocationPosition) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const acc = Number.isFinite(pos.coords.accuracy)
        ? pos.coords.accuracy
        : null;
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
      setStatusText("Sharing · live");
      send(lat, lng, acc);
    },
    [send]
  );

  async function beginShift() {
    try {
      const res = await fetch("/api/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start" }),
      });
      const data = await res.json();
      if (res.ok && data.tripId) tripId.current = data.tripId;
    } catch {
      // the shift record is optional; tracking still works without it
    }
  }

  async function start() {
    runningRef.current = true;
    setRunning(true);
    setStartedAt(Date.now());
    setStatus("on");
    setStatusText("Starting GPS…");
    void acquireWakeLock();
    void flushQueue(); // anything left over from a previous session
    await beginShift();

    if (!("geolocation" in navigator)) {
      setStatus("err");
      setStatusText("No GPS on this device");
      return;
    }

    watchId.current = navigator.geolocation.watchPosition(
      onPosition,
      (e) => {
        setStatus("err");
        setStatusText(
          e.code === 1 ? "Location permission denied" : "GPS unavailable"
        );
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
  }

  async function stop() {
    if (watchId.current != null) {
      navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
    }
    if (demoTimer.current) {
      clearInterval(demoTimer.current);
      demoTimer.current = null;
    }
    runningRef.current = false;
    setRunning(false);
    setStatus("idle");
    setStatusText("Stopped");
    releaseWakeLock();
    if (retryTimer.current) clearTimeout(retryTimer.current);
    // Best-effort final flush so queued pings land before the trip closes.
    void flushQueue();

    const id = tripId.current;
    tripId.current = null;
    if (id) {
      await fetch("/api/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", tripId: id }),
      }).catch(() => {});
    }
  }

  function startDemo() {
    runningRef.current = true;
    setRunning(true);
    setStartedAt(Date.now());
    setStatus("on");
    setStatusText("Demo bus (simulated)");
    const baseLat = 27.7172;
    const baseLng = 85.324;
    let t = 0;
    void send(baseLat, baseLng, 5);
    demoTimer.current = setInterval(() => {
      t += 0.0009;
      void send(
        baseLat + Math.sin(t * 3) * 0.006,
        baseLng + Math.cos(t * 2) * 0.008,
        5
      );
    }, SEND_EVERY_MS);
  }

  // Replay any leftover queue on mount, flush immediately when connectivity
  // returns, and re-acquire the wake lock when the driver comes back to the
  // app (the OS releases it automatically on screen lock).
  useEffect(() => {
    void flushQueue();
    const onOnline = () => void flushQueue();
    const onVisible = () => {
      if (document.visibilityState === "visible" && runningRef.current) {
        void acquireWakeLock();
        void flushQueue();
      }
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      if (watchId.current != null) {
        navigator.geolocation.clearWatch(watchId.current);
      }
      if (demoTimer.current) clearInterval(demoTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      wakeLock.current?.release().catch(() => {});
    };
  }, [acquireWakeLock, flushQueue]);

  // Handover gates, mirrored by the server (403 on /api/positions and
  // /api/shift): no broadcasting with a temporary password still in place,
  // and none without a bus assigned by the operator.
  const mustChangePassword = Boolean(session.mustChangePassword);
  const hasVehicle = Boolean(session.vehicleId);
  const canBroadcast = hasVehicle && !mustChangePassword;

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
      // Cookie was reissued at the new session_version — reload so the
      // server-rendered session (and the START gate) picks it up.
      window.location.href = "/driver";
    } catch {
      setPwError("Network error");
      setPwBusy(false);
    }
  }

  const elapsed = startedAt ? (now - startedAt) / 1000 : 0;
  const projectedBytes =
    elapsed > 45 && bytes > 0 ? (bytes / elapsed) * (8 * 3600) : null;

  return (
    <main className="driver" id="main-content">
      <div className="driver-head">
        <div className="vehicle-label">{vehicleLabel}</div>
        <h1>{session.name}</h1>
      </div>

      {mustChangePassword && (
        <form onSubmit={changePassword} className="notice-box">
          <div className="name">Set your own password first</div>
          <p className="hint" style={{ margin: 0 }}>
            Your operator handed you a temporary password. Replace it now —
            broadcasting stays locked until you do, and your old sessions stop
            working the moment you change it.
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

      {!hasVehicle && !mustChangePassword && (
        <div className="notice-box">
          <div className="name">No bus assigned yet</div>
          <p className="hint" style={{ margin: 0 }}>
            Your account is active, but your operator has not assigned a bus
            to you. You can sign in, but GPS broadcasting needs an assigned
            bus — ask your operator to assign one from the operator console.
          </p>
        </div>
      )}

      {!canBroadcast && running && (
        <div className="notice-box">
          <div className="name">Waiting for GPS</div>
          <p className="hint" style={{ margin: 0 }}>
            {mustChangePassword
              ? "Set your password before broadcasting."
              : !hasVehicle
                ? "No vehicle assigned."
                : "Location permission is required."}
          </p>
        </div>
      )}

      <div
        className={`driver-status ${status === "on" ? "is-on" : status === "err" ? "is-err" : ""}`}
        role="status"
        aria-live="polite"
      >
        <span className="big-icon" aria-hidden="true">
          <RadioTower size={24} />
        </span>
        <span>
          <span className="st-title" style={{ display: "block" }}>
            {statusText}
          </span>
          <span className="st-sub" style={{ display: "block" }}>
            {vehicleLabel}
            {queued > 0 ? ` · ${queued} ping${queued === 1 ? "" : "s"} queued` : ""}
            {accuracy != null ? ` · GPS ±${Math.round(accuracy)} m` : ""}
          </span>
        </span>
      </div>

      {running && startedAt && (
        <div className="stat-row">
          <div className="stat">
            <div className="k">
              <Timer size={14} aria-hidden="true" /> Shift duration
            </div>
            <div className="v mono">
              {Math.floor(elapsed / 3600)}h {Math.floor((elapsed % 3600) / 60)}m{" "}
              <small style={{ color: "var(--muted)" }}>elapsed</small>
            </div>
          </div>
          <div className="stat">
            <div className="k">
              <Database size={14} aria-hidden="true" /> Est. data cost
            </div>
            <div className="v mono">
              {projectedBytes == null
                ? "—"
                : projectedBytes > 1024 * 1024
                  ? (projectedBytes / 1024 / 1024).toFixed(1) + " MB"
                  : Math.round(projectedBytes / 1024) + " KB"}
            </div>
          </div>
        </div>
      )}

      <button
        className={`big-btn ${running ? "stop" : ""}`}
        onClick={running ? stop : start}
        disabled={!running && !canBroadcast}
        aria-pressed={running}
        aria-label={running ? "Stop broadcasting your location" : "Start broadcasting your location"}
      >
        {running ? (
          <>
            <Square size={24} aria-hidden="true" fill="currentColor" />
            STOP
          </>
        ) : (
          <>
            <Play size={26} aria-hidden="true" fill="currentColor" />
            START
          </>
        )}
      </button>

      <div className="stat-row">
        <div className="stat">
          <div className="k">
            <Activity size={14} aria-hidden="true" /> Pings sent
          </div>
          <div className="v mono">{pings}</div>
        </div>
        <div className="stat">
          <div className="k">
            <Database size={14} aria-hidden="true" /> Data used
          </div>
          <div className="v mono">
            {(bytes / 1024).toFixed(1)}
            <small> KB</small>
          </div>
        </div>
        <div className="stat">
          <div className="k">
            <Navigation size={14} aria-hidden="true" /> GPS accuracy
          </div>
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

      {!running && canBroadcast && (
        <button className="btn btn-block" onClick={startDemo}>
          Run a demo bus instead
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
      </details>
    </main>
  );
}
