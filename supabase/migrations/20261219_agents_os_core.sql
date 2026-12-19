-- KK Phone Rental Autonomous Company OS — Phase 1 Core State Bus
-- Strictly service_role only: zero PUBLIC / anon / authenticated access.
-- Mirrors AGENTS_OS_BLUEPRINT.md §4 (4 core tables + RLS + updated_at triggers + registry seed).

-- 1. Central Job Queue & State Machine
CREATE TABLE IF NOT EXISTS public.agent_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT UNIQUE NOT NULL,
  job_type TEXT NOT NULL, -- e.g. EVENT_LEAD, CAMPAIGN_BRIEF, X_POST, SLIP_RECON, OPS_CHECKLIST
  owner_agent TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'NEW', 'BRIEFED', 'ASSET_READY', 'DRAFT_READY',
    'QC_PASSED', 'QC_FAILED', 'PENDING_APPROVAL',
    'APPROVED', 'REJECTED', 'PUBLISHED', 'COMPLETED', 'FAILED', 'DEAD_LETTER'
  )),
  priority SMALLINT NOT NULL DEFAULT 5,
  scheduled_at TIMESTAMPTZ,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  retry_count SMALLINT NOT NULL DEFAULT 0,
  max_retries SMALLINT NOT NULL DEFAULT 3,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_jobs_status_sched
  ON public.agent_jobs (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_owner
  ON public.agent_jobs (owner_agent, status);

-- 2. Human-on-Top Approval Gate
CREATE TABLE IF NOT EXISTS public.agent_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.agent_jobs(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL,
  approval_tier TEXT NOT NULL CHECK (approval_tier IN ('TIER_1', 'TIER_2')),
  summary TEXT NOT NULL,
  telegram_chat_id BIGINT,
  telegram_topic_id BIGINT,
  telegram_message_id BIGINT,
  decision TEXT NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXPIRED')),
  decided_by TEXT,
  decision_note TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_approvals_pending
  ON public.agent_approvals (decision, created_at DESC);

-- 3. Agent Heartbeats & Circuit Breaker Registry
CREATE TABLE IF NOT EXISTS public.agent_heartbeats (
  agent_name TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  is_paused BOOLEAN NOT NULL DEFAULT false,
  circuit_state TEXT NOT NULL DEFAULT 'CLOSED' CHECK (circuit_state IN ('CLOSED', 'OPEN', 'HALF_OPEN')),
  consecutive_failures SMALLINT NOT NULL DEFAULT 0,
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  expected_interval_minutes INTEGER NOT NULL DEFAULT 60,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Audit & API Token Cost Log
CREATE TABLE IF NOT EXISTS public.agent_audit_log (
  id BIGSERIAL PRIMARY KEY,
  agent_name TEXT NOT NULL,
  job_id UUID REFERENCES public.agent_jobs(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  model_used TEXT,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  estimated_cost_usd NUMERIC(10, 6) DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_audit_log_agent_time
  ON public.agent_audit_log (agent_name, created_at DESC);

-- Automatic updated_at maintenance for mutable tables
CREATE OR REPLACE FUNCTION public.kk_agents_os_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agent_jobs_updated_at ON public.agent_jobs;
CREATE TRIGGER trg_agent_jobs_updated_at
  BEFORE UPDATE ON public.agent_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.kk_agents_os_touch_updated_at();

DROP TRIGGER IF EXISTS trg_agent_heartbeats_updated_at ON public.agent_heartbeats;
CREATE TRIGGER trg_agent_heartbeats_updated_at
  BEFORE UPDATE ON public.agent_heartbeats
  FOR EACH ROW
  EXECUTE FUNCTION public.kk_agents_os_touch_updated_at();

-- Strict Row-Level Security & Least-Privilege Grants (service_role only)
ALTER TABLE public.agent_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_audit_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.agent_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_approvals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_heartbeats FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_audit_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.agent_audit_log_id_seq FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.agent_jobs TO service_role;
GRANT ALL ON TABLE public.agent_approvals TO service_role;
GRANT ALL ON TABLE public.agent_heartbeats TO service_role;
GRANT ALL ON TABLE public.agent_audit_log TO service_role;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.agent_audit_log_id_seq TO service_role;

-- Seed 15 cloud agents + local dev-team entry (idempotent, last_run_at NULL until activated)
INSERT INTO public.agent_heartbeats (agent_name, department, expected_interval_minutes)
VALUES
  ('chief-of-staff',       'command',    1440),
  ('manager-qc',           'command',    1440),
  ('knowledge-librarian',  'command',     360),
  ('event-radar',          'growth',      720),
  ('marketing-strategist', 'growth',     1440),
  ('design-producer',      'growth',     1440),
  ('x-copywriter',         'growth',     1440),
  ('x-publisher',          'growth',       15),
  ('sales-inquiry',        'sales',      1440),
  ('booking-onboarding',   'sales',      1440),
  ('after-sales-review',   'sales',      1440),
  ('ops-logistics',        'ops',         720),
  ('asset-maintenance',    'ops',       10080),
  ('finance-recon',        'ops',        1440),
  ('watchdog-sre',         'sre',          15),
  ('dev-team',             'sre',       43200)
ON CONFLICT (agent_name) DO NOTHING;
