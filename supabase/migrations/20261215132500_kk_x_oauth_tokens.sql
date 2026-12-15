-- KK Phone Rental Durable Encrypted X OAuth 2.0 Token Store + Single-Use PKCE State
-- Strictly service-role only: zero anon/authenticated/public access.
-- Access & refresh tokens are encrypted at rest with AES-256-GCM using server-side KK_X_CLIENT_SECRET.

CREATE TABLE IF NOT EXISTS public.kk_x_oauth_tokens (
  account_key text PRIMARY KEY,
  x_user_id text,
  x_username text,
  scope text,
  access_token_enc text,
  refresh_token_enc text,
  expires_at timestamptz,
  pkce_state text,
  pkce_verifier_enc text,
  pkce_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.kk_x_oauth_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kk_x_oauth_tokens FROM PUBLIC;
REVOKE ALL ON TABLE public.kk_x_oauth_tokens FROM anon;
REVOKE ALL ON TABLE public.kk_x_oauth_tokens FROM authenticated;
GRANT ALL ON TABLE public.kk_x_oauth_tokens TO service_role;
