import Link from "next/link";
import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";

const roles = [
  {
    icon: "🚌",
    title: "Riders",
    href: "/commuter",
    text: "See every bus in the city move in real time. Know when yours arrives instead of waiting blind.",
  },
  {
    icon: "🧭",
    title: "Drivers",
    href: "/driver",
    text: "Open the app, tap Start, drive. No map, no forms, no data cost — the operator's SIM covers it.",
  },
  {
    icon: "📊",
    title: "Operators",
    href: "/operator",
    text: "Watch the whole fleet on one map. Live positions, on-time data, and ridership insights.",
  },
];

export default async function Home() {
  const session = await getSession();

  return (
    <>
      <TopBar session={session} />
      <main>
        <section className="hero container">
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
            </Link>
            <Link href="/login" className="btn">
              Operator sign in
            </Link>
          </div>
        </section>

        <section className="container" style={{ paddingBottom: 80 }}>
          <div className="grid grid-3">
            {roles.map((r) => (
              <Link key={r.title} href={r.href} className="card role-card">
                <div className="icon">{r.icon}</div>
                <h3>{r.title}</h3>
                <p>{r.text}</p>
                <span className="muted" style={{ fontSize: 14, fontWeight: 600 }}>
                  Open →
                </span>
              </Link>
            ))}
          </div>

          <div className="card mt-6" style={{ padding: 26 }}>
            <h2 style={{ margin: "0 0 12px", fontSize: 18 }}>
              Why it works where other bus apps fail
            </h2>
            <div className="grid grid-3">
              <div>
                <div className="muted" style={{ fontSize: 12, letterSpacing: ".08em" }}>
                  DATA COST
                </div>
                <div style={{ fontSize: 26, fontWeight: 800 }}>~5 MB</div>
                <div className="hint">per bus, per month. Less than one photo.</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12, letterSpacing: ".08em" }}>
                  HARDWARE
                </div>
                <div style={{ fontSize: 26, fontWeight: 800 }}>$0</div>
                <div className="hint">the driver&apos;s phone is the sensor.</div>
              </div>
              <div>
                <div className="muted" style={{ fontSize: 12, letterSpacing: ".08em" }}>
                  DRIVER EFFORT
                </div>
                <div style={{ fontSize: 26, fontWeight: 800 }}>1 tap</div>
                <div className="hint">open, start, drive. that&apos;s it.</div>
              </div>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
