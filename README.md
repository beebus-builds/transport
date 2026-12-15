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
| Maps | MapLibre GL + OpenStreetMap raster tiles (no API key, no cost) |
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

## Local development

```bash
npm install
cp .env.example .env.local     # then fill in DATABASE_URL + AUTH_SECRET
npm run db:push                # create tables + views
npm run db:seed                # demo operator, buses, drivers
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
| `node scripts/smoke.mjs` | end-to-end API smoke test |
| `node scripts/rls-test.mjs` | proves tenants cannot see each other |
| `node scripts/ratelimit-test.mjs` | proves the token buckets actually bite |

## API

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/login` | — | sign in, sets session cookie |
| `POST` | `/api/auth/logout` | — | clear session |
| `GET` | `/api/auth/me` | — | current session |
| `POST` | `/api/positions` | driver | ingest one position |
| `GET` | `/api/live` | public | every live bus |
| `POST` | `/api/shift` | driver | start / end a shift |
| `GET` | `/api/operator/vehicles` | operator | fleet + latest position |
| `POST` | `/api/operator/vehicles` | operator | add a bus |
| `GET` | `/api/operator/drivers` | operator | driver roster |
| `POST` | `/api/operator/drivers` | operator | create a driver account |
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

- The ETA is distance ÷ assumed city speed — replace with a schedule + history
  engine.
- The driver app is a PWA; screen-lock suspends browser JS. Wrap in **Capacitor**
  with `background-geolocation` for always-on production tracking.

## Deploy

Set these environment variables on the Vercel project:

```
APP_DATABASE_URL   # restricted app_runtime connection string — the only DB
                   # credential the running app gets
AUTH_SECRET        # 32-byte hex, node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Do **not** put the owner `DATABASE_URL` on Vercel. Run migrations locally
(where `.env.local` has both):

```bash
npm run db:push      # schema, RLS, app_runtime role
npm run db:seed      # demo tenant + accounts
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
- [ ] GTFS import (routes, stops, schedules)
- [ ] Schedule-aware ETA engine
- [ ] Push alerts ("bus is 4 min away")
- [ ] Tickets and fares
- [ ] Capacitor shell for background GPS
