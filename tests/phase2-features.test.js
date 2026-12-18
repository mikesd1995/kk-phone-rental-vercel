'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RentalCore = require('../server/rental-dashboard-core.js')._test;
const RentalV5 = require('../server/legacy/kk-rental-dashboard-v5.js')._test;
const StatusLookup = require('../server/line-booking-status-lookup.js');

const ROOT = path.join(__dirname, '..');

test('Feature 1: storefront modal exposes share-link button and instant SWR deep-link lookup', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const script = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');

  assert.match(html, /id="modal-share-btn"/);
  assert.match(script, /setText\("#modal-share-btn","share_event"\)/);
  assert.match(script, /function findRequestedEvent\(list\)/);
  assert.match(script, /var swrTarget=findRequestedEvent\(concertsData\)/);
  assert.match(adminJs, /data-copy-event-link="/);
  assert.match(adminJs, /\/event\/"\+encodeURIComponent\(id\)\+\(lang==="en"\?"\?lang=en":""\)/);
});

test('Feature 2: expanded Affiliation rules + NFKC normalization classify verified agencies while keeping festivals Unknown', () => {
  const header = 'Source,Booking ID,Created At,Booking Status,Event ID,Event Name,Event Date,Customer Key,Customer Name,Phone,Channel,Package Type,Payment Status,Amount Received,Event Month';
  const events = [
    ['BK-1', 'E1', 'WILLIAM EST REIGN TOGETHER CONCERT', 'GMMTV'],
    ['BK-2', 'E2', 'JASP.ER TEMPTATION CONCERT', 'GMMTV'],
    ['BK-3', 'E3', 'GMMTV STARLYMPICS 2026', 'GMMTV'],
    ['BK-4', 'E4', '𝐃𝐌𝐃 𝐒𝐏𝐎𝐑𝐓 𝐃𝐀𝐘 𝟐𝟎𝟐𝟔', 'Domundi / Mandee'],
    ['BK-5', 'E5', 'SPORT DAY AFTER MATCH with TEETEE-POR', 'Domundi / Mandee'],
    ['BK-6', 'E6', 'BUS : Light As One', 'SONRAY MUSIC'],
    ['BK-7', 'E7', 'TEN : CORE0110 – 10th Anniversary Concert', 'SM Entertainment'],
    ['BK-8', 'E8', 'FOUREVER YOU : FAREWELL PARTY', 'Studio Wabi Sabi'],
    ['BK-9', 'E9', 'CAT EXPO BANGKOK 2026', 'ยังไม่ระบุ / Unknown']
  ];
  const helperCsv = [header, ...events.map(([bk, eid, name], i) =>
    `MASTER,${bk},2026-12-01,completed,${eid},"${name}",2026-12-10,C${i},Cust${i},081000000${i},LINE,phone_only,paid,990,2026-12`
  )].join('\n');

  for (const mod of [RentalCore, RentalV5]) {
    const rows = mod.parseHelper(helperCsv, {}, []);
    const byId = Object.fromEntries(rows.map(r => [r.booking_id, r.affiliation]));
    for (const [bk, , name, expected] of events) {
      assert.equal(byId[bk], expected, `${name} -> expected ${expected}, got ${byId[bk]}`);
    }
  }
});

test('Feature 3: LINE status query parser matches explicit TH/EN commands and ignores ordinary chat', () => {
  assert.deepEqual(StatusLookup.parseStatusQuery('เช็กคิว'), { lang: 'th', booking_id: '' });
  assert.deepEqual(StatusLookup.parseStatusQuery('เช็คสถานะค่ะ'), { lang: 'th', booking_id: '' });
  assert.deepEqual(StatusLookup.parseStatusQuery('เช็กคิว BK-20261220-003 หน่อยค่ะ'), { lang: 'th', booking_id: 'BK-20261220-003' });
  assert.deepEqual(StatusLookup.parseStatusQuery('my booking'), { lang: 'en', booking_id: '' });
  assert.deepEqual(StatusLookup.parseStatusQuery('status bk-20261220-003 please'), { lang: 'en', booking_id: 'BK-20261220-003' });
  assert.deepEqual(StatusLookup.parseStatusQuery('check BK-20261220-003'), { lang: 'en', booking_id: 'BK-20261220-003' });

  // Must NOT intercept ordinary chat, bare "check", or booking requests
  assert.equal(StatusLookup.parseStatusQuery('check'), null);
  assert.equal(StatusLookup.parseStatusQuery('check please'), null);
  assert.equal(StatusLookup.parseStatusQuery('ขอถามเรื่องสถานะเลนส์หน่อยค่ะ'), null);
  assert.equal(StatusLookup.parseStatusQuery('สนใจเช่ามือถือ\nงาน: Test\nวันที่: 20/12/2026'), null);
});

test('Feature 3: LINE status lookup enforces strict LINE userId isolation and leaks zero sensitive fields', async () => {
  const USER_A = 'U' + 'a'.repeat(32);
  const USER_B = 'U' + 'b'.repeat(32);
  const HEADERS = [
    'booking_id', 'created_at', 'booking_status', 'event_id', 'customer_name',
    'customer_contact', 'customer_phone', 'channel', 'package_type', 'phone_asset_id',
    'lens_asset_id', 'pickup_time', 'return_time', 'payment_status', 'amount_received',
    'return_status', 'file_transfer_status', 'drive_link', 'damage_fee', 'staff_note',
    'event_name', 'event_date', 'customer_id', 'package_price'
  ];
  const makeRow = (id, status, userId, phone, eventName, date, price, note) => [
    id, '09/12/2026', status, 'EVT-1', 'SecretName',
    userId, phone, 'LINE', 'phone_lens_bundle', 'PHONE-003',
    'LENS-005', '13:00', '', 'unpaid', '0',
    '', '', 'https://drive.google.com/secret', '0', note,
    eventName, date, 'CUST-1', price
  ];
  const sheetValues = [
    HEADERS,
    makeRow('BK-20261220-001', 'confirmed', USER_A, '0891112222', 'JASP.ER CONCERT', '20/12/2026', '1,550', 'SECRET_STAFF_NOTE_A'),
    makeRow('BK-20261221-002', 'confirmed', USER_B, '0893334444', 'OTHER CUSTOMER EVENT', '21/12/2026', '1,790', 'SECRET_STAFF_NOTE_B')
  ];

  // 1. User A checks their own bookings in Thai
  const repliesA = [];
  const resA = await StatusLookup.handleStatusQuery(
    { type: 'message', replyToken: 'tok-a', source: { type: 'user', userId: USER_A }, message: { type: 'text', text: 'เช็กคิว' } },
    { GOOGLE_SHEET_ID: '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU' },
    { signatureVerified: true, readValuesFn: async () => sheetValues, replyFn: async (_t, msg) => repliesA.push(msg.text) }
  );
  assert.equal(resA.handled, true);
  assert.equal(resA.status, 'STATUS_LOOKUP_FOUND');
  assert.equal(resA.count, 1);
  assert.match(repliesA[0], /BK-20261220-001/);
  assert.match(repliesA[0], /JASP\.ER CONCERT/);
  assert.match(repliesA[0], /ยืนยันคิวแล้ว/);
  assert.match(repliesA[0], /1,550 บาท/);
  assert.doesNotMatch(repliesA[0], /0891112222|SECRET_STAFF_NOTE|PHONE-003|LENS-005|drive\.google\.com|BK-20261221-002|OTHER CUSTOMER EVENT/);

  // 2. User A tries to query User B's exact booking ID in English -> must NOT leak existence or details
  const repliesCross = [];
  const resCross = await StatusLookup.handleStatusQuery(
    { type: 'message', replyToken: 'tok-cross', source: { type: 'user', userId: USER_A }, message: { type: 'text', text: 'check BK-20261221-002' } },
    { GOOGLE_SHEET_ID: '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU' },
    { signatureVerified: true, readValuesFn: async () => sheetValues, replyFn: async (_t, msg) => repliesCross.push(msg.text) }
  );
  assert.equal(resCross.handled, true);
  assert.equal(resCross.status, 'STATUS_LOOKUP_EMPTY');
  assert.equal(resCross.count, 0);
  assert.match(repliesCross[0], /No booking matching BK-20261221-002 was found/);
  assert.doesNotMatch(repliesCross[0], /OTHER CUSTOMER EVENT|0893334444|SECRET_STAFF_NOTE/);

  // 3. Unverified signature is rejected without reading sheet
  let readCalled = false;
  const resUnsigned = await StatusLookup.handleStatusQuery(
    { type: 'message', replyToken: 'tok-u', source: { type: 'user', userId: USER_A }, message: { type: 'text', text: 'my booking' } },
    {},
    { signatureVerified: false, readValuesFn: async () => { readCalled = true; return sheetValues; }, replyFn: async () => {} }
  );
  assert.equal(resUnsigned.handled, false);
  assert.equal(readCalled, false);

  // 4. Core read failure replies gracefully without throwing
  const repliesErr = [];
  const resErr = await StatusLookup.handleStatusQuery(
    { type: 'message', replyToken: 'tok-err', source: { type: 'user', userId: USER_A }, message: { type: 'text', text: 'my booking' } },
    {},
    { signatureVerified: true, readValuesFn: async () => { throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' }); }, replyFn: async (_t, msg) => repliesErr.push(msg.text) }
  );
  assert.equal(resErr.handled, true);
  assert.equal(resErr.status, 'STATUS_LOOKUP_UNAVAILABLE');
  assert.match(repliesErr[0], /could not load your booking status/i);
});

test('UX/UI Polish Layer: dedicated rollback-safe stylesheet fixes double chevron, sticky flex modal, 44px/16px mobile inputs, and Dark Mode', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');

  assert.match(html, /kk-storefront-v5\.css\?v=20261017-hero-v102-align/);
  assert.match(html, /kk-storefront-polish-20261209\.css/);
  assert.match(html, /id="kk-modal-avail-badge"/);
  assert.match(html, /class="kk-modal-quick-customer"/);
  assert.match(html, /class="modal-footer-actions"/);
  assert.match(polishCss, /\.month-select-wrap::after[\s\S]*?display:none!important/);
  assert.match(polishCss, /\.kk-modal-input[\s\S]*?min-height:44px!important[\s\S]*?font-size:16px!important/);
  assert.match(polishCss, /html\[data-theme="dark"\]\{\s*color-scheme:dark;/);
  assert.match(polishCss, /html\[data-theme="dark"\] \.overlay \.full-booked-box\.waitlist-box/);
  assert.match(polishCss, /html \.kk-lens-chip\.is-active/);
  const popInBlock = polishCss.slice(polishCss.indexOf('@keyframes kkModalPopIn'), polishCss.indexOf('@keyframes kkSheetSlideIn'));
  assert.ok(popInBlock.includes('translateY'));
  assert.doesNotMatch(popInBlock, /scale\(/);
});

test('Modal lens add-on grouping collapses bundles into model toggle chips with dynamic price deltas and canonical LINE names', () => {
  const src = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const helperStart = src.indexOf('function toNum(');
  const helperEnd = src.indexOf('function hasVal(');
  const groupStart = src.indexOf('function cleanModalBaseModelTitle(');
  const groupEnd = src.indexOf('function showModal(');
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  assert.ok(groupStart >= 0 && groupEnd > groupStart);

  const groupModalPackages = Function(
    src.slice(helperStart, helperEnd) + '\n' +
    src.slice(groupStart, groupEnd) + '\nreturn groupModalPackages;'
  )();

  const avail = [
    { id: 'P1', type: 'phone_only', modelGroup: 'VIVO_X300_PRO', modelDisplay: 'Vivo X300 Pro', model: 'Vivo X300 Pro', price: 590, avail: true },
    { id: 'P2', type: 'phone_lens_bundle', modelGroup: 'VIVO_X300_PRO', modelDisplay: 'Vivo X300 Pro', lensGroup: 'ZEISS_2_35X', lensDisp: 'Lens 200mm', model: 'Vivo X300 Pro + Lens 200mm', price: 690, avail: true },
    { id: 'P3', type: 'phone_only', modelGroup: 'VIVO_X500_PRO_MAX', modelDisplay: 'Vivo X500 Pro Max', model: 'Vivo X500 Pro Max', price: 690, avail: true },
    { id: 'P4', type: 'phone_lens_bundle', modelGroup: 'VIVO_X500_PRO_MAX', modelDisplay: 'Vivo X500 Pro Max (200mm)', lensGroup: 'ZEISS_2_35X', lensDisp: 'Lens 200mm', model: 'Vivo X500 Pro Max (200mm) + Lens 200mm', price: 790, avail: true },
    { id: 'P5', type: 'phone_lens_bundle', modelGroup: 'VIVO_X500_PRO_MAX', modelDisplay: 'Vivo X500 Pro Max (400mm)', lensGroup: 'ZEISS_400MM', lensDisp: 'Lens 400mm', model: 'Vivo X500 Pro Max (400mm) + Lens 400mm', price: 990, avail: true },
    { id: 'P6', type: 'lens_only', modelGroup: '', modelDisplay: '', lensGroup: 'ZEISS_2_35X', lensDisp: 'Lens 200mm', model: 'Lens 200mm', price: 300, avail: true }
  ];

  const grouped = groupModalPackages(avail);
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].kind, 'phone');
  assert.equal(grouped[0].title, 'Vivo X300 Pro');
  assert.equal(grouped[0].base.availIdx, 0);
  assert.equal(grouped[0].addons.length, 1);
  assert.equal(grouped[0].addons[0].label, '200mm');
  assert.equal(grouped[0].addons[0].delta, 100);
  assert.equal(grouped[0].addons[0].pkg.model, 'Vivo X300 Pro + Lens 200mm');

  assert.equal(grouped[1].kind, 'phone');
  assert.equal(grouped[1].title, 'Vivo X500 Pro Max');
  assert.equal(grouped[1].base.availIdx, 2);
  assert.deepEqual(grouped[1].addons.map((a) => [a.label, a.delta, a.availIdx]), [
    ['200mm', 100, 3],
    ['400mm', 300, 4]
  ]);
  assert.equal(grouped[1].addons[1].pkg.model, 'Vivo X500 Pro Max (400mm) + Lens 400mm');

  assert.equal(grouped[2].kind, 'standalone');
  assert.equal(grouped[2].pkg.type, 'lens_only');
  assert.equal(grouped[2].availIdx, 5);

  // When phone_only is sold out, bundle-only model still renders cleanly without "(400mm)" duplication
  const bundleOnly = groupModalPackages([
    { id: 'B1', type: 'phone_lens_bundle', modelGroup: 'VIVO_X500_PRO_MAX', modelDisplay: 'Vivo X500 Pro Max (400mm)', lensGroup: 'ZEISS_400MM', model: 'Vivo X500 Pro Max (400mm) + Lens 400mm', price: 1490, avail: true }
  ]);
  assert.equal(bundleOnly.length, 1);
  assert.equal(bundleOnly[0].title, 'Vivo X500 Pro Max');
  assert.equal(bundleOnly[0].base, null);
  assert.equal(bundleOnly[0].addons.length, 1);
  assert.equal(bundleOnly[0].addons[0].delta, null);
});

test('Storefront polish fixes EN mobile filter balance, Dark Mode empty-state contrast, EN waitlist punctuation, and grouped modal QA harness', () => {
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const modalQa = fs.readFileSync(path.join(ROOT, 'scripts', 'qa', 'storefront-all-visible-modals.cjs'), 'utf8');

  assert.match(polishCss, /html\[lang="en"\] \.status-filter-bar\{\s*grid-template-columns:minmax\(108px,31fr\) 24fr 24fr 21fr!important;/);
  assert.match(polishCss, /html\[data-theme="dark"\] \.empty-state\{[\s\S]*?color:#e2e8f0!important;/);
  assert.match(polishCss, /html\[data-theme="dark"\] \.empty-state h3\{\s*color:#f8fafc!important;/);
  assert.match(polishCss, /html \.v3-header \.language-switch \.lang-btn\{[\s\S]*?width:44px!important;[\s\S]*?height:44px!important;/);
  assert.match(polishCss, /html \.faq-overlay \.modal-close\{[\s\S]*?width:calc\(100% - 48px\)!important;/);
  assert.match(polishCss, /html \.poster-grid \.concert-card\{[\s\S]*?aspect-ratio:1\.70\/1!important;/);
  assert.match(scriptSrc, /function emptyMsg\(\)\{[\s\S]*?\.replace\(\/\\s\+\\\.\//);
  assert.match(modalQa, /\.kk-lens-chip/);
  assert.match(modalQa, /WAITLIST_DESTINATION/);
  assert.doesNotMatch(modalQa, /#modal-event-note,\.modal-note,\.modal-share/);
});

test('Frontend technical debt cleanup: dead legacy CSS removed, early-feed timeout bounded, admin-login supports Dark Mode & focus-visible, storefront has consistent focus rings', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'kk-storefront-v3.css')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'kk-concert-blue-theme-20260922.css')), false);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const adminLoginCss = fs.readFileSync(path.join(ROOT, 'admin-login.css'), 'utf8');
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');

  assert.match(html, /setTimeout\(function\(\)\{c\.abort\(\);\},15000\)/);
  assert.match(adminLoginCss, /@media\(prefers-color-scheme:dark\)/);
  assert.match(adminLoginCss, /button:focus-visible/);
  assert.match(polishCss, /html \.concert-card:focus-visible/);
  assert.match(polishCss, /html\[data-theme="dark"\] \.concert-card:focus-visible/);
});

test('Frontend technical debt Wave 2: kk-storefront-v2 removed, Admin CSS @import chain preloaded in parallel, Google Fonts non-render-blocking, and Admin subpages Dark Mode parity', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'assets', 'kk-storefront-v2.css')), false);
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const analyticsHtml = fs.readFileSync(path.join(ROOT, 'admin', 'rental-analytics.html'), 'utf8');
  const opsCss = fs.readFileSync(path.join(ROOT, 'admin', 'operations-dashboard.css'), 'utf8');

  assert.match(indexHtml, /rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/css2[^"]+display=swap"/);
  assert.doesNotMatch(indexHtml, /fonts\.googleapis\.com[^\n]+onload=/);
  assert.match(adminHtml, /rel="preload" as="style" href="\/admin\/admin-ux-v3\.css\?v=20260914-4"/);
  assert.match(adminHtml, /rel="preload" as="style" href="\/admin\/admin-base\.css\?v=20260914-1"/);
  assert.match(analyticsHtml, /\/admin\/admin-theme\.css\?v=20261215-darkfix-6/);
  assert.doesNotMatch(adminHtml, /fonts\.googleapis\.com[^\n]+onload=/);
  assert.doesNotMatch(analyticsHtml, /fonts\.googleapis\.com[^\n]+onload=/);
  assert.match(opsCss, /@media\(prefers-color-scheme:dark\)/);
  assert.match(opsCss, /\.btn:focus-visible/);
  const adminThemeCss = fs.readFileSync(path.join(ROOT, 'admin', 'admin-theme.css'), 'utf8');
  const growthCss = fs.readFileSync(path.join(ROOT, 'admin', 'growth-studio.css'), 'utf8');
  assert.match(adminThemeCss, /#systemGuardGrid,#eventControlStats,#pricingKpis/);
  assert.match(adminThemeCss, /label\.check,label\.pro-check,\.inline-price-panel/);
  assert.match(adminThemeCss, /\.create-price-row,\.price-helper,\.form-action-bar,#eventUpdateForm/);
  assert.match(growthCss, /@media \(max-width: 900px\)[\s\S]*?font-size:\s*16px;/);
  assert.match(growthCss, /dialog\.growth-approve-dialog \.btn/);
});

test('Frontend technical debt Wave 3: valid 180x180 PNG apple-touch-icon, compliant manifest icons, and light/dark theme-color on all 4 legal pages', () => {
  const expectedIcons = [
    ['favicon.png', 64, 64],
    ['apple-touch-icon.png', 180, 180],
    ['icon-192.png', 192, 192],
    ['icon-512.png', 512, 512]
  ];
  for (const [file, w, h] of expectedIcons) {
    const buf = fs.readFileSync(path.join(ROOT, file));
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file} must be a valid PNG`);
    assert.equal(buf.readUInt32BE(16), w, `${file} width`);
    assert.equal(buf.readUInt32BE(20), h, `${file} height`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.shortcuts[0].icons[0].sizes, '64x64');
  assert.equal(manifest.icons.some((i) => i.purpose === 'any maskable'), false);
  for (const p of ['terms/index.html', 'privacy/index.html', 'en/terms/index.html', 'en/privacy/index.html']) {
    const html = fs.readFileSync(path.join(ROOT, p), 'utf8');
    assert.match(html, /meta name="theme-color" content="#f7f7f4" media="\(prefers-color-scheme: light\)"/);
    assert.match(html, /meta name="theme-color" content="#06111f" media="\(prefers-color-scheme: dark\)"/);
    assert.match(html, /link rel="icon" type="image\/png" href="\/favicon\.png"/);
  }
});

test('Admin closeout polish: Rental Analytics top_package & cookie SSO, theme-color sync, and Operations Dashboard main landmark', () => {
  const raJs = fs.readFileSync(path.join(ROOT, 'admin', 'rental-analytics.js'), 'utf8');
  const raHtml = fs.readFileSync(path.join(ROOT, 'admin', 'rental-analytics.html'), 'utf8');
  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const themeJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin-theme.js'), 'utf8');
  const opsHtml = fs.readFileSync(path.join(ROOT, 'admin', 'operations-dashboard.html'), 'utf8');

  assert.match(raJs, /credentials:'same-origin'/);
  assert.match(raJs, /d\.top_package\|\|\(d\.package_mix\|\|\[\]\)\[0\]/);
  assert.match(raJs, /phone_lens_bundle:'มือถือ \+ เลนส์'/);
  assert.match(raHtml, /\/admin\/rental-analytics\.js\?v=2\.0\.2/);
  assert.match(raHtml, /meta name="theme-color" content="#(f5f8fc|f6f5f1)"/);
  assert.match(adminHtml, /meta name="theme-color" content="#(f5f8fc|f6f5f1)"/);
  assert.match(themeJs, /querySelector\('meta\[name="theme-color"\]'\)/);
  assert.doesNotMatch(themeJs, /root\.style\./);
  assert.match(opsHtml, /<main id="app" hidden>/);
  assert.match(opsHtml, /link rel="icon" type="image\/png" href="\/favicon\.png"/);
  assert.match(opsHtml, /admin-theme\.js\?v=20261215-3/);
  assert.match(opsHtml, /id="adminThemePreference"/);
  assert.match(opsHtml, /id="resetFilters"/);
  assert.match(opsHtml, /href="\/admin\/rental-analytics\.html"/);
  assert.ok(opsHtml.indexOf('id="details"') < opsHtml.indexOf('id="tableView"'), 'details drawer should appear above tableView');
  const opsCss = fs.readFileSync(path.join(ROOT, 'admin', 'operations-dashboard.css'), 'utf8');
  assert.match(opsCss, /\.tablewrap th:last-child,\.tablewrap td:last-child\{white-space:nowrap/);
  assert.match(opsCss, /:root\[data-admin-theme="dark"\]/);
  assert.match(raHtml, /href="\/admin\/operations-dashboard\.html"/);

  // AG-15 & AG-16: Storefront .ics Add-to-Calendar + Admin #today Printable Handover Sheet
  const storefrontHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const storefrontJs = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const adminThemeCss = fs.readFileSync(path.join(ROOT, 'admin', 'admin-theme.css'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');
  assert.match(storefrontHtml, /id="modal-cal-btn"/);
  assert.match(storefrontJs, /function buildEventIcs\(/);
  assert.match(storefrontJs, /BEGIN:VCALENDAR/);
  assert.match(storefrontJs, /TRIGGER:-P1D/);
  assert.match(storefrontJs, /__soon14__/);
  assert.match(storefrontJs, /soon_14_days:"เร็วๆ นี้ \(14 วัน\)"/);
  assert.match(storefrontJs, /in_soon_14:"in the next 14 days "/);
  assert.match(storefrontJs, /month==="__soon14__" \|\| \/\^\\d\{4\}-\\d\{2\}\$\/\.test\(month\)/);
  assert.match(adminHtml, /id="todayPrintBtn"/);
  assert.match(adminJs, /window\.print\(\)/);
  assert.match(adminThemeCss, /@media print\{/);
});
