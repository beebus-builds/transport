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

-- ---------- ETA engine: routes, stops, timetables, travel-time history ------
-- GTFS-lite core kept in the same tenant-scoped schema (see
-- scripts/gtfs-import.mjs). Vehicles optionally belong to a route; riders'
-- ETAs combine the live bus position, observed travel speeds and the next
-- scheduled departure at the nearest stop.
create table if not exists transit_routes (
  id          uuid primary key default gen_random_uuid(),
  operator_id uuid not null references operators(id) on delete cascade,
  short_name  text not null,
  long_name   text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (operator_id, short_name)
);
alter table vehicles
  add column if not exists route_id uuid references transit_routes(id) on delete set null;

create table if not exists transit_stops (
  id          uuid primary key default gen_random_uuid(),
  operator_id uuid not null references operators(id) on delete cascade,
  name        text not null,
  lat         double precision not null,
  lng         double precision not null,
  created_at  timestamptz not null default now(),
  unique (operator_id, name)
);

create table if not exists transit_route_stops (
  route_id   uuid not null references transit_routes(id) on delete cascade,
  stop_id    uuid not null references transit_stops(id) on delete cascade,
  direction  smallint not null default 0,
  sequence   int not null,
  offset_min int not null default 0,           -- minutes after trip start
  primary key (route_id, direction, sequence)
);

-- A timetable row is one departure pattern: start_min minutes after local
-- midnight, day_mask bit 0 = Sunday … bit 6 = Saturday (127 = daily).
create table if not exists transit_trips (
  id         uuid primary key default gen_random_uuid(),
  route_id   uuid not null references transit_routes(id) on delete cascade,
  direction  smallint not null default 0,
  day_mask   int not null default 127,
  start_min  int not null check (start_min >= 0 and start_min < 1440),
  created_at timestamptz not null default now(),
  unique (route_id, direction, day_mask, start_min)
);

-- Historical travel-time observations derived from consecutive live pings.
create table if not exists travel_time_samples (
  id           bigserial primary key,
  operator_id  uuid not null references operators(id) on delete cascade,
  vehicle_id   uuid not null references vehicles(id) on delete cascade,
  route_id     uuid references transit_routes(id) on delete set null,
  day_of_week  smallint not null,
  hour_of_day  smallint not null,
  distance_m   double precision not null,
  duration_s   double precision not null,
  speed_kmh    double precision not null,
  sampled_at   timestamptz not null default now()
);
create index if not exists travel_time_lookup
  on travel_time_samples (operator_id, day_of_week, hour_of_day, sampled_at desc);

-- ---------- fares & mobile tickets ------------------------------------------
create table if not exists fare_products (
  id               uuid primary key default gen_random_uuid(),
  operator_id      uuid not null references operators(id) on delete cascade,
  code             text not null,
  name             text not null,
  description      text,
  price            numeric(10,2) not null check (price >= 0),
  currency         text not null default 'NPR',
  validity_minutes int not null default 120 check (validity_minutes > 0),
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  unique (operator_id, code)
);

create table if not exists fare_tickets (
  id             uuid primary key default gen_random_uuid(),
  operator_id    uuid not null references operators(id) on delete cascade,
  product_id     uuid not null references fare_products(id) on delete restrict,
  code           text not null unique,
  holder_name    text,
  holder_phone   text,
  price          numeric(10,2) not null,
  currency       text not null,
  status         text not null default 'active'
                   check (status in ('active', 'used', 'expired', 'cancelled')),
  payment_method text not null default 'pay_on_board',
  valid_from     timestamptz not null default now(),
  valid_until    timestamptz not null,
  used_at        timestamptz,
  used_by        uuid references users(id) on delete set null,
  vehicle_id     uuid references vehicles(id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists fare_tickets_operator_created
  on fare_tickets (operator_id, created_at desc);
create index if not exists fare_tickets_code on fare_tickets (code);

-- ---------- commuter-facing public layer ------------------------------------
-- Riders see the bus and where it is. No driver identity, no revenue.
create or replace view public_live_buses as
select distinct on (p.vehicle_id)
  p.vehicle_id,
  v.label,
  p.lat,
  p.lng,
  p.device_ts,
  extract(epoch from (now() - p.device_ts))::int as age_seconds,
  v.route_id,
  r.short_name as route_short_name,
  r.long_name as route_long_name,
  p.operator_id
from positions p
join vehicles v on v.id = p.vehicle_id
left join transit_routes r on r.id = v.route_id and r.active
where p.device_ts > now() - interval '15 minutes'
  and v.active
order by p.vehicle_id, p.device_ts desc;

-- Route/stop geometry and timetables are public inputs to the ETA engine;
-- only active routes are exposed and no tenant-private columns leak.
create or replace view public_route_stops as
select rs.route_id, rs.direction, rs.sequence, rs.offset_min,
       s.id as stop_id, s.name as stop_name, s.lat, s.lng
from transit_route_stops rs
join transit_stops s on s.id = rs.stop_id
join transit_routes r on r.id = rs.route_id and r.active;

create or replace view public_transit_trips as
select t.route_id, t.direction, t.day_mask, t.start_min
from transit_trips t
join transit_routes r on r.id = t.route_id and r.active;

create or replace view public_speed_profile as
select operator_id, day_of_week, hour_of_day,
       avg(speed_kmh)::float8 as avg_speed_kmh,
       count(*)::int as samples
from travel_time_samples
where sampled_at > now() - interval '28 days'
group by operator_id, day_of_week, hour_of_day;

create or replace view public_fare_products as
select fp.id, fp.operator_id, o.name as operator_name, o.slug as operator_slug,
       fp.code, fp.name, fp.description, fp.price::float8 as price,
       fp.currency, fp.validity_minutes
from fare_products fp
join operators o on o.id = fp.operator_id
where fp.active;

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

alter table transit_routes       enable row level security;
alter table transit_stops        enable row level security;
alter table transit_route_stops  enable row level security;
alter table transit_trips        enable row level security;
alter table travel_time_samples  enable row level security;
alter table fare_products        enable row level security;
alter table fare_tickets         enable row level security;

drop policy if exists tenant_all on transit_routes;
create policy tenant_all on transit_routes
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on transit_stops;
create policy tenant_all on transit_stops
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on transit_route_stops;
create policy tenant_all on transit_route_stops
  for all
  using (exists (
    select 1 from transit_routes r
     where r.id = route_id and r.operator_id = app_operator_id()
  ))
  with check (exists (
    select 1 from transit_routes r
     where r.id = route_id and r.operator_id = app_operator_id()
  ));

drop policy if exists tenant_all on transit_trips;
create policy tenant_all on transit_trips
  for all
  using (exists (
    select 1 from transit_routes r
     where r.id = route_id and r.operator_id = app_operator_id()
  ))
  with check (exists (
    select 1 from transit_routes r
     where r.id = route_id and r.operator_id = app_operator_id()
  ));

drop policy if exists tenant_all on travel_time_samples;
create policy tenant_all on travel_time_samples
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on fare_products;
create policy tenant_all on fare_products
  for all using (operator_id = app_operator_id())
  with check (operator_id = app_operator_id());

drop policy if exists tenant_all on fare_tickets;
create policy tenant_all on fare_tickets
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

-- ============================================================================
--  PUBLIC TICKET ISSUE / LOOKUP
--
--  Commuters are anonymous, but fare products and tickets are tenant rows
--  protected by RLS. These two SECURITY DEFINER functions (pinned search_path)
--  are the only anonymous gate: issue copies price/validity from an ACTIVE
--  product and never trusts a client-supplied price; lookup returns the
--  public status only (no phone).
-- ============================================================================

drop function if exists public_issue_ticket(uuid, text, text, text);
create function public_issue_ticket(
  p_product_id uuid,
  p_code       text,
  p_holder_name  text default null,
  p_holder_phone text default null
)
returns table (
  ticket_id     uuid,
  ticket_code   text,
  operator_id   uuid,
  operator_name text,
  product_name  text,
  price         double precision,
  currency      text,
  status        text,
  valid_from    timestamptz,
  valid_until   timestamptz,
  created_at    timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_product fare_products%rowtype;
  v_operator_name text;
  v_ticket fare_tickets%rowtype;
begin
  select fp.* into v_product
    from fare_products fp
   where fp.id = p_product_id and fp.active
   limit 1;
  if not found then
    return;
  end if;

  select o.name into v_operator_name
    from operators o
   where o.id = v_product.operator_id;

  insert into fare_tickets
    (operator_id, product_id, code, holder_name, holder_phone,
     price, currency, valid_until)
  values
    (v_product.operator_id, v_product.id, upper(p_code), p_holder_name,
     p_holder_phone, v_product.price, v_product.currency,
     now() + make_interval(mins => v_product.validity_minutes))
  returning * into v_ticket;

  ticket_id := v_ticket.id;
  ticket_code := v_ticket.code;
  operator_id := v_ticket.operator_id;
  operator_name := v_operator_name;
  product_name := v_product.name;
  price := v_ticket.price::float8;
  currency := v_ticket.currency;
  status := v_ticket.status;
  valid_from := v_ticket.valid_from;
  valid_until := v_ticket.valid_until;
  created_at := v_ticket.created_at;
  return next;
end
$$;

drop function if exists public_ticket_lookup(text);
create function public_ticket_lookup(p_code text)
returns table (
  ticket_code   text,
  status        text,
  product_name  text,
  operator_name text,
  price         double precision,
  currency      text,
  valid_from    timestamptz,
  valid_until   timestamptz,
  used_at       timestamptz,
  holder_name   text
)
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  select t.code,
         case
           when t.status = 'active' and t.valid_until <= now() then 'expired'
           else t.status
         end as status,
         fp.name,
         o.name,
         t.price::float8,
         t.currency,
         t.valid_from,
         t.valid_until,
         t.used_at,
         t.holder_name
    from fare_tickets t
    join fare_products fp on fp.id = t.product_id
    join operators o on o.id = t.operator_id
   where upper(t.code) = upper(trim(p_code))
   limit 1
$$;

revoke all on function public_issue_ticket(uuid, text, text, text) from public;
revoke all on function public_ticket_lookup(text) from public;
grant execute on function public_issue_ticket(uuid, text, text, text) to app_runtime;
grant execute on function public_ticket_lookup(text) to app_runtime;


