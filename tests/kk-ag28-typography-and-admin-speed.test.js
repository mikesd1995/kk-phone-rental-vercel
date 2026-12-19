'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const AdminSession = require('../server/admin-session.js');
const AdminFallback = require('../server/admin-sheet-fallback.js');
const AdminSnapshotV5 = require('../server/legacy/kk-admin-snapshot-v5.js');

function makeMockRes() {
  const headers = {};
  return {
    statusCode: 0,
    headers,
    body: null,
    setHeader(k, v) { headers[String(k).toLowerCase()] = String(v); },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    end(chunk) { this.body = chunk; }
  };
}

test('AG-28: Admin asset serving compresses JS/CSS with br/gzip while strictly preserving no-store security headers', async () => {
  const origPin = process.env.KK_ADMIN_PIN;
  const origSecret = process.env.KK_ADMIN_SESSION_SECRET;
  process.env.KK_ADMIN_PIN = '998877';
  process.env.KK_ADMIN_SESSION_SECRET = 'ag28-test-secret-0123456789abcdef';
  try {
    const token = AdminSession._test.issueToken();
    const cookie = `${AdminSession.COOKIE_NAME}=${token}`;
    const rawJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'));

    // 1. Brotli negotiation
    const resBr = makeMockRes();
    await AdminSession.handleGate({
      method: 'GET',
      url: '/admin/admin.js',
      headers: { cookie, 'accept-encoding': 'gzip, deflate, br' }
    }, resBr, 'asset');
    assert.equal(resBr.statusCode, 200);
    assert.equal(resBr.headers['content-encoding'], 'br');
    assert.equal(resBr.headers['vary'], 'Accept-Encoding');
    assert.match(resBr.headers['cache-control'], /no-store/);
    assert.equal(resBr.headers['x-robots-tag'], 'noindex, nofollow, noarchive');
    assert.ok(Buffer.isBuffer(resBr.body));
    assert.ok(resBr.body.length < rawJs.length * 0.35, `expected br size < 35% of raw, got ${resBr.body.length}/${rawJs.length}`);
    assert.equal(zlib.brotliDecompressSync(resBr.body).toString('utf8'), rawJs.toString('utf8'));

    // 2. Gzip negotiation
    const resGz = makeMockRes();
    await AdminSession.handleGate({
      method: 'GET',
      url: '/admin/admin.js',
      headers: { cookie, 'accept-encoding': 'gzip' }
    }, resGz, 'asset');
    assert.equal(resGz.statusCode, 200);
    assert.equal(resGz.headers['content-encoding'], 'gzip');
    assert.match(resGz.headers['cache-control'], /no-store/);
    assert.equal(zlib.gunzipSync(resGz.body).toString('utf8'), rawJs.toString('utf8'));

    // 3. Uncompressed fallback
    const resRaw = makeMockRes();
    await AdminSession.handleGate({
      method: 'GET',
      url: '/admin/admin.js',
      headers: { cookie }
    }, resRaw, 'asset');
    assert.equal(resRaw.statusCode, 200);
    assert.equal(resRaw.headers['content-encoding'], undefined);
    assert.equal(resRaw.body.toString('utf8'), rawJs.toString('utf8'));

    // 4. RFC 9110 Accept-Encoding q=0 rejection + HEAD Content-Length parity
    const resQ0 = makeMockRes();
    await AdminSession.handleGate({
      method: 'GET',
      url: '/admin/admin.js',
      headers: { cookie, 'accept-encoding': 'br;q=0, gzip;q=1' }
    }, resQ0, 'asset');
    assert.equal(resQ0.statusCode, 200);
    assert.equal(resQ0.headers['content-encoding'], 'gzip');

    const resAllQ0 = makeMockRes();
    await AdminSession.handleGate({
      method: 'GET',
      url: '/admin/admin.js',
      headers: { cookie, 'accept-encoding': 'br;q=0, gzip;q=0' }
    }, resAllQ0, 'asset');
    assert.equal(resAllQ0.statusCode, 200);
    assert.equal(resAllQ0.headers['content-encoding'], undefined);

    const resHead = makeMockRes();
    await AdminSession.handleGate({
      method: 'HEAD',
      url: '/admin/admin.js',
      headers: { cookie, 'accept-encoding': 'br' }
    }, resHead, 'asset');
    assert.equal(resHead.statusCode, 200);
    assert.equal(resHead.headers['content-encoding'], 'br');
    assert.equal(resHead.headers['content-length'], String(resBr.body.length));
    assert.equal(resHead.body, undefined);

    // 5. App HTML compression
    const resHtml = makeMockRes();
    await AdminSession.handleGate({
      method: 'GET',
      url: '/admin/app',
      headers: { cookie, 'accept-encoding': 'br, gzip' }
    }, resHtml, 'app');
    assert.equal(resHtml.statusCode, 200);
    assert.equal(resHtml.headers['content-encoding'], 'br');
    assert.match(resHtml.headers['cache-control'], /no-store/);
    assert.match(zlib.brotliDecompressSync(resHtml.body).toString('utf8'), /KK Admin CRM Dashboard/);
  } finally {
    if (origPin === undefined) delete process.env.KK_ADMIN_PIN; else process.env.KK_ADMIN_PIN = origPin;
    if (origSecret === undefined) delete process.env.KK_ADMIN_SESSION_SECRET; else process.env.KK_ADMIN_SESSION_SECRET = origSecret;
  }
});

test('AG-28: Admin snapshot cache TTL is 15s, handleSnapshot forwards fresh=true bypass, and admin-proxy clears cache on write & error paths', async () => {
  assert.equal(AdminFallback.FALLBACK_CACHE_TTL_MS, 15000);
  const proxySrc = fs.readFileSync(path.join(ROOT, 'server', 'admin-proxy.js'), 'utf8');
  assert.ok((proxySrc.match(/AdminSheetFallback\.clearSnapshotCache\(\)/g) || []).length >= 4, 'must invalidate cache on direct success/error and legacy success/error');

  // Behavioral check: handleSnapshot passes cache:true when fresh omitted/false and cache:false when fresh:true
  const origBuild = AdminFallback.buildSnapshot;
  const origPin = process.env.KK_ADMIN_PIN;
  const origMode = process.env.KK_ADMIN_READ_MODE;
  const origUrl = process.env.KK_ADMIN_SCRIPT_URL;
  const origKey = process.env.KK_ADMIN_API_KEY;
  process.env.KK_ADMIN_PIN = '998877';
  delete process.env.KK_ADMIN_READ_MODE;
  delete process.env.KK_ADMIN_SCRIPT_URL;
  delete process.env.KK_ADMIN_API_KEY;
  const seenCacheFlags = [];
  AdminFallback.buildSnapshot = async opts => {
    seenCacheFlags.push(opts.cache);
    return {
      events: [], bookings: [], current_bookings: [], assets: [], packages: [], overrides: [],
      web_ready: [], web_packages: [], customers: [], health: [], model_master: [],
      spreadsheet_id: opts.sheetId, admin_api_version: AdminFallback.FALLBACK_VERSION,
      snapshot_source: 'test-stub'
    };
  };
  try {
    const res1 = makeMockRes();
    await AdminSnapshotV5._test.handleSnapshot(
      { method: 'POST', url: '/api/kk-admin', headers: { 'x-admin-pin': '998877' } },
      res1, { action: 'snapshot' }, 'snapshot'
    );
    const res2 = makeMockRes();
    await AdminSnapshotV5._test.handleSnapshot(
      { method: 'POST', url: '/api/kk-admin', headers: { 'x-admin-pin': '998877' } },
      res2, { action: 'snapshot', fresh: true }, 'snapshot'
    );
    assert.deepEqual(seenCacheFlags, [true, false]);
  } finally {
    AdminFallback.buildSnapshot = origBuild;
    if (origPin === undefined) delete process.env.KK_ADMIN_PIN; else process.env.KK_ADMIN_PIN = origPin;
    if (origMode === undefined) delete process.env.KK_ADMIN_READ_MODE; else process.env.KK_ADMIN_READ_MODE = origMode;
    if (origUrl === undefined) delete process.env.KK_ADMIN_SCRIPT_URL; else process.env.KK_ADMIN_SCRIPT_URL = origUrl;
    if (origKey === undefined) delete process.env.KK_ADMIN_API_KEY; else process.env.KK_ADMIN_API_KEY = origKey;
  }
});

test('AG-28: GAS kkPrivateCoreCacheInvalidate_(action) scopes booking mutations without evicting cached catalog sheets', () => {
  const code = fs.readFileSync(path.join(ROOT, 'apps-script', 'Code.gs'), 'utf8');
  const SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
  const removedBatches = [];
  const sandbox = {
    console,
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k === 'KK_CANONICAL_WORKBOOK_ID' ? SHEET_ID : '')
      })
    },
    CacheService: {
      getScriptCache: () => ({
        removeAll: keys => removedBatches.push(keys.slice())
      })
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  // Booking mutation only invalidates booking-dependent cached tabs, preserving 01_Events / 02_Assets / 03_Packages / 04_Event_Overrides
  sandbox.kkPrivateCoreCacheInvalidate_('updateBooking');
  assert.equal(removedBatches.length, 1);
  const bookingKeys = removedBatches[0];
  assert.ok(bookingKeys.some(k => k.includes(':10_Admin_Health_Check:')));
  assert.ok(bookingKeys.some(k => k.includes(':11_Customer_Stats:')));
  assert.ok(!bookingKeys.some(k => k.includes(':01_Events:')), 'updateBooking must not evict 01_Events cache');
  assert.ok(!bookingKeys.some(k => k.includes(':03_Packages:')), 'updateBooking must not evict 03_Packages cache');
  assert.ok(!bookingKeys.some(k => k.includes(':04_Event_Overrides:')), 'updateBooking must not evict 04_Event_Overrides cache');

  // Unknown or no-arg invalidation clears all cacheable tabs (fail-safe)
  sandbox.kkPrivateCoreCacheInvalidate_();
  assert.equal(removedBatches.length, 2);
  assert.ok(removedBatches[1].some(k => k.includes(':01_Events:')));
  assert.ok(removedBatches[1].some(k => k.includes(':03_Packages:')));
  assert.ok(removedBatches[1].some(k => k.includes(':04_Event_Overrides:')));

  // Post-write error path in doPost must still invalidate cache when keyOk && mutating action
  assert.match(code, /catch \(err\) \{\s*if \(keyOk && action && typeof kkPrivateCoreCacheInvalidate_ === 'function'/);
});

test('AG-28: Typography, sizing, dark-mode contrast, and Admin lazy-tab rendering contracts stay intact', () => {
  const portalCss = fs.readFileSync(path.join(ROOT, 'portal', 'portal.css'), 'utf8');
  const portalHtml = fs.readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');
  const storefrontCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');
  const storefrontHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const adminThemeCss = fs.readFileSync(path.join(ROOT, 'admin', 'admin-theme.css'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');

  // Portal sleek Copy ID button + readable Thai scale + cache bust
  const copyRule = portalCss.match(/\.booking-copy-id-btn\s*\{([^}]+)\}/)[1];
  assert.match(copyRule, /min-height:\s*44px/);
  assert.match(copyRule, /min-width:\s*44px/);
  assert.doesNotMatch(portalCss, /\.booking-copy-id-btn::after/, 'the actual button owns its hit area');
  assert.match(portalCss, /\.booking-timeline-step\s*\{[\s\S]*?font-size:\s*12px/);
  assert.match(portalHtml, /portal\.css\?v=20261218-v9/);

  // Storefront readable Thai/EN typography + Dark Mode header/filter contrast + cache bust
  assert.match(storefrontCss, /14\. AG-28 Typography/);
  assert.match(storefrontCss, /html\[data-theme="dark"\] \.status-filter-bar \.month-select/);
  assert.match(storefrontCss, /html \.poster-grid \.concert-card \.pi-date/);
  assert.match(storefrontHtml, /kk-storefront-polish-20261209\.css\?v=20261216-ag28/);

  // Admin unified readable Thai typography (Noto Sans Thai body + Kanit display + 16px mobile inputs)
  assert.match(adminThemeCss, /AG-28: Unified Readable Thai Typography/);
  assert.match(adminThemeCss, /font-family:"Noto Sans Thai","Kanit"/);
  assert.match(adminThemeCss, /@media\(max-width:768px\)[\s\S]*?font-size:16px!important/);

  // Admin lazy-tab render + debounced search + loading state + warm boot / fresh manual refresh
  assert.match(adminJs, /function debounceUi\(/);
  assert.match(adminJs, /function renderSnapshotLoading\(/);
  assert.match(adminJs, /state\.dirtyTabs/);
  assert.match(adminJs, /state\.selectsSnapshotRef/);
  assert.match(adminJs, /refresh\(\{fresh:false\}\)/);
});
