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
  created_at    timestamptz not null default now()
);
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

-- ---------- data-cost meter (per operator, last 30 days) --------------------
create or replace view operator_data_usage as
select
  operator_id,
  count(*)                                   as pings,
  round(avg(octet_length(lat::text) + octet_length(lng::text) + 48)) as avg_payload_bytes,
  count(*) * 298                             as estimated_bytes
from positions
where received_ts > now() - interval '30 days'
group by operator_id;
