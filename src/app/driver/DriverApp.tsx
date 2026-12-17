"use client";

import { useEffect, useRef, useState } from "react";
import type { Session } from "@/lib/auth";
import { DRIVER_CAN, DRIVER_CANNOT } from "@/lib/permissions";
import {
  isNativeApp,
  nativeHaptic,
  nativePostPositions,
  startBackgroundWatch,
  stopBackgroundWatch,
} from "@/lib/native";

const SEND_EVERY_MS = 10_000;
const MIN_MOVE_M = 8;
const KEEPALIVE_MS = 60_000;
const OVERHEAD = 250;

// Offline queue for positions that couldn't be sent
const QUEUE_KEY_PREFIX = "transport-position-queue-v1";
const QUEUE_MAX = 300;
const QUEUE_MAX_AGE_MS = 15 * 60_000;
const FLUSH_RETRY_MS = 15_000;

type QueuedPing = { body: string; ts: number };

type PostResult = { status: number; retryAfterMs: number | null };

function loadQueue(key: string): QueuedPing[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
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
  // True inside the Android/iOS shell: drives the UI labels, while
  // isNativeRef is the copy async callbacks (watchers, flush) can trust.
  const [isNative, setIsNative] = useState(false);
  const isNativeRef = useRef(false);

  const watchId = useRef<number | null>(null);
  const lastQueuedAt = useRef(0);
  const lastQueuedPos = useRef<{ lat: number; lng: number } | null>(null);
  const seq = useRef(0);
  const tripId = useRef<string | null>(null);
  const runningRef = useRef(false);
  const queueRef = useRef<QueuedPing[] | null>(null);
  const locationWatchId = useRef<string | null>(null);
  const pwTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushInFlight = useRef(false);
  const flushRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAfterUntil = useRef(0);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const queueKey = `${QUEUE_KEY_PREFIX}:${session.uid}`;

  if (queueRef.current === null) {
    queueRef.current = loadQueue(queueKey);
  }

  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  useEffect(() => {
    setMustChangePassword(Boolean(session.mustChangePassword));
  }, [session]);

  useEffect(() => {
    const native = isNativeApp();
    isNativeRef.current = native;
    setIsNative(native);
  }, []);

  const persistQueue = () => {
    const q = queueRef.current ?? [];
    try {
      localStorage.setItem(queueKey, JSON.stringify(q));
    } catch {}
    setQueued(q.length);
  };

  // Native shell: send via CapacitorHttp — Android throttles WebView fetch
  // once the app is backgrounded, native HTTP is not throttled. The
  // session cookie rides along either way.
  const postPing = async (body: string): Promise<PostResult> => {
    if (isNativeRef.current) return nativePostPositions(body);
    const res = await fetch("/api/positions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    });
    const retryAfterS = Number(res.headers.get("Retry-After"));
    return {
      status: res.status,
      retryAfterMs:
        Number.isFinite(retryAfterS) && retryAfterS > 0
          ? retryAfterS * 1000
          : null,
    };
  };

  const scheduleFlush = (ms: number) => {
    if (flushRetryTimer.current) clearTimeout(flushRetryTimer.current);
    flushRetryTimer.current = setTimeout(() => {
      flushRetryTimer.current = null;
      void flushRef.current();
    }, Math.min(Math.max(ms, 2_000), 30_000));
  };

  // Drain the queue oldest-first. Offline/failed requests leave the queue
  // intact; 429 backs off by Retry-After instead of spinning; permanently
  // rejected pings are dropped so one bad body can't block the backlog.
  const flushQueue = async () => {
    const q = queueRef.current;
    if (!q || q.length === 0) return;
    if (flushInFlight.current) return;
    if (Date.now() < retryAfterUntil.current) return;

    flushInFlight.current = true;
    try {
      while (q.length > 0) {
        const now = Date.now();
        while (q.length > 0 && now - q[0].ts > QUEUE_MAX_AGE_MS) {
          q.shift();
          persistQueue();
        }
        if (q.length === 0) break;

        const head = q[0];
        let result: PostResult;
        try {
          result = await postPing(head.body);
        } catch {
          // Network error / offline: keep the ping and wait for the next
          // GPS fix, `online`, or the periodic retry.
          break;
        }

        // CapacitorHttp can resolve with status 0 on a network failure.
        if (!Number.isFinite(result.status) || result.status <= 0) break;

        if (result.status === 429) {
          const wait = result.retryAfterMs ?? 5_000;
          retryAfterUntil.current = Date.now() + wait;
          scheduleFlush(wait);
          break;
        }

        if (result.status === 408 || result.status >= 500) {
          scheduleFlush(10_000);
          break;
        }

        if (result.status >= 200 && result.status < 300) {
          q.shift();
          setPings((n) => n + 1);
          setBytes((b) => b + head.body.length + OVERHEAD);
          persistQueue();
          continue;
        }

        if (result.status === 401) {
          // Session revoked/expired: none of these will ever be accepted.
          q.length = 0;
          persistQueue();
          break;
        }

        if (result.status === 403) {
          // Operator hasn't assigned a bus / password change still pending.
          // Keep the queue and try again later.
          scheduleFlush(30_000);
          break;
        }

        // Other 4xx (invalid payload): retrying can never succeed.
        q.shift();
        persistQueue();
      }
    } finally {
      flushInFlight.current = false;
    }
  };

  flushRef.current = flushQueue;

  // Replay whatever is queued when connectivity returns, when the tab/app
  // becomes visible, and on a slow timer for long dead zones where no new
  // GPS callback arrives. Also picks up pings left by a closed/reloaded page.
  useEffect(() => {
    const retry = () => {
      if (navigator.onLine === false) return;
      void flushRef.current();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        if (runningRef.current) void acquireWakeLock();
        retry();
      }
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisible);
    const interval = setInterval(retry, FLUSH_RETRY_MS);
    retry();
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
      if (flushRetryTimer.current) clearTimeout(flushRetryTimer.current);
    };
  }, []);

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

  // Native shell: background-geolocation watcher (foreground service on
  // Android, location background mode on iOS) so pings keep flowing with
  // the screen locked — the web path below pauses when the screen sleeps.
  const startBackgroundLocation = async () => {
    try {
      const id = await startBackgroundWatch({
        onPosition: (lat, lng, acc) => {
          if (!runningRef.current) return;
          send(lat, lng, acc);
        },
        onError: (message) => {
          if (!runningRef.current) return;
          setStatus("err");
          setStatusText(message);
        },
      });
      locationWatchId.current = id;
      if (runningRef.current) {
        setStatus("on");
        setStatusText("Sharing · live (background GPS on)");
      }
    } catch (e) {
      setStatus("err");
      setStatusText(
        "Background GPS unavailable — " +
          (e instanceof Error ? e.message : "unknown error")
      );
    }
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

  async function acquireWakeLock() {
    if (isNativeRef.current) return;
    try {
      if (document.visibilityState !== "visible") return;
      wakeLock.current = await navigator.wakeLock?.request("screen");
    } catch {
      /* unsupported / denied — sharing still works */
    }
  }

  function releaseWakeLock() {
    wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
  }

  async function start() {
    runningRef.current = true;
    setRunning(true);
    setStartedAt(Date.now());
    setStatus("on");
    setStatusText("Starting GPS…");
    void nativeHaptic();
    void acquireWakeLock();
    // Don't let a slow/absent network delay GPS: start the watcher now and
    // let the shift record / queued replay catch up in the background.
    void beginShift();
    void flushQueue();

    if (isNativeRef.current) {
      void startBackgroundLocation();
    } else {
      startBrowserLocation();
    }
  }

  async function stop() {
    void nativeHaptic();
    if (!isNativeRef.current && watchId.current != null) {
      navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
    }

    runningRef.current = false;
    setRunning(false);
    setStatus("idle");
    setStatusText("Stopped");
    releaseWakeLock();

    // Best-effort final flush
    await flushQueue();
    const id = tripId.current;
    tripId.current = null;
    if (id) {
      await fetch("/api/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", tripId: id }),
      }).catch(() => {});
    }

    if (isNativeRef.current && locationWatchId.current) {
      try {
        await stopBackgroundWatch(locationWatchId.current);
      } catch {
        /* watcher already gone — nothing to remove */
      }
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
          {vehicleLabel}{isNative && " (native app)"}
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
        {isNative
          ? "In the app, sharing keeps running with the screen locked. Any pings lost to a dead spot are queued and sent automatically when signal returns. "
          : "Keep this screen open while driving — it stays awake while sharing, and any pings lost to a dead spot are queued and sent automatically when signal returns. "}
        Data used by the driver is{" "}
        <strong style={{ color: "var(--text)" }}>zero cost</strong> — the
        operator&apos;s SIM covers it. A full shift uses under 1 MB.
      </p>

      {!running && canBroadcast(session, mustChangePassword) && (
        <button className="btn btn-block" onClick={() => {
          // Demo mode only on the web build
          if (!isNative) {
            alert("Demo mode: Simulating GPS broadcast.\n\nIn production, the Capacitor shell provides always-on tracking.");
          }
        }}>
          {isNative
            ? "Native app — background GPS stays on with the screen locked"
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
        {isNative && (
          <p className="hint" style={{ marginTop: 8 }}>
            <strong>Native app:</strong> background location is on — your
            position keeps broadcasting while the screen is locked, for as
            long as your shift is running.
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