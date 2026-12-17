import Link from "next/link";
import { ArrowRight } from "lucide-react";
import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";
import { publicLiveBuses } from "@/lib/db";

const roles = [
  {
    title: "Riders",
    href: "/commuter",
    text: "See every bus in the city move in real time. Know when yours arrives instead of waiting blind.",
    cta: "Commuter map",
  },
  {
    title: "Drivers",
    href: "/driver",
    text: "Open the app, tap Start, drive. No map, no forms, no data cost — the operator's SIM covers it.",
    cta: "Driver app",
  },
  {
    title: "Operators",
    href: "/operator",
    text: "Watch the whole fleet on one map. Live positions, on-time data, and ridership insights.",
    cta: "Operator console",
  },
];

const facts = [
  { v: "~5 MB", k: "Data per bus, per month", hint: "Less than one photo." },
  { v: "$0", k: "Hardware", hint: "The driver's phone is the sensor." },
  { v: "1 tap", k: "Driver effort", hint: "Open, start, drive." },
];

type BoardBus = { label: string; ageSeconds: number };

export default async function Home() {
  const session = await getSession();

  // The board on the right is the real public feed — same query the
  // commuter map polls. If the database is unreachable it just says so.
  let board: BoardBus[] = [];
  let boardOk = true;
  try {
    const rows = await publicLiveBuses();
    board = rows
      .map((r) => ({
        label: String(r.label),
        ageSeconds: Number(r.age_seconds ?? 9999),
      }))
      .filter((b) => b.ageSeconds < 900)
      .sort((a, b) => a.ageSeconds - b.ageSeconds)
      .slice(0, 5);
  } catch {
    boardOk = false;
  }

  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kathmandu",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());

  return (
    <>
      <TopBar session={session} />
      <main id="main-content">
        <section className="hero container">
          <div className="hero-grid">
            <div>
              <span className="hero-kicker">Live bus tracking</span>
              <h1>
                Every bus in the city, <em>live on the map.</em>
              </h1>
              <p className="lead">
                A free platform connecting commuters to the buses that carry
                them. Drivers broadcast from the phone already in their
                pocket. Operators see the whole network. Riders never wait
                blind again.
              </p>
              <div className="actions">
                <Link href="/commuter" className="btn btn-primary">
                  Find a bus
                </Link>
                <Link href="/login" className="text-link">
                  Operator sign in
                </Link>
              </div>
            </div>

            <Link
              href="/commuter"
              className="hero-board-link"
              aria-label="Open the live bus map"
            >
              <div className="board">
                <div className="board-head">
                  <span>Live departures</span>
                  <span className="clock">{clock} NPT</span>
                </div>
                <div className="board-cols" aria-hidden="true">
                  <span>Bus</span>
                  <span />
                  <span>Status</span>
                  <span className="r">Updated</span>
                </div>
                {!boardOk ? (
                  <p className="board-empty">
                    Live feed is unavailable right now. The bus map shows the
                    same feed.
                  </p>
                ) : board.length === 0 ? (
                  <p className="board-empty">
                    No buses are reporting right now — the board fills up as
                    drivers start their shifts.
                  </p>
                ) : (
                  board.map((b) => {
                    const fresh = b.ageSeconds < 15;
                    return (
                      <div
                        key={b.label}
                        className={"dep-row" + (fresh ? "" : " stale-row")}
                      >
                        <span
                          className={
                            "line-badge" + (fresh ? "" : " stale")
                          }
                        >
                          {b.label}
                        </span>
                        <span>
                          <span className="label" style={{ display: "block" }}>
                            {b.label}
                          </span>
                          <span className="sub" style={{ display: "block" }}>
                            {b.ageSeconds < 10
                              ? "reporting now"
                              : `reported ${Math.round(b.ageSeconds)}s ago`}
                          </span>
                        </span>
                        <span className="state">
                          {fresh ? "Live" : "Stale"}
                        </span>
                        <span>
                          <span className="eta-v" style={{ display: "block" }}>
                            {b.ageSeconds < 10
                              ? "now"
                              : `${Math.round(b.ageSeconds)}s`}
                          </span>
                          <span className="eta-u" style={{ display: "block" }}>
                            {b.ageSeconds < 10 ? "" : "ago"}
                          </span>
                        </span>
                      </div>
                    );
                  })
                )}
                <span className="board-foot">
                  See every bus on the map <ArrowRight size={15} aria-hidden="true" />
                </span>
              </div>
            </Link>
          </div>
        </section>

        <section className="container" aria-label="Who Transport is for">
          <div className="roles">
            {roles.map((r, i) => (
              <Link key={r.title} href={r.href} className="role-col">
                <span className="num">0{i + 1}</span>
                <h2>{r.title}</h2>
                <p>{r.text}</p>
                <span className="go">
                  {r.cta} <ArrowRight size={15} aria-hidden="true" />
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="container facts" aria-labelledby="facts-heading">
          <h2 id="facts-heading">Why it works where other bus apps fail</h2>
          <div className="facts-grid">
            {facts.map((f) => (
              <div className="fact" key={f.k}>
                <div className="v">{f.v}</div>
                <div className="k">{f.k}</div>
                <p className="hint">{f.hint}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <footer className="site-footer">
        <div className="container">
          <span>Transport — every bus, live.</span>
          <span>
            <Link href="/commuter">Commuter</Link>
            {" · "}
            <Link href="/driver">Driver</Link>
            {" · "}
            <Link href="/operator">Operator</Link>
            {" · "}
            <Link href="/privacy">Privacy</Link>
          </span>
        </div>
      </footer>
    </>
  );
}
