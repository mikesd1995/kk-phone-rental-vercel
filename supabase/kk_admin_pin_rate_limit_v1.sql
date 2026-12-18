-- KK Phone Rental — Persistent Admin PIN Rate Store (Phase 2), source-only migration.
-- NOT applied to any database by this commit. Independent owner/DBA review required.
-- Only a server-held service-role credential (KK_ADMIN_PIN_RATE_TOKEN) may call
-- public.kk_admin_pin_attempt_v1. Never expose service-role keys in browser code.
--
-- Semantics mirror PIN_ATTEMPT_LUA in server/admin-session.js 1:1:
--   - Atomic per-key transaction under advisory lock + row lock (no read-then-write race).
--   - Fixed failure window begins on failure #1 (p_window_ms).
--   - Lockout begins on failure #p_limit (p_block_ms).
--   - A correct PIN attempt (p_matched = true) CANNOT clear or bypass an active lockout.
--   - Returns scalar integer 0 (allowed) or remaining whole lockout seconds (1..ceil(p_block_ms/1000)).

begin;
set local lock_timeout = '3s';

create table if not exists public.kk_admin_pin_rate_buckets (
  bucket_key text primary key check (bucket_key ~ '^kk:admin:pin:v1:[0-9a-f]{64}$'),
  failure_count integer not null default 0 check (failure_count >= 0 and failure_count <= 1000),
  window_expires_at timestamptz not null,
  blocked_until timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists kk_admin_pin_rate_buckets_window_idx
  on public.kk_admin_pin_rate_buckets (window_expires_at);

create index if not exists kk_admin_pin_rate_buckets_blocked_idx
  on public.kk_admin_pin_rate_buckets (blocked_until)
  where blocked_until is not null;

alter table public.kk_admin_pin_rate_buckets enable row level security;

-- Reset default/prior privileges before granting exact server-only privileges.
revoke all on table public.kk_admin_pin_rate_buckets from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.kk_admin_pin_rate_buckets to service_role;

create or replace function public.kk_admin_pin_attempt_v1(
  p_key text,
  p_matched boolean,
  p_limit integer,
  p_window_ms integer,
  p_block_ms integer
) returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_max_retry_sec integer;
  v_row public.kk_admin_pin_rate_buckets%rowtype;
  v_found boolean := false;
  v_next_count integer;
  v_window_expires_at timestamptz;
  v_blocked_until timestamptz;
  v_remaining_sec integer;
begin
  if p_key is null
     or p_key !~ '^kk:admin:pin:v1:[0-9a-f]{64}$'
     or p_matched is null
     or p_limit is null or p_limit < 1 or p_limit > 100
     or p_window_ms is null or p_window_ms < 1000 or p_window_ms > 86400000
     or p_block_ms is null or p_block_ms < 1000 or p_block_ms > 86400000
  then
    raise exception 'ADMIN_PIN_RATE_INVALID';
  end if;

  v_max_retry_sec := pg_catalog.ceil(p_block_ms::numeric / 1000.0)::integer;

  -- Serialize concurrent attempts for the same HMAC bucket even before row creation.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_key, 0));

  select *
    into v_row
    from public.kk_admin_pin_rate_buckets
   where bucket_key = p_key
   for update;

  v_found := found;

  -- Active lockout always wins; even a correct PIN cannot bypass a live lockout.
  if v_found and v_row.blocked_until is not null then
    if v_row.blocked_until > v_now then
      v_remaining_sec := pg_catalog.ceil(extract(epoch from (v_row.blocked_until - v_now)))::integer;
      return pg_catalog.least(v_max_retry_sec, pg_catalog.greatest(1, v_remaining_sec));
    end if;
    -- Lockout expired: reset stale bucket cleanly.
    delete from public.kk_admin_pin_rate_buckets where bucket_key = p_key;
    v_found := false;
  elsif v_found and v_row.window_expires_at <= v_now then
    -- Fixed failure window expired: reset stale bucket cleanly.
    delete from public.kk_admin_pin_rate_buckets where bucket_key = p_key;
    v_found := false;
  end if;

  if p_matched then
    if v_found then
      delete from public.kk_admin_pin_rate_buckets where bucket_key = p_key;
    end if;
    -- Bounded opportunistic cleanup so free-tier storage stays compact.
    delete from public.kk_admin_pin_rate_buckets
     where bucket_key in (
       select b.bucket_key
         from public.kk_admin_pin_rate_buckets b
        where coalesce(b.blocked_until, b.window_expires_at) < (v_now - pg_catalog.make_interval(hours => 1))
        limit 25
     );
    return 0;
  end if;

  v_next_count := case when v_found then v_row.failure_count + 1 else 1 end;
  v_window_expires_at := case
    when v_found then v_row.window_expires_at
    else v_now + pg_catalog.make_interval(secs => (p_window_ms::double precision / 1000.0))
  end;

  if v_next_count >= p_limit then
    v_blocked_until := v_now + pg_catalog.make_interval(secs => (p_block_ms::double precision / 1000.0));
    insert into public.kk_admin_pin_rate_buckets (
      bucket_key, failure_count, window_expires_at, blocked_until, updated_at
    ) values (
      p_key, v_next_count, v_window_expires_at, v_blocked_until, v_now
    )
    on conflict (bucket_key) do update set
      failure_count = excluded.failure_count,
      window_expires_at = excluded.window_expires_at,
      blocked_until = excluded.blocked_until,
      updated_at = excluded.updated_at;
    return v_max_retry_sec;
  end if;

  insert into public.kk_admin_pin_rate_buckets (
    bucket_key, failure_count, window_expires_at, blocked_until, updated_at
  ) values (
    p_key, v_next_count, v_window_expires_at, null, v_now
  )
  on conflict (bucket_key) do update set
    failure_count = excluded.failure_count,
    window_expires_at = excluded.window_expires_at,
    blocked_until = null,
    updated_at = excluded.updated_at;

  return 0;
end;
$$;

revoke all on function public.kk_admin_pin_attempt_v1(text, boolean, integer, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.kk_admin_pin_attempt_v1(text, boolean, integer, integer, integer)
  to service_role;

commit;
