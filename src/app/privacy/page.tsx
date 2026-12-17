import type { Metadata } from "next";
import Link from "next/link";
import TopBar from "@/components/TopBar";
import { getSession } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Privacy policy — Transport",
  description:
    "What Transport collects (driver and rider location, accounts), why, and how to get your data deleted.",
};

// Static, public policy. The Android/iOS apps link here from the store
// listings (Play Console requires a privacy policy URL for apps that
// collect location; App Store Connect requires one for all apps).
export default async function PrivacyPage() {
  const session = await getSession();

  return (
    <>
      <TopBar session={session} />
      <main id="main-content" className="container" style={{ maxWidth: 760, padding: "32px 16px 64px" }}>
        <p className="muted" style={{ fontSize: 12, letterSpacing: ".1em" }}>TRANSPORT</p>
        <h1 style={{ fontSize: 32, margin: "6px 0 8px" }}>Privacy policy</h1>
        <p className="muted">Last updated: December 2026.</p>

        <h2>What Transport is</h2>
        <p>
          Transport shows live bus positions so riders know when their bus is
          coming. Bus drivers broadcast their phone&apos;s position while a
          shift is running; riders and operators see those positions on a map.
        </p>

        <h2>Location data</h2>
        <ul>
          <li>
            <strong>Drivers:</strong> while you tap <em>START</em> and a shift
            is running, your phone sends its GPS position (latitude, longitude
            and accuracy), roughly every 10 seconds, to our servers. In the
            Android/iOS app this continues in the background with the screen
            locked. When you tap <em>STOP</em>, broadcasting ends immediately
            and no further location is collected. Location is never collected
            outside a running shift.
          </li>
          <li>
            <strong>Riders (commuters):</strong> if you tap “Notify me when a
            bus is close”, your browser/app asks for your location and stores
            it with an anonymous push subscription so we can tell you when a
            bus is near. Without that opt-in, riders use Transport without an
            account and without sharing location.
          </li>
          <li>
            Position history is kept so operators can review shifts and data
            usage. A bus&apos;s latest position and label (never the
            driver&apos;s name) are shown publicly to riders.
          </li>
        </ul>

        <h2>Accounts</h2>
        <p>
          Operators and drivers sign in with an email and password. Passwords
          are stored only as salted scrypt hashes — never in plain text. We
          store your name, email, role, the bus you are assigned to, and
          sign-in/session metadata needed to keep you signed in (an
          httpOnly session cookie, valid 30 days). Driver accounts are created
          by their operator; there is no public self-registration and no
          advertising or tracking identifiers.
        </p>

        <h2>Push notifications</h2>
        <p>
          Rider alerts use standard Web Push (or the operating
          system&apos;s push channel in the mobile apps). The subscription
          endpoint is stored with your rider location purely to decide when
          to alert you; dead subscriptions are deleted automatically.
        </p>

        <h2>Map tiles and service providers</h2>
        <p>
          Maps are rendered with MapLibre and OpenFreeMap/OSM tiles; tile
          servers receive your IP address and the tiles you request, as any
          web server does. The app is hosted on Vercel and its database on
          Neon Postgres. These providers process requests only to operate
          the service.
        </p>

        <h2>What we do not do</h2>
        <ul>
          <li>No sale or sharing of personal data for advertising.</li>
          <li>No ad trackers, analytics SDKs, or device fingerprinting.</li>
          <li>No location collection from riders except the nearby-bus alert opt-in above.</li>
        </ul>

        <h2>Retention and deletion</h2>
        <p>
          Operators can deactivate driver accounts (sign-in is blocked and
          live sessions revoked immediately; the account record is retained
          for shift history). To request deletion of an account or of your
          data, ask your operator or contact the Transport operator of your
          service. Rider push subscriptions can be removed at any time by
          turning off alerts in the app.
        </p>

        <h2>Children</h2>
        <p>
          Transport is a general-audience transit tool. Accounts are issued
          to adult drivers and operators by their company; the rider view
          requires no account.
        </p>

        <h2>Changes</h2>
        <p>
          If this policy changes materially we will update this page and its
          date above.
        </p>

        <p style={{ marginTop: 32 }}>
          <Link href="/" className="text-link">Back to Transport</Link>
        </p>
      </main>
    </>
  );
}
