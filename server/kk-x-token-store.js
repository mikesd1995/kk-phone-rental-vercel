'use strict';

// Durable AES-256-GCM Encrypted X OAuth 2.0 Token Store + Owner-Signed Single-Use PKCE Handshake.
// Backed by public.kk_x_oauth_tokens (RLS enabled, service_role only) in existing Supabase Postgres.

const crypto = require('node:crypto');

const TABLE = 'kk_x_oauth_tokens';
const ACCOUNT_KEY = 'primary';
const SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';
const CALLBACK_URL = `${SITE_ORIGIN}/api/kk-x-callback`;
const X_AUTHORIZE_URL = 'https://x.com/i/oauth2/authorize';
const X_TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const DEFAULT_SCOPES = 'tweet.read tweet.write users.read media.write offline.access';

function text(v) {
  return String(v == null ? '' : v).trim();
}

function supabaseConfig(env = process.env) {
  const url = text(env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, '');
  const key = text(env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY);
  return { url, key, configured: Boolean(url && key) };
}

function deriveEncryptionKey(env = process.env) {
  const secret = text(env.KK_X_CLIENT_SECRET);
  if (!secret) {
    throw Object.assign(new Error('KK_X_CLIENT_SECRET required for X token encryption'), {
      code: 'X_TOKEN_KEY_MISSING'
    });
  }
  return crypto.createHash('sha256').update(`kk-x-token-v1:${secret}`).digest();
}

function encryptSecret(plaintext, env = process.env) {
  const raw = text(plaintext);
  if (!raw) return '';
  const key = deriveEncryptionKey(env);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

function decryptSecret(encoded, env = process.env) {
  const raw = text(encoded);
  if (!raw) return '';
  const parts = raw.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw Object.assign(new Error('Invalid encrypted X token format'), { code: 'X_TOKEN_DECRYPT_FAILED' });
  }
  const key = deriveEncryptionKey(env);
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length ||
      [iv, tag, ciphertext].some((bytes, i) => bytes.toString('base64url') !== parts[i + 1])) {
    throw Object.assign(new Error('Invalid encrypted X token format'), { code: 'X_TOKEN_DECRYPT_FAILED' });
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch (_) {
    throw Object.assign(new Error('Invalid encrypted X token'), { code: 'X_TOKEN_DECRYPT_FAILED' });
  }
}

async function sbRequest(pathAndQuery, { method = 'GET', body, prefer, env = process.env, fetchImpl = fetch } = {}) {
  const cfg = supabaseConfig(env);
  if (!cfg.configured) {
    throw Object.assign(new Error('Supabase X token store is not configured'), { code: 'X_TOKEN_STORE_UNCONFIGURED' });
  }
  const headers = {
    apikey: cfg.key,
    Authorization: `Bearer ${cfg.key}`,
    Accept: 'application/json'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const res = await fetchImpl(`${cfg.url}/rest/v1/${pathAndQuery}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const raw = await res.text();
  if (!res.ok) {
    throw Object.assign(new Error(`X token store ${method} failed (${res.status})`), {
      code: 'X_TOKEN_STORE_HTTP_ERROR',
      status: res.status,
      detail: raw.slice(0, 200)
    });
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

async function loadTokens({ env = process.env, fetchImpl = fetch } = {}) {
  const cfg = supabaseConfig(env);
  if (!cfg.configured || !text(env.KK_X_CLIENT_SECRET)) return null;
  const rows = await sbRequest(`${TABLE}?account_key=eq.${ACCOUNT_KEY}&limit=1`, { env, fetchImpl });
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || !row.access_token_enc || !row.refresh_token_enc) return null;
  return {
    accessToken: decryptSecret(row.access_token_enc, env),
    refreshToken: decryptSecret(row.refresh_token_enc, env),
    scope: text(row.scope),
    expiresAt: row.expires_at ? Date.parse(row.expires_at) : 0,
    xUserId: text(row.x_user_id),
    xUsername: text(row.x_username),
    updatedAt: text(row.updated_at),
    source: 'supabase'
  };
}

async function saveTokens({
  accessToken,
  refreshToken,
  expiresIn = 7200,
  scope = '',
  xUserId,
  xUsername
} = {}, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const cfg = supabaseConfig(env);
  if (!cfg.configured) return null;
  const accessEnc = encryptSecret(accessToken, env);
  const refreshEnc = encryptSecret(refreshToken, env);
  if (!accessEnc || !refreshEnc) {
    throw Object.assign(new Error('Both accessToken and refreshToken are required'), { code: 'X_TOKENS_REQUIRED' });
  }
  const expiresAtIso = new Date(now.getTime() + Math.max(60, Number(expiresIn) || 7200) * 1000).toISOString();
  const payload = {
    account_key: ACCOUNT_KEY,
    access_token_enc: accessEnc,
    refresh_token_enc: refreshEnc,
    expires_at: expiresAtIso,
    updated_at: now.toISOString()
  };
  if (scope) payload.scope = text(scope);
  if (xUserId !== undefined) payload.x_user_id = text(xUserId);
  if (xUsername !== undefined) payload.x_username = text(xUsername);

  const rows = await sbRequest(`${TABLE}?on_conflict=account_key`, {
    method: 'POST',
    body: payload,
    prefer: 'resolution=merge-duplicates,return=representation',
    env,
    fetchImpl
  });
  const saved = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (!saved || saved.account_key !== ACCOUNT_KEY || saved.access_token_enc !== accessEnc ||
      saved.refresh_token_enc !== refreshEnc || Date.parse(saved.expires_at) !== Date.parse(expiresAtIso) ||
      (xUserId !== undefined && text(saved.x_user_id) !== payload.x_user_id)) {
    throw Object.assign(new Error('Token write was not confirmed'), { code: 'X_TOKEN_WRITE_UNVERIFIED' });
  }
  return {
    ok: true,
    expiresAt: Date.parse(expiresAtIso),
    scope: text(saved.scope || scope),
    xUsername: text(saved.x_username || xUsername)
  };
}

function ownerSignKey(env = process.env) {
  const secret = text(env.KK_X_CLIENT_SECRET);
  const owner = text(env.KK_OWNER_TELEGRAM_CHAT_ID);
  if (!secret || !owner) return '';
  return `${secret}:${owner}`;
}

function buildOwnerAuthStartUrl({ env = process.env, now = new Date(), ttlSeconds = 900 } = {}) {
  const key = ownerSignKey(env);
  if (!key) return '';
  const exp = Math.floor(now.getTime() / 1000) + Math.max(60, Math.min(3600, Number(ttlSeconds) || 900));
  const sig = crypto.createHmac('sha256', key).update(`kk-x-auth:${exp}`).digest('hex').slice(0, 32);
  return `${SITE_ORIGIN}/api/kk-telegram-growth?mode=x_auth&exp=${exp}&sig=${sig}`;
}

function verifyOwnerAuthSignature({ exp, sig, env = process.env, now = new Date() } = {}) {
  const key = ownerSignKey(env);
  const expNum = Number(exp);
  const sigStr = text(sig);
  if (!key || !Number.isInteger(expNum) || !sigStr) return false;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (expNum < nowSec || expNum > nowSec + 3660) return false;
  const expected = crypto.createHmac('sha256', key).update(`kk-x-auth:${expNum}`).digest('hex').slice(0, 32);
  const a = Buffer.from(sigStr, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function createPkceSession({ env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const state = crypto.randomBytes(24).toString('hex');
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const pkceExpiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  const cipher = encryptSecret(codeVerifier, env);
  const rows = await sbRequest(`${TABLE}?on_conflict=account_key`, {
    method: 'POST',
    body: {
      account_key: ACCOUNT_KEY,
      pkce_state: state,
      pkce_verifier_enc: cipher,
      pkce_expires_at: pkceExpiresAt,
      updated_at: now.toISOString()
    },
    prefer: 'resolution=merge-duplicates,return=representation',
    env,
    fetchImpl
  });
  const saved = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (!saved || saved.account_key !== ACCOUNT_KEY || saved.pkce_state !== state ||
      saved.pkce_verifier_enc !== cipher || Date.parse(saved.pkce_expires_at) !== Date.parse(pkceExpiresAt)) {
    throw Object.assign(new Error('OAuth session was not confirmed'), { code: 'X_OAUTH_WRITE_UNVERIFIED' });
  }
  return { state, codeChallenge, pkceExpiresAt };
}

async function consumePkceSession(state, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const provided = text(state);
  if (!provided) {
    throw Object.assign(new Error('Missing OAuth state'), { code: 'X_OAUTH_STATE_MISSING' });
  }
  const rows = await sbRequest(`${TABLE}?account_key=eq.${ACCOUNT_KEY}&limit=1`, { env, fetchImpl });
  const row = Array.isArray(rows) ? rows[0] : null;
  const storedState = text(row && row.pkce_state);
  const expiresMs = row && row.pkce_expires_at ? Date.parse(row.pkce_expires_at) : 0;


  if (!storedState || !row.pkce_verifier_enc) {
    throw Object.assign(new Error('OAuth session not found or already used'), { code: 'X_OAUTH_STATE_INVALID' });
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(storedState, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw Object.assign(new Error('OAuth state mismatch'), { code: 'X_OAUTH_STATE_MISMATCH' });
  }
  if (!expiresMs || expiresMs <= now.getTime()) {
    throw Object.assign(new Error('OAuth session expired (10 min limit)'), { code: 'X_OAUTH_STATE_EXPIRED' });
  }

  // The state predicate is the single-use claim. Concurrent callbacks and
  // replacements cannot release a verifier unless this PATCH actually won.
  const cleared = await sbRequest(
    `${TABLE}?account_key=eq.${ACCOUNT_KEY}&pkce_state=eq.${encodeURIComponent(storedState)}&select=account_key,pkce_state,pkce_verifier_enc,pkce_expires_at`,
    {
      method: 'PATCH', prefer: 'return=representation', env, fetchImpl,
      body: { pkce_state: null, pkce_verifier_enc: null, pkce_expires_at: null, updated_at: now.toISOString() }
    }
  );
  const claim = Array.isArray(cleared) && cleared.length === 1 && cleared[0];
  if (!claim || claim.account_key !== ACCOUNT_KEY || claim.pkce_state !== null ||
      claim.pkce_verifier_enc !== null || claim.pkce_expires_at !== null) {
    throw Object.assign(new Error('OAuth session changed or already used'), { code: 'X_OAUTH_STATE_INVALID' });
  }
  return decryptSecret(row.pkce_verifier_enc, env);
}

function buildXAuthorizeUrl({ state, codeChallenge, env = process.env, scopes } = {}) {
  const clientId = text(env.KK_X_CLIENT_ID);
  if (!clientId) {
    throw Object.assign(new Error('KK_X_CLIENT_ID is not configured'), { code: 'X_CLIENT_ID_MISSING' });
  }
  const effectiveScopes = text(scopes) || text(env.KK_X_OAUTH_SCOPES) || DEFAULT_SCOPES;
  const u = new URL(X_AUTHORIZE_URL);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', CALLBACK_URL);
  u.searchParams.set('scope', effectiveScopes);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

async function exchangeCodeForTokens({ code, codeVerifier, env = process.env, fetchImpl = fetch } = {}) {
  const clientId = text(env.KK_X_CLIENT_ID);
  const clientSecret = text(env.KK_X_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw Object.assign(new Error('X OAuth client credentials missing'), { code: 'X_OAUTH_CONFIG_INCOMPLETE' });
  }
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: text(code),
    redirect_uri: CALLBACK_URL,
    client_id: clientId,
    code_verifier: text(codeVerifier)
  });
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetchImpl(X_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: body.toString()
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.access_token || !payload.refresh_token) {
    throw Object.assign(
      new Error(`X OAuth token exchange failed (${res.status}): ${text(payload.error_description || payload.error || payload.detail).slice(0, 180)}`),
      { code: 'X_OAUTH_EXCHANGE_FAILED', status: res.status }
    );
  }
  return {
    accessToken: text(payload.access_token),
    refreshToken: text(payload.refresh_token),
    expiresIn: Number(payload.expires_in) || 7200,
    scope: text(payload.scope)
  };
}

module.exports = {
  TABLE,
  ACCOUNT_KEY,
  CALLBACK_URL,
  DEFAULT_SCOPES,
  supabaseConfig,
  encryptSecret,
  decryptSecret,
  loadTokens,
  saveTokens,
  buildOwnerAuthStartUrl,
  verifyOwnerAuthSignature,
  createPkceSession,
  consumePkceSession,
  buildXAuthorizeUrl,
  exchangeCodeForTokens
};
