import Link from "next/link";
import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";

function BusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
      <path d="M4 11h16" />
      <path d="M12 4v7" />
      <circle cx="7.5" cy="14.5" r="0.6" fill="currentColor" />
      <circle cx="16.5" cy="14.5" r="0.6" fill="currentColor" />
      <path d="M7 18v2M17 18v2M6 20h2M16 20h2" />
    </svg>
  );
}

function CompassIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" />
      <circle cx="12" cy="12" r="0.6" fill="currentColor" />
    </svg>
  );
}

function ChartIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3v16a2 2 0 0 0 2 2h16" />
      <path d="M7 15v3M12 10v8M17 6v12" />
    </svg>
  );
}

const roles = [
  {
    Icon: BusIcon,
    kicker: "For riders",
    title: "Riders",
    href: "/commuter",
    text: "See every bus in the city move in real time. Know when yours arrives instead of waiting blind.",
    cta: "Track a bus",
  },
  {
    Icon: CompassIcon,
    kicker: "For drivers",
    title: "Drivers",
    href: "/driver",
    text: "Open the app, tap Start, drive. No map, no forms, no data cost — the operator's SIM covers it.",
    cta: "Open driver app",
  },
  {
    Icon: ChartIcon,
    kicker: "For operators",
    title: "Operators",
    href: "/operator",
    text: "Watch the whole fleet on one map. Live positions, on-time data, and ridership insights.",
    cta: "Open operator console",
  },
];

const stats = [
  { k: "Data cost", v: "~5 MB", hint: "per bus, per month. Less than one photo." },
  { k: "Hardware", v: "$0", hint: "The driver's phone is the sensor." },
  { k: "Driver effort", v: "1 tap", hint: "Open, start, drive. That's it." },
];

const steps = [
  {
    title: "Driver taps Start",
    text: "The phone already in the driver's pocket broadcasts a tiny GPS ping every 10 seconds — no extra device, no mount, no setup.",
  },
  {
    title: "Everyone sees the same truth",
    text: "Positions land in one shared core. Operators watch the cockpit view; riders see the public map. Driver to core to everyone — one way, always fresh.",
  },
  {
    title: "Riders stop waiting blind",
    text: "Live ETAs from where you actually are, plus an alert when your bus is a few minutes away. Installs like an app, straight from the browser.",
  },
];

export default async function Home() {
  const session = await getSession();

  return (
    <>
      <TopBar session={session} />
      <main id="main-content">
        <section className="hero container">
          <span className="hero-badge">
            <span className="dot" aria-hidden="true" />
            Live · Free · No app store needed
          </span>
          <h1>
            Every bus in the city,
            <br />
            <em>live on the map.</em>
          </h1>
          <p>
            A free platform connecting commuters to the buses that carry them.
            Drivers broadcast from the phone already in their pocket. Operators
            see the whole network. Riders never wait blind again.
          </p>
          <div className="actions">
            <Link href="/commuter" className="btn btn-primary">
              Find a bus
              <span aria-hidden="true">→</span>
            </Link>
            <Link href="/login" className="btn">
              Operator sign in
            </Link>
          </div>
        </section>

        <section className="container" aria-label="Who uses Transport" style={{ paddingBottom: 24 }}>
          <div className="grid grid-3">
            {roles.map(({ Icon, ...r }) => (
              <Link key={r.title} href={r.href} className="card role-card">
                <div className="icon">
                  <Icon />
                </div>
                <span className="role-kicker">{r.kicker}</span>
                <h3>{r.title}</h3>
                <p>{r.text}</p>
                <span className="role-cta">
                  {r.cta}
                  <span className="arrow" aria-hidden="true">→</span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section className="container how-section" aria-labelledby="how-heading">
          <h2 id="how-heading">How it works</h2>
          <p className="lead">
            Three surfaces, one shared data core — built so the cheapest phone
            in the fleet is the only sensor you will ever need.
          </p>
          <div className="grid grid-3">
            {steps.map((s, i) => (
              <div key={s.title} className="how-step">
                <span className="step-num" aria-hidden="true">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </div>
            ))}
          </div>

          <div className="card stats-band">
            <h2>Why it works where other bus apps fail</h2>
            <p className="sub">
              Most live-bus systems die on hardware costs and driver friction.
              This one is designed around neither.
            </p>
            <div className="stat-band-grid">
              {stats.map((s) => (
                <div className="stat-band-item" key={s.k}>
                  <div className="k">{s.k}</div>
                  <div className="v">{s.v}</div>
                  <div className="hint">{s.hint}</div>
                </div>
              ))}
            </div>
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
          </span>
        </div>
      </footer>
    </>
  );
}
