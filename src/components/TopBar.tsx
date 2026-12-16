"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bus, LayoutDashboard, Navigation } from "lucide-react";
import type { Session } from "@/lib/auth";
import LogoutButton from "./LogoutButton";

const NAV = [
  { href: "/commuter", label: "Commuter", Icon: Bus },
  { href: "/driver", label: "Driver", Icon: Navigation },
  { href: "/operator", label: "Operator", Icon: LayoutDashboard },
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
          <span className="dot" aria-hidden="true" />
          Transport
        </Link>
        <nav aria-label="Primary">
          {NAV.map(({ Icon, ...item }) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={active ? "active" : undefined}
                aria-current={active ? "page" : undefined}
              >
                <Icon size={16} className="nav-icon" aria-hidden="true" />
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
