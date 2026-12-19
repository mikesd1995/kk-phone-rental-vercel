-- 202612180001 | KK_GROWTH_FENCING_V1 | review only. No backfill, worker or external call.
-- Drain all legacy writers before an authorized cutover. Existing rows start unversioned.
begin;
set local lock_timeout = '3s';
alter table public.kk_growth_queue add column queue_revision uuid;
alter table public.kk_growth_queue enable row level security;
revoke all on table public.kk_growth_queue from public, anon, authenticated, service_role;
grant select, insert, update on table public.kk_growth_queue to service_role;

create function public.kk_growth_fence_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
declare
  pause_value jsonb;
  old_lock text;
  new_lock text := new.meta->>'executing_lock';
  proof text := new.meta->>'claim_proof';
  old_receipt text;
  new_receipt text := new.meta->>'buffer_post_id';
  checkpoint_fields constant text[] := array['buffer_reconciliation_required','buffer_post_id'];
  control_key constant text := 'control:growth_studio_pause';
begin
  if jsonb_typeof(new.meta) is distinct from 'object' then
    raise exception 'GROWTH_META_INVALID';
  end if;
  new.meta := new.meta - 'claim_proof';
  if tg_op = 'UPDATE' then
    old_lock := old.meta->>'executing_lock';
    old_receipt := old.meta->>'buffer_post_id';
    if new.id <> old.id or new.kind <> old.kind or new.dedup_key <> old.dedup_key
       or new.created_at <> old.created_at then
      raise exception 'GROWTH_IDENTITY_IMMUTABLE';
    end if;
    if old.status = 'published' or old.meta->>'ambiguous_outcome' = 'true'
       or (old_lock is null and old.meta->>'buffer_reconciliation_required' = 'true')
       or old.meta->>'lifecycle_state' in ('UNCONFIRMED','NEEDS_REVIEW') then
      raise exception 'GROWTH_RECONCILIATION_REQUIRED';
    end if;
    if old_lock is not null then
      -- A copied lock or completion marker cannot authorize a writer. Older
      -- held rows with no proof are retained for manual reconciliation.
      if proof is null or proof !~ '^[0-9a-f]{64}$'
         or encode(sha256(convert_to(proof,'UTF8')),'hex') is distinct from old.meta->>'claim_proof_hash' then
        raise exception 'GROWTH_CLAIM_REQUIRED';
      end if;
      if new_lock is not null then
        -- Only two append-only Buffer checkpoints may retain a live lock:
        -- persist dispatch intent, then append the exact Buffer receipt.
        if new_lock <> old_lock or new.kind <> 'promo_x' or new.dedup_key not like 'promo:%'
           or (to_jsonb(new) - 'meta') <> (to_jsonb(old) - 'meta')
           or (new.meta - checkpoint_fields) <> (old.meta - checkpoint_fields)
           or new.meta->'buffer_reconciliation_required' is distinct from 'true'::jsonb
           or old_receipt is not null or not (new.meta ? 'buffer_post_id')
           or (case when old.meta->>'buffer_reconciliation_required' = 'true'
                    then jsonb_typeof(new.meta->'buffer_post_id') is distinct from 'string'
                      or new_receipt !~ '^[A-Za-z0-9_-]{1,128}$'
                    else new.meta->'buffer_post_id' is distinct from 'null'::jsonb end) then
          raise exception 'GROWTH_CLAIM_IMMUTABLE';
        end if;
      elsif new.meta->>'completed_lock' is distinct from old_lock
            or new.meta->'executing_lock' is distinct from 'null'::jsonb
            or new.meta ? 'claim_proof_hash' then
        raise exception 'GROWTH_COMPLETION_REQUIRED';
      elsif old.meta->>'buffer_reconciliation_required' = 'true' and (
          (old_receipt is not null and new_receipt is distinct from old_receipt)
          or (new.status = 'published' and (old_receipt is null or new.x_post_id is null
              or new.meta->'buffer_reconciliation_required' is distinct from 'false'::jsonb))
          or (new.status <> 'published' and (new.status <> 'failed'
              or new.meta->'ambiguous_outcome' is distinct from 'true'::jsonb))) then
        raise exception 'GROWTH_BUFFER_RECONCILIATION_REQUIRED';
      end if;
    elsif proof is not null or new.status = 'published' then
      raise exception 'GROWTH_NO_EXECUTION_CLAIM';
    end if;
  elsif new.dedup_key <> control_key and (new.status <> 'pending' or new_lock is not null) then
    raise exception 'GROWTH_INSERT_PENDING_ONLY';
  end if;

  if old_lock is null and new_lock is not null then
    if tg_op <> 'UPDATE' or old.status not in ('pending','scheduled')
       or (to_jsonb(new) - 'meta') <> (to_jsonb(old) - 'meta')
       or new_lock !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(new.meta->>'claim_proof_hash','') !~ '^[0-9a-f]{64}$'
       or new.meta->>'buffer_reconciliation_required' = 'true' or new_receipt is not null then
      raise exception 'GROWTH_CLAIM_INVALID';
    end if;
  elsif old_lock is null and (new.meta ? 'claim_proof_hash' or proof is not null) then
    raise exception 'GROWTH_PROOF_FORBIDDEN';
  end if;

  if new.dedup_key = control_key then
    if new.status <> 'skipped' or new.kind <> 'promo_x' or new_lock is not null
       or jsonb_typeof(new.meta->'paused') is distinct from 'boolean' then
      raise exception 'GROWTH_PAUSE_INVALID';
    end if;
  elsif (new_lock is not null and old_lock is null)
      or (new.status = 'scheduled' and old_lock is null) then
    -- Serialize claim/schedule vs. a concurrent pause. A missing/malformed control fails closed.
    select meta->'paused' into pause_value from public.kk_growth_queue
      where dedup_key = control_key and status = 'skipped' and kind = 'promo_x' for share;
    if pause_value is distinct from 'false'::jsonb then
      raise exception 'GROWTH_PAUSED_OR_UNKNOWN';
    end if;
  end if;
  new.queue_revision := gen_random_uuid();
  new.updated_at := clock_timestamp();
  return new;
end
$$;
revoke all on function public.kk_growth_fence_v1() from public, anon, authenticated, service_role;
create trigger kk_growth_fence_v1 before insert or update on public.kk_growth_queue
  for each row execute function public.kk_growth_fence_v1();
commit;
