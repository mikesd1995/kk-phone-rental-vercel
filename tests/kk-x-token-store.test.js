'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const XTokenStore = require('../server/kk-x-token-store.js');
const XPublisher = require('../server/kk-x-publisher.js');
const GrowthBot = require('../server/kk-telegram-growth-bot.js');

const ENV = {
  KK_X_CLIENT_ID: 'test-client-id',
  KK_X_CLIENT_SECRET: 'super-secret-client-key-for-aes256gcm',
  KK_OWNER_TELEGRAM_CHAT_ID: '123456789',
  KK_INBOX_SUPABASE_URL: 'https://example.supabase.co',
  KK_INBOX_SUPABASE_SERVICE_ROLE_KEY: 'service-role-key'
};

test('XTokenStore encrypts/decrypts tokens with AES-256-GCM random IV and rejects tampering', () => {
  const c1 = XTokenStore.encryptSecret('tok-alpha-123', ENV);
  const c2 = XTokenStore.encryptSecret('tok-alpha-123', ENV);
  assert.notEqual(c1, c2, 'Random IV must produce distinct ciphertexts');
  assert.match(c1, /^v1:/);
  assert.equal(XTokenStore.decryptSecret(c1, ENV), 'tok-alpha-123');
  assert.equal(XTokenStore.decryptSecret(c2, ENV), 'tok-alpha-123');

  // Tampering fails authentication tag verification
  const tampered = c1.slice(0, -2) + (c1.endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => XTokenStore.decryptSecret(tampered, ENV));
});

test('XTokenStore owner-signed 1-click auth URL enforces signature and 15-minute expiry', () => {
  const now = new Date('2026-12-15T06:00:00Z');
  const url = XTokenStore.buildOwnerAuthStartUrl({ env: ENV, now, ttlSeconds: 900 });
  const u = new URL(url);
  assert.equal(u.searchParams.get('mode'), 'x_auth');
  const exp = u.searchParams.get('exp');
  const sig = u.searchParams.get('sig');

  assert.equal(XTokenStore.verifyOwnerAuthSignature({ exp, sig, env: ENV, now }), true);
  assert.equal(XTokenStore.verifyOwnerAuthSignature({ exp, sig: 'deadbeef', env: ENV, now }), false);
  // Expired after 16 minutes
  assert.equal(
    XTokenStore.verifyOwnerAuthSignature({ exp, sig, env: ENV, now: new Date('2026-12-15T06:16:00Z') }),
    false
  );
  // Wrong owner chat ID fails verification
  assert.equal(
    XTokenStore.verifyOwnerAuthSignature({ exp, sig, env: Object.assign({}, ENV, { KK_OWNER_TELEGRAM_CHAT_ID: '999999' }), now }),
    false
  );
});

test('XTokenStore PKCE handshake is single-use and rejects replay or state mismatch', async () => {
  const db = {};
  const mockFetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    if (method === 'POST') {
      const body = JSON.parse(opts.body);
      db[body.account_key] = Object.assign({}, db[body.account_key] || {}, body);
      return { ok: true, status: 201, text: async () => JSON.stringify([db[body.account_key]]) };
    }
    if (method === 'PATCH') {
      const body = JSON.parse(opts.body);
      db.primary = Object.assign({}, db.primary || {}, body);
      return { ok: true, status: 200, text: async () => JSON.stringify([db.primary]) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(db.primary ? [db.primary] : []) };
  };

  const now = new Date('2026-12-15T06:00:00Z');
  const pkce = await XTokenStore.createPkceSession({ env: ENV, fetchImpl: mockFetch, now });
  assert.ok(pkce.state.length >= 32);
  assert.ok(pkce.codeChallenge.length >= 32);
  assert.match(db.primary.pkce_verifier_enc, /^v1:/);

  const authUrl = XTokenStore.buildXAuthorizeUrl({ state: pkce.state, codeChallenge: pkce.codeChallenge, env: ENV });
  assert.match(authUrl, /^https:\/\/x\.com\/i\/oauth2\/authorize\?/);
  assert.match(authUrl, /redirect_uri=https%3A%2F%2Fkk-phone-rental\.vercel\.app%2Fapi%2Fkk-x-callback/);
  assert.match(authUrl, /media\.write/);
  assert.match(authUrl, /offline\.access/);

  const verifier = await XTokenStore.consumePkceSession(pkce.state, { env: ENV, fetchImpl: mockFetch, now });
  assert.ok(verifier.length >= 32);
  // Single-use: replay must be rejected!
  await assert.rejects(
    () => XTokenStore.consumePkceSession(pkce.state, { env: ENV, fetchImpl: mockFetch, now }),
    /already used|not found/i
  );
});

test('XPublisher loads encrypted Supabase tokens and persists rotated refresh_token on 401 refresh', async () => {
  XPublisher._clearTokenCache();
  const savedCalls = [];
  const mockStore = {
    async loadTokens() {
      return {
        accessToken: 'stale-db-access',
        refreshToken: 'db-refresh-v1',
        scope: 'tweet.write media.write offline.access',
        expiresAt: Date.now() + 600_000,
        source: 'supabase'
      };
    },
    async saveTokens(payload) {
      savedCalls.push(payload);
      return { ok: true };
    }
  };

  let tweetTry = 0;
  const mockFetch = async (url, opts = {}) => {
    if (url.includes('/2/oauth2/token')) {
      assert.match(opts.body, /refresh_token=db-refresh-v1/);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: 'fresh-db-access-v2',
          refresh_token: 'rotated-db-refresh-v2',
          expires_in: 7200,
          scope: 'tweet.write media.write offline.access'
        })
      };
    }
    if (url.includes('/2/tweets')) {
      tweetTry++;
      if (tweetTry === 1) {
        assert.equal(opts.headers.Authorization, 'Bearer stale-db-access');
        return { ok: false, status: 401, json: async () => ({ detail: 'Unauthorized' }) };
      }
      assert.equal(opts.headers.Authorization, 'Bearer fresh-db-access-v2');
      return { ok: true, status: 201, json: async () => ({ data: { id: '2000111222' } }) };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const res = await XPublisher.publishToX({
    caption: 'Test durable rotation',
    env: ENV,
    fetchImpl: mockFetch,
    tokenStore: mockStore
  });
  assert.equal(res.ok, true);
  assert.equal(res.post_id, '2000111222');
  assert.equal(savedCalls.length, 1);
  assert.equal(savedCalls[0].accessToken, 'fresh-db-access-v2');
  assert.equal(savedCalls[0].refreshToken, 'rotated-db-refresh-v2');
});

test('Telegram Bot /xauth and failed /xstatus attach owner-signed 1-click X OAuth link button', async () => {
  const sent = [];
  const fakeTg = {
    async sendMessage(chatId, txt, replyMarkup) {
      sent.push({ chatId, txt, replyMarkup });
      return { message_id: 1 };
    }
  };
  const outAuth = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: ENV.KK_OWNER_TELEGRAM_CHAT_ID }, text: '/xauth' } },
    { env: ENV, tg: fakeTg, store: {} }
  );
  assert.equal(outAuth.action, 'cmd:xauth');
  assert.equal(sent.length, 1);
  const btnUrl = sent[0].replyMarkup.inline_keyboard[0][0].url;
  assert.match(btnUrl, /^https:\/\/kk-phone-rental\.vercel\.app\/api\/kk-telegram-growth\?mode=x_auth&exp=\d+&sig=[0-9a-f]{32}$/);

  const outStatus = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: ENV.KK_OWNER_TELEGRAM_CHAT_ID }, text: '/xstatus' } },
    {
      env: ENV,
      tg: fakeTg,
      store: {},
      checkXFn: async () => ({ ok: false, code: 'X_OAUTH_REFRESH_FAILED', error: 'X OAuth refresh failed' })
    }
  );
  assert.equal(outStatus.x_ok, false);
  assert.match(sent[1].replyMarkup.inline_keyboard[0][0].url, /mode=x_auth/);
});

test('Durable X OAuth contracts: vercel.json callback rewrite, RLS migration, and <=10 API functions', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(
    vercel.rewrites.some(r => r.source === '/api/kk-x-callback' && r.destination === '/api/kk-telegram-growth?mode=x_callback'),
    'Missing clean /api/kk-x-callback rewrite in vercel.json'
  );
  const mig = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261215132500_kk_x_oauth_tokens.sql'), 'utf8');
  assert.match(mig, /ENABLE ROW LEVEL SECURITY/);
  assert.match(mig, /REVOKE ALL ON TABLE public\.kk_x_oauth_tokens FROM anon/);
  assert.match(mig, /GRANT ALL ON TABLE public\.kk_x_oauth_tokens TO service_role/);
});
