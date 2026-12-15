import Link from "next/link";
import type { Session } from "@/lib/auth";
import LogoutButton from "./LogoutButton";

export default function TopBar({ session }: { session: Session | null }) {
  return (
    <header className="topbar">
      <Link href="/" className="brand">
        <span className="dot" />
        Transport
      </Link>
      <nav>
        <Link href="/commuter">Commuter</Link>
        <Link href="/driver">Driver</Link>
        <Link href="/operator">Operator</Link>
        {session ? (
          <>
            <span className="muted" style={{ fontSize: 13, padding: "0 6px" }}>
              {session.name}
            </span>
            <LogoutButton />
          </>
        ) : (
          <Link
            href="/login"
            className="btn btn-primary"
            style={{ padding: "8px 14px" }}
          >
            Sign in
          </Link>
        )}
      </nav>
    </header>
  );
}
