# Transport mobile apps (Android APK/AAB + iOS)

Transport ships as native apps via **Capacitor**, generated into `android/`
and `ios/` in this repo. Both apps load the deployed web app
(`https://transport-bibash-poudel-s-projects.vercel.app`) in a WebView and
add native behaviour on top:

- **Background GPS for drivers** — `@capacitor-community/background-geolocation`
  keeps broadcasting with the screen locked (Android foreground service of
  type `location`, iOS `location` background mode), and position pings are
  sent through `CapacitorHttp` (native HTTP) because Android throttles
  WebView `fetch` in the background. See `src/lib/native.ts` and
  `src/app/driver/DriverApp.tsx`.
- Splash screen + status bar (`src/components/NativeShell.tsx`), haptics on
  START/STOP, an offline fallback **driver recorder** (`mobile-www/offline.html`
  + `mobile-www/offline-driver.js`), and the PWA install banner/service worker
  are disabled inside the shell (`src/components/PwaManager.tsx`).
- **Offline recording without signal:** when the remote server cannot be
  reached at all (cold start in a dead zone), the shell shows the bundled
  recorder instead of a blank error page. It reads the driver config and
  writes GPS fixes to a local queue in Capacitor `Preferences`
  (`@capacitor/preferences`), then hands off to the live `/driver?resume=1`
  page when the network returns so the queued pings replay in order. The
  same recorder is precached as `/offline-driver.html` by the PWA service
  worker for browser installs. Older native builds without the Preferences
  plugin still use the recorder with local-only storage until rebuilt after
  `npx cap sync`.

## Consequences of the remote-URL design — read this first

- **Web deploys update the mobile apps instantly.** Push to Vercel and every
  installed app shows the new version on next launch. No store rebuild.
- The apps need internet to load the live Next.js app (there is no bundled
  copy of the server app - it has API routes and a database, so it cannot be
  statically exported). The bundled offline recorder still captures GPS
  fixes locally without signal and replays them once the live app is back.
- The server URL is baked into the native projects at `cap sync` time
  (`capacitor.config.json`). Change domain →
  `CAPACITOR_SERVER_URL=https://your-domain npx cap sync` → rebuild →
  re-upload. The default in `capacitor.config.ts` is the live Vercel URL.
- **App IDs are permanent after first publication.** Android
  `com.beebus.transport`, iOS bundle ID `com.beebus.transport` (set in
  Xcode project). Change them only *before* first submission.

## Prerequisites

| | Android | iOS |
|---|---|---|
| Machine | Windows/macOS/Linux | **macOS only** (Xcode) for a local build; or use the GitHub Actions macOS workflow |
| JDK | **21** (Capacitor 9 toolchains require it; JDK 17 will fail the build) | — |
| SDK | Android SDK platform 37 (`platforms;android-37.0`, `build-tools;37.0.0`) | Xcode 16+, CocoaPods/SPM via `npx cap sync ios` |
| Accounts | Google Play Console ($25 one-off) | Apple Developer Program ($99/yr) |

On this machine JDK 21 is at `C:\Android\jdk-21.0.13.1+2` and the SDK at
`C:\Android\Sdk`; set `JAVA_HOME` to the JDK 21 path before building.

## Android

### Signing (do this once)

```bash
npm run mobile:keystore   # creates android/upload-keystore.jks + android/keystore.properties
```

Both files are **git-ignored**. They are your Google Play *upload key*:
back them up (password manager + offline copy). If you lose them you cannot
ship updates until Google support resets the key after identity checks.
The passwords live in `android/keystore.properties` — never commit that
file. `android/app/build.gradle` reads it when present; without it, release
builds are unsigned (fine for local install tests, not for Play).

With Play App Signing (recommended, on by default), Google holds the final
app-signing key and you sign uploads with the key above.

### Build

```bash
npm run android:apk     # signed release APK  -> android/app/build/outputs/apk/release/app-release.apk
npm run android:aab     # signed release AAB  -> android/app/build/outputs/bundle/release/app-release.aab
npm run android:debug   # debug APK (any device, no signing setup)
```

- **Play Store uploads require the `.aab`**, not the APK.
- The `.apk` is for direct install/sideloading and testing:
  `adb install android/app/build/outputs/apk/release/app-release.apk`.
- Every Play upload needs a higher `versionCode` (and usually bumped
  `versionName`) in `android/app/build.gradle`.
- `.github/workflows/android.yml` builds the same artifacts on GitHub;
  add `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` and
  `ANDROID_KEY_ALIAS` repo secrets to get signed CI builds.

### Permissions in the release APK (verified)

`INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_COARSE_LOCATION`,
`ACCESS_FINE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`,
`FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `POST_NOTIFICATIONS`
(the last five come from the background-geolocation plugin's manifest;
background location is declared in the app manifest). Target SDK 37,
min SDK 26.

### Publish to Google Play — checklist

1. **Play Console** (one-off $25): create app `Transport`, package name
   `com.beebus.transport`, category *Travel & local* (or *Navigation*),
   free.
2. **Store listing**: title `Transport — every bus, live`; short/full
   descriptions below; icon `store-assets/icon-512.png`; feature graphic
   `store-assets/feature-graphic.png` (regenerate:
   `node scripts/gen-store-assets.mjs`); at least 2 phone screenshots —
   `store-assets/screenshot-home.png` and `screenshot-driver.png`
   (1080×2400, from the emulator smoke test) can be used as-is; a
   commuter-map shot with live buses is a good third.
3. **Privacy policy URL**: `https://transport-bibash-poudel-s-projects.vercel.app/privacy`
   (already in the app — deploy the web app so it is live before submitting).
4. **Content rating** questionnaire: travel/navigation app, no violence/
   gambling/ads; users interact (drivers/operators signed in) — answer
   truthfully per questionnaire.
5. **Data safety** section — declare:
   - *Location*: approximate + precise, **collected** (driver broadcast
     during shifts; rider location only if they opt in to nearby-bus
     alerts), used for *App functionality* (and *Analytics*? no — keep to
     app functionality), **not shared** with third parties, encrypted in
     transit, deletion: users can request via their operator / turning off
     alerts; accounts deactivate on request.
   - *Personal info*: name, email address (account) — collected, app
     functionality, not shared, encrypted in transit.
   - No data sold, no ads.
6. **Background location declaration** (Play scrutinises this — the form
   asks for a demo video in many cases). Suggested justification:

   > Transport is a live bus-tracking platform. Drivers tap START to begin
   > a shift; their phone broadcasts the bus's GPS position roughly every
   > 10 seconds so the operator can see the fleet and riders can see when
   > their bus will arrive. Broadcasting must continue with the app in the
   > background and the screen locked — that is the core purpose of the
   > app, and a foreground service with a persistent notification shows
   > while it runs. Location is collected only while a shift the driver
   > explicitly started is running; tapping STOP (or the shift ending)
   > stops collection immediately. No location is collected outside a
   > running shift, and rider location is only collected if a rider
   > explicitly opts in to nearby-bus alerts.

   Also complete the **foreground service (`location` type)** declaration
   with the same justification.
7. **Release**: upload the `.aab` to an **Internal testing** track first,
   test with your own devices (install from Play, sign in as a driver,
   START a shift, lock the screen, confirm pings keep arriving on the
   operator/commuter map), then promote to Production. First review can
   take several days; keep the demo accounts from the README working
   (`operator@transport.app` / `driver1@transport.app`).
8. Target API: the build targets SDK 37, satisfying Play's current
   target-API requirements for new apps.

### Suggested listing copy

Short description (80 chars):
`Every bus in your city, live on the map — know when yours is coming.`

Full description:

```
Transport — every bus, live on the map.

No more waiting blind at the stop. Drivers broadcast their bus's live
position from the phone already in their pocket, operators watch the
whole fleet in one console, and riders see every bus in the city move
in real time — with arrival estimates instead of guesswork.

FOR RIDERS
• Live map of every bus in town, no account needed
• See your bus approach and how long until it arrives
• Optional "notify me when a bus is close" alerts

FOR DRIVERS
• One tap: START your shift, drive, STOP when done
• Works with the screen locked in the native app
• ~1 MB of mobile data per shift — and it's covered by your operator

FOR OPERATORS
• The whole fleet on one live map
• Driver accounts, bus assignments and shift records in one console

Free, no ads, no tracking identifiers. Your location is only shared
while a driver's shift is running.
```

## iOS

The `ios/` Xcode project is committed. On Windows you can read it but not
compile it — iOS builds need a Mac with Xcode (or the macOS GitHub
Actions runner, `.github/workflows/ios.yml`, which produces an unsigned
**simulator** build for smoke-testing; it cannot be submitted).

### Build & submit (on a Mac)

1. Enrol in the **Apple Developer Program** ($99/yr). Create the App ID
   `com.beebus.transport` and enable the *Location* capability if prompted.
2. `npm ci && npx cap sync ios` (this fixes the SPM symlinks — the
   "EPERM symlink" error you may see on Windows is expected there and
   does not apply on macOS).
3. Open `ios/App/App.xcodeproj` in Xcode (`npm run mobile:ios`):
   - *Signing & Capabilities*: select your team, automatic signing.
   - **Background Modes → Location updates** is already set via
     `UIBackgroundModes` in `Info.plist` (verify the capability shows).
   - Location usage strings are already in `Info.plist`
     (`NSLocationWhenInUseUsageDescription`,
     `NSLocationAlwaysAndWhenInUseUsageDescription`).
   - Bump **MARKETING_VERSION / CURRENT_PROJECT_VERSION** per upload.
4. Run on a real iPhone: sign in as a driver, START a shift, lock the
   phone, confirm the commuter map keeps updating.
5. **TestFlight first**: *Product → Archive → Distribute App → App Store
   Connect*, upload, add testers, live-test a week, then submit for review.

### App Store Connect — checklist

- **Privacy Policy URL**: same `/privacy` URL as Android — it must be live
  before submitting.
- **App Privacy** ("nutrition label"): declare
  - *Location* (precise): collected, linked to the driver/operator account,
    used for *App Functionality*, not used for tracking, not shared.
  - *Contact Info* (name, email): collected for account sign-in, linked,
    app functionality.
  - Rider location for alerts: collected only on opt-in; declare
    accordingly (not linked to an identity — there is no rider account).
- **Review notes** — include a demo driver account so the reviewer can
  reach the broadcast feature without a bus, e.g.:

  > Sign-in is required for Driver and Operator areas; the rider map at
  > the home screen works without an account. Demo driver:
  > driver1@transport.app / transport123 (tap START to broadcast this
  > phone's location; the commuter map then shows the bus moving).
  > Demo operator: operator@transport.app / transport123.
  > Location permission is only requested when a driver taps START or a
  > rider taps "Notify me when a bus is close".

  (Use the seeded demo accounts only if they exist in the production
  database — confirm before submitting, and rotate them afterwards if
  they are real credentials.)
- **Guideline 4.2 risk**: Apple sometimes rejects WebView wrappers as
  having "minimum functionality". Mitigations already in place: true
  background GPS (foreground service/background mode), native splash,
  haptics, native HTTP, offline page, and the full multi-role product
  (rider map, driver broadcast, operator console) behind sign-in. If
  rejected under 4.2, the usual fix is more native surface — e.g. moving
  the rider map fully native-Firebase-free is not needed; respond in
  Resolution Center pointing at the background-location feature and the
  signed-in operator/driver functionality, and re-submit. A rejection is
  about the wrapper, not a code defect — budget time for one round-trip.

## Day-to-day

| Change | What to do |
|---|---|
| Web UI / API fix | Deploy web (Vercel). Apps pick it up on next launch. Nothing else. |
| New Capacitor plugin / permission / icon | `npx cap sync` (+ `npm run mobile:assets` for icons), rebuild, bump version, upload new build. |
| Change server domain | `CAPACITOR_SERVER_URL=… npx cap sync`, rebuild, upload. |
| New store release | Bump `versionCode`/`versionName` (Android) or marketing/build numbers (iOS), build, upload to internal/TestFlight track first. |

## Troubleshooting

- **"Cannot find a Java installation … languageVersion=21"** — Capacitor 9
  needs JDK 21. Install Temurin 21 and point `JAVA_HOME` at it; run
  `gradlew --stop` if an old daemon lingers.
- **SDK platform 37 not found** — install `platforms;android-37.0` and
  `build-tools;37.0.0` with `sdkmanager` (API 37 packages carry the `.0`
  suffix), plus `build-tools;36.0.0` which Gradle may request.
- **iOS `EPERM … symlink` during `cap sync`** — Windows symlink
  restrictions. Build iOS on macOS (or CI); the committed `ios/` project
  is complete, `cap sync ios` on the Mac recreates the links.
- **White/blank app** — the WebView could not reach the server URL.
  Confirm the URL in `capacitor.config.ts` is reachable and deployed,
  re-run `npx cap sync`, rebuild. Offline builds show the offline driver
  recorder (`offline.html`).
- **Driver pings stop when the screen locks (Android)** — grant
  *Allow all the time* location, allow the background notification, and
  exempt Transport from battery optimisation (OEM battery savers are the
  usual culprit; the FGS notification must be visible while broadcasting).
- **Sign-in lost after reinstall** — the session cookie lives in the
  WebView; reinstalling clears it. Sign in again (30-day cookie).

## Verification notes (this build)

- `npm run typecheck` and `npm run build` pass.
- Signed release APK verified with `apksigner` (v2), AAB with `jarsigner`;
  permissions/target SDK confirmed with `aapt2 dump badging`.
- Emulator smoke test (Pixel 6, Android 35): signed APK installed and
  cold-launched, live app loaded in the WebView, driver sign-in against
  the production server succeeded (session cookie works in the WebView),
  and the deployed driver page reported itself as running in the native
  shell — confirming the Capacitor bridge is present on remote pages,
  which the new `src/lib/native.ts` detection relies on. Captured
  screenshots are in `store-assets/` (`screenshot-home.png`,
  `screenshot-login.png`, `screenshot-driver.png`).
- Not yet verified: tapping START with the *new* background-geolocation
  code (it only runs after the web app is deployed - see above) and any
  iOS build/run (needs macOS/Xcode). Before submitting, run the device
  checklist in the store sections above - especially the screen-locked
  driver broadcast and an airplane-mode/cold-start test of the offline
  driver recorder (PWA and native), on both platforms.
- Feature 2-4 checks passed locally: `npx tsc --noEmit`, `npm run build`,
  `npm run db:push`, `npm run db:features`, and `node scripts/smoke.mjs`
  (27/27: schedule/history ETA on `/api/live` + `/api/eta`, server-priced
  ticket issuance, public status lookup, driver validation + single-use
  rejection, operator fare/ticket APIs, offline recorder assets served).
  `npx cap sync android` registered `@capacitor/preferences@9.0.2`; iOS
  SPM sync on Windows hits the known symlink restriction and will regenerate
  on macOS/CI. Rebuild signed APK/AAB and sync iOS before device testing.
