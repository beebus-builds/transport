"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Ticket } from "lucide-react";

type Fare = {
  id: string;
  operatorId: string;
  operatorName: string;
  operatorSlug: string;
  code: string;
  name: string;
  description: string | null;
  price: number;
  currency: string;
  validityMinutes: number;
};

type MyTicket = {
  code: string;
  productName: string;
  operatorName: string;
  price: number;
  currency: string;
  status: "active" | "used" | "expired" | "cancelled";
  validFrom: string;
  validUntil: string;
  usedAt?: string | null;
  holderName?: string | null;
};

const STORE_KEY = "transport-tickets-v1";
const DEMO_STORE_KEY = "transport-tickets-v1"; // same key; kept named for clarity

function loadTickets(): MyTicket[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORE_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (t): t is MyTicket =>
        !!t && typeof t === "object" && typeof (t as MyTicket).code === "string"
    );
  } catch {
    return [];
  }
}

function saveTickets(tickets: MyTicket[]) {
  try {
    localStorage.setItem(DEMO_STORE_KEY, JSON.stringify(tickets.slice(0, 20)));
  } catch {
    /* private mode — tickets remain in memory for this tab */
  }
}

function money(price: number, currency: string): string {
  return `${currency} ${Number.isInteger(price) ? price : price.toFixed(2)}`;
}

function validityLabel(minutes: number): string {
  if (minutes >= 1440 && minutes % 1440 === 0)
    return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} min`;
}

function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function FaresPanel() {
  const [fares, setFares] = useState<Fare[]>([]);
  const [faresLoaded, setFaresLoaded] = useState(false);
  const [faresError, setFaresError] = useState<string | null>(null);
  const [myTickets, setMyTickets] = useState<MyTicket[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [holderName, setHolderName] = useState("");
  const [holderPhone, setHolderPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [buyError, setBuyError] = useState<string | null>(null);
  const [justIssued, setJustIssued] = useState<MyTicket | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refreshStatuses = useCallback(async (tickets: MyTicket[]) => {
    if (tickets.length === 0) return;
    const updated = await Promise.all(
      tickets.map(async (t) => {
        try {
          const res = await fetch(
            `/api/tickets?code=${encodeURIComponent(t.code)}`,
            { cache: "no-store" }
          );
          if (!res.ok) return t;
          const data = await res.json();
          const s = data.ticket;
          if (!s) return t;
          return {
            ...t,
            status: s.status as MyTicket["status"],
            validUntil: s.validUntil ?? t.validUntil,
            usedAt: s.usedAt ?? null,
          };
        } catch {
          return t;
        }
      })
    );
    setMyTickets(updated);
    saveTickets(updated);
  }, []);

  const loadFares = useCallback(async () => {
    setFaresError(null);
    try {
      const res = await fetch("/api/fares", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load fares");
      setFares(Array.isArray(data.fares) ? data.fares : []);
    } catch {
      setFaresError("Couldn't load fares. Check your connection and try again.");
    } finally {
      setFaresLoaded(true);
    }
  }, []);

  useEffect(() => {
    const stored = loadTickets();
    setMyTickets(stored);
    void loadFares();
    void refreshStatuses(stored);
  }, [loadFares, refreshStatuses]);

  async function refreshAll() {
    setRefreshing(true);
    await Promise.all([loadFares(), refreshStatuses(myTickets)]);
    setRefreshing(false);
  }

  async function buy(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId || busy) return;
    setBusy(true);
    setBuyError(null);
    try {
      const res = await fetch("/api/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: selectedId,
          holderName: holderName.trim() || undefined,
          holderPhone: holderPhone.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBuyError(data.error ?? "Could not issue ticket");
        return;
      }
      const t = data.ticket as MyTicket;
      const next = [t, ...myTickets];
      setMyTickets(next);
      saveTickets(next);
      setJustIssued(t);
      setSelectedId(null);
      setHolderName("");
      setHolderPhone("");
    } catch {
      setBuyError("Network error — ticket not issued.");
    } finally {
      setBusy(false);
    }
  }

  const selectedFare = fares.find((f) => f.id === selectedId) ?? null;

  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: 12,
        }}
      >
        <p className="hint" style={{ margin: 0 }}>
          Reserve a ticket here, pay the conductor when you board, then show
          the code to the driver.
        </p>
        <button
          type="button"
          className="icon-btn"
          onClick={refreshAll}
          disabled={refreshing}
          aria-label="Refresh fares and ticket status"
          title="Refresh fares and ticket status"
        >
          <RefreshCw size={16} className={refreshing ? "spinning" : undefined} />
        </button>
      </div>

      {justIssued && (
        <div className="ticket-card active" role="status">
          <div className="ticket-card-head">
            <span className="ticket-card-title">
              <Ticket size={15} aria-hidden="true" /> Ticket ready
            </span>
            <span className="badge on">active</span>
          </div>
          <div className="ticket-code">{justIssued.code}</div>
          <div className="hint" style={{ margin: 0 }}>
            {justIssued.productName} · {money(justIssued.price, justIssued.currency)} ·
            valid until {when(justIssued.validUntil)}. Pay the conductor on
            board and show this code to the driver.
          </div>
        </div>
      )}

      <h2 className="section-title" style={{ marginTop: 16 }}>
        Fare board
      </h2>
      {faresError && <p className="error">{faresError}</p>}
      {!faresLoaded && <p className="hint">Loading fares…</p>}
      {faresLoaded && fares.length === 0 && (
        <p className="empty">No fares published yet.</p>
      )}

      <div className="fare-list">
        {fares.map((f) => {
          const chosen = selectedId === f.id;
          return (
            <div
              key={f.id}
              className={"list-item list-item-col fare-card" + (chosen ? " chosen" : "")}
            >
              <div className="fare-top">
                <div>
                  <div className="name">{f.name}</div>
                  <div className="meta">
                    {f.operatorName} · {f.code} · valid {validityLabel(f.validityMinutes)}
                  </div>
                  {f.description && <div className="meta">{f.description}</div>}
                </div>
                <div className="fare-price">{money(f.price, f.currency)}</div>
              </div>
              {!chosen ? (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    setSelectedId(f.id);
                    setBuyError(null);
                    setJustIssued(null);
                  }}
                  style={{ alignSelf: "flex-start" }}
                >
                  Get ticket
                </button>
              ) : (
                <form onSubmit={buy} className="fare-form">
                  <p className="hint" style={{ margin: 0 }}>
                    {f.name} — {money(f.price, f.currency)}. Pay the conductor
                    when you board.
                  </p>
                  <div className="row-actions" style={{ flexWrap: "wrap" }}>
                    <input
                      className="input"
                      style={{ flex: "1 1 150px", minHeight: 38, fontSize: 14 }}
                      placeholder="Your name (optional)"
                      aria-label="Your name"
                      value={holderName}
                      onChange={(e) => setHolderName(e.target.value)}
                      maxLength={80}
                    />
                    <input
                      className="input"
                      style={{ flex: "1 1 150px", minHeight: 38, fontSize: 14 }}
                      placeholder="Phone (optional)"
                      aria-label="Phone number"
                      type="tel"
                      value={holderPhone}
                      onChange={(e) => setHolderPhone(e.target.value)}
                      maxLength={30}
                    />
                  </div>
                  {buyError && <p className="error">{buyError}</p>}
                  <div className="row-actions">
                    <button
                      type="submit"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                    >
                      {busy ? "Issuing…" : "Issue ticket"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setSelectedId(null);
                        setBuyError(null);
                      }}
                      disabled={busy}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          );
        })}
      </div>

      {selectedFare && (
        <p className="hint" style={{ marginTop: 8 }}>
          Selected: {selectedFare.name} · {money(selectedFare.price, selectedFare.currency)}
        </p>
      )}

      {myTickets.length > 0 && (
        <>
          <h2 className="section-title" style={{ marginTop: 20 }}>
            My tickets
          </h2>
          <div className="ticket-list">
            {myTickets.map((t) => (
              <div
                key={t.code}
                className={
                  "ticket-card " +
                  (t.status === "active" ? "active" : "inactive")
                }
              >
                <div className="ticket-card-head">
                  <span className="ticket-card-title">{t.productName}</span>
                  <span
                    className={
                      "badge " +
                      (t.status === "active"
                        ? "on"
                        : t.status === "used"
                          ? ""
                          : "off")
                    }
                  >
                    {t.status}
                  </span>
                </div>
                <div className="ticket-code">{t.code}</div>
                <div className="meta">
                  {t.operatorName} · {money(t.price, t.currency)} ·{" "}
                  {t.status === "used" && t.usedAt
                    ? `used ${when(t.usedAt)}`
                    : `valid until ${when(t.validUntil)}`}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
