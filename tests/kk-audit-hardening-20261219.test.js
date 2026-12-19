'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const healthHandler = require('../api/kk-intelligence-health');
const kkData = require('../api/kk-data');
const XPublisher = require('../server/kk-x-publisher');
const LineWebhook = require('../server/line-booking-webhook');
const AlertHub = require('../server/kk-agent-alert-hub');
const PromoRenderer = require('../server/kk-promo-card-renderer');
const {
  isModelRetiredOnDate,
  isPackageRetiredOnDate,
  filterActiveFleetPackages
} = require('../server/kk-fleet-sunset-guard');

test('/api/health returns 200 with KK env flags and 405 on POST (via vercel.json rewrite to kk-intelligence-health)', async () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const rewrites = Array.isArray(vercelCfg.rewrites) ? vercelCfg.rewrites : [];
  assert.ok(
    rewrites.some(r => r && r.source === '/api/health' && r.destination === '/api/kk-intelligence-health?probe=health'),
    'vercel.json must rewrite /api/health to /api/kk-intelligence-health?probe=health to keep <= 10 Hobby API slots'
  );

  const makeRes = () => {
    const headers = {};
    let body = '';
    return {
      statusCode: 0,
      headers,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      end(chunk) { body = String(chunk || ''); },
      payload() { return JSON.parse(body || '{}'); }
    };
  };

  const getRes = makeRes();
  await healthHandler({ method: 'GET', url: '/api/kk-intelligence-health?probe=health', query: { probe: 'health' } }, getRes);
  const payload = getRes.payload();
  assert.equal(getRes.statusCode, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.service, 'kk-phone-rental');
  assert.match(getRes.headers['cache-control'], /\bno-store\b/);
  assert.equal(typeof payload.checks.supabaseConfigured, 'boolean');
  assert.equal(typeof payload.checks.privateSheetReaderConfigured, 'boolean');
  assert.equal(typeof payload.checks.adminScriptConfigured, 'boolean');
  assert.equal(typeof payload.checks.telegramConfigured, 'boolean');

  const postRes = makeRes();
  await healthHandler({ method: 'POST', url: '/api/kk-intelligence-health?probe=health', query: { probe: 'health' } }, postRes);
  assert.equal(postRes.statusCode, 405);
});

test('Fleet sunset guard allows VIVO_X300_PRO on 2026-12-31 and blocks >= 2027-01-01', () => {
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '2026-12-31'), false);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '31/12/2026'), false);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '2027-01-01'), true);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '01/01/2027'), true);
  assert.equal(isModelRetiredOnDate('Vivo X300 Pro', '01/01/2570'), true);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', 'EVT-20270116-SAMPLE'), true);
  assert.equal(isModelRetiredOnDate('VIVO_X500_PRO_MAX', '2027-05-16'), false);
  assert.equal(isPackageRetiredOnDate({ model_display: 'Vivo X300 Pro', event_id: 'EVT-20270101-TEST' }), true);
  assert.equal(isPackageRetiredOnDate({ model_display: 'Vivo X300 Pro', event_id: 'EVT-20261231-TEST' }), false);

  const pkgs = [
    { model_group: 'VIVO_X300_PRO', price: 790 },
    { model_group: 'VIVO_X500_PRO_MAX', price: 1090 }
  ];
  assert.equal(filterActiveFleetPackages(pkgs, '2026-12-31').length, 2);
  assert.deepEqual(filterActiveFleetPackages(pkgs, '2027-01-01'), [{ model_group: 'VIVO_X500_PRO_MAX', price: 1090 }]);
});

test('api/kk-data enforces Fleet Sunset Guard on 09_Web_Packages for >= 2027-01-01 without affecting 2026-12-31 or X500', () => {
  const { projectPublicFeedSinglePass, sanitizePublicCsv, compactStorefrontFeed, parseCsvRows, serializeCsvRows } = kkData._test;
  const header = [
    'package_id', 'event_id', 'package_type', 'model_group', 'model_display',
    'lens_group', 'lens_display', 'price', 'available_count', 'package_status',
    'sort_order', 'web_note', 'raw_available_count', 'use_case'
  ];
  const rawCsv = serializeCsvRows([
    header,
    ['EVT-20261231-NYE-TPL-X300', 'EVT-20261231-NYE', 'phone_only', 'VIVO_X300_PRO', 'Vivo X300 Pro', 'NONE', '', '790', '1', 'available', '1', '', '1', ''],
    ['EVT-20270101-NEW-TPL-X300', 'EVT-20270101-NEW', 'phone_only', 'VIVO_X300_PRO', 'Vivo X300 Pro', 'NONE', '', '790', '1', 'available', '1', '', '1', ''],
    ['EVT-20270101-NEW-TPL-X500', 'EVT-20270101-NEW', 'phone_only', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max', 'NONE', '', '1090', '2', 'available', '2', '', '2', '']
  ]);

  const projected = projectPublicFeedSinglePass('09_Web_Packages', rawCsv, { now: new Date('2026-12-19T06:00:00Z') });
  assert.equal(projected.ok, true);
  const rows = parseCsvRows(projected.text).slice(1);
  assert.equal(rows.length, 3);
  // 2026-12-31 X300 remains available
  assert.equal(rows[0][8], '1');
  assert.equal(rows[0][9], 'available');
  // 2027-01-01 X300 is forced hidden & zeroed even if sheet had stale available=1
  assert.equal(rows[1][8], '0');
  assert.equal(rows[1][9], 'hidden');
  assert.equal(rows[1][12], '0');
  // 2027-01-01 X500 remains available
  assert.equal(rows[2][8], '2');
  assert.equal(rows[2][9], 'available');

  // Compact storefront feed drops the hidden 2027 X300 row since X500 is visible for that event
  const compacted = compactStorefrontFeed('09_Web_Packages', projected.text);
  const compactIds = parseCsvRows(compacted.text).slice(1).map(r => r[0]);
  assert.deepEqual(compactIds, ['EVT-20261231-NYE-TPL-X300', 'EVT-20270101-NEW-TPL-X500']);

  // sanitizePublicCsv applies the same sunset guard
  const sanitized = sanitizePublicCsv('09_Web_Packages', rawCsv);
  const sanRows = parseCsvRows(sanitized.text).slice(1);
  assert.equal(sanRows[1][8], '0');
  assert.equal(sanRows[1][9], 'hidden');
});

test('X Publisher, Alert Hub, Promo Card Renderer, and LINE Webhook all enforce Fleet Sunset Guard', async () => {
  const samplePackages = [
    { package_id: 'TPL-X300', model_group: 'VIVO_X300_PRO', model_display: 'Vivo X300 Pro', lens_group: 'NONE', price: 790, available_count: 1 },
    { package_id: 'TPL-X500', model_group: 'VIVO_X500_PRO_MAX', model_display: 'Vivo X500 Pro Max', lens_group: 'NONE', price: 1090, available_count: 2 }
  ];

  // X Publisher
  const decLines = XPublisher.formatOpenPackagePriceLines({ open_packages: samplePackages }, '2026-12-31').join('\n');
  const janLines = XPublisher.formatOpenPackagePriceLines({ open_packages: samplePackages }, '2027-01-01').join('\n');
  assert.match(decLines, /X300 Pro/i);
  assert.match(decLines, /X500 Pro Max/i);
  assert.doesNotMatch(janLines, /X300 Pro/i);
  assert.match(janLines, /X500 Pro Max/i);

  // Alert Hub
  assert.equal(AlertHub.isX300SunsetViolated('2026-12-31', samplePackages[0]), false);
  assert.equal(AlertHub.isX300SunsetViolated('2027-01-01', samplePackages[0]), true);
  assert.equal(AlertHub.isX300SunsetViolated('2027-01-01', samplePackages[1]), false);

  // Promo Card Renderer
  const janSvg = PromoRenderer.buildDarkEditorialPromoCardSvg({
    eventName: 'NEW YEAR LIVE 2027',
    eventDate: '2027-01-01',
    venue: 'IMPACT Arena',
    openPackages: samplePackages
  });
  assert.doesNotMatch(janSvg, /X300/i);
  assert.match(janSvg, /X500 Pro Max/i);

  // LINE Webhook resolveCanonicalPackage blocks retired X300 on >= 2027-01-01 even if upstream returns stale available=1
  const webReadyCsv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-20261231-NYE,NYE Concert,31/12/2026,IMPACT Arena,https://example.org/p.jpg,,2,2,เปิดจอง,show,',
    'EVT-20270101-NEW,New Year Concert,01/01/2027,IMPACT Arena,https://example.org/p.jpg,,2,2,เปิดจอง,show,'
  ].join('\n');
  const webPackagesCsv = [
    'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
    'EVT-20261231-NYE-TPL-X300,EVT-20261231-NYE,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,790,1,available,1,,1,',
    'EVT-20270101-NEW-TPL-X300,EVT-20270101-NEW,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,790,1,available,1,,1,',
    'EVT-20270101-NEW-TPL-X500,EVT-20270101-NEW,phone_only,VIVO_X500_PRO_MAX,Vivo X500 Pro Max,NONE,,1090,2,available,2,,2,'
  ].join('\n');
  const stubFetch = async (url) => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/csv' }),
    text: async () => (String(url).includes('09_Web_Packages') ? webPackagesCsv : webReadyCsv)
  });

  const decQuote = await LineWebhook._test.resolveCanonicalPackage(
    { event_name: 'NYE Concert', event_date: '31/12/2026', venue: 'IMPACT Arena', package_name: 'Vivo X300 Pro' },
    stubFetch,
    {}
  );
  assert.ok(decQuote && decQuote.package_id === 'EVT-20261231-NYE-TPL-X300');

  const janX300Quote = await LineWebhook._test.resolveCanonicalPackage(
    { event_name: 'New Year Concert', event_date: '01/01/2027', venue: 'IMPACT Arena', package_name: 'Vivo X300 Pro' },
    stubFetch,
    {}
  );
  assert.equal(janX300Quote, null);

  const janX500Quote = await LineWebhook._test.resolveCanonicalPackage(
    { event_name: 'New Year Concert', event_date: '01/01/2027', venue: 'IMPACT Arena', package_name: 'Vivo X500 Pro Max' },
    stubFetch,
    {}
  );
  assert.ok(janX500Quote && janX500Quote.package_id === 'EVT-20270101-NEW-TPL-X500');
});
