"use client";

import { useEffect, useRef, useState } from "react";
import { isNativeApp } from "@/lib/native";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "transport-pwa-dismissed-at";
const DISMISS_FOR_MS = 30 * 24 * 3600 * 1000; // snooze the install banner for 30 days

function installDismissedRecently(): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY));
    return !!at && Date.now() - at < DISMISS_FOR_MS;
  } catch {
    return false;
  }
}

function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIOS(): boolean {
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    // iPadOS 13+ reports as macOS; multi-touch is the tell.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/**
 * Registers the service worker (production only) and renders the two
 * banners a PWA needs: install (or iOS "Add to Home Screen" instructions,
 * since Safari never fires beforeinstallprompt) and "new version ready".
 */
export default function PwaManager() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [standalone, setStandalone] = useState(true);
  const [installDismissed, setInstallDismissed] = useState(true);
  const [updateWaiting, setUpdateWaiting] = useState(false);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const waitingWorker = useRef<ServiceWorker | null>(null);
  const expectingReload = useRef(false);

  useEffect(() => {
    // Inside the Android/iOS shell there is nothing to install (the user
    // already has the app) and a service worker must not get between the
    // WebView and the live server — skip PWA install/update machinery.
    if (isNativeApp()) {
      setStandalone(true);
      return;
    }
    setStandalone(isStandalone());
    setIos(isIOS());
    setInstallDismissed(installDismissedRecently());

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setStandalone(true);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    let cleanupRegistration: (() => void) | undefined;
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/" })
        .then((reg) => {
          registration.current = reg;
          if (reg.waiting && navigator.serviceWorker.controller) {
            waitingWorker.current = reg.waiting;
            setUpdateWaiting(true);
          }
          reg.addEventListener("updatefound", () => {
            const worker = reg.installing;
            if (!worker) return;
            worker.addEventListener("statechange", () => {
              // "installed" + an existing controller = an update, not first install.
              if (worker.state === "installed" && navigator.serviceWorker.controller) {
                waitingWorker.current = worker;
                setUpdateWaiting(true);
              }
            });
          });
        })
        .catch(() => {});

      const onControllerChange = () => {
        if (expectingReload.current) window.location.reload();
      };
      navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

      // An installed app can sit open for days; ask the server for a new
      // worker whenever the driver/rider comes back to it.
      const onVisible = () => {
        if (document.visibilityState === "visible") {
          registration.current?.update().catch(() => {});
        }
      };
      document.addEventListener("visibilitychange", onVisible);

      cleanupRegistration = () => {
        navigator.serviceWorker.removeEventListener(
          "controllerchange",
          onControllerChange
        );
        document.removeEventListener("visibilitychange", onVisible);
      };
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      cleanupRegistration?.();
    };
  }, []);

  async function install() {
    if (!deferred) return;
    await deferred.prompt().catch(() => {});
    const choice = await deferred.userChoice.catch(() => null);
    setDeferred(null);
    if (choice?.outcome !== "accepted") dismissInstall();
  }

  function dismissInstall() {
    setInstallDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      /* private mode — the in-memory flag still hides it this session */
    }
  }

  function applyUpdate() {
    expectingReload.current = true;
    waitingWorker.current?.postMessage({ type: "SKIP_WAITING" });
    // Fallback in case controllerchange never fires (worker already gone).
    setTimeout(() => {
      if (expectingReload.current) window.location.reload();
    }, 3000);
  }

  const showInstall = !standalone && !installDismissed && (deferred !== null || ios);
  const showUpdate = updateWaiting && !updateDismissed;
  if (!showInstall && !showUpdate) return null;

  return (
    <div className="pwa-stack">
      {showUpdate && (
        <div className="pwa-banner" role="status">
          <div className="pwa-text">
            <strong>New version available</strong>
            <span>Refresh to get the latest Transport.</span>
          </div>
          <div className="pwa-actions">
            <button className="btn btn-primary" onClick={applyUpdate}>
              Refresh
            </button>
            <button
              className="btn pwa-dismiss"
              aria-label="Dismiss update"
              onClick={() => setUpdateDismissed(true)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {showInstall && (
        <div className="pwa-banner" role="status">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="pwa-icon" src="/icons/icon-192.png" alt="" width="40" height="40" />
          <div className="pwa-text">
            <strong>Install Transport</strong>
            <span>
              {deferred ? (
                "Live buses on your home screen — works offline too."
              ) : (
                <>
                  Tap <strong>Share</strong> → <strong>Add to Home Screen</strong> to
                  install.
                </>
              )}
            </span>
          </div>
          <div className="pwa-actions">
            {deferred && (
              <button className="btn btn-primary" onClick={install}>
                Install
              </button>
            )}
            <button
              className="btn pwa-dismiss"
              aria-label="Dismiss install prompt"
              onClick={dismissInstall}
            >
              ×
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
