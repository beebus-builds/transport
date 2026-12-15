"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export default function LogoutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  return (
    <button
      className="btn"
      style={{ padding: "8px 14px" }}
      onClick={onClick}
      disabled={busy}
    >
      {busy ? "…" : "Sign out"}
    </button>
  );
}
