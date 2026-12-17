# Transport — every bus, live

A free, multi-tenant platform connecting commuters to the buses that carry them.

**Live:** https://transport-bibash-poudel-s-projects.vercel.app

| | |
|---|---|
| Commuter | https://transport-bibash-poudel-s-projects.vercel.app/commuter |
| Driver | https://transport-bibash-poudel-s-projects.vercel.app/driver |
| Operator | https://transport-bibash-poudel-s-projects.vercel.app/operator |

Signed-in as an operator, open `/driver` to see it. Signed in as a driver, open
`/operator` to see it. Both bounce you to the surface for your role.


Three surfaces, one shared data core:

```
Driver phone  ──►  Core (positions, shifts, users)  ──►  Operator console
   (sensor)              (Neon Postgres)                  (control room)
                               │
                               └──────────────────────►  Commuter app
                                                           (public read)
```

Data flows **one way**: driver → core → operator + commuter. The driver app is a
sensor, the operator console is the cockpit, the commuter app is a read-only
projection of the same truth.

## Stack

| Layer | Choice |
|---|---|
| App | Next.js 16 (App Router, TypeScript, React 19) |
| Database | Neon Postgres (`@neondatabase/serverless` pool, restricted `app_runtime` role) |
| Auth | Signed HTTP-only JWT cookie (`jose`) + scrypt password hashing |
| Maps | MapLibre GL + OpenFreeMap (buildings + 3D terrain, JAXA DEM) |
| Hosting | Vercel |

No map SDK bills. No hardware. No per-request database server to babysit.

## Roles and tenancy

| Surface | Who | Tenancy |
|---|---|---|
| `/driver` | bus driver | staff inside one operator |
| `/operator` | bus company | isolated tenant |
| `/commuter` | rider | **public, cross-tenant** — every bus in town |

The commuter view is deliberately *not* tenant-scoped. One app, every bus, is the
network effect that makes the platform worth using. Operators stay isolated from
each other; riders see the aggregate map.

## Driver accounts: creation, handover and permissions (in detail)

The operator creates each driver's account; the driver never self-registers.
The canonical permission lists live in `src/lib/permissions.ts` — the operator
console renders them, the handover message is built from them, and the API
routes enforce them.

### Step by step

1. **Operator creates the account** (`/operator` → *Create a driver account*):
   full name, email (the sign-in ID, globally unique), phone (optional),
   temporary password, and assigned bus. The password field may be left blank —
   the server then generates a strong temporary password. Server-side, the
   account is stamped with:
   - `role = 'driver'` — hardcoded, never taken from the request body
   - `operator_id` = the signed-in operator's company — never from the body
   - `created_by` = the operator user who created it (audit trail in the roster)
   - `must_change_password = true` — the temporary password is a one-time key
   - the assigned `vehicle_id` (the operator's own bus; another company's bus
     id simply does not exist under RLS). One **active** driver per bus.
2. **Handover**: the creation response returns a one-time `handover` object and
   the console shows a *“Hand this to …”* panel — sign-in address, email,
   assigned bus, and the temporary password (shown exactly once; only its
   scrypt hash is stored) — plus a **Copy handover message** button. The
   operator hands this over privately (in person / phone call), not in a group
   chat. Lost it? *Reset password* on the roster issues a new one the same way.
3. **Driver signs in** at `/login` → lands on `/driver`. Because
   `must_change_password` is set, the driver app first demands a new password
   (`POST /api/auth/change-password`); the positions and shift APIs answer
   `403 password_change_required` until it is changed. Changing the password
   also bumps `session_version`, instantly revoking any other session that
   might hold the temporary password.
4. **Driver broadcasts**: tap **START**. `/api/shift` records the trip and
   `/api/positions` accepts GPS pings — both stamped server-side with the
   session's `operator_id`, `vehicle_id` and `driver_id`. The client cannot
   choose a different bus, driver or company. Without an assigned bus the APIs
   answer `403 no_vehicle_assigned` (the account can sign in, but not broadcast).

### Permissions handed over

| Driver **can** | Driver **cannot** |
|---|---|
| Sign in at `/login`, land on `/driver` | Open `/operator` or call any `/api/operator/*` (401) |
| Start/stop **their own** shift (`driver_id` = session user) | Add buses, create/edit drivers, see fleet stats or other drivers |
| Broadcast GPS for the **assigned bus only** (ids stamped from session) | Broadcast as another bus, or for another company (RLS + live session) |
| Change their own password (required first sign-in) | Change their role, company or assigned bus; escalate to operator |
| See own name, bus label and data-usage meter | Broadcast before password change / bus assignment (403) |

The operator keeps, inside their own company only: create driver accounts,
assign/reassign/unassign buses, deactivate/reactivate drivers, reset driver
passwords, and fleet/stats. Operators cannot see other companies (RLS), cannot
broadcast as a driver, and cannot create new operator (company) accounts from
the console — companies are provisioned by the platform administrator.

### Lifecycle: changing or revoking rights

All session checks are **live** (`src/lib/session.ts`): role, bus, active flag
and `session_version` are re-read from Postgres per request and the cookie's
version must still match — so operator decisions take effect on the very next
request, not at the 30-day cookie expiry.

| Operator action | Effect on the driver |
|---|---|
| Reassign / unassign bus (`PATCH vehicleId`) | Running shift ended, sessions revoked; new bus applies at next sign-in |
| Deactivate (`PATCH active=false`) | Sign-in blocked, live sessions revoked, running shift ended; account + history kept (no hard delete) |
| Reactivate (`PATCH active=true`) | Driver can sign in again with the same credentials |
| Reset password (`PATCH resetPassword=true`) | Old password + sessions killed, new temporary password returned once, forced change at next sign-in |

`npm run db:push` applies the new `users` columns (`must_change_password`,
`session_version`, `created_by`, `last_login_at`, `updated_at`) in place;
existing accounts default to not-forced-change, version 0.
`node scripts/driver-handover-test.mjs` exercises the whole flow end to end.

## The data-cost story

The driver app sends a ~50-byte position every 10 seconds and renders **no map**.

| | |
|---|---|
| Payload per ping | ~50 bytes |
| Pings per 8h shift | 2,880 |
| **Data per shift** | **~0.15–0.8 MB** |
| **Data per month** | **~3–7 MB** |

One photo on WhatsApp costs more than a full day of tracking. The driver pays
**nothing** — the operator's SIM covers it, and the driver's only job is to open
the app and tap **START**.

The driver app shows a live data meter and a projected shift cost so the
operator sees the real number, not a claim.

## Installable PWA

Transport is an installable PWA — no app store. The service worker is
hand-rolled (no dependency); Web Push sending uses `web-push` server-side:

| Piece | Where |
|---|---|
| Web app manifest (icons, standalone display, commuter/driver/operator shortcuts) | `src/app/manifest.ts` → `/manifest.webmanifest` |
| Icons (192/512/maskable/Apple) | `public/icons/`, generated from `icon.svg` by `node scripts/gen-icons.mjs` |
| Service worker | `public/sw.js`, registered in production only by `src/components/PwaManager.tsx` |
| Offline page | `public/offline.html` (zero external assets) |
| Offline driver recorder | `public/offline-driver.html` + `public/offline-driver.js` (zero external assets, precached by the SW) |
| Install / update prompts | `PwaManager` banner; iOS gets Share → Add to Home Screen guidance |
| Push alerts ("BUS-01 is 4 min away") | `src/lib/push.ts` + `/api/push/subscribe\|unsubscribe`; Notify button on `/commuter` |

Caching policy (`public/sw.js`): hashed `_next/static` assets and map tiles
(OpenFreeMap vector, OSM raster, MapLibre terrain DEMs) are cached so the map
shell survives a dead spot; public pages (`/`, `/commuter`, `/login`) are
network-first with a cached fallback. **`/api/*` is never cached** — live bus
positions must not be served stale as if fresh — and authenticated pages
(`/driver`, `/operator`) are never cached as pages, so one user's shell can't
surface for the next user on a shared device. New deploys wait behind a
"New version available — Refresh" banner rather than swapping mid-shift.

Driver-specific: the screen stays awake while sharing (Wake Lock API), and
pings that fail in a tunnel/dead zone are persisted to a local queue and
replayed in order when signal returns (paced by the server's `Retry-After`
when the token bucket bites; entries older than 15 min are dropped).

Offline driver recorder: if a driver opens `/driver` with no network at all
(cold start in a dead zone), the service worker serves the static
`/offline-driver.html` recorder instead of a cached authenticated page. It
reads only the device-local driver config, keeps recording GPS fixes into the
same per-user queue and redirects back to `/driver?resume=1` when the app is
reachable again. In the native Capacitor shell the same recorder runs from
`mobile-www/offline.html`, storing config/queue/recording state in Capacitor
Preferences so pings survive the origin gap and merge into the live app on
return. Existing installed native builds fall back to local-only storage until
rebuilt after `npx cap sync`.

Push alerts: a commuter taps **Notify me when a bus is close** on `/commuter`
(location permission + notification permission), which stores a Web Push
subscription with the rider's location. There is no cron worker — dispatch
rides driver ingest: every accepted position ping checks nearby subscribers
and sends "BUS-01 is 4 min away" (same schedule/history ETA as the map) at most once per
bus per subscriber every 10 minutes. Dead endpoints (404/410) are deleted;
other failures release the throttle so the next ping retries. Requires
`VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` (plus the public key again as
`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, baked in at build time) — without them push
is disabled and the button hides. Generate a pair with
`node -e "console.log(require('web-push').generateVAPIDKeys())"`. iOS only
delivers push to installed PWAs (16.4+); subscriptions without a stored
location never alert.

```bash
npm run build && npm start   # the SW only registers in production builds
```

## Schedule + historical ETA engine

`GET /api/live?lat=<lat>&lng=<lng>` and `GET /api/eta?lat&lng[&vehicleId]`
return arrival estimates from `src/lib/eta.ts`, which first looks for the
vehicle's active route/timetable (`transit_routes`, `transit_stops`,
`transit_route_stops`, `transit_trips`), matches the next scheduled stop
departure, and blends recent per-hour travel-time samples ingested from live
driver pings (`travel_time_samples`). Without a route or enough history it
falls back to observed recent speed and then straight-line distance at city
speed, reporting `etaSource` (`schedule`, `history`, `estimate`, etc.).

Load schedules with the GTFS-lite importer:

```bash
npm run db:features
npm run gtfs:import -- --operator demo --dir ./gtfs-feed
```

`scripts/gtfs-import.mjs` accepts a folder with standard GTFS `routes.txt`,
`stops.txt`, `stop_times.txt`, `trips.txt` (and optional `shapes.txt`) and
upserts them into the active operator's tenant.

## Tickets & fares

The fare model is **pay on board**: there is no payment processor and no card
data touches the server. Operators publish fare products (price, currency,
validity, active flag) from `/operator`; riders reserve a ticket on `/commuter`
(`POST /api/tickets`), pay the conductor when boarding, show the capability
code to the driver, and the driver enters/validates it at `/driver`
(`POST /api/tickets/validate`, tenant-scoped by RLS). Ticket price, currency
and validity are always copied server-side from the **active** fare product by
`public_issue_ticket` - request body price fields are ignored. Public status
lookup (`GET /api/tickets?code=...`) exposes status only, not phone numbers.

## Local development

```bash
npm install
cp .env.example .env.local     # then fill in DATABASE_URL + AUTH_SECRET
npm run db:push                # create tables + views
npm run db:seed                # demo operator, buses, drivers
npm run db:features            # demo route/timetable + fare products (optional)
npm run dev
```

Open <http://localhost:3000>.

### Demo accounts

| Role | Email | Password |
|---|---|---|
| Operator | `operator@transport.app` | `transport123` |
| Driver (BUS-01) | `driver1@transport.app` | `transport123` |
| Driver (BUS-02) | `driver2@transport.app` | `transport123` |

Sign in as a driver and tap **START** to broadcast. No phone handy? Use
**Run a demo bus instead**.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | local dev server |
| `npm run build` | production build |
| `npm start` | run the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run db:push` | apply `db/schema.sql` |
| `npm run db:seed` | insert demo tenant + accounts |
| `npm run db:features` | seed demo route/timetable + fare products (idempotent) |
| `npm run gtfs:import -- --operator <slug> --dir <gtfs-dir>` | import GTFS-lite routes/stops/trips/stop_times |
| `node scripts/smoke.mjs` | end-to-end API smoke test |
| `node scripts/driver-handover-test.mjs` | operator→driver handover lifecycle (create, forced change, revoke, reset) |
| `node scripts/rls-test.mjs` | proves tenants cannot see each other |
| `node scripts/ratelimit-test.mjs` | proves the token buckets actually bite |
| `node scripts/gen-icons.mjs` | regenerate PWA PNG icons from `public/icons/icon.svg` |
| `npm run android:apk` / `android:aab` | signed release APK / Play AAB (see [MOBILE.md](MOBILE.md)) |
| `npm run mobile:sync` | sync Capacitor config/plugins into `android/` + `ios/` |

## API

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/login` | — | sign in, sets session cookie |
| `POST` | `/api/auth/logout` | — | clear session |
| `POST` | `/api/auth/change-password` | any user | change own password (clears forced-change, revokes other sessions) |
| `GET` | `/api/auth/me` | — | current (live) session |
| `POST` | `/api/positions` | driver | ingest one position (403 until password changed / bus assigned) |
| `GET` | `/api/live?lat=&lng=` | public | every live bus (+ ETA when coordinates given) |
| `GET` | `/api/eta?lat=&lng=&vehicleId=` | public | schedule/history ETA for one or all buses |
| `GET` | `/api/fares` | public | active fare products across operators |
| `POST` | `/api/tickets` | public | reserve a ticket from an active fare product (server-priced) |
| `GET` | `/api/tickets?code=` | public | ticket status lookup by capability code |
| `POST` | `/api/tickets/validate` | driver | validate/consume a ticket on the driver's assigned bus |
| `GET` / `POST` / `PATCH` | `/api/operator/fares` | operator | list / create / publish or edit fare products |
| `GET` | `/api/operator/tickets` | operator | recent tenant tickets + 24h issued/used/revenue stats |
| `POST` | `/api/shift` | driver | start / end a shift |
| `GET` | `/api/operator/vehicles` | operator | fleet + latest position |
| `POST` | `/api/operator/vehicles` | operator | add a bus |
| `GET` | `/api/operator/drivers` | operator | driver roster |
| `POST` | `/api/operator/drivers` | operator | create a driver account (+ one-time handover object) |
| `PATCH` | `/api/operator/drivers` | operator | reassign bus · deactivate/reactivate · reset password |
| `GET` | `/api/operator/stats` | operator | fleet + data usage |

## Data model

`db/schema.sql` is the source of truth. Highlights:

- **operators** — tenants.
- **vehicles** — fleet, `unique (operator_id, label)`.
- **users** — operators and drivers; drivers carry `vehicle_id`.
- **trips** — one shift; `started_at`, `ended_at`, `status`.
- **positions** — the hot table. `device_ts` from the phone, `received_ts` from
  the server, `seq` for ordering, indexed `(vehicle_id, device_ts desc)`.
- **`public_live_buses`** — a view exposing only `vehicle_id`, `label`, position
  and freshness. No driver identity, no fares. This is what commuters read.
- **`transit_routes` / `transit_stops` / `transit_route_stops` / `transit_trips`**
  - tenant-scoped schedule data (GTFS-lite), published through public views for
  the ETA engine.
- **`travel_time_samples`** - observed segment travel times sampled from live
  driver pings, used to tune schedule-based ETAs by day/hour.
- **`fare_products` / `fare_tickets`** - tenant-scoped fare board and issued
  tickets; anonymous access only through the pinned `SECURITY DEFINER`
  functions `public_issue_ticket` / `public_ticket_lookup`.
- **`push_subscriptions` / `push_alerts`** — anonymous commuter Web Push
  endpoints + rider location, and the per-(subscription, vehicle) throttle
  stamps. No tenant scope by design; the endpoint itself is the secret.

## Security notes

- **Tenant isolation is enforced by the database, not by the application.**
  Every tenant table has Row Level Security, and the app connects as
  `app_runtime` — a role that is *not* the table owner and has `NOBYPASSRLS`.
  A query that forgets `where operator_id = …` still cannot cross tenants.
- The tenant is stamped per request with `select set_config('app.operator_id',
  $1, true)` inside a transaction. `set_config(..., true)` is
  transaction-local, so it can never leak onto another pooled request.
- Login happens before a tenant is known, so it goes through `auth_lookup()`, a
  `SECURITY DEFINER` function with a pinned `search_path` that returns exactly
  one row for an exact email.
- Driver ingest is rejected unless the caller is an authenticated driver *with*
  an assigned vehicle.
- A driver cannot read operator APIs; an operator cannot act as a driver.
- Passwords use `scrypt` with a per-user salt.
- Session cookies are `httpOnly`, `sameSite=lax`, and `secure` in production.

### Rate limiting

Counters live in Postgres, not in process memory — Vercel runs many instances and
in-memory counters are per-instance, so they enforce nothing. Each request does
one atomic upsert that refills a token bucket by elapsed time:

| Bucket | Burst | Sustained | Why |
|---|---|---|---|
| `pos:<vehicle>` | 20 | 12/min | Expected load is 6/min. Absorbs a replayed offline queue, trips on a runaway loop. |
| `login:acct:<email>` | 10 | 6/min | Brute force on one account, even from rotating IPs. |
| `login:ip:<ip>` | 100 | 60/min | One host spraying many accounts. |
| `pushsub:<ip>` | 20 | 1/min | Push subscribe/unsubscribe is a rare user action; this stops table-spraying without ever bothering a real rider. |
| `ticket:<ip>` | 10 | 12/min | Anonymous ticket issuance is low-volume; prevents a single host from flooding the ticket table. |

Login is deliberately **two** buckets. Keying it on IP alone would log out an
entire depot, school or carrier-NAT block the moment a shift starts — the exact
places this product runs. The account bucket is the tight one; the IP bucket is
loose enough to be invisible to real users and still catches spraying.

`429` responses carry `Retry-After`, and the driver app treats them as "skip this
tick", not as an error, so a throttled driver never sees a failure.

### Why the role split matters

PostgreSQL **bypasses RLS for table owners**. If the app connected with the
owner credentials, every policy would be silently ignored — the classic RLS
footgun. Migrations and seeding use the owner; the running app never does.

`npm run db:push` creates the role, sets its password from `APP_DB_PASSWORD`,
and grants it only `SELECT/INSERT/UPDATE/DELETE` plus `EXECUTE` on
`auth_lookup()`. It cannot `ALTER TABLE`, create roles, or disable RLS.

### Known limitations (next up)

- ETA accuracy depends on imported schedules and enough recent travel-time
  samples; sparse routes fall back to observed speed / straight-line estimate.
- Even as an installed PWA, screen-lock suspends browser JS (the Wake Lock
  only covers the idle-timeout case) — production driver tracking therefore
  runs in the native apps below.

## Mobile apps (Android APK/AAB + iOS, Capacitor)

Committed native projects in `android/` and `ios/` wrap the deployed web
app (Capacitor 9, `server.url` in `capacitor.config.ts`), so web deploys
update the installed apps instantly. Native-only behaviour:
`@capacitor-community/background-geolocation` keeps driver GPS running
with the screen locked (Android foreground service / iOS location
background mode), position pings go through `CapacitorHttp` (WebView
`fetch` is throttled in the background), plus splash screen, haptics and
an offline fallback recorder (`mobile-www/offline.html` + `offline-driver.js`)
bridged to the live app through `@capacitor/preferences`. All wiring is in
`src/lib/native.ts`.

```bash
npm run mobile:keystore   # once: Play upload key (git-ignored files — back them up)
npm run android:apk       # signed release APK (sideload/testing)
npm run android:aab       # signed AAB (Google Play upload)
npx cap sync ios && npx cap open ios   # macOS + Xcode for iOS/TestFlight
```

Requires JDK 21 and Android SDK 37. The web app must be deployed before
the native pages (including the new native code paths) can run — the
shell loads the live URL, not a bundled copy. Full build, signing and
Play Store / App Store submission checklists (data-safety answers,
background-location declaration, listing copy, review notes):
**[MOBILE.md](MOBILE.md)**. CI builds live in
`.github/workflows/android.yml` / `ios.yml`.

Set these environment variables on the Vercel project:

```
APP_DATABASE_URL   # restricted app_runtime connection string — the only DB
                   # credential the running app gets
AUTH_SECRET        # 32-byte hex, node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY   # optional, enables commuter push alerts
NEXT_PUBLIC_VAPID_PUBLIC_KEY           # same public key, needed at build time
```

Do **not** put the owner `DATABASE_URL` on Vercel. Run migrations locally
(where `.env.local` has both):

```bash
npm run db:push      # schema, RLS, app_runtime role
npm run db:seed      # demo tenant + accounts
npm run db:features  # optional demo timetable + fare products
```

`db:push` needs `DATABASE_URL` and `APP_DB_PASSWORD`; the app only needs
`APP_DATABASE_URL`.

## Roadmap

- [x] Driver broadcast + ingest
- [x] Operator live fleet map
- [x] Commuter live map + ETA
- [x] Multi-tenant auth, roles, fleet and driver management
- [x] Shift (trip) records
- [x] Postgres RLS for operator tables
- [x] Rate limiting for ingest and login
- [x] Installable PWA (manifest, service worker, offline shell + map tiles, driver offline queue)
- [x] GTFS import (routes, stops, schedules)
- [x] Schedule-aware ETA engine
- [x] Push alerts ("bus is 4 min away") — Web Push dispatched on driver ingest
- [x] Capacitor shell for background GPS (see below)
- [x] Offline driver recorder (PWA + Capacitor Preferences bridge)
- [x] Tickets and fares (pay-on-board, operator fare board)
