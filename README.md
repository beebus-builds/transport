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
| Database | Neon Postgres (`@neondatabase/serverless`, HTTP driver) |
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

- Every operator query is scoped by `operator_id` taken from the **signed
  session**, never from the request body.
- Driver ingest is rejected unless the caller is an authenticated driver *with*
  an assigned vehicle.
- A driver cannot read operator APIs; an operator cannot act as a driver.
- Passwords use `scrypt` with a per-user salt.
- Session cookies are `httpOnly`, `sameSite=lax`, and `secure` in production.

### Known limitations (next up)

- Operator table access is enforced in application queries; migrating to
  Postgres **Row Level Security** with a tenant JWT is the hardening step.
- Ingest has no per-device rate limit yet (add Upstash Redis or a DB counter).
- The ETA is distance ÷ assumed city speed — replace with a schedule + history
  engine.
- The driver app is a PWA; screen-lock suspends browser JS. Wrap in **Capacitor**
  with `background-geolocation` for always-on production tracking.

## Deploy

Set two environment variables on the Vercel project:

```
DATABASE_URL   # Neon pooled connection string
AUTH_SECRET    # 32-byte hex, e.g. node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Then `npm run db:push && npm run db:seed` against the production database once.

## Roadmap

- [x] Driver broadcast + ingest
- [x] Operator live fleet map
- [x] Commuter live map + ETA
- [x] Multi-tenant auth, roles, fleet and driver management
- [x] Shift (trip) records
- [ ] Postgres RLS for operator tables
- [ ] GTFS import (routes, stops, schedules)
- [ ] Schedule-aware ETA engine
- [ ] Push alerts ("bus is 4 min away")
- [ ] Tickets and fares
- [ ] Capacitor shell for background GPS
