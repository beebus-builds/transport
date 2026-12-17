"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  DRIVER_CONFIG_PREF,
  DRIVER_RECORDING_PREF,
  nativePrefRemove,
} from "@/lib/native";

const DRIVER_CONFIG_KEY = "transport-driver-offline-config-v1";
const DRIVER_RECORDING_KEY = "transport-driver-recording-v1";

export default function LogoutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    await fetch("/api/auth/logout", { method: "POST" });
    // Stop the offline recorder from recording under the signed-out driver's
    // profile on a shared device.
    try {
      localStorage.removeItem(DRIVER_CONFIG_KEY);
      localStorage.removeItem(DRIVER_RECORDING_KEY);
    } catch {}
    await Promise.all([
      nativePrefRemove(DRIVER_CONFIG_PREF),
      nativePrefRemove(DRIVER_RECORDING_PREF),
    ]);
    router.push("/");
    router.refresh();
  }

  return (
    <button
      className="btn"
      onClick={onClick}
      disabled={busy}
    >
      {busy ? "…" : "Sign out"}
    </button>
  );
}
