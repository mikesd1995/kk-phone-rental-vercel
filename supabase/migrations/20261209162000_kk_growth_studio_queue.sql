-- KK Phone Rental Growth Studio Queue (Telegram Approval + Scheduled X Posts + Event Scanner Candidates)
-- Strictly service-role only: zero anon/authenticated public access.

CREATE TABLE IF NOT EXISTS public.kk_growth_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('promo_x', 'scan_event')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scheduled', 'published', 'skipped', 'failed')),
  dedup_key text NOT NULL UNIQUE,
  event_id text,
  event_name text NOT NULL,
  event_date text,
  venue text,
  poster_url text,
  min_price integer DEFAULT 0,
  lang text NOT NULL DEFAULT 'th' CHECK (lang IN ('th', 'en')),
  variant_index integer NOT NULL DEFAULT 0,
  caption_text text,
  scheduled_for timestamptz,
  telegram_chat_id text,
  telegram_message_id bigint,
  x_post_id text,
  x_post_url text,
  published_event_id text,
  error_message text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kk_growth_queue_kind_status
  ON public.kk_growth_queue (kind, status, scheduled_for);

CREATE INDEX IF NOT EXISTS idx_kk_growth_queue_tg_msg
  ON public.kk_growth_queue (telegram_chat_id, telegram_message_id)
  WHERE telegram_message_id IS NOT NULL;

ALTER TABLE public.kk_growth_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kk_growth_queue FROM PUBLIC;
REVOKE ALL ON TABLE public.kk_growth_queue FROM anon;
REVOKE ALL ON TABLE public.kk_growth_queue FROM authenticated;
GRANT ALL ON TABLE public.kk_growth_queue TO service_role;
