'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const GoogleOAuth = require('../server/kk-customer-google-oauth');

const CLIENT_ID = '123456789012-syntheticclientid.apps.googleusercontent.com';
const CLIENT_SECRET = 'synthetic-google-client-secret';
const CALLBACK = 'https://kk-phone-rental.vercel.app/api/kk-customer-auth?action=google_callback';
const SECRET = 'synthetic-super-long-server-session-secret-kk-123456';
const SUB = '109876543210987654321';
const LINE_USER = 'U' + 'a'.repeat(32);

test('AG-06 Google OAuth stays default-OFF and validates release gates fail-closed', () => {
  assert.equal(GoogleOAuth.configuration({}), null);
  assert.throws(
    () => GoogleOAuth.configuration({ KK_CUSTOMER_GOOGLE_LOGIN_ENABLED: 'true' }),
    /GOOGLE_LOGIN_RELEASE_GATES_UNMET/
  );
  const cfg = GoogleOAuth.configuration({
    KK_CUSTOMER_GOOGLE_LOGIN_ENABLED: 'true',
    KK_CUSTOMER_GOOGLE_MIGRATION_VERIFIED: 'true',
    KK_GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
    KK_GOOGLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET,
    KK_GOOGLE_OAUTH_CALLBACK_URL: CALLBACK,
    KK_CUSTOMER_AUTH_SESSION_SECRET: SECRET
  });
  assert.equal(cfg.host, 'kk-phone-rental.vercel.app');
});

test('AG-06 Google OAuth PKCE S256 flow seals returnTo allowlist and rejects tampered/expired flows', () => {
  const now = 1_700_000_000_000;
  const start = GoogleOAuth.beginLogin({
    clientId: CLIENT_ID,
    callbackUrl: CALLBACK,
    secret: SECRET,
    returnTo: '/portal/',
    mode: 'link',
    nowMs: now
  });
  const authUrl = new URL(start.url);
  assert.equal(authUrl.origin, 'https://accounts.google.com');
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authUrl.searchParams.get('scope'), 'openid email');

  const sealed = start.flowCookie.split(';')[0].split('=').slice(1).join('=');
  const state = authUrl.searchParams.get('state');
  const ok = GoogleOAuth.finishFlow({ sealed, state, secret: SECRET, nowMs: now + 5000 });
  assert.ok(ok);
  assert.equal(ok.returnTo, '/portal/');
  assert.equal(ok.mode, 'link');

  // Tampered state, expired flow, or wrong secret fail closed
  assert.equal(GoogleOAuth.finishFlow({ sealed, state: 'WRONG', secret: SECRET, nowMs: now + 5000 }), null);
  assert.equal(GoogleOAuth.finishFlow({ sealed, state, secret: SECRET, nowMs: now + GoogleOAuth.FLOW_TTL_MS + 1 }), null);
  assert.equal(GoogleOAuth.finishFlow({ sealed, state, secret: 'different-secret-at-least-32-chars-long', nowMs: now + 5000 }), null);

  // Open redirect attempt forced to '/'
  const evil = GoogleOAuth.beginLogin({
    clientId: CLIENT_ID,
    callbackUrl: CALLBACK,
    secret: SECRET,
    returnTo: 'https://evil.example/steal',
    nowMs: now
  });
  const evilSealed = evil.flowCookie.split(';')[0].split('=').slice(1).join('=');
  const evilState = new URL(evil.url).searchParams.get('state');
  assert.equal(GoogleOAuth.finishFlow({ sealed: evilSealed, state: evilState, secret: SECRET, nowMs: now + 1000 }).returnTo, '/');
});

test('AG-06 Google server-side OIDC verification requires verified email, exact aud/iss/nonce, and rejects Booking-ID-only linking', async () => {
  const now = 1_700_000_000_000;
  const start = GoogleOAuth.beginLogin({ clientId: CLIENT_ID, callbackUrl: CALLBACK, secret: SECRET, nowMs: now });
  const sealed = start.flowCookie.split(';')[0].split('=').slice(1).join('=');
  const state = new URL(start.url).searchParams.get('state');
  const flow = GoogleOAuth.finishFlow({ sealed, state, secret: SECRET, nowMs: now + 1000 });

  const mockFetch = claimsOverride => async url => {
    if (url.endsWith('/token')) return { ok: true, json: async () => ({ id_token: 'synthetic-google-jwt' }) };
    if (url.endsWith('/tokeninfo')) {
      return {
        ok: true,
        json: async () => ({
          iss: 'https://accounts.google.com',
          aud: CLIENT_ID,
          sub: SUB,
          email: 'Fan@Example.com',
          email_verified: 'true',
          nonce: flow.nonce,
          exp: String(Math.floor(now / 1000) + 600),
          iat: String(Math.floor(now / 1000)),
          ...claimsOverride
        })
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const identity = await GoogleOAuth.authenticateCode({
    code: 'synthetic-auth-code',
    verifier: flow.verifier,
    nonce: flow.nonce,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    callbackUrl: CALLBACK,
    fetchImpl: mockFetch({}),
    nowMs: now + 1000
  });
  assert.equal(identity.google_sub, SUB);
  assert.equal(identity.email_verified, true);
  assert.match(identity.email_hash, /^[0-9a-f]{64}$/);
  assert.equal(identity.authentication, 'GOOGLE_ID_TOKEN_SERVER_VERIFIED');

  // Unverified email MUST be rejected
  await assert.rejects(
    () => GoogleOAuth.authenticateCode({
      code: 'synthetic-auth-code',
      verifier: flow.verifier,
      nonce: flow.nonce,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      callbackUrl: CALLBACK,
      fetchImpl: mockFetch({ email_verified: 'false' }),
      nowMs: now + 1000
    }),
    /GOOGLE_ID_TOKEN_CLAIMS_INVALID/
  );

  // Account linking policy: Booking ID alone FORBIDDEN; requires BOTH verified LINE & Google identities
  assert.deepEqual(GoogleOAuth.decideAccountLink({ bookingIdOnly: true }), { allow: false, reason: 'BOOKING_ID_ALONE_FORBIDDEN' });
  assert.equal(GoogleOAuth.decideAccountLink({ googleIdentity: identity }).allow, false);
  const linked = GoogleOAuth.decideAccountLink({
    lineSession: { provider_id: 'kk-provider', line_user_id: LINE_USER, authentication: 'LINE_ID_TOKEN_SERVER_VERIFIED' },
    googleIdentity: identity
  });
  assert.equal(linked.allow, true);
  assert.equal(linked.line_user_id, LINE_USER);
  assert.equal(linked.google_sub, SUB);
});

test('AG-06 SQL migration enforces RLS, partial active google_sub uniqueness, NULL guards, least-privilege service_role grants, and anti-hijack guard', () => {
  const sql = fs.readFileSync(path.resolve(__dirname, '..', 'supabase', 'kk_customer_google_link_v2.sql'), 'utf8');
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /create unique index if not exists kk_customer_google_links_active_sub_uidx[\s\S]+where revoked_at is null/i);
  assert.doesNotMatch(sql, /^\s*unique\s*\(google_sub\)/im, 'Unconditional unique(google_sub) would break relinking after unlink');
  assert.match(sql, /p_token_hash is null/i);
  assert.match(sql, /p_google_sub is null/i);
  assert.match(sql, /revoke all on table public\.kk_customer_google_links from public, anon, authenticated, service_role/i);
  assert.match(sql, /GOOGLE_ACCOUNT_ALREADY_LINKED/);
  assert.match(sql, /security invoker set search_path = ''/i);
  assert.equal(sql.split('commit;').length - 1, 1);
});
