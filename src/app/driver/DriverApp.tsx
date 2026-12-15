"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@/lib/auth";

const SEND_EVERY_MS = 10_000;
const MIN_MOVE_M = 8;
const KEEPALIVE_MS = 60_000;
const OVERHEAD = 250; // approx HTTP/TLS bytes per request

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

  const watchId = useRef<number | null>(null);
  const demoTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastSent = useRef(0);
  const lastPos = useRef<{ lat: number; lng: number } | null>(null);
  const seq = useRef(0);
  const tripId = useRef<string | null>(null);

  useEffect(() => {
    if (!startedAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt]);

  const send = useCallback(async (lat: number, lng: number, acc: number | null) => {
    seq.current += 1;
    const body = JSON.stringify({
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
      accuracy: acc,
      seq: seq.current,
      tripId: tripId.current,
      ts: Date.now(),
    });

    try {
      const res = await fetch("/api/positions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      });
      // Server asked us to slow down — not an error, just skip this tick.
      if (res.status === 429) return;
      if (!res.ok) throw new Error("HTTP " + res.status);
      lastSent.current = Date.now();
      lastPos.current = { lat, lng };
      setPings((n) => n + 1);
      setBytes((b) => b + body.length + OVERHEAD);
      setAccuracy(acc);
      setStatus("on");
    } catch {
      setStatus("err");
      setStatusText("No signal — retrying");
    }
  }, []);

  const onPosition = useCallback(
    (pos: GeolocationPosition) => {
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      const acc = Number.isFinite(pos.coords.accuracy)
        ? pos.coords.accuracy
        : null;
      const t = Date.now();

      if (t - lastSent.current < SEND_EVERY_MS) return;
      if (lastPos.current) {
        const moved = haversine(lastPos.current.lat, lastPos.current.lng, lat, lng);
        if (moved < MIN_MOVE_M && t - lastSent.current < KEEPALIVE_MS) return;
      }

      setStatusText("Sharing · live");
      void send(lat, lng, acc);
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
    setRunning(true);
    setStartedAt(Date.now());
    setStatus("on");
    setStatusText("Starting GPS…");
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
    setRunning(false);
    setStatus("idle");
    setStatusText("Stopped");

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

  useEffect(() => {
    return () => {
      if (watchId.current != null) {
        navigator.geolocation.clearWatch(watchId.current);
      }
      if (demoTimer.current) clearInterval(demoTimer.current);
    };
  }, []);

  const elapsed = startedAt ? (now - startedAt) / 1000 : 0;
  const projectedBytes =
    elapsed > 45 && bytes > 0 ? (bytes / elapsed) * (8 * 3600) : null;

  return (
    <div className="driver">
      <div>
        <div className="muted" style={{ fontSize: 12, letterSpacing: ".1em" }}>
          {vehicleLabel}
        </div>
        <h1 style={{ margin: "6px 0 0", fontSize: 22 }}>
          {session.name}
        </h1>
      </div>

      <div className={`pill ${status === "on" ? "on" : status === "err" ? "err" : ""}`}>
        <span className="dot" />
        {statusText}
      </div>

      <button
        className={`big-btn ${running ? "stop" : ""}`}
        onClick={running ? stop : start}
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
        <div className="stat">
          <div className="k">Projected shift</div>
          <div className="v mono">
            {projectedBytes == null
              ? "—"
              : projectedBytes > 1024 * 1024
                ? (projectedBytes / 1024 / 1024).toFixed(1) + " MB"
                : Math.round(projectedBytes / 1024) + " KB"}
          </div>
        </div>
        <div className="stat">
          <div className="k">Accuracy</div>
          <div className="v mono">
            {accuracy == null ? "—" : Math.round(accuracy) + " m"}
          </div>
        </div>
      </div>

      <p className="hint">
        Keep this screen open while driving. Data used by the driver is{" "}
        <strong style={{ color: "var(--text)" }}>zero cost</strong> — the
        operator&apos;s SIM covers it. A full shift uses under 1 MB.
      </p>

      {!running && (
        <button className="btn btn-block" onClick={startDemo}>
          Run a demo bus instead
        </button>
      )}
    </div>
  );
}
