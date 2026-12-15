'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PortalBookings = require('../server/kk-customer-portal-bookings');
const AuthAPI = require('../api/kk-customer-auth');
const OAuth = require('../server/kk-customer-line-oauth');

const ROOT = path.resolve(__dirname, '..');
const USER_A = 'U' + 'a'.repeat(32);
const USER_B = 'U' + 'b'.repeat(32);

const HEADERS = [
  'booking_id', 'created_at', 'booking_status', 'event_id', 'customer_name',
  'customer_contact', 'customer_phone', 'channel', 'package_type', 'phone_asset_id',
  'lens_asset_id', 'pickup_time', 'return_time', 'payment_status', 'amount_received',
  'return_status', 'file_transfer_status', 'drive_link', 'damage_fee', 'staff_note',
  'event_name', 'event_date', 'customer_id', 'package_price'
];

function csvRow(overrides = {}) {
  const map = {
    booking_id: 'BK-20261218-001',
    booking_status: 'confirmed',
    event_id: 'EVT-20261218-CONCERT',
    customer_name: 'Alice Secret',
    customer_contact: USER_A,
    customer_phone: '0891234567',
    package_type: 'phone_lens_bundle',
    phone_asset_id: 'PHONE-01',
    lens_asset_id: 'LENS-01',
    pickup_time: '14:00',
    return_time: '22:00',
    payment_status: 'unpaid',
    amount_received: '0',
    file_transfer_status: 'pending',
    drive_link: 'https://drive.google.com/drive/folders/abc123',
    damage_fee: '0',
    staff_note: 'VIP internal note',
    event_name: 'Demo Concert',
    event_date: '2026-12-18',
    customer_id: 'CUST-99',
    package_price: '1,290',
    ...overrides
  };
  return HEADERS.map(h => map[h] ?? '');
}

function toCsv(rows) {
  return rows.map(r => r.map(x => '"' + String(x ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
}

test('PortalBookings enforces strict LINE userId isolation, field allowlist, and Drive URL gate', () => {
  const csv = toCsv([
    HEADERS,
    csvRow({ booking_id: 'BK-A-ACTIVE', booking_status: 'confirmed', customer_contact: USER_A, drive_link: 'https://drive.google.com/drive/folders/not-ready' }),
    csvRow({ booking_id: 'BK-A-DONE', booking_status: 'completed', customer_contact: USER_A, file_transfer_status: 'uploaded', drive_link: 'https://drive.google.com/drive/folders/ready-a', event_date: '2026-11-10' }),
    csvRow({ booking_id: 'BK-A-BADURL', booking_status: 'completed', customer_contact: USER_A, file_transfer_status: 'uploaded', drive_link: 'javascript:alert(1)', event_date: '2026-11-05' }),
    csvRow({ booking_id: 'BK-A-CANCELLED', booking_status: 'cancelled', customer_contact: USER_A, file_transfer_status: 'ready', drive_link: 'https://drive.google.com/drive/folders/stale-cancelled', event_date: '2026-11-01' }),
    csvRow({ booking_id: 'BK-B-OTHER', booking_status: 'completed', customer_contact: USER_B, customer_phone: '0819998888', drive_link: 'https://drive.google.com/drive/folders/secret-b' })
  ]);

  const owned = PortalBookings.extractOwnedBookings(PortalBookings.parseCsv(csv), USER_A);
  const shaped = PortalBookings.shapePortalPayload(owned, []);
  const serialized = JSON.stringify(shaped);

  assert.equal(shaped.active_bookings.length, 1);
  assert.equal(shaped.past_bookings.length, 3);
  assert.equal(shaped.summary.active_count, 1);
  assert.equal(shaped.summary.completed_count, 2);
  assert.equal(shaped.summary.files_ready_count, 1);

  // Drive link hidden until uploaded/completed, blocked on cancelled/no_show, and non-Drive URLs rejected.
  assert.equal(shaped.active_bookings[0].drive_link, '');
  assert.equal(shaped.past_bookings[0].drive_link, 'https://drive.google.com/drive/folders/ready-a');
  assert.equal(shaped.past_bookings[1].drive_link, '');
  assert.equal(shaped.past_bookings[2].drive_link, '');
  assert.equal(serialized.includes('stale-cancelled'), false);

  // Cross-customer & PII/internal fields never leak.
  assert.equal(serialized.includes('BK-B-OTHER'), false);
  assert.equal(serialized.includes('secret-b'), false);
  assert.equal(serialized.includes('0891234567'), false);
  assert.equal(serialized.includes('0819998888'), false);
  assert.equal(serialized.includes('Alice Secret'), false);
  assert.equal(serialized.includes('VIP internal note'), false);
  assert.equal(serialized.includes('PHONE-01'), false);
  assert.equal(serialized.includes('CUST-99'), false);
  assert.equal(serialized.includes(USER_A), false);
});

test('PortalBookings fails closed when private Core reader is disabled or unconfigured', async () => {
  await assert.rejects(
    () => PortalBookings.loadCustomerBookings(USER_A, {}),
    err => err && err.code === 'PORTAL_BOOKINGS_UNAVAILABLE'
  );
  await assert.rejects(
    () => PortalBookings.loadCustomerBookings('not-a-line-id', {}),
    err => err && err.code === 'INVALID_CUSTOMER_IDENTITY'
  );
});

test('Customer auth endpoint action=bookings fails closed for guests, unverified sessions, and missing private reader', async () => {
  const envBackup = {};
  const overrides = {
    KK_CUSTOMER_LOGIN_ENABLED: 'true',
    KK_LINE_LOGIN_PROVIDER_VERIFIED: 'true',
    KK_CUSTOMER_AUTH_MIGRATION_VERIFIED: 'true',
    KK_LINE_LOGIN_CHANNEL_ID: '1234567890',
    KK_LINE_LOGIN_CHANNEL_SECRET: 'synthetic-line-secret',
    KK_LINE_LOGIN_PROVIDER_ID: 'kk-synthetic-provider',
    KK_LINE_LOGIN_CALLBACK_URL: 'https://kk-phone-rental.vercel.app/api/kk-customer-auth?action=callback',
    KK_CUSTOMER_AUTH_SESSION_SECRET: 'synthetic-super-long-server-session-secret-kk-123456',
    KK_CUSTOMER_AUTH_SUPABASE_URL: 'https://example.supabase.co',
    KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY: 'synthetic-server-only-supabase-key',
    KK_CORE_PRIVATE_READER_ENABLED: '0'
  };
  for (const k of Object.keys(overrides)) envBackup[k] = process.env[k];
  const prevFetch = global.fetch;

  const mkRes = () => ({
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(v = '') { this.body = v; }
  });

  try {
    Object.assign(process.env, overrides);

    // Guest without cookie -> 401 LOGIN_REQUIRED
    const guestRes = mkRes();
    await AuthAPI({
      method: 'GET',
      url: '/api/kk-customer-auth?action=bookings',
      headers: { host: 'kk-phone-rental.vercel.app' }
    }, guestRes);
    assert.equal(guestRes.statusCode, 401);
    assert.equal(JSON.parse(guestRes.body).status, 'LOGIN_REQUIRED');

    // Authenticated session WITHOUT accepted Terms -> 403 TERMS_ACCEPTANCE_REQUIRED
    const rawToken = OAuth.randomToken(32);
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    let acceptedTerms = false;
    global.fetch = async (url, opts) => {
      if (url.endsWith('/kk_customer_session_lookup')) {
        const body = JSON.parse(opts.body);
        assert.equal(body.p_token_hash, tokenHash);
        return { ok: true, json: async () => [{ provider_id: overrides.KK_LINE_LOGIN_PROVIDER_ID, line_user_id: USER_A }] };
      }
      if (url.endsWith('/kk_customer_terms_lookup')) {
        return {
          ok: true,
          json: async () => acceptedTerms ? [{
            provider_id: overrides.KK_LINE_LOGIN_PROVIDER_ID,
            line_user_id: USER_A,
            terms_version: 'KK-TERMS-2026-11-06',
            evidence_verified: true,
            evidence_source: 'AUTHENTICATED_WEB_ACTION',
            accepted_at: new Date().toISOString(),
            evidence_reference: 'web:synthetic-reference-0123456789'
          }] : []
        };
      }
      throw new Error('unexpected fetch ' + url);
    };

    const unacceptedRes = mkRes();
    await AuthAPI({
      method: 'GET',
      url: '/api/kk-customer-auth?action=bookings',
      headers: {
        host: 'kk-phone-rental.vercel.app',
        cookie: OAuth.SESSION_COOKIE + '=' + rawToken
      }
    }, unacceptedRes);
    assert.equal(unacceptedRes.statusCode, 403);
    assert.equal(JSON.parse(unacceptedRes.body).status, 'TERMS_ACCEPTANCE_REQUIRED');

    // Authenticated session WITH accepted Terms when private reader is disabled -> 503 PORTAL_BOOKINGS_UNAVAILABLE
    acceptedTerms = true;
    const unavailRes = mkRes();
    await AuthAPI({
      method: 'GET',
      url: '/api/kk-customer-auth?action=bookings',
      headers: {
        host: 'kk-phone-rental.vercel.app',
        cookie: OAuth.SESSION_COOKIE + '=' + rawToken
      }
    }, unavailRes);
    assert.equal(unavailRes.statusCode, 503);
    assert.equal(JSON.parse(unavailRes.body).status, 'PORTAL_BOOKINGS_UNAVAILABLE');
    assert.equal(unavailRes.body.includes(USER_A), false);
  } finally {
    global.fetch = prevFetch;
    for (const [k, v] of Object.entries(envBackup)) {
      if (typeof v === 'undefined') delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Customer Portal frontend stays CSP-clean, bilingual, and properly wired in vercel.json & storefront footer', () => {
  const html = fs.readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'portal', 'portal.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'portal', 'portal.js'), 'utf8');
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const storefront = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  // Strict CSP: zero inline script tags, zero inline on*= handlers, zero innerHTML sinks
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(js, /\.innerHTML\s*=|insertAdjacentHTML/i);

  // Core UI states & controls
  for (const id of ['state-loading', 'state-disabled', 'state-guest', 'state-terms', 'state-dashboard', 'portal-theme-toggle', 'portal-bookings-list']) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(css, /html\[data-theme="dark"\]/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(js, /drive\.google\.com/);
  assert.match(js, /x-kk-csrf/);

  // Security headers & rewrites in vercel.json
  const portalHeader = vercel.headers.find(h => h.source === '/portal/(.*)');
  assert.ok(portalHeader, 'missing /portal/(.*) headers in vercel.json');
  assert.ok(portalHeader.headers.some(h => h.key === 'Content-Security-Policy' && h.value.includes("script-src 'self'")));
  assert.ok(vercel.rewrites.some(r => r.source === '/portal' && r.destination === '/portal/index.html'));

  // Storefront footer & desktop header entry links + 1-tap LINE oaMessage lookup
  assert.match(storefront, /id="kk-footer-portal-link" href="\/portal\/"/);
  assert.match(storefront, /id="header-portal-btn" href="\/portal\/"/);
  assert.match(html, /id="quick-booking-id"/);
  assert.match(js, /https:\/\/line\.me\/R\/oaMessage\/@827blnmo\/\?/);
  assert.match(js, /sanitizeBookingCode/);
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');
  assert.match(adminJs, /COMMAND_QUICK_LINKS/);
  assert.match(adminJs, /\/admin\/operations-dashboard\.html/);
  assert.match(adminJs, /\/portal\//);
  assert.match(adminJs, /const allowedRoute=COMMAND_QUICK_LINKS\.some\(item=>item\.kind==="route" && item\.id===safePath\)/);
  assert.match(adminJs, /!safePath\.includes\("\.\."\)/);
  assert.match(adminJs, /\^\\\/\(\?!\\\/\)/);

  // Vercel Hobby <= 12 API functions invariant preserved (still 10)
  const apiFiles = fs.readdirSync(path.join(ROOT, 'api')).filter(f => f.endsWith('.js'));
  assert.ok(apiFiles.length <= 12, `Vercel Hobby limit exceeded: ${apiFiles.length}`);
});
