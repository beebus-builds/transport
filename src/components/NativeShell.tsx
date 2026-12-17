"use client";

import { useEffect } from "react";
import { isNativeApp } from "@/lib/native";

/**
 * Native-shell chrome: hides the splash screen once the (remote) web app
 * has loaded and paints the status bar to match the app background.
 * Renders nothing and does nothing on the web — the Capacitor imports
 * are dynamic and guarded by isNativeApp().
 */
export default function NativeShell() {
  useEffect(() => {
    if (!isNativeApp()) return;
    let cancelled = false;
    (async () => {
      try {
        const { SplashScreen } = await import("@capacitor/splash-screen");
        const { StatusBar, Style } = await import("@capacitor/status-bar");
        if (cancelled) return;
        await StatusBar.setStyle({ style: Style.Light });
        await StatusBar.setBackgroundColor({ color: "#080b10" }).catch(() => {});
        await SplashScreen.hide();
      } catch {
        /* splash auto-hides are configured in capacitor.config.ts as a
           fallback; a failure here only means the splash lingers briefly */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
