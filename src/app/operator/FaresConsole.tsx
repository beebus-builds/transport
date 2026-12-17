"use client";

import { useCallback, useEffect, useState } from "react";

type Fare = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  price: number;
  currency: string;
  validityMinutes: number;
  active: boolean;
};

type Ticket = {
  id: string;
  code: string;
  status: string;
  holderName: string | null;
  price: number;
  currency: string;
  productName: string;
  vehicleLabel: string | null;
  usedAt: string | null;
  createdAt: string;
};

type Stats = {
  issued24h: number;
  used24h: number;
  revenue24h: number;
  activeNow: number;
};

function validityLabel(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0)
    return `${minutes / 1440}d`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function money(price: number, currency: string): string {
  return `${currency} ${Number.isInteger(price) ? price : price.toFixed(2)}`;
}

function shortWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function FaresConsole() {
  const [fares, setFares] = useState<Fare[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [stats, setStats] = useState<Stats>({
    issued24h: 0,
    used24h: 0,
    revenue24h: 0,
    activeNow: 0,
  });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [price, setPrice] = useState("");
  const [validity, setValidity] = useState("120");
  const [formError, setFormError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [faresRes, ticketsRes] = await Promise.all([
        fetch("/api/operator/fares", { cache: "no-store" }),
        fetch("/api/operator/tickets", { cache: "no-store" }),
      ]);
      const f = await faresRes.json();
      const t = await ticketsRes.json();
      if (!faresRes.ok) throw new Error(f.error ?? "Could not load fares");
      if (Array.isArray(f.fares)) setFares(f.fares);
      if (Array.isArray(t.tickets)) setTickets(t.tickets);
      if (t.stats) setStats(t.stats);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load fares");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, 10000);
    return () => clearInterval(id);
  }, [refresh]);

  async function createFare(e: React.FormEvent) {
    e.preventDefault();
    setBusy("create");
    setFormError(null);
    try {
      const res = await fetch("/api/operator/fares", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          code: code || undefined,
          price: Number(price),
          validityMinutes: Number(validity),
          currency: "NPR",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error ?? "Could not create fare");
        return;
      }
      setName("");
      setCode("");
      setPrice("");
      setValidity("120");
      await refresh();
    } catch {
      setFormError("Network error — fare not saved");
    } finally {
      setBusy(null);
    }
  }

  async function toggleFare(fare: Fare) {
    setBusy(fare.id);
    setError(null);
    try {
      const res = await fetch("/api/operator/fares", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fareId: fare.id, active: !fare.active }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Could not update fare");
        return;
      }
      setFares((list) =>
        list.map((f) => (f.id === fare.id ? { ...f, active: !fare.active } : f))
      );
    } catch {
      setError("Network error — fare not updated");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="panel">
      <h2 className="section-title">Fares &amp; tickets</h2>
      <div className="fare-stats">
        <div className="stat">
          <div className="k">Issued 24h</div>
          <div className="v mono">{stats.issued24h}</div>
        </div>
        <div className="stat">
          <div className="k">Used 24h</div>
          <div className="v mono">{stats.used24h}</div>
        </div>
        <div className="stat">
          <div className="k">Collected</div>
          <div className="v mono">{stats.revenue24h}</div>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {!loaded && <p className="hint">Loading fares…</p>}
      {loaded && fares.length === 0 && (
        <div className="empty">No fares yet — add one below.</div>
      )}

      <div className="list">
        {fares.map((f) => (
          <div className="list-item fare-admin-item" key={f.id}>
            <div>
              <div className="name">{f.name}</div>
              <div className="meta">
                {f.code} · {money(f.price, f.currency)} · valid{" "}
                {validityLabel(f.validityMinutes)}
              </div>
            </div>
            <div className="fare-admin-actions">
              <span className={`badge ${f.active ? "on" : "off"}`}>
                {f.active ? "active" : "hidden"}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy === f.id}
                onClick={() => toggleFare(f)}
              >
                {f.active ? "Hide" : "Publish"}
              </button>
            </div>
          </div>
        ))}
      </div>

      <form onSubmit={createFare} style={{ marginTop: 12 }}>
        <h3 className="name" style={{ fontSize: 13, margin: "0 0 8px" }}>
          Add a fare
        </h3>
        <div className="fare-form-grid">
          <div className="field full">
            <label htmlFor="fare-name">Name</label>
            <input
              id="fare-name"
              className="input"
              placeholder="Single ride"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="fare-code">Code (optional)</label>
            <input
              id="fare-code"
              className="input"
              placeholder="SINGLE"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          </div>
          <div className="field">
            <label htmlFor="fare-price">Price (NPR)</label>
            <input
              id="fare-price"
              className="input"
              type="number"
              min="0"
              max="100000"
              step="0.01"
              placeholder="20"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="fare-validity">Validity (minutes)</label>
            <input
              id="fare-validity"
              className="input"
              type="number"
              min="1"
              max="10080"
              value={validity}
              onChange={(e) => setValidity(e.target.value)}
              required
            />
          </div>
        </div>
        {formError && <p className="error">{formError}</p>}
        <button
          className="btn btn-block"
          style={{ marginTop: 8 }}
          disabled={busy === "create"}
        >
          {busy === "create" ? "Adding…" : "Add fare"}
        </button>
      </form>

      {tickets.length > 0 && (
        <>
          <h3 className="name" style={{ fontSize: 13, margin: "16px 0 8px" }}>
            Recent tickets
          </h3>
          <div className="list">
            {tickets.slice(0, 12).map((t) => (
              <div className="list-item" key={t.id}>
                <div>
                  <div className="name mono" style={{ letterSpacing: ".06em" }}>
                    {t.code}
                  </div>
                  <div className="meta">
                    {t.productName} · {money(t.price, t.currency)}
                    {t.vehicleLabel ? ` · ${t.vehicleLabel}` : ""} ·{" "}
                    {shortWhen(t.usedAt ?? t.createdAt)}
                  </div>
                </div>
                <span className={`badge ${t.status === "active" ? "on" : "off"}`}>
                  {t.status}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
