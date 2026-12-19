-- Local audit candidate. Apply separately to each reviewed target. The control
-- plane and Inbox can be on different projects. Never create the other schema.
do $audit$
begin
  if to_regclass('public.kk_admin_write_locks') is not null
     or to_regclass('public.kk_admin_write_receipts') is not null then
    if to_regclass('public.kk_admin_write_locks') is null
       or to_regclass('public.kk_admin_write_receipts') is null then
      raise exception 'ADMIN_RECEIPT_SCHEMA_INCOMPLETE';
    end if;

    -- Lock order is always current scope, then receipt. Evaluate wall-clock
    -- expiry after taking the row lock, including when we had to wait for it.
    create or replace function public.kk_admin_receipt_owns_lock(
      p_request_id text, p_fencing_token bigint
    ) returns boolean language plpgsql security invoker set search_path = ''
    as $lock$
    declare
      v_lock public.kk_admin_write_locks%rowtype;
    begin
      if p_request_id is null or p_fencing_token is null or p_fencing_token <= 0 then
        return false;
      end if;
      select * into v_lock from public.kk_admin_write_locks where scope = 'core-admin' for update;
      return found and v_lock.holder_request_id is not distinct from p_request_id
        and v_lock.fencing_token = p_fencing_token
        and v_lock.lease_until is not null and v_lock.lease_until > clock_timestamp();
    end
    $lock$;
    revoke all on function public.kk_admin_receipt_owns_lock(text,bigint)
      from public, anon, authenticated, service_role;

    create or replace function public.kk_admin_receipt_prepare(
      p_request_id text, p_action text, p_payload_hash text, p_fencing_token bigint
    ) returns table(receipt_state text, created boolean, conflict boolean)
    language plpgsql security definer set search_path = ''
    as $prepare$
    declare
      v_row public.kk_admin_write_receipts%rowtype;
    begin
      if p_request_id is null or length(btrim(p_request_id)) < 8 or length(p_request_id) > 160 then
        raise exception 'RECEIPT_REQUEST_ID_INVALID';
      end if;
      if p_action is null or length(btrim(p_action)) < 1 or length(p_action) > 80 then
        raise exception 'RECEIPT_ACTION_INVALID';
      end if;
      if p_payload_hash is null or length(btrim(p_payload_hash)) < 32 or length(p_payload_hash) > 128 then
        raise exception 'RECEIPT_HASH_INVALID';
      end if;
      if not public.kk_admin_receipt_owns_lock(p_request_id, p_fencing_token) then
        return query select 'FENCE_REJECTED'::text, false, true;
        return;
      end if;
      insert into public.kk_admin_write_receipts(request_id, action, payload_hash, state, fencing_token)
        values(p_request_id, p_action, p_payload_hash, 'PREPARED', p_fencing_token)
        on conflict(request_id) do nothing;
      if found then
        return query select 'PREPARED'::text, true, false;
        return;
      end if;
      select * into strict v_row from public.kk_admin_write_receipts where request_id = p_request_id;
      return query select v_row.state, false,
        v_row.action is distinct from p_action or v_row.payload_hash is distinct from p_payload_hash
          or v_row.fencing_token is distinct from p_fencing_token;
    end
    $prepare$;

    create or replace function public.kk_admin_receipt_commit(
      p_request_id text, p_fencing_token bigint, p_result_hash text, p_result_json jsonb
    ) returns boolean language plpgsql security definer set search_path = ''
    as $commit$
    begin
      if p_result_hash is null or length(btrim(p_result_hash)) < 32 or length(p_result_hash) > 128
         or not public.kk_admin_receipt_owns_lock(p_request_id, p_fencing_token) then
        return false;
      end if;
      update public.kk_admin_write_receipts
        set state = 'COMMITTED', result_hash = p_result_hash,
            result_json = coalesce(p_result_json, '{}'::jsonb), error_code = null, updated_at = clock_timestamp()
        where request_id = p_request_id and fencing_token = p_fencing_token and state = 'PREPARED';
      if found then return true; end if;
      -- An identical retry is read-only, including updated_at.
      return exists (
        select 1 from public.kk_admin_write_receipts
        where request_id = p_request_id and fencing_token = p_fencing_token and state = 'COMMITTED'
          and result_hash = p_result_hash and result_json = coalesce(p_result_json, '{}'::jsonb)
      );
    end
    $commit$;

    create or replace function public.kk_admin_receipt_fail(
      p_request_id text, p_fencing_token bigint, p_error_code text
    ) returns boolean language plpgsql security definer set search_path = ''
    as $fail$
    begin
      if not public.kk_admin_receipt_owns_lock(p_request_id, p_fencing_token) then
        return false;
      end if;
      update public.kk_admin_write_receipts
        set state = 'FAILED', error_code = left(coalesce(p_error_code, 'WRITE_FAILED'), 120),
            updated_at = clock_timestamp()
        where request_id = p_request_id and fencing_token = p_fencing_token and state = 'PREPARED';
      return found;
    end
    $fail$;

    revoke all on function public.kk_admin_receipt_prepare(text,text,text,bigint),
      public.kk_admin_receipt_commit(text,bigint,text,jsonb), public.kk_admin_receipt_fail(text,bigint,text)
      from public, anon, authenticated;
    grant execute on function public.kk_admin_receipt_prepare(text,text,text,bigint),
      public.kk_admin_receipt_commit(text,bigint,text,jsonb), public.kk_admin_receipt_fail(text,bigint,text)
      to service_role;
  elsif to_regclass('kk_private.inbox_conversations') is null then
    raise exception 'AUDIT_NO_COMPATIBLE_SCHEMA';
  end if;

  if to_regclass('kk_private.inbox_conversations') is not null then
    -- Preserve the complete preview when an earlier delivery arrives later. Keep
    -- the new message, its audit record and unread increment in the same transaction.
    create or replace function kk_private.keep_inbox_preview_order()
    returns trigger language plpgsql security invoker set search_path = ''
    as $preview$
    begin
      if old.last_message_at is not null and
          (new.last_message_at is null or new.last_message_at < old.last_message_at) then
        new.last_message_at := old.last_message_at;
        new.last_message_text := old.last_message_text;
        new.last_message_type := old.last_message_type;
        new.display_name := old.display_name;
        new.status := old.status;
      end if;
      return new;
    end
    $preview$;
    revoke all on function kk_private.keep_inbox_preview_order() from public, anon, authenticated;
    create or replace trigger kk_inbox_preview_order
      before update of last_message_at, last_message_text, last_message_type
      on kk_private.inbox_conversations
      for each row execute function kk_private.keep_inbox_preview_order();

    if to_regclass('kk_private.inbox_messages') is not null then
      -- Apply the limit to actual message time, including on an Inbox-only install.
      create or replace function public.kk_inbox_list_messages(p_conversation_id text,p_limit integer default 200)
      returns jsonb language sql security invoker set search_path=pg_catalog,kk_private as $$
       select coalesce(jsonb_agg(to_jsonb(x) order by coalesce(x.received_at,x.sent_at) asc nulls first,
         x.created_at asc,x.message_id asc),'[]'::jsonb)
       from (select message_id,conversation_id,channel,external_user_id,direction,message_type,body_text,received_at,sent_at,redelivery,created_at
       from kk_private.inbox_messages where conversation_id=p_conversation_id
       order by coalesce(received_at,sent_at) desc nulls last,created_at desc,message_id desc
       limit greatest(1,least(coalesce(p_limit,200),500))) x
      $$;
      revoke all on function public.kk_inbox_list_messages(text,integer) from public, anon, authenticated;
      grant execute on function public.kk_inbox_list_messages(text,integer) to service_role;
    end if;
  end if;
end
$audit$;
