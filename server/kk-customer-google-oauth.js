'use strict';

// KK Phone Rental — Isolated, Default-OFF Google OIDC Login & Account Linking Engine (AG-06)
// Security invariants (Governance V6.2 FINAL §22):
// 1. Default-OFF unless KK_CUSTOMER_GOOGLE_LOGIN_ENABLED === 'true' and all release gates pass.
// 2. Uses OAuth 2.0 + OIDC + PKCE S256 + state + nonce sealed in AES-256-GCM __Host- cookie.
// 3. Strictly allowlists return_to ('/' or '/portal/' ONLY — never open redirects).
// 4. Verifies ID token server-side via Google tokeninfo (iss, aud, sub, email_verified, exp, nonce).
// 5. Booking ID alone can NEVER authenticate, expose private customer data, or link an account.

const crypto = require('node:crypto');
const LineOAuth = require('./kk-customer-line-oauth');

const CONTRACT_VERSION = 'KK_CUSTOMER_GOOGLE_LINK_V1';
const FLOW_COOKIE = '__Host-kk_google_flow';
const FLOW_TTL_MS = 10 * 60 * 1000;
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
const VALID_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const GOOGLE_SUB_RE = /^[0-9]{10,40}$/;
const LINE_USER_RE = /^U[0-9a-f]{32}$/;

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

function keyFromSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('GOOGLE_FLOW_SECRET_REQUIRED');
  return crypto.createHmac('sha256', secret).update('kk-google-flow-key-v1').digest();
}

function sealFlow(flow, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFromSecret(secret), iv);
  cipher.setAAD(Buffer.from('kk-google-oauth-flow-v1'));
  const body = Buffer.concat([cipher.update(JSON.stringify(flow), 'utf8'), cipher.final()]);
  return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

function unsealFlow(value, secret) {
  if (typeof value !== 'string' || value.length > 1500) return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const body = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || body.length > 1000) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFromSecret(secret), iv);
    decipher.setAAD(Buffer.from('kk-google-oauth-flow-v1'));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
  } catch (_) {
    return null;
  }
}

function configuration(env = process.env) {
  if (env.KK_CUSTOMER_GOOGLE_LOGIN_ENABLED !== 'true') return null;
  const required = [
    'KK_GOOGLE_OAUTH_CLIENT_ID',
    'KK_GOOGLE_OAUTH_CLIENT_SECRET',
    'KK_GOOGLE_OAUTH_CALLBACK_URL',
    'KK_CUSTOMER_AUTH_SESSION_SECRET'
  ];
  if (env.KK_CUSTOMER_GOOGLE_MIGRATION_VERIFIED !== 'true' || required.some(k => !env[k])) {
    throw new Error('GOOGLE_LOGIN_RELEASE_GATES_UNMET');
  }
  const cb = new URL(env.KK_GOOGLE_OAUTH_CALLBACK_URL);
  if (cb.protocol !== 'https:' || cb.username || cb.password || cb.hash ||
      cb.pathname !== '/api/kk-customer-auth' || cb.search !== '?action=google_callback') {
    throw new Error('GOOGLE_CALLBACK_INVALID');
  }
  if (!/^[A-Za-z0-9._-]{16,160}\.apps\.googleusercontent\.com$/.test(String(env.KK_GOOGLE_OAUTH_CLIENT_ID)) ||
      String(env.KK_CUSTOMER_AUTH_SESSION_SECRET).length < 32) {
    throw new Error('GOOGLE_CONFIG_INVALID');
  }
  return Object.freeze({
    clientId: env.KK_GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: env.KK_GOOGLE_OAUTH_CLIENT_SECRET,
    callbackUrl: cb.href,
    origin: cb.origin,
    host: cb.host,
    secret: env.KK_CUSTOMER_AUTH_SESSION_SECRET
  });
}

function beginLogin({ clientId, callbackUrl, secret, returnTo = '/portal/', mode = 'login', nowMs = Date.now() }) {
  if (!/^[A-Za-z0-9._-]{16,160}\.apps\.googleusercontent\.com$/.test(String(clientId || ''))) {
    throw new Error('GOOGLE_CLIENT_ID_INVALID');
  }
  if (!Number.isFinite(nowMs)) throw new Error('CLOCK_INVALID');
  const cb = new URL(callbackUrl);
  if (cb.protocol !== 'https:' || cb.username || cb.password || cb.hash) throw new Error('CALLBACK_INVALID');
  const safeMode = mode === 'link' ? 'link' : 'login';
  const flow = {
    state: LineOAuth.randomToken(),
    nonce: LineOAuth.randomToken(),
    verifier: LineOAuth.randomToken(48),
    returnTo: LineOAuth.normalizeReturnTo(returnTo),
    mode: safeMode,
    issued: nowMs
  };
  const challenge = crypto.createHash('sha256').update(flow.verifier).digest('base64url');
  const url = new URL(AUTH_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', String(clientId));
  url.searchParams.set('redirect_uri', cb.href);
  url.searchParams.set('scope', 'openid email');
  url.searchParams.set('state', flow.state);
  url.searchParams.set('nonce', flow.nonce);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return {
    url: url.href,
    flowCookie: LineOAuth.cookie(FLOW_COOKIE, sealFlow(flow, secret), FLOW_TTL_MS / 1000)
  };
}

function finishFlow({ sealed, state, secret, nowMs = Date.now() }) {
  const flow = unsealFlow(sealed, secret);
  if (!flow || !Number.isFinite(nowMs) || !Number.isFinite(flow.issued) ||
      flow.issued > nowMs || nowMs - flow.issued > FLOW_TTL_MS ||
      !constantTimeEqual(flow.state, state) ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(flow.verifier) ||
      !/^[A-Za-z0-9_-]{30,100}$/.test(flow.nonce)) {
    return null;
  }
  return {
    nonce: flow.nonce,
    verifier: flow.verifier,
    returnTo: LineOAuth.normalizeReturnTo(flow.returnTo),
    mode: flow.mode === 'link' ? 'link' : 'login'
  };
}

async function postForm(url, values, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(values).toString(),
      signal: controller.signal
    });
    if (!res || !res.ok) throw new Error('GOOGLE_IDENTITY_PROVIDER_UNAVAILABLE');
    const json = await res.json();
    if (!json || typeof json !== 'object') throw new Error('GOOGLE_IDENTITY_PROVIDER_INVALID');
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function authenticateCode({ code, verifier, nonce, clientId, clientSecret, callbackUrl, hashSecret = '', fetchImpl = fetch, nowMs = Date.now() }) {
  if (typeof code !== 'string' || code.length < 4 || code.length > 2048 ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(verifier) ||
      !/^[A-Za-z0-9_-]{30,100}$/.test(nonce)) {
    throw new Error('GOOGLE_AUTH_RESPONSE_INVALID');
  }
  const token = await postForm(TOKEN_URL, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: callbackUrl,
    client_id: clientId,
    client_secret: clientSecret,
    code_verifier: verifier
  }, fetchImpl);
  if (typeof token.id_token !== 'string' || token.id_token.length > 8192) {
    throw new Error('GOOGLE_ID_TOKEN_MISSING');
  }
  const claims = await postForm(TOKENINFO_URL, { id_token: token.id_token }, fetchImpl);
  const seconds = Math.floor(nowMs / 1000);
  const exp = Number(claims.exp);
  const iat = Number(claims.iat);
  const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
  if (!VALID_ISSUERS.has(String(claims.iss || '')) ||
      String(claims.aud || '') !== String(clientId) ||
      !GOOGLE_SUB_RE.test(String(claims.sub || '')) ||
      !emailVerified ||
      !constantTimeEqual(String(claims.nonce || ''), nonce) ||
      !Number.isFinite(exp) || exp <= seconds ||
      !Number.isFinite(iat) || iat > seconds + 60) {
    throw new Error('GOOGLE_ID_TOKEN_CLAIMS_INVALID');
  }
  const normalizedEmail = claims.email ? String(claims.email).trim().toLowerCase() : '';
  const hmacKey = String(hashSecret || clientSecret || '');
  const emailHash = normalizedEmail
    ? crypto.createHmac('sha256', hmacKey).update('kk-google-email-v1:' + normalizedEmail, 'utf8').digest('hex')
    : '';
  return Object.freeze({
    google_sub: String(claims.sub),
    email_hash: emailHash,
    email_verified: true,
    authentication: 'GOOGLE_ID_TOKEN_SERVER_VERIFIED'
  });
}

// Strict fail-closed policy:
// Booking ID alone can NEVER link accounts or open private bookings/Drive files.
// Linking requires BOTH an active server-verified LINE session AND a freshly verified Google OIDC identity.
function decideAccountLink({ lineSession, googleIdentity, bookingIdOnly = false } = {}) {
  if (bookingIdOnly) {
    return Object.freeze({ allow: false, reason: 'BOOKING_ID_ALONE_FORBIDDEN' });
  }
  if (!lineSession || lineSession.authentication !== 'LINE_ID_TOKEN_SERVER_VERIFIED' ||
      !LINE_USER_RE.test(String(lineSession.line_user_id || '')) ||
      typeof lineSession.provider_id !== 'string' || !lineSession.provider_id.trim()) {
    return Object.freeze({ allow: false, reason: 'VERIFIED_LINE_SESSION_REQUIRED' });
  }
  if (!googleIdentity || googleIdentity.authentication !== 'GOOGLE_ID_TOKEN_SERVER_VERIFIED' ||
      !GOOGLE_SUB_RE.test(String(googleIdentity.google_sub || '')) ||
      googleIdentity.email_verified !== true) {
    return Object.freeze({ allow: false, reason: 'VERIFIED_GOOGLE_IDENTITY_REQUIRED' });
  }
  return Object.freeze({
    allow: true,
    reason: 'VERIFIED_DUAL_IDENTITY_LINK',
    provider_id: lineSession.provider_id.trim(),
    line_user_id: lineSession.line_user_id,
    google_sub: googleIdentity.google_sub,
    email_hash: String(googleIdentity.email_hash || '')
  });
}

module.exports = {
  CONTRACT_VERSION,
  FLOW_COOKIE,
  FLOW_TTL_MS,
  configuration,
  beginLogin,
  finishFlow,
  authenticateCode,
  decideAccountLink
};
