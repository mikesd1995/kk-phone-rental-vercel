-- KK Phone Rental Growth Studio Queue Hardening (Scenario C Failure Recovery + Atomic Execution Lock Index)
-- Additive & backward-compatible with 20261209162000_kk_growth_studio_queue.sql.
-- Strictly service_role only: zero anon/authenticated public access.

CREATE INDEX IF NOT EXISTS idx_kk_growth_queue_unsent_pending
  ON public.kk_growth_queue (kind, created_at)
  WHERE status = 'pending' AND telegram_message_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_kk_growth_queue_unclaimed_exec
  ON public.kk_growth_queue (id, status)
  WHERE (meta->>'executing_lock') IS NULL;

ALTER TABLE public.kk_growth_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kk_growth_queue FROM PUBLIC;
REVOKE ALL ON TABLE public.kk_growth_queue FROM anon;
REVOKE ALL ON TABLE public.kk_growth_queue FROM authenticated;
GRANT ALL ON TABLE public.kk_growth_queue TO service_role;
