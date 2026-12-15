"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Session } from "@/lib/auth";
import LogoutButton from "./LogoutButton";

const NAV = [
  { href: "/commuter", label: "Commuter" },
  { href: "/driver", label: "Driver" },
  { href: "/operator", label: "Operator" },
];

export default function TopBar({ session }: { session: Session | null }) {
  const pathname = usePathname();

  return (
    <header className="topbar">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <div className="topbar-inner">
        <Link href="/" className="brand" aria-label="Transport — home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 21s-7-5.5-7-11a7 7 0 1 1 14 0c0 5.5-7 11-7 11Z" />
              <circle cx="12" cy="10" r="2.6" fill="currentColor" stroke="none" />
            </svg>
          </span>
          Transport
        </Link>
        <nav aria-label="Primary">
          {NAV.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={active ? "active" : undefined}
                aria-current={active ? "page" : undefined}
              >
                {item.label}
              </Link>
            );
          })}
          {session ? (
            <>
              <span className="user-name" title={session.name}>
                {session.name}
              </span>
              <LogoutButton />
            </>
          ) : (
            <Link href="/login" className="btn btn-primary" style={{ minHeight: 44 }}>
              Sign in
            </Link>
          )}
        </nav>
      </div>
    </header>
  );
}
