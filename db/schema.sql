-- ============================================================================
--  Transport — production schema
--  Multi-tenant: operators are tenants, drivers belong to an operator,
--  commuters read a public live view with no sensitive columns.
-- ============================================================================

create extension if not exists "pgcrypto";

do $$ begin
  create type user_role as enum ('operator', 'driver');
exception when duplicate_object then null; end $$;

-- ---------- tenants ---------------------------------------------------------
create table if not exists operators (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  slug       text not null unique,
  timezone   text not null default 'Asia/Kathmandu',
  created_at timestamptz not null default now()
);

-- ---------- fleet -----------------------------------------------------------
create table if not exists vehicles (
  id          uuid primary key default gen_random_uuid(),
  operator_id uuid not null references operators(id) on delete cascade,
  label       text not null,                 -- "BUS-01"
  plate       text,
  capacity    int  not null default 33,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (operator_id, label)
);

-- ---------- users (operators + drivers) -------------------------------------
create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  operator_id   uuid not null references operators(id) on delete cascade,
  email         text not null unique,
  password_hash text not null,
  full_name     text not null,
  phone         text,
  role          user_role not null,
  vehicle_id    uuid references vehicles(id) on delete set null,
  active        boolean not null default true,
  -- Operator→driver handover bookkeeping:
  --   must_change_password: a temporary password was handed over; the driver
  --     must replace it before broadcasting (enforced in /api/positions + /api/shift).
  --   session_version: bumped to revoke every outstanding cookie at once
  --     (deactivate, reassign bus, password reset). Sessions carry the
  --     version they were issued at; see src/lib/session.ts.
  --   created_by: the operator user who created this account (audit trail).
  must_change_password boolean not null default false,
  session_version      int not null default 0,
  created_by           uuid references users(id) on delete set null,
  last_login_at        timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
-- Existing databases: add the handover columns in place (no-op on fresh DBs).
alter table users add column if not exists must_change_password boolean not null default false;
alter table users add column if not exists session_version int not null default 0;
alter table users add column if not exists created_by uuid references users(id) on delete set null;
alter table users add column if not exists last_login_at timestamptz;
alter table users add column if not exists updated_at timestamptz not null default now();
create index if not exists users_operator on users (operator_id);

-- ---------- shifts ----------------------------------------------------------
create table if not exists trips (
  id          uuid primary key default gen_random_uuid(),
  operator_id uuid not null references operators(id) on delete cascade,
  vehicle_id  uuid not null references vehicles(id) on delete cascade,
  driver_id   uuid references users(id) on delete set null,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  status      text not null default 'running'   -- running | ended
);
create index if not exists trips_vehicle on trips (vehicle_id, started_at desc);

-- ---------- position stream (hot path) --------------------------------------
create table if not exists positions (
  id          bigserial primary key,
  operator_id uuid not null references operators(id) on delete cascade,
  vehicle_id  uuid not null references vehicles(id) on delete cascade,
  driver_id   uuid references users(id) on delete set null,
  trip_id     uuid references trips(id) on delete set null,
  lat         double precision not null,
  lng         double precision not null,
  accuracy    real,
  speed       real,
  seq         int not null default 0,
  device_ts   timestamptz not null,
  received_ts timestamptz not null default now()
);
create index if not exists positions_vehicle_ts on positions (vehicle_id, device_ts desc);
create index if not exists positions_received  on positions (received_ts desc);

-- ---------- commuter-facing public layer ------------------------------------
-- Riders see the bus and where it is. No driver identity, no revenue.
create or replace view public_live_buses as
select distinct on (p.vehicle_id)
  p.vehicle_id,
  v.label,
  p.lat,
  p.lng,
  p.device_ts,
  extract(epoch from (now() - p.device_ts))::int as age_seconds
from positions p
join vehicles v on v.id = p.vehicle_id
where p.device_ts > now() - interval '15 minutes'
  and v.active
order by p.vehicle_id, p.device_ts desc;

-- ============================================================================
--  ROW LEVEL SECURITY
--
--  The app connects as the `app_runtime` role (see db-push.mjs), which is NOT
--  the table owner and has NOSUPERUSER / NOBYPASSRLS, so these policies are
--  actually enforced. Migrations and seeding run as the owner and bypass them.
--
--  A tenant is selected per request by the app with:
--      select set_config('app.operator_id', <uuid>, true)
--  inside a transaction. `true` makes it transaction-local, so it can never
--  leak onto another pooled request.
-- ============================================================================

create or replace function app_operator_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.operator_id', true), '')::uuid
$$;

alter table operators enable row level security;
alter table vehicles  enable row level security;
alter table users     enable row level security;
alter table trips     enable row level security;
alter table positions enable row level security;

drop policy if exists tenant_read on operators;
create policy tenant_read on operators
  for select using (id = app_operator_id());

drop policy if exists tenant_all on vehicles;
create policy tenant_all on vehicles
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on users;
create policy tenant_all on users
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on trips;
create policy tenant_all on trips
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on positions;
create policy tenant_all on positions
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

-- ---------- authentication lookup -------------------------------------------
-- Login happens before a tenant is known, so it needs a controlled way in.
-- SECURITY DEFINER: runs with the owner's rights (bypassing RLS) but returns
-- exactly one row for an exact email and nothing else. search_path is pinned.
-- DROP first: widening the RETURNS TABLE column list is not allowed by
-- CREATE OR REPLACE on an existing database.
drop function if exists auth_lookup(text);
create function auth_lookup(p_email text)
returns table (
  id                   uuid,
  email                text,
  password_hash        text,
  full_name            text,
  phone                text,
  role                 user_role,
  operator_id          uuid,
  vehicle_id           uuid,
  active               boolean,
  must_change_password boolean,
  session_version      int,
  last_login_at        timestamptz
)
language sql
security definer
set search_path = public, pg_temp
stable as $$
  select u.id, u.email, u.password_hash, u.full_name, u.phone,
         u.role, u.operator_id, u.vehicle_id, u.active,
         u.must_change_password, u.session_version, u.last_login_at
  from users u
  where lower(u.email) = lower(p_email)
  limit 1
$$;

revoke all on function auth_lookup(text) from public;

-- ============================================================================
--  RATE LIMITING
--
--  Serverless has no shared memory across instances, so counters live in
--  Postgres. One atomic upsert per request: a token bucket that refills by
--  elapsed wall-clock time. No read-then-write race.
--
--  This is infrastructure state, not tenant data — keys are opaque
--  ("pos:<vehicle uuid>", "login:<ip>"). The permissive policy below is
--  therefore intentional; only app_runtime holds a grant.
-- ============================================================================

create table if not exists rate_limits (
  key        text primary key,
  tokens     double precision not null,
  updated_at timestamptz not null default now()
);
create index if not exists rate_limits_updated on rate_limits (updated_at);

alter table rate_limits enable row level security;

drop policy if exists runtime_all on rate_limits;
create policy runtime_all on rate_limits
  for all using (true) with check (true);

-- ============================================================================
--  PUSH ALERTS
--
--  Commuters are anonymous and cross-tenant (like the public live view), so
--  subscriptions carry no operator_id. The endpoint URL itself is the
--  capability secret; only app_runtime holds a grant, and an endpoint can
--  only be removed by whoever presents it (subscribe/unsubscribe routes).
--  push_alerts throttles: one alert per (subscription, vehicle) per window,
--  evaluated on every driver ping (see src/lib/push.ts).
-- ============================================================================

create table if not exists push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  lat          double precision,              -- rider location; null = no geo alerts
  lng          double precision,
  eta_minutes  int not null default 5,        -- alert when a bus is this close (naive ETA)
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create table if not exists push_alerts (
  subscription_id uuid not null references push_subscriptions(id) on delete cascade,
  vehicle_id      uuid not null references vehicles(id) on delete cascade,
  last_alerted_at timestamptz not null default now(),
  primary key (subscription_id, vehicle_id)
);

alter table push_subscriptions enable row level security;
alter table push_alerts enable row level security;

drop policy if exists runtime_all on push_subscriptions;
create policy runtime_all on push_subscriptions
  for all using (true) with check (true);

drop policy if exists runtime_all on push_alerts;
create policy runtime_all on push_alerts
  for all using (true) with check (true);


