"use client";

import { useEffect, useRef, useState } from "react";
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

export default function DriverAppCapacitor({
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
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (queueRef.current === null) {
    queueRef.current = loadQueue();
  }

  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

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

      if (res.status === 429) return; // wait for next flush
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

    queueRef.current?.push({ body, ts });
    while (queueRef.current!.length > QUEUE_MAX || (queueRef.current!.length > 0 && ts - queueRef.current![0].ts > QUEUE_MAX_AGE_MS)) {
      queueRef.current!.shift();
    }
    persistQueue();
    setAccuracy(acc);
    flushQueue();
  };

  const startBackgroundLocation = () => {
    if (!IS_CAPACITOR) {
      alert("Capacitor shell required for background GPS");
      return;
    }

    const Geolocation = (window as any).Capacitor.Plugins.Geolocation;

    // Request background permission on iOS
    Geolocation.checkPermissions().then((status: any) => {
      if (status.location === "denied") {
        alert("Please enable location permissions in Settings");
        return;
      }
      if (status.location === "granted" && status.background === "denied") {
        alert("Please enable 'Precise Location' → 'Allow all the time' in Settings");
      }
    });

    Geolocation.watchPosition(
      {
        enableBackgroundLocation: true,
        intervals: 10_000, // Android: minimum background interval
        distanceFilter: 8, // meters
      },
      (position: any) => {
        if (!runningRef.current) return;
        send(position.coords.latitude, position.coords.longitude, position.coords.accuracy);
        setStatus("on");
        setStatusText("Sharing · live");
      },
      (error: any) => {
        console.error("Location error:", error);
        setStatus("err");
        setStatusText("GPS error — check permissions");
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
        if (!runningRef.current) return;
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
    if (!IS_CAPACITOR) {
      if (watchId.current != null) {
        navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      }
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

    // Stop background location on Android
    if (IS_CAPACITOR) {
      const App = (window as any).Capacitor.Plugins.App;
      await App.stopBackgroundTask?.();
    }
  }

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwBusy(true);
    setPwError(null);
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPwError(data.error ?? "Could not change password");
        setPwBusy(false);
        return;
      }
      window.location.href = "/driver";
    } catch {
      setPwError("Network error");
      setPwBusy(false);
    }
  };

  const elapsed = startedAt ? (now - startedAt) / 1000 : 0;
  const projectedBytes = elapsed > 45 && bytes > 0 ? (bytes / elapsed) * (8 * 3600) : null;

  return (
    <div className="driver">
      {/* ... same JSX as before but using Capacitor location */}
    </div>
  );
}