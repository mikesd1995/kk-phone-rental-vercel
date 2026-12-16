-- KK Phone Rental — Customer Google OIDC Account Linking (AG-06), source-only migration.
-- NOT applied automatically. Independent DBA/security review & Owner approval required.
-- Only a server-held service_role credential may call these RPCs. Never expose to anon/authenticated.
-- Existing Inbox, LINE sessions, Terms evidence, bookings and Admin remain unchanged.

begin;

create table if not exists public.kk_customer_google_links (
  id bigint generated always as identity primary key,
  provider_id text not null check (length(provider_id) between 1 and 128),
  line_user_id text not null check (line_user_id ~ '^U[0-9a-f]{32}$'),
  google_sub text not null check (google_sub ~ '^[0-9]{10,40}$'),
  email_hash text not null default '' check (email_hash = '' or email_hash ~ '^[0-9a-f]{64}$'),
  linked_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (provider_id, line_user_id)
);

-- Partial unique index ensures one active Google account maps to at most one active LINE account,
-- while allowing safe relinking after a prior link is unlinked (revoked_at is not null).
create unique index if not exists kk_customer_google_links_active_sub_uidx
  on public.kk_customer_google_links (google_sub)
  where revoked_at is null;

create index if not exists kk_customer_google_links_line_idx
  on public.kk_customer_google_links (provider_id, line_user_id)
  where revoked_at is null;

alter table public.kk_customer_google_links enable row level security;

revoke all on table public.kk_customer_google_links from public, anon, authenticated, service_role;
revoke all on sequence public.kk_customer_google_links_id_seq from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.kk_customer_google_links to service_role;
grant usage, select on sequence public.kk_customer_google_links_id_seq to service_role;

create or replace function public.kk_customer_google_link_upsert(
  p_token_hash text,
  p_google_sub text,
  p_email_hash text
) returns table(provider_id text, line_user_id text, google_sub text, linked_at timestamptz)
language plpgsql security invoker set search_path = ''
as $$
#variable_conflict use_column
declare v_provider text; v_user text; v_email_hash text;
begin
  v_email_hash := coalesce(p_email_hash, '');
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_google_sub is null or p_google_sub !~ '^[0-9]{10,40}$'
     or (v_email_hash <> '' and v_email_hash !~ '^[0-9a-f]{64}$')
  then raise exception 'CUSTOMER_GOOGLE_LINK_INVALID'; end if;

  select s.provider_id, s.line_user_id into v_provider, v_user
  from public.kk_customer_line_sessions s
  where s.token_hash = p_token_hash and s.expires_at > now() and s.revoked_at is null;
  if not found then raise exception 'CUSTOMER_SESSION_EXPIRED'; end if;

  -- Prevent hijacking a google_sub already actively bound to a different LINE account
  if exists (
    select 1 from public.kk_customer_google_links g
    where g.google_sub = p_google_sub
      and g.revoked_at is null
      and (g.provider_id <> v_provider or g.line_user_id <> v_user)
  ) then raise exception 'GOOGLE_ACCOUNT_ALREADY_LINKED'; end if;

  insert into public.kk_customer_google_links(provider_id, line_user_id, google_sub, email_hash, linked_at, revoked_at)
  values (v_provider, v_user, p_google_sub, v_email_hash, now(), null)
  on conflict (provider_id, line_user_id) do update
    set google_sub = excluded.google_sub,
        email_hash = excluded.email_hash,
        linked_at = now(),
        revoked_at = null;

  return query
  select g.provider_id, g.line_user_id, g.google_sub, g.linked_at
  from public.kk_customer_google_links g
  where g.provider_id = v_provider and g.line_user_id = v_user and g.revoked_at is null
  limit 1;
end; $$;

create or replace function public.kk_customer_google_link_lookup(
  p_google_sub text
) returns table(provider_id text, line_user_id text, linked_at timestamptz)
language sql security invoker set search_path = ''
as $$
  select g.provider_id, g.line_user_id, g.linked_at
  from public.kk_customer_google_links g
  where p_google_sub is not null
    and p_google_sub ~ '^[0-9]{10,40}$'
    and g.google_sub = p_google_sub
    and g.revoked_at is null
  limit 1;
$$;

create or replace function public.kk_customer_google_link_unlink(
  p_token_hash text
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare v_provider text; v_user text; n integer;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  select s.provider_id, s.line_user_id into v_provider, v_user
  from public.kk_customer_line_sessions s
  where s.token_hash = p_token_hash and s.expires_at > now() and s.revoked_at is null;
  if not found then return false; end if;

  update public.kk_customer_google_links
  set revoked_at = now()
  where provider_id = v_provider and line_user_id = v_user and revoked_at is null;
  get diagnostics n = row_count;
  return n > 0;
end; $$;

revoke all on function public.kk_customer_google_link_upsert(text,text,text) from public, anon, authenticated;
revoke all on function public.kk_customer_google_link_lookup(text) from public, anon, authenticated;
revoke all on function public.kk_customer_google_link_unlink(text) from public, anon, authenticated;
grant execute on function public.kk_customer_google_link_upsert(text,text,text) to service_role;
grant execute on function public.kk_customer_google_link_lookup(text) to service_role;
grant execute on function public.kk_customer_google_link_unlink(text) to service_role;

commit;
