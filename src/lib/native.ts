// Native (Capacitor) helpers, used when Transport runs inside the
// Android/iOS shell instead of a browser tab.
//
// Everything Capacitor is loaded with dynamic import() so the plain web
// bundle never downloads the native bridge chunks: on the web
// isNativeApp() is false and none of these functions run. The shell
// injects window.Capacitor into every page it loads (including the
// remote production pages), which is what isNativeApp() checks.

import type { BackgroundGeolocationPlugin } from "@capacitor-community/background-geolocation";

/**
 * Native Preferences keys shared between the remote app and the local
 * Capacitor offline fallback page (mobile-www/offline.html). The two load
 * from different origins, so localStorage cannot bridge them — Preferences
 * is the native, origin-independent bridge for the driver offline queue.
 */
export const DRIVER_CONFIG_PREF = "transport_driver_config_v1";
export const DRIVER_RECORDING_PREF = "transport_driver_recording_v1";
export const DRIVER_QUEUE_PREF_PREFIX = "transport_driver_queue_v1:";

/** Read a native Preferences string (null on web or any failure). */
export async function nativePrefGet(key: string): Promise<string | null> {
  if (!isNativeApp()) return null;
  try {
    const { Preferences } = await import("@capacitor/preferences");
    const { value } = await Preferences.get({ key });
    return value ?? null;
  } catch {
    return null;
  }
}

/** Write a native Preferences string (no-op on web). */
export async function nativePrefSet(key: string, value: string): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { Preferences } = await import("@capacitor/preferences");
    await Preferences.set({ key, value });
  } catch {
    /* best effort — localStorage remains the web-side source */
  }
}

/** Remove a native Preferences key (no-op on web). */
export async function nativePrefRemove(key: string): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { Preferences } = await import("@capacitor/preferences");
    await Preferences.remove({ key });
  } catch {
    /* best effort */
  }
}

type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
};

export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return cap?.isNativePlatform?.() === true;
}

/** Tactile tap feedback on START/STOP in the native app. Fire-and-forget. */
export async function nativeHaptic(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { Haptics, ImpactStyle } = await import("@capacitor/haptics");
    await Haptics.impact({ style: ImpactStyle.Medium });
  } catch {
    /* haptics unavailable on this device — cosmetic only */
  }
}

export type NativePostResult = {
  status: number;
  retryAfterMs: number | null;
};

function retryAfterMs(headers: Record<string, string> | undefined): number | null {
  if (!headers) return null;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === "retry-after");
  const raw = key ? headers[key] : undefined;
  const seconds = raw != null ? Number(raw) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * POST one position ping through Capacitor's native HTTP stack and
 * return the HTTP status (plus Retry-After, if the server sent one).
 * Native requests are not throttled when the WebView is backgrounded
 * (Android throttles WebView fetch after a few minutes), and they carry
 * the WebView's session cookie, so auth works exactly like the fetch
 * path. Throws on network-level failures.
 */
export async function nativePostPositions(bodyJson: string): Promise<NativePostResult> {
  const { CapacitorHttp } = await import("@capacitor/core");
  const res = await CapacitorHttp.post({
    url: `${window.location.origin}/api/positions`,
    headers: { "Content-Type": "application/json" },
    data: JSON.parse(bodyJson) as unknown,
    connectTimeout: 15_000,
    readTimeout: 15_000,
  });
  return {
    status: res.status,
    retryAfterMs: retryAfterMs(
      res.headers as Record<string, string> | undefined
    ),
  };
}

export type NativeWatchCallbacks = {
  onPosition: (lat: number, lng: number, accuracy: number | null) => void;
  onError: (message: string) => void;
};

/**
 * Start background location watching via
 * @capacitor-community/background-geolocation. With a backgroundMessage
 * set, updates keep arriving with the app backgrounded / screen locked
 * (Android shows the FGS notification; iOS uses the location background
 * mode). Returns the watcher id for stopBackgroundWatch().
 */
export async function startBackgroundWatch(
  cb: NativeWatchCallbacks
): Promise<string> {
  const { registerPlugin } = await import("@capacitor/core");
  const bg = registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");
  return bg.addWatcher(
    {
      backgroundTitle: "Transport is broadcasting",
      backgroundMessage:
        "Your bus position is being shared with riders. Open Transport and tap STOP to end your shift.",
      requestPermissions: true,
      stale: false,
      // Our send() already throttles to 10s / 8m movement; don't filter twice.
      distanceFilter: 0,
    },
    (position, error) => {
      if (error) {
        cb.onError(
          error.code === "NOT_AUTHORIZED"
            ? "Location permission needed — enable it for Transport in Settings, then tap START again"
            : `GPS error — ${error.message || "unknown"}`
        );
        return;
      }
      if (!position) return;
      cb.onPosition(position.latitude, position.longitude, position.accuracy);
    }
  );
}

export async function stopBackgroundWatch(id: string): Promise<void> {
  const { registerPlugin } = await import("@capacitor/core");
  const bg = registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");
  await bg.removeWatcher({ id });
}
