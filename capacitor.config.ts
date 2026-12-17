import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Native shell for Transport (Android + iOS).
 *
 * The app itself is a Next.js server app (API routes, auth cookies, Neon
 * Postgres), so it cannot be statically exported. Instead the native
 * WebView loads the deployed web app — same model as Capacitor "live
 * reload", pointed at production:
 *
 *   - Web deploys (Vercel) update the mobile apps instantly, no rebuild.
 *   - Native plugins (background geolocation, splash, haptics, native
 *     HTTP) are still available to the remote pages via the Capacitor
 *     bridge, which is injected into every page the WebView loads.
 *   - `mobile-www/` is the local fallback: `index.html` is only shown if
 *     the server URL is ever removed, and `offline.html` (server.errorPath)
 *     is shown when the remote app cannot be reached.
 *
 * To point the apps at a different deployment (own domain, staging):
 *   CAPACITOR_SERVER_URL=https://your-domain.example npx cap sync
 * then rebuild. The URL is baked into android/ios at sync time
 * (capacitor.config.json), so re-run sync after changing it.
 *
 * appId is permanent once an app is published (Play Store / App Store
 * identity). Change it BEFORE first submission only.
 */
const SERVER_URL =
  process.env.CAPACITOR_SERVER_URL ??
  "https://transport-bibash-poudel-s-projects.vercel.app";

const serverHost = new URL(SERVER_URL).hostname;

const config: CapacitorConfig = {
  appId: "com.beebus.transport",
  appName: "Transport",
  webDir: "mobile-www",
  backgroundColor: "#080b10",
  server: {
    url: SERVER_URL,
    cleartext: SERVER_URL.startsWith("http://"),
    errorPath: "offline.html",
    // Only the app's own origin may navigate inside the WebView; anything
    // else (external links) opens in the system browser.
    allowNavigation: [serverHost],
  },
  android: {
    allowMixedContent: false,
    // Recommended by @capacitor-community/background-geolocation: stops
    // location callbacks halting after ~5 minutes in the background.
    useLegacyBridge: true,
  },
  ios: {
    contentInset: "always",
    limitsNavigationsToAppBoundDomains: false,
    backgroundColor: "#080b10",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 0,
      launchAutoHide: false,
      backgroundColor: "#080b10",
      androidSplashResourceName: "splash",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
      iosSpinnerStyle: "small",
      splashFullScreen: true,
      splashImmersive: true,
    },
    StatusBar: {
      backgroundColor: "#080b10",
    },
    // Patching window.fetch would reroute every API call through the
    // native layer for no benefit — position pings opt in explicitly via
    // CapacitorHttp.post() in DriverApp (native HTTP is not throttled
    // when the WebView is backgrounded; fetch is).
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
