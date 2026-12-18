'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const ROOT = path.resolve(__dirname, '..');
const OpsHub = require('../server/kk-ops-hub.js');
const OpsHubClient = require('../admin/ops-hub.js');
const AdminSession = require('../server/admin-session.js');
const AdminHandler = require('../api/kk-admin-snapshot-v6.js');

const NOW = new Date('2026-12-18T11:30:00.000Z'); // 18:30 ICT

function mockReq({ method = 'GET', url = '/api/kk-admin?action=opsHubSnapshot', headers = {}, body = null } = {}) {
  const chunks = body == null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')];
  const stream = Readable.from(chunks);
  stream.method = method;
  stream.url = url;
  stream.headers = Object.assign({ host: 'kk-phone-rental.vercel.app' }, headers);
  return stream;
}

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return this.headers[String(k).toLowerCase()]; },
    end(chunk) { this.body = chunk == null ? '' : (Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)); return this.body; }
  };
}

async function withTestAdminEnv(extra, fn) {
  const keys = [
    'KK_ADMIN_PIN', 'KK_ADMIN_SESSION_SECRET', 'KK_SITE_ORIGIN',
    'LINE_CHANNEL_ACCESS_TOKEN', 'TELEGRAM_BOT_TOKEN', 'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY', 'KK_PROJECT_MEMORY_LEDGER_ENABLED',
    'KK_PROJECT_MEMORY_LEDGER_PROJECT_REF', 'KK_OWNER_DIGEST_TRANSPORT',
    'KK_LINE_NONCRITICAL_QUOTA_GUARD', ...Object.keys(extra || {})
  ];
  const before = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  process.env.KK_ADMIN_PIN = 'TEST-OPS-HUB-PIN-9999';
  process.env.KK_ADMIN_SESSION_SECRET = 'TEST-OPS-HUB-SESSION-SECRET-KEY';
  process.env.KK_SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';
  for (const [k, v] of Object.entries(extra || {})) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
}

test('ops-hub registry covers all 6 categories, valid statuses, and safe HTTPS links', () => {
  const reg = OpsHub.loadRegistry();
  assert.equal(reg.schema_version, 'kk-ops-hub-registry-v1');
  const seenCategories = new Set(reg.work_items.map(i => i.category));
  for (const cat of OpsHub.CATEGORIES) {
    assert.ok(seenCategories.has(cat), `missing registry category: ${cat}`);
  }
  for (const item of reg.work_items) {
    assert.ok(OpsHub.STATUSES.includes(item.status), `invalid status for ${item.id}: ${item.status}`);
    for (const p of item.platforms) {
      assert.ok(OpsHub.PLATFORMS.includes(p), `invalid platform for ${item.id}: ${p}`);
    }
    for (const lk of item.evidence_links || []) {
      assert.match(lk.url, /^https:\/\//, `non-https evidence link in ${item.id}`);
    }
  }
  assert.ok(reg.competitor_prices.length >= 3, 'should include baseline competitor price tiers');
});

test('STATUS.md parser extracts active workstreams accurately', () => {
  const md = fs.readFileSync(path.join(ROOT, 'STATUS.md'), 'utf8');
  const rows = OpsHub.parseStatusBoard(md);
  assert.ok(rows.length >= 4, 'should parse STATUS.md active workstreams');
  assert.ok(rows.some(r => r.task.includes('CDX-08') && r.status === 'awaiting_evidence'));
  assert.ok(rows.some(r => r.task.includes('Custom Domain') && r.status === 'awaiting_evidence'));
});

test('inspectPlatforms covers all 6 platforms and never exposes secret env values', () => {
  const fakeEnv = {
    KK_ADMIN_PIN: 'SUPER_SECRET_PIN_VALUE',
    LINE_CHANNEL_ACCESS_TOKEN: 'SECRET_LINE_TOKEN_XYZ',
    TELEGRAM_BOT_TOKEN: 'SECRET_TG_BOT_TOKEN_ABC',
    SUPABASE_URL: 'https://proj123.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'SECRET_SUPABASE_ROLE_KEY_999',
    KK_ADMIN_MAKE_WEBHOOK_URL: 'https://hook.make.com/SECRET_WEBHOOK_PATH',
    KK_LINE_NONCRITICAL_QUOTA_GUARD: 'true',
    KK_OWNER_DIGEST_TRANSPORT: 'telegram',
    VERCEL_ENV: 'production',
    VERCEL_GIT_COMMIT_SHA: '7fc4447abcdef1234567890'
  };
  const platforms = OpsHub.inspectPlatforms({ env: fakeEnv, siteOrigin: 'https://kk-phone-rental.vercel.app' });
  assert.deepEqual(Object.keys(platforms).sort(), [...OpsHub.PLATFORMS].sort());
  const serialized = JSON.stringify(platforms);
  for (const secret of [
    'SUPER_SECRET_PIN_VALUE',
    'SECRET_LINE_TOKEN_XYZ',
    'SECRET_TG_BOT_TOKEN_ABC',
    'SECRET_SUPABASE_ROLE_KEY_999',
    'SECRET_WEBHOOK_PATH'
  ]) {
    assert.ok(!serialized.includes(secret), `platform telemetry leaked secret: ${secret}`);
  }
  assert.equal(platforms.line.signals.noncritical_quota_guard, true);
  assert.equal(platforms.telegram.signals.owner_digest_active, true);
  assert.equal(platforms.github.signals.commit_sha_short, '7fc4447');
});

test('buildOpsHubSnapshot enforces strict read-only safety policy and merges ledger records', () => {
  const ledgerResult = {
    ok: true,
    rows: [
      {
        memory_id: 'kk:ops-hub:competitor_pricing:20261218182500:ab12cd',
        occurred_at: '2026-12-18T18:25:00+07:00',
        kind: 'ACCEPTANCE',
        domain: 'ops_hub',
        summary: 'ตรวจราคาร้านคู่แข่ง S25 Ultra เรท 650 บาทต่อวันพร้อมเคส',
        status: 'ACTIVE',
        evidence_refs: [
          'https://x.com/example/status/12345',
          'record_type:competitor_price',
          'category:competitor_pricing',
          'ops_status:passed',
          'work_item:OPS-COMPETITOR-AUDIT',
          'competitor:ShopAlpha',
          'model:S25 Ultra',
          'tier:phone_only',
          'kk_price:590',
          'competitor_price:650'
        ],
        source: 'ops-hub:Owner'
      }
    ]
  };
  const snap = OpsHub.buildOpsHubSnapshot({ env: {}, siteOrigin: 'https://kk-phone-rental.vercel.app', ledgerResult, now: NOW });
  assert.equal(snap.ok, true);
  assert.equal(snap.version, OpsHub.VERSION);
  assert.equal(snap.safety_policy.auto_merge, false);
  assert.equal(snap.safety_policy.auto_deploy, false);
  assert.equal(snap.safety_policy.auto_production_write, false);
  assert.equal(snap.safety_policy.auto_storefront_edit, false);
  assert.equal(snap.business_writes, 0);
  assert.equal(snap.google_sheet_writes, 0);

  const compItem = snap.work_items.find(i => i.id === 'OPS-COMPETITOR-AUDIT');
  assert.equal(compItem.status, 'passed');
  assert.ok(compItem.evidence_links.some(l => l.url === 'https://x.com/example/status/12345'));
  assert.ok(snap.competitor_prices.some(c => c.competitor_name === 'ShopAlpha' && c.competitor_price_thb === 650));
  assert.ok(snap.change_history.some(h => h.storage === 'supabase_ledger'));
});

test('validateEvidenceRecord rejects PII, secrets, and non-HTTPS URLs while accepting valid records', () => {
  const badPhone = OpsHub.validateEvidenceRecord({
    record_type: 'evidence_note',
    category: 'booking_ops',
    status: 'checking',
    summary: 'ลูกค้าโทรมาที่เบอร์ 0891234567 เพื่อยืนยันรับเครื่อง'
  }, NOW);
  assert.equal(badPhone.ok, false);
  assert.ok(badPhone.errors.includes('SENSITIVE_CONTENT_REJECTED'));

  const badUrl = OpsHub.validateEvidenceRecord({
    record_type: 'evidence_note',
    category: 'release_gate',
    status: 'passed',
    summary: 'ผ่านเกณฑ์ตรวจสอบ CI ครบทุกงานแล้ว',
    evidence_links: ['javascript:alert(1)', 'http://insecure.example']
  }, NOW);
  assert.equal(badUrl.ok, false);
  assert.ok(badUrl.errors.includes('EVIDENCE_URL_MUST_BE_HTTPS'));

  const goodComp = OpsHub.validateEvidenceRecord({
    record_type: 'competitor_price',
    category: 'competitor_pricing',
    status: 'passed',
    competitor_name: 'MarketShopB',
    device_model: 'Samsung Galaxy S25 Ultra',
    package_tier: 'phone_only',
    kk_price_thb: 590,
    competitor_price_thb: 690,
    evidence_links: ['https://example.org/price-list'],
    summary: 'ตรวจสอบราคาเช่า S25 Ultra เรทวันคอนเสิร์ตใหญ่'
  }, NOW);
  assert.equal(goodComp.ok, true);
  assert.equal(goodComp.record.competitor.delta_thb, 100);
});

test('recordOpsHubEvent stays safe when ledger is disabled and writes append-only when enabled', async () => {
  const payload = {
    record_type: 'work_item_update',
    work_item_id: 'OPS-GATE-LINE-QUOTA',
    category: 'release_gate',
    status: 'passed',
    platforms: ['line', 'telegram'],
    evidence_links: ['https://github.com/mikesd1995/kk-phone-rental-vercel/pull/913'],
    summary: 'ตรวจค่า Telegram Digest Transport เรียบร้อยแล้ว'
  };

  const readonlyRes = await OpsHub.recordOpsHubEvent({
    env: {},
    payload,
    ledgerModule: { configState: () => ({ enabled: false, direct_configured: false }) },
    now: NOW
  });
  assert.equal(readonlyRes.ok, true);
  assert.equal(readonlyRes.persisted, 'local_only_ledger_readonly');
  assert.equal(readonlyRes.business_writes, 0);
  assert.equal(readonlyRes.google_sheet_writes, 0);

  let recordedItem = null;
  const writableRes = await OpsHub.recordOpsHubEvent({
    env: {},
    payload,
    ledgerModule: {
      configState: () => ({ enabled: true, direct_configured: true }),
      recordEvent: async ({ item }) => { recordedItem = item; return { ok: true, memory_id: item.memory_id, inserted: true }; }
    },
    now: NOW
  });
  assert.equal(writableRes.ok, true);
  assert.equal(writableRes.persisted, 'supabase_ledger');
  assert.equal(writableRes.status, 201);
  assert.ok(recordedItem && recordedItem.domain === 'ops_hub');
  assert.equal(writableRes.business_writes, 0);
});

test('API opsHubSnapshot and opsHubRecord enforce signed Admin session and CSRF sameOrigin', () =>
  withTestAdminEnv({ KK_PROJECT_MEMORY_LEDGER_ENABLED: 'false' }, async () => {
    // 1. Legacy PIN header alone must be rejected for opsHubSnapshot
    const reqLegacy = mockReq({
      method: 'GET',
      url: '/api/kk-admin?action=opsHubSnapshot',
      headers: { 'x-admin-pin': process.env.KK_ADMIN_PIN }
    });
    const resLegacy = mockRes();
    await AdminHandler(reqLegacy, resLegacy);
    assert.equal(resLegacy.statusCode, 401);
    assert.equal(JSON.parse(resLegacy.body).error_code, 'OPS_SESSION_REQUIRED');

    // 2. Signed Admin cookie succeeds on GET opsHubSnapshot
    const token = AdminSession._test.issueToken();
    const cookie = `${AdminSession.COOKIE_NAME}=${token}`;
    const reqSigned = mockReq({
      method: 'GET',
      url: '/api/kk-admin?action=opsHubSnapshot',
      headers: { cookie }
    });
    const resSigned = mockRes();
    await AdminHandler(reqSigned, resSigned);
    assert.equal(resSigned.statusCode, 200);
    assert.equal(resSigned.headers['x-kk-ops-hub-version'], OpsHub.VERSION);
    assert.match(resSigned.headers['cache-control'], /no-store/);
    const snapBody = JSON.parse(resSigned.body);
    assert.equal(snapBody.ok, true);
    assert.equal(snapBody.safety_policy.auto_merge, false);

    // 3. Cross-origin POST opsHubRecord is blocked by CSRF check
    const reqCsrf = mockReq({
      method: 'POST',
      url: '/api/kk-admin?action=opsHubRecord',
      headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: { summary: 'Valid summary string for test' }
    });
    const resCsrf = mockRes();
    await AdminHandler(reqCsrf, resCsrf);
    assert.equal(resCsrf.statusCode, 403);
    assert.equal(JSON.parse(resCsrf.body).error_code, 'OPS_HUB_ORIGIN_REJECTED');

    // 4. Same-origin signed POST opsHubRecord succeeds safely
    const reqPost = mockReq({
      method: 'POST',
      url: '/api/kk-admin?action=opsHubRecord',
      headers: { cookie, origin: 'https://kk-phone-rental.vercel.app', 'content-type': 'application/json' },
      body: {
        record_type: 'evidence_note',
        category: 'release_gate',
        status: 'passed',
        platforms: ['github'],
        evidence_links: ['https://github.com/mikesd1995/kk-phone-rental-vercel/actions'],
        summary: 'ยืนยันผ่านการตรวจ Release Gate ทุกข้อแล้ว'
      }
    });
    const resPost = mockRes();
    await AdminHandler(reqPost, resPost);
    assert.equal(resPost.statusCode, 200);
    const postBody = JSON.parse(resPost.body);
    assert.equal(postBody.ok, true);
    assert.equal(postBody.business_writes, 0);
    assert.equal(postBody.google_sheet_writes, 0);
  })
);

test('admin-session injects kk-site-origin into ops-hub.html and static HTML maintains strict CSP & nav links', () =>
  withTestAdminEnv({}, async () => {
    const token = AdminSession._test.issueToken();
    const req = mockReq({
      method: 'GET',
      url: '/admin/ops-hub.html',
      headers: { cookie: `${AdminSession.COOKIE_NAME}=${token}` }
    });
    const res = mockRes();
    await AdminSession.handleGate(req, res, 'asset');
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<meta name="kk-site-origin" content="https:\/\/kk-phone-rental\.vercel\.app">/);

    const html = fs.readFileSync(path.join(ROOT, 'admin/ops-hub.html'), 'utf8');
    assert.match(html, /meta name="robots" content="noindex,nofollow,noarchive"/);
    assert.match(html, /script-src 'self'; style-src 'self'/);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, 'no inline script allowed');
    assert.doesNotMatch(html, /<style\b/i, 'no inline style tag allowed');

    // Cross-navigation wired across all admin pages
    for (const file of ['admin/index.html', 'admin/operations-dashboard.html', 'admin/rental-analytics.html']) {
      const content = fs.readFileSync(path.join(ROOT, file), 'utf8');
      assert.ok(content.includes('/admin/ops-hub.html'), `${file} should link to /admin/ops-hub.html`);
    }
  })
);

test('client analyzer detects fail-closed Owner Locks, active bookings, thum.io posters, and filters cleanly', () => {
  const livePayload = {
    ok: true,
    data: {
      projection_version: 'kk-admin-ops-projection-v1',
      generated_at: NOW.toISOString(),
      snapshot_source: 'private-service-account',
      fallback_reader: 'private-service-account',
      events: [
        { event_id: 'EVT-PASS', event_name: 'Clean Concert', event_date: '2026-12-25', status: 'open', active_on_web: true },
        { event_id: 'EVT-HOLD', event_name: 'Booked Concert', event_date: '2026-12-26', status: 'open', active_on_web: true }
      ],
      web_ready: [
        { event_id: 'EVT-PASS', event_name: 'Clean Concert', event_date: '2026-12-25', venue: 'Impact', poster_image_url: 'https://cdn.example.org/p1.jpg', available_phone_count: 2, action_for_web: 'show' },
        { event_id: 'EVT-HOLD', event_name: 'Booked Concert', event_date: '2026-12-26', venue: 'Rajamangala', poster_image_url: 'https://image.thum.io/get/example', available_phone_count: 1, action_for_web: 'show' }
      ],
      web_packages: [
        { event_id: 'EVT-PASS', package_id: 'P1', package_type: 'phone_only', price: 590, available_count: 2, package_status: 'available' },
        { event_id: 'EVT-PASS', package_id: 'P2', package_type: 'phone_lens_bundle', price: 690, available_count: 2, package_status: 'available' },
        { event_id: 'EVT-HOLD', package_id: 'P3', package_type: 'phone_only', price: 790, available_count: 1, package_status: 'available' }
      ],
      bookings: [
        { booking_id: 'OPAQUE-1', event_id: 'EVT-HOLD', booking_status: 'confirmed' }
      ],
      visibility_locks: [
        { event_id: 'EVT-PASS', lock_state: 'SEEN_CORE' },
        { event_id: 'EVT-HOLD', lock_state: 'LOCKED' }
      ]
    }
  };

  const analyzed = OpsHubClient.analyzeLiveOperations(livePayload, NOW);
  assert.equal(analyzed.ok, true);
  assert.equal(analyzed.summary.thum_io_visible, 1);
  assert.equal(analyzed.summary.active_bookings, 1);
  assert.equal(analyzed.summary.upcoming_30d, 2);

  const passRec = analyzed.records.find(r => r.event_id === 'EVT-PASS');
  const holdRec = analyzed.records.find(r => r.event_id === 'EVT-HOLD');
  assert.equal(passRec.gate_pass, true);
  assert.equal(holdRec.gate_pass, false);
  assert.ok(holdRec.gate_reasons.some(x => x.includes('Owner Lock')));
  assert.ok(holdRec.gate_reasons.some(x => x.includes('Active Booking')));
  assert.ok(holdRec.qa_issues.some(x => x.includes('thum.io')));

  const reg = OpsHub.loadRegistry();
  const updatedItems = OpsHubClient.applyLiveSignalsToItems(reg.work_items, analyzed, { records: [] });
  const sf = updatedItems.find(i => i.id === 'OPS-STOREFRONT-POSTERS');
  assert.equal(sf.status, 'blocked', 'visible thum.io must flip storefront QA to blocked');

  const filtered = OpsHubClient.filterWorkItems(updatedItems, {
    category: 'storefront_qa',
    status: 'blocked',
    platform: 'vercel',
    dateFrom: '2026-12-01',
    dateTo: '2026-12-31'
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'OPS-STOREFRONT-POSTERS');
  assert.equal(OpsHubClient.computePriceDelta(590, 690), 100);
  assert.equal(OpsHubClient.computePriceDelta(590, null), null);
});

test('runUltraDeepReadOnlyScan hard-forces executeWrites=false and fails closed on any write', async () => {
  const badMonth = await OpsHub.runUltraDeepReadOnlyScan({ payload: { month: '2026/12' }, now: NOW });
  assert.equal(badMonth.ok, false);
  assert.equal(badMonth.error_code, 'ULTRA_DEEP_MONTH_INVALID');

  let receivedOptions = null;
  const fakeRunner = {
    VERSION: 'TEST_ULTRA_DEEP_V26',
    async run(input, opts) {
      receivedOptions = opts;
      return {
        version: 'TEST_ULTRA_DEEP_V26',
        status: 'V2_READ_ONLY_READY',
        month: input.month,
        preflight: { existing_event_count: 374, storefront_event_count: 140 },
        discovery: { candidate_count: 18 },
        verifier: { verified_count: 12, hold_count: 6 },
        competitor_price_scan: { evidence_count: 9 },
        commercial: { ready_count: 8, hold_count: 4 },
        v2_read_only: {
          status: 'READY',
          plan: {
            decisions: [{ event_key: 'EVT-NEW-1', action: 'CREATE_EVENT', event_name: 'New Concert', event_date: '2026-12-29', venue: 'Impact' }],
            mutations: [{ type: 'CREATE_EVENT' }]
          }
        },
        production_writes: 0
      };
    }
  };

  // Even if caller tries to pass executeWrites:true / commit:true, it MUST stay false.
  const res = await OpsHub.runUltraDeepReadOnlyScan({
    payload: { month: '2026-12', executeWrites: true, commit: true, scan_mode: 'ultra_deep' },
    runner: fakeRunner,
    now: NOW
  });
  assert.equal(receivedOptions.executeWrites, false);
  assert.equal(res.ok, true);
  assert.equal(res.production_writes, 0);
  assert.equal(res.business_writes, 0);
  assert.equal(res.summary.candidate_count, 18);
  assert.equal(res.summary.verified_count, 12);
  assert.equal(res.summary.competitor_evidence_count, 9);
  assert.equal(res.planned_events.length, 1);

  // Fail closed if runner ever reports production_writes > 0
  const broken = await OpsHub.runUltraDeepReadOnlyScan({
    payload: { month: '2026-12' },
    runner: { async run() { return { status: 'COMPLETE', production_writes: 1 }; } },
    now: NOW
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.error_code, 'READ_ONLY_WRITE_INVARIANT_BROKEN');
});

test('API opsHubUltraDeepScan enforces signed session and CSRF sameOrigin', () =>
  withTestAdminEnv({}, async () => {
    const reqLegacy = mockReq({
      method: 'POST',
      url: '/api/kk-admin?action=opsHubUltraDeepScan',
      headers: { 'x-admin-pin': process.env.KK_ADMIN_PIN, origin: 'https://kk-phone-rental.vercel.app' },
      body: { month: '2026-12' }
    });
    const resLegacy = mockRes();
    await AdminHandler(reqLegacy, resLegacy);
    assert.equal(resLegacy.statusCode, 401);
    assert.equal(JSON.parse(resLegacy.body).error_code, 'OPS_SESSION_REQUIRED');

    const token = AdminSession._test.issueToken();
    const reqCsrf = mockReq({
      method: 'POST',
      url: '/api/kk-admin?action=opsHubUltraDeepScan',
      headers: { cookie: `${AdminSession.COOKIE_NAME}=${token}`, origin: 'https://evil.example' },
      body: { month: '2026-12' }
    });
    const resCsrf = mockRes();
    await AdminHandler(reqCsrf, resCsrf);
    assert.equal(resCsrf.statusCode, 403);
    assert.equal(JSON.parse(resCsrf.body).error_code, 'OPS_HUB_ORIGIN_REJECTED');
  })
);

test('UI contracts include Ultra Deep Scan triggers and Bulk Customer Status Checklist table', () => {
  const opsHtml = fs.readFileSync(path.join(ROOT, 'admin/ops-hub.html'), 'utf8');
  assert.ok(opsHtml.includes('id="runUltraDeepBtn"'));
  assert.ok(opsHtml.includes('id="ultraDeepMonth"'));
  assert.doesNotMatch(opsHtml, /<script(?![^>]*\bsrc=)/i);

  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin/index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin/admin.js'), 'utf8');
  assert.ok(adminHtml.includes('id="overviewUltraDeepBtn"'));
  assert.ok(adminHtml.includes('id="customerBulkCard"'));
  assert.ok(adminHtml.includes('id="customerBulkChecklistTable"'));
  assert.ok(adminHtml.includes('id="bulkSavePendingBtn"'));
  for (const st of ['prepared', 'picked_up', 'returned', 'uploaded', 'completed']) {
    assert.ok(adminHtml.includes(`data-bulk-booking-status="${st}"`), `missing bulk status button: ${st}`);
  }
  assert.ok(adminJs.includes('function renderBulkCustomerChecklist'));
  assert.ok(adminJs.includes('async function executeBulkBookingUpdates'));
  assert.ok(adminJs.includes('bookingMutationIdentity(u.booking,u.booking.row_number)'));
});
