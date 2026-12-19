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

test('AG-23 Customer Portal exposes semantic <nav>, bilingual aria-labels, guest self-service helper, canonical 7-step timeline, and 30-day Drive retention notice', () => {
  const html = fs.readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'portal', 'portal.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'portal', 'portal.js'), 'utf8');

  // Strict CSP preserved: zero inline script, zero inline handlers, zero innerHTML, zero element.style
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(js, /\.innerHTML\s*=|insertAdjacentHTML|\.style\./i);

  // Semantic <nav> landmark & shared guest companion section
  assert.match(html, /<nav class="portal-footer-links" id="portal-footer-nav" aria-label="/);
  assert.match(html, /<section id="portal-guest-helper" class="portal-card portal-helper"/);
  assert.match(js, /helper\.hidden = !\(name === 'disabled' \|\| name === 'guest'\)/);

  // Localized EN aria-labels
  assert.match(js, /themeToggleAria: 'Toggle dark or light theme'/);
  assert.match(js, /langGroupAria: 'Choose language'/);
  assert.match(js, /footerNavAria: 'Portal links'/);
  assert.match(js, /setAttribute\('aria-label', t\('themeToggleAria'\)\)/);
  assert.match(js, /setAttribute\('aria-label', t\('langGroupAria'\)\)/);

  // Canonical 7-step Booking Timeline + return_time + payment_status + 30-day Drive retention
  assert.match(js, /TIMELINE_ORDER = \['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded', 'completed'\]/);
  assert.match(js, /function renderBookingTimeline\(statusRaw\)/);
  assert.match(js, /function driveRetentionInfo\(bookingOrDate, nowMs\)/);
  assert.match(js, /b\.return_time/);
  assert.match(js, /paymentLabel\(b\.payment_status\)/);
  assert.match(css, /\.booking-timeline\s*\{/);
  assert.match(css, /\.booking-drive-retention\s*\{/);

  // Behavioral verification of parseEventDateUtc, formatEventDateDisplay, driveRetentionInfo, and timeline allowlist
  const vm = require('node:vm');
  const monthsDecl = js.match(/const TH_MONTHS = \[[^\]]+\];\s*const EN_MONTHS = \[[^\]]+\];/);
  const fnParse = js.match(/function parseEventDateUtc\(raw\)\s*\{[\s\S]*?\n  \}/);
  const fnFmtLabel = js.match(/function formatUtcDateLabel\(ts\)\s*\{[\s\S]*?\n  \}/);
  const fnFmtEvent = js.match(/function formatEventDateDisplay\(raw\)\s*\{[\s\S]*?\n  \}/);
  const fnRet = js.match(/function driveRetentionInfo\(bookingOrDate, nowMs\)\s*\{[\s\S]*?\n  \}/);
  const timelineDecl = js.match(/const TIMELINE_ORDER = \[[^\]]+\];/);
  assert.ok(monthsDecl && fnParse && fnFmtLabel && fnFmtEvent && fnRet && timelineDecl, 'helper functions must exist in portal/portal.js');
  const ctx = {
    state: { lang: 'th' },
    t: k => ({ driveExpired: 'EXPIRED', driveExpiringSoon: 'SOON', driveKeepUntil: 'KEEP' }[k] || k)
  };
  vm.runInNewContext(`${monthsDecl[0]}\n${timelineDecl[0]}\n${fnParse[0]}\n${fnFmtLabel[0]}\n${fnFmtEvent[0]}\n${fnRet[0]}\nthis.parse=parseEventDateUtc;this.fmtEvent=formatEventDateDisplay;this.ret=driveRetentionInfo;this.order=TIMELINE_ORDER;`, ctx);

  // Strict calendar, Google Sheets serial & format validation
  assert.equal(ctx.parse('46372'), Date.UTC(2026, 11, 16));
  assert.equal(ctx.fmtEvent('46372'), '16 ธ.ค. 2569');
  ctx.state.lang = 'en';
  assert.equal(ctx.fmtEvent('46372'), '16 Dec 2026');
  ctx.state.lang = 'th';
  assert.equal(ctx.parse('2026-02-31'), Number.NaN);
  assert.equal(ctx.parse('2026-02-29'), Number.NaN); // non-leap year
  assert.equal(ctx.parse('2028-02-29'), Date.UTC(2028, 1, 29)); // leap year
  assert.equal(ctx.parse('2026-12-16 extra'), Number.NaN); // trailing text rejected
  assert.equal(ctx.parse('2569-12-16'), Date.UTC(2026, 11, 16)); // Buddhist Era YYYY-MM-DD
  assert.equal(ctx.parse('16/12/2569'), Date.UTC(2026, 11, 16)); // Buddhist Era DD/MM/YYYY
  assert.equal(ctx.ret('2026-02-31', Date.UTC(2026, 2, 1)), null);

  // Exact expiration boundary: at expireTs, +1ms, +23h must ALL be expired (never 24h late)
  const evTs = Date.UTC(2026, 11, 5); // 2026-12-05 -> expire 2027-01-04 00:00:00Z
  const expTs = evTs + 30 * 86400000;
  assert.equal(ctx.ret('2026-12-05', expTs).cls, 'expired');
  assert.equal(ctx.ret('2026-12-05', expTs + 1).cls, 'expired');
  assert.equal(ctx.ret('2026-12-05', expTs + 23 * 3600000).cls, 'expired');
  assert.equal(ctx.ret('2026-12-05', expTs - 1).cls, 'warn');
  assert.equal(ctx.ret('2026-12-05', expTs - 7 * 86400000).cls, 'warn');
  assert.equal(ctx.ret('2026-12-05', expTs - 8 * 86400000).cls, '');
  // Prefers drive_uploaded_at over older event_date
  assert.equal(ctx.ret({ event_date: '2026-11-01', drive_uploaded_at: '2026-12-05' }, expTs - 8 * 86400000).cls, '');

  assert.equal(ctx.ret({event_date:'2026-12-05', drive_uploaded_at:'2026-10-01'}, expTs - 8 * 86400000).cls, '');
  assert.equal(ctx.ret({event_date:'invalid', drive_uploaded_at:'2026-12-05'}, expTs).cls, 'expired');
  assert.equal(ctx.ret({event_date:'2026-12-05', drive_uploaded_at:'invalid'}, expTs-1).cls, 'warn');
  assert.equal(ctx.ret({event_date:'', drive_uploaded_at:''}, expTs), null);

  // All 7 canonical timeline statuses present; cancelled/no_show/unknown excluded
  assert.deepEqual(Array.from(ctx.order), ['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded', 'completed']);
  assert.equal(ctx.order.includes('cancelled'), false);
  assert.equal(ctx.order.includes('no_show'), false);

  // AG-24: Factual Store Benefits + Help Center FAQ + Copy Booking ID + Error Recovery retry
  assert.match(html, /<section id="portal-benefits" class="portal-card portal-info-section"/);
  assert.match(html, /<section id="portal-faq" class="portal-card portal-info-section"/);
  assert.match(html, /<details class="portal-faq-item">/);
  assert.match(js, /booking-copy-id-btn/);
  assert.match(js, /portal-alert-retry-btn/);
  assert.match(js, /benefitsNote:/);
  assert.match(js, /faqQ4:/);
  assert.match(css, /\.portal-benefits-grid\s*\{/);
  assert.match(css, /\.portal-faq-item\s*summary\s*\{/);

  // AG-25: Portal LINE Login starts with allowlisted return_to=/portal/ & handles cancelled/denied auth errors cleanly
  assert.match(html, /href="\/api\/kk-customer-auth\?action=start&amp;return_to=\/portal\/"/);
  assert.match(js, /consumeAuthErrorParam/);
  assert.match(js, /errLoginCancelled:/);
  assert.match(js, /errAccessDenied:/);
});

test('AG-25 Customer OAuth enforces strict allowlisted return_to (/portal/ vs /), blocks open redirects, and redirects cancelled portal logins cleanly', async () => {
  // 1) Pure allowlist check — never allow external or non-allowlisted paths
  assert.equal(OAuth.normalizeReturnTo('/portal/'), '/portal/');
  assert.equal(OAuth.normalizeReturnTo('/portal'), '/portal/');
  assert.equal(OAuth.normalizeReturnTo('/'), '/');
  assert.equal(OAuth.normalizeReturnTo('https://evil.example/portal/'), '/');
  assert.equal(OAuth.normalizeReturnTo('//evil.example/portal/'), '/');
  assert.equal(OAuth.normalizeReturnTo('/admin/'), '/');
  assert.equal(OAuth.normalizeReturnTo('/portal/../admin'), '/');

  // 2) Buddhist Era YYYY-MM-DD sort order consistency in PortalBookings
  const csv = toCsv([
    HEADERS,
    csvRow({ booking_id: 'BK-BE', booking_status: 'confirmed', customer_contact: USER_A, event_date: '2569-12-18' }),
    csvRow({ booking_id: 'BK-CE-LATER', booking_status: 'confirmed', customer_contact: USER_A, event_date: '2026-12-25' })
  ]);
  const shaped = PortalBookings.shapePortalPayload(PortalBookings.extractOwnedBookings(PortalBookings.parseCsv(csv), USER_A), []);
  assert.equal(shaped.active_bookings[0].booking_id, 'BK-BE', '2569-12-18 (2026-12-18) must sort before 2026-12-25');
  assert.equal(shaped.active_bookings[1].booking_id, 'BK-CE-LATER');

  // 3) End-to-end /api/kk-customer-auth return_to=/portal/ success & cancel flows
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
    KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY: 'synthetic-server-only-supabase-key'
  };
  const fetchBefore = global.fetch;
  for (const k of Object.keys(overrides)) { envBackup[k] = process.env[k]; process.env[k] = overrides[k]; }
  try {
    global.fetch = async (url, options) => {
      if (url.endsWith('/oauth2/v2.1/token')) return { ok: true, json: async () => ({ id_token: 'fake-id' }) };
      if (url.endsWith('/oauth2/v2.1/verify')) {
        const form = new URLSearchParams(options.body);
        return {
          ok: true,
          json: async () => ({
            iss: 'https://access.line.me', aud: '1234567890', sub: USER_A, nonce: form.get('nonce'),
            exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000)
          })
        };
      }
      if (url.endsWith('/kk_customer_session_create')) return { ok: true, json: async () => true };
      throw new Error('Unexpected fetch: ' + url);
    };

    const makeRes = () => ({
      statusCode: 200, headers: {}, body: '',
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      end(v = '') { this.body = v; }
    });

    // Start from /portal/
    const startRes = makeRes();
    await AuthAPI({ method: 'GET', url: '/api/kk-customer-auth?action=start&return_to=/portal/', headers: { host: 'kk-phone-rental.vercel.app' } }, startRes);
    assert.equal(startRes.statusCode, 303);
    const flowCookie = startRes.headers['set-cookie'].split(';')[0];
    const state = new URL(startRes.headers.location).searchParams.get('state');

    // User cancels LINE Login -> clean redirect to /portal/?auth_error=cancelled (with flow cookie cleared)
    const cancelRes = makeRes();
    await AuthAPI({
      method: 'GET',
      url: '/api/kk-customer-auth?action=callback&state=' + encodeURIComponent(state) + '&error=access_denied',
      headers: { host: 'kk-phone-rental.vercel.app', cookie: flowCookie }
    }, cancelRes);
    assert.equal(cancelRes.statusCode, 303);
    assert.equal(cancelRes.headers.location, '/portal/?auth_error=cancelled');
    assert.match(String(cancelRes.headers['set-cookie']), /Max-Age=0/);

    // Successful login from /portal/ -> redirects directly back to /portal/
    const okRes = makeRes();
    await AuthAPI({
      method: 'GET',
      url: '/api/kk-customer-auth?action=callback&state=' + encodeURIComponent(state) + '&code=synthetic-code',
      headers: { host: 'kk-phone-rental.vercel.app', cookie: flowCookie }
    }, okRes);
    assert.equal(okRes.statusCode, 303);
    assert.equal(okRes.headers.location, '/portal/');

    // Forged open redirect return_to=https://evil.com -> must normalize safely to '/'
    const evilStart = makeRes();
    await AuthAPI({ method: 'GET', url: '/api/kk-customer-auth?action=start&return_to=https://evil.example', headers: { host: 'kk-phone-rental.vercel.app' } }, evilStart);
    const evilCookie = evilStart.headers['set-cookie'].split(';')[0];
    const evilState = new URL(evilStart.headers.location).searchParams.get('state');
    const evilCb = makeRes();
    await AuthAPI({
      method: 'GET',
      url: '/api/kk-customer-auth?action=callback&state=' + encodeURIComponent(evilState) + '&code=synthetic-code',
      headers: { host: 'kk-phone-rental.vercel.app', cookie: evilCookie }
    }, evilCb);
    assert.equal(evilCb.statusCode, 303);
    assert.equal(evilCb.headers.location, '/');
  } finally {
    global.fetch = fetchBefore;
    for (const k of Object.keys(overrides)) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
  }
});

test('PortalBookings normalizes Google Sheets serial dates (46372 -> 2026-12-16) and exposes clean drive_uploaded_at without leaking staff_note', () => {
  assert.equal(PortalBookings.normalizeEventDate('46372'), '2026-12-16');
  assert.equal(PortalBookings.normalizeEventDate(46372), '2026-12-16');
  assert.equal(PortalBookings.normalizeEventDate('46372.75'), '2026-12-16');
  assert.equal(PortalBookings.normalizeEventDate('2569-12-16'), '2026-12-16');
  assert.equal(PortalBookings.normalizeEventDate('16/12/2569'), '2026-12-16');
  assert.equal(PortalBookings.extractDriveUploadedAt('VIP private note [KK_DRIVE_UP:2026-12-17] [KK_REQ:abc]'), '2026-12-17');
  assert.equal(PortalBookings.extractDriveUploadedAt('invalid leap [KK_DRIVE_UP:2026-02-29]'), '');
  assert.equal(PortalBookings.extractDriveUploadedAt('x'.repeat(900) + ' [KK_DRIVE_UP:2026-12-19]'), '2026-12-19');

  const csv = toCsv([
    HEADERS,
    csvRow({
      booking_id: 'BK-20261216-003',
      booking_status: 'confirmed',
      customer_contact: USER_A,
      event_date: '46372',
      file_transfer_status: 'pending',
      drive_link: 'https://drive.google.com/drive/folders/precreated',
      staff_note: 'secret staff remark [KK_DRIVE_PRE:1] [KK_DRIVE_UP:2026-12-17]'
    }),
    csvRow({
      booking_id: 'BK-20261216-004',
      booking_status: 'uploaded',
      customer_contact: USER_A,
      event_date: '46372',
      file_transfer_status: 'uploaded',
      drive_link: 'https://drive.google.com/drive/folders/ready-004',
      staff_note: 'top secret remark [KK_DRIVE_UP:2026-12-18]'
    }),
    csvRow({
      booking_id: 'BK-20261216-005',
      booking_status: 'completed',
      customer_contact: USER_A,
      event_date: '46372',
      file_transfer_status: 'uploaded',
      drive_link: 'https://drive.google.com/drive/folders/cleaned-005',
      staff_note: 'archived remark [KK_DRIVE_UP:2026-11-01] [KK_DRIVE_CLEANED:2026-12-03]'
    })
  ]);

  const owned = PortalBookings.extractOwnedBookings(PortalBookings.parseCsv(csv), USER_A);
  assert.equal(owned.length, 3);
  assert.equal(owned[0].event_date, '2026-12-16');
  assert.equal(owned[0].drive_link, '');
  assert.equal(owned[0].drive_uploaded_at, '');
  assert.equal(owned[1].event_date, '2026-12-16');
  assert.equal(owned[1].drive_link, 'https://drive.google.com/drive/folders/ready-004');
  assert.equal(owned[1].drive_uploaded_at, '2026-12-18');
  assert.equal(owned[2].drive_link, '');
  assert.equal(owned[2].drive_cleaned_at, '2026-12-03');
  assert.equal(JSON.stringify(owned).includes('top secret remark'), false);
  assert.equal(JSON.stringify(owned).includes('secret staff remark'), false);

  const portalJs = fs.readFileSync(path.join(ROOT, 'portal/portal.js'), 'utf8');
  assert.match(portalJs, /Date\.UTC\(1899, 11, 30\)/);
  assert.match(portalJs, /formatEventDateDisplay/);
  assert.match(portalJs, /\[bookingOrDate\.event_date, bookingOrDate\.drive_uploaded_at\]/);
  assert.match(portalJs, /Math\.max\(\.\.\.dates\.map\(parseEventDateUtc\)\.filter\(Number\.isFinite\)\)/);
});

test('Portal exposes prominent authenticated header logout button hidden in guest states and wired to logout()', () => {
  const portalHtml = fs.readFileSync(path.join(ROOT, 'portal/index.html'), 'utf8');
  const portalJs = fs.readFileSync(path.join(ROOT, 'portal/portal.js'), 'utf8');
  const portalCss = fs.readFileSync(path.join(ROOT, 'portal/portal.css'), 'utf8');
  assert.match(portalHtml, /<button[^>]+id="portal-header-logout-btn"[^>]+hidden/);
  assert.match(portalJs, /headerLogout\.hidden = !\(name === 'terms' \|\| name === 'dashboard'\)/);
  assert.match(portalJs, /\['portal-header-logout-btn', 'logoutBtn'\]/);
  assert.match(portalJs, /\$\('portal-header-logout-btn'\)\.addEventListener\('click', logout\)/);
  assert.match(portalCss, /\.portal-header-logout\s*\{/);
});
