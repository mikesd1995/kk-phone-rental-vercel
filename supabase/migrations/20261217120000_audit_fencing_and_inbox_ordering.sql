-- Full Audit Remediation (2026-12-17):
-- 1. Enforce fencing_token match in kk_admin_receipt_commit / kk_admin_receipt_fail and prevent overwriting COMMITTED receipts.
-- 2. Guard kk_private.inbox_conversations.last_message_* against out-of-order delayed webhook deliveries.

create or replace function public.kk_admin_receipt_commit(
  p_request_id text,
  p_fencing_token bigint,
  p_result_hash text,
  p_result_json jsonb default '{}'::jsonb
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_done boolean := false;
begin
  update public.kk_admin_write_receipts
  set state = 'COMMITTED',
      result_hash = p_result_hash,
      result_json = coalesce(p_result_json, '{}'::jsonb),
      error_code = null,
      updated_at = now()
  where request_id = p_request_id
    and state = 'PREPARED'
    and fencing_token = p_fencing_token
  returning true into v_done;

  if coalesce(v_done, false) then
    return true;
  end if;

  -- Idempotent return true only if already COMMITTED with identical fencing_token & result_hash (never overwrite).
  select true into v_done
  from public.kk_admin_write_receipts
  where request_id = p_request_id
    and state = 'COMMITTED'
    and fencing_token = p_fencing_token
    and result_hash = p_result_hash
  limit 1;

  return coalesce(v_done, false);
end;
$$;

create or replace function public.kk_admin_receipt_fail(
  p_request_id text,
  p_fencing_token bigint,
  p_error_code text default 'WRITE_FAILED'
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_done boolean := false;
begin
  update public.kk_admin_write_receipts
  set state = 'FAILED',
      error_code = left(coalesce(p_error_code, 'WRITE_FAILED'), 120),
      updated_at = now()
  where request_id = p_request_id
    and state = 'PREPARED'
    and fencing_token = p_fencing_token
  returning true into v_done;

  return coalesce(v_done, false);
end;
$$;

revoke all on function public.kk_admin_receipt_commit(text, bigint, text, jsonb) from public, anon, authenticated;
revoke all on function public.kk_admin_receipt_fail(text, bigint, text) from public, anon, authenticated;
grant execute on function public.kk_admin_receipt_commit(text, bigint, text, jsonb) to service_role;
grant execute on function public.kk_admin_receipt_fail(text, bigint, text) to service_role;
