'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

test('AG-17 Storefront Next-14d quick-filter sits outside sticky shell, fixes 390px filter crowding, and wires TH/EN + URL state', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');

  // Must sit directly AFTER .browse-controls-shell so mobile sticky height stays <=170px
  const shellIdx = html.indexOf('class="browse-controls-shell"');
  const quickIdx = html.indexOf('id="kk-quick-filter-row"');
  const headingIdx = html.indexOf('class="v3-events-heading"');
  assert.ok(shellIdx > 0 && quickIdx > shellIdx && headingIdx > quickIdx, 'quick-filter row must sit between browse-controls-shell and events heading');
  assert.match(html, /id="soon-filter-btn"[^>]*aria-pressed="false"/);
  assert.match(html, /kk-storefront-polish-20261209\.css\?v=20261216-ag\d+/);
  assert.match(html, /script\.js\?v=first-visit-terms-20261111-phase2-ux-pro-20261216-ag21/);

  // Script supports ?soon=1, ?filter=soon, composable filtering, clearBrowseFilters reset, and TH/EN labels
  assert.match(scriptSrc, /var soonOnly = REQUESTED_SOON==="1" \|\| REQUESTED_SOON==="true" \|\| REQUESTED_FILTER==="soon";/);
  assert.match(scriptSrc, /if\(typeof soonOnly!=="undefined" && soonOnly\) vis=vis\.filter\(isSoon\);/);
  assert.match(scriptSrc, /if\(soonOnly\)u\.searchParams\.set\("soon","1"\);else u\.searchParams\.delete\("soon"\);/);
  assert.match(scriptSrc, /function clearBrowseFilters\(\)\{[\s\S]*?soonOnly=false;/);
  assert.match(scriptSrc, /filter_soon:"ใกล้ถึงวันงาน 14 วัน"/);
  assert.match(scriptSrc, /filter_soon:"Next 14 days"/);
  assert.match(scriptSrc, /empty_soon:"ยังไม่มีงานในช่วง 14 วันนี้\{month\}"/);
  assert.match(scriptSrc, /empty_soon:"No events in the next 14 days\{month\}"/);

  // Mobile 390px crowding fix + >=44px soon chip in Light & Dark Mode
  assert.match(polishCss, /grid-template-columns:minmax\(96px,31fr\) 21fr 22fr 26fr!important;/);
  assert.match(polishCss, /html \.status-filter-bar \.filter-btn\{[\s\S]*?min-width:0!important;[\s\S]*?text-overflow:ellipsis!important;/);
  assert.match(polishCss, /html \.kk-soon-chip\{[\s\S]*?min-height:44px!important;/);
  assert.match(polishCss, /html\[data-theme="dark"\] \.kk-soon-chip\{/);
});

test('AG-17 Storefront Event Modal rich share summary formats TH/EN cleanly, preserves eventShareUrl, and redacts internal tokens', () => {
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const fnMatch = scriptSrc.match(/function buildEventShareSummary\(c\)\{[\s\S]*?\n  \}/);
  assert.ok(fnMatch, 'buildEventShareSummary must exist in script.js');

  const buildInContext = (lang) => {
    const ctx = {
      currentLang: lang,
      eventShareUrl: (c) => `https://kk-phone-rental.vercel.app/event/${encodeURIComponent(c.id)}`,
      sanitizePublicText: (s) => String(s || '').replace(/\b[A-Z0-9]+_[A-Z0-9_]+\b/g, '').replace(/\s+/g, ' ').trim(),
      availCnt: (c) => c._avail,
      startingPriceFor: (c) => c._minPrice,
      numberLocale: () => (lang === 'en' ? 'en-US' : 'th-TH'),
      tr: (key, vars = {}) => {
        const dict = lang === 'en'
          ? {
              share_summary_title: '📱 Concert Phone Rental — {event}',
              share_summary_price_from: '✨ From ฿{price}/day · Zero deposit · Venue pickup & return',
              share_summary_waitlist: '📌 Fully booked · Join the waitlist on LINE OA',
              share_summary_ask: '✨ Check packages & availability on LINE OA · Zero upfront deposit'
            }
          : {
              share_summary_title: '📱 เช่ามือถือไปคอน — {event}',
              share_summary_price_from: '✨ เริ่ม {price}฿/วัน · ไม่เก็บมัดจำล่วงหน้า · รับ–คืนหน้างาน',
              share_summary_waitlist: '📌 คิวเต็ม · เปิดรับจองคิวหลุดผ่าน LINE OA',
              share_summary_ask: '✨ สอบถามแพ็กเกจและราคาได้ทาง LINE OA · ไม่เก็บมัดจำล่วงหน้า'
            };
        return String(dict[key] || key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
      }
    };
    vm.runInNewContext(`${fnMatch[0]}\nthis.run = buildEventShareSummary;`, ctx);
    return ctx.run;
  };

  const thSummary = buildInContext('th')({
    id: 'EVT-2026-TEST',
    name: 'SUPER SHOW 10 OWNER_INTERNAL_HOLD',
    date: '20 ธ.ค. 2569',
    venue: 'Impact Arena BENCHMARK_INTERNAL',
    _avail: 3,
    _minPrice: 690
  });
  assert.match(thSummary, /เช่ามือถือไปคอน — SUPER SHOW 10/);
  assert.match(thSummary, /20 ธ\.ค\. 2569 · 📍 Impact Arena/);
  assert.match(thSummary, /เริ่ม 690฿\/วัน/);
  assert.match(thSummary, /https:\/\/kk-phone-rental\.vercel\.app\/event\/EVT-2026-TEST/);
  assert.doesNotMatch(thSummary, /OWNER_INTERNAL_HOLD|BENCHMARK_INTERNAL/);

  const enWaitlist = buildInContext('en')({
    id: 'EVT-2026-FULL',
    name: 'BLACKPINK ENCORE',
    date: '28 Dec 2026',
    venue: 'Rajamangala Stadium',
    _avail: 0,
    _minPrice: 0
  });
  assert.match(enWaitlist, /Concert Phone Rental — BLACKPINK ENCORE/);
  assert.match(enWaitlist, /Fully booked · Join the waitlist/);
  assert.match(enWaitlist, /https:\/\/kk-phone-rental\.vercel\.app\/event\/EVT-2026-FULL\?lang=en/);
});

test('AG-17 Customer Portal mobile 390px polish keeps placeholder unclipped and code chip single-line', () => {
  const portalHtml = fs.readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');
  const portalJs = fs.readFileSync(path.join(ROOT, 'portal', 'portal.js'), 'utf8');
  const portalCss = fs.readFileSync(path.join(ROOT, 'portal', 'portal.css'), 'utf8');

  assert.match(portalHtml, /placeholder="เช่น BK-20261218-001 \(ไม่ใส่ก็ได้\)"/);
  assert.match(portalJs, /quickBookingPlaceholder: 'เช่น BK-20261218-001 \(ไม่ใส่ก็ได้\)'/);
  assert.match(portalCss, /\.portal-callout code \{[\s\S]*?white-space: nowrap;/);
});

test('AG-17 Admin CRM #today 1-click zero-quota venue handover checklist formats cleanly with zero inline style CSP sinks', () => {
  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');

  assert.match(adminHtml, /id="todayCopyChecklistBtn"[^>]*>คัดลอกเช็กลิสต์<\/button>/);
  const fnMatch = adminJs.match(/function buildTodayHandoverChecklist\(ctx\)\{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, 'buildTodayHandoverChecklist must exist in admin/admin.js');

  // Verify no inline style assignment in the checklist copy handler (strict CSP style-src 'self')
  const handlerMatch = adminJs.match(/const todayCopyChecklistBtn=\$\("#todayCopyChecklistBtn"\);[\s\S]*?const todayDigestBtn=/);
  assert.ok(handlerMatch, 'todayCopyChecklistBtn handler must exist');
  assert.doesNotMatch(handlerMatch[0], /\.style\./, 'must not touch element.style under strict CSP');

  const ctx = {
    fmtDate: (v) => String(v || ''),
    fmtPickupTime: (v) => String(v || '')
  };
  vm.runInNewContext(`${fnMatch[0]}\nthis.build = buildTodayHandoverChecklist;`, ctx);

  const output = ctx.build({
    mode: 'today',
    label: 'วันนี้',
    dateKey: '2026-12-15',
    rows: [
      {
        pickup_time: '14:00',
        customer_name: 'Nong Fah',
        phone_model_display: 'Vivo X500 Pro Max',
        lens_model_display: 'ZEISS 200mm',
        payment_status: 'paid',
        booking_status: 'confirmed',
        event_name: 'Demo Concert',
        work_task: 'ส่งมอบหน้างาน',
        note: 'นัดหน้าประตู 3'
      },
      {
        pickup_time: '16:30',
        customer_name: 'Pim',
        phone_asset_id: 'S25U-02',
        payment_status: 'unpaid',
        booking_status: 'picked_up',
        event_name: 'Demo Concert'
      }
    ]
  });

  assert.match(output, /KK Handover Checklist — งานวันนี้ \(2026-12-15\)/);
  assert.match(output, /รวม 2 คิว · เตรียม\/ส่งมอบ 1 · รอรับคืน 1 · ยังไม่ชำระ 1/);
  assert.match(output, /1\. \[ \] 14:00 \| Nong Fah \| Vivo X500 Pro Max \+ ZEISS 200mm \| จ่ายแล้ว \| Demo Concert \| ส่งมอบหน้างาน \| Note: นัดหน้าประตู 3/);
  assert.match(output, /2\. \[ \] 16:30 \| Pim \| S25U-02 \| ค้างชำระ\(unpaid\) \| Demo Concert/);

  const emptyOutput = ctx.build({ mode: 'tomorrow', label: 'พรุ่งนี้', dateKey: '2026-12-16', rows: [] });
  assert.match(emptyOutput, /ไม่มีรายการส่งมอบในช่วงนี้/);

  // Vercel Hobby <= 12 API functions invariant preserved
  const apiFiles = fs.readdirSync(path.join(ROOT, 'api')).filter(f => f.endsWith('.js'));
  assert.ok(apiFiles.length <= 12, `api/*.js limit exceeded: ${apiFiles.length}`);
});

test('AG-19 Storefront cold-cache early-feed timeout (15000ms) and CWV optimizations (hero preload, poster width/height, fetchPriority, content-visibility)', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');

  assert.match(html, /<link rel="preload" as="image" href="\/assets\/kk-hero-reference-20261016\.svg" fetchpriority="high">/);
  assert.match(html, /setTimeout\(function\(\)\{c\.abort\(\);\},15000\)/);
  assert.match(scriptSrc, /if\("fetchPriority" in lnk\) lnk\.fetchPriority="high";/);
  assert.match(scriptSrc, /img\.width=400; img\.height=500;/);
  assert.match(polishCss, /html \.poster-grid \.concert-card:nth-child\(-n\+6\)\{[\s\S]*?content-visibility:visible;/);
  assert.match(polishCss, /html \.poster-grid \.concert-card:nth-child\(n\+7\)\{[\s\S]*?content-visibility:auto;[\s\S]*?contain-intrinsic-size:auto 340px;/);
});

test('AG-19 Admin CRM #bookingsTable and #bookingEditForm 1-click zero-quota booking quick-copy helpers', () => {
  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');

  assert.match(adminHtml, /id="editCopySummaryBtn"[^>]*>Copy สรุปคิว<\/button>/);
  assert.match(adminJs, /data-copy-booking-summary="\$\{esc\(r\.row_number\)\}"/);
  assert.match(adminJs, /data-copy-line="pickup" data-lang="th" data-row="\$\{esc\(r\.row_number\)\}"/);

  const fnMatch = adminJs.match(/function buildBookingQuickSummary\(b\)\{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, 'buildBookingQuickSummary must exist in admin/admin.js');
  assert.doesNotMatch(fnMatch[0], /\.style\.|innerHTML/, 'must be CSP-safe with no inline style or innerHTML');

  const ctx = {
    fmtDate: (v) => String(v || ''),
    fmtPickupTime: (v) => String(v || ''),
    toNum: (v) => Number(v || 0) || 0,
    money: (n) => Number(n || 0).toLocaleString('en-US'),
    bookingQuotedPrice: (b) => (b && b.package_type === 'phone_lens_bundle' ? 790 : 0),
    bookingLifecycleLabel: (st) => ({ confirmed: 'ยืนยันคิวแล้ว' }[st] || st)
  };
  vm.runInNewContext(`${fnMatch[0]}\nthis.build = buildBookingQuickSummary;`, ctx);

  // Real Admin booking shape using amount_received
  const paidSummary = ctx.build({
    booking_id: 'BK-20261220-001',
    event_name: 'SUPER SHOW 10',
    event_date: '2026-12-20',
    pickup_time: '15:00',
    customer_name: 'Nong Ploy',
    package_display: 'Vivo X500 Pro Max + 200mm',
    package_type: 'phone_lens_bundle',
    phone_model_display: 'Vivo X500 Pro Max',
    lens_model_display: 'ZEISS 200mm',
    amount_received: 750,
    booking_status: 'confirmed',
    payment_status: 'paid',
    note: 'รับหน้าประตู 2'
  });

  assert.match(paidSummary, /สรุปคิวจอง KK Phone Rental \(BK-20261220-001\)/);
  assert.match(paidSummary, /SUPER SHOW 10/);
  assert.match(paidSummary, /2026-12-20 · เวลารับ: 15:00/);
  assert.match(paidSummary, /Vivo X500 Pro Max \+ ZEISS 200mm/);
  assert.match(paidSummary, /750฿ · สถานะ: ยืนยันคิวแล้ว \/ ชำระแล้ว/);
  assert.match(paidSummary, /รับหน้าประตู 2/);

  // Unpaid booking falls back to bookingQuotedPrice(b)
  const unpaidSummary = ctx.build({
    booking_id: 'BK-20261220-002',
    event_name: 'SUPER SHOW 10',
    event_date: '2026-12-20',
    customer_name: 'Mint',
    package_type: 'phone_lens_bundle',
    amount_received: '',
    booking_status: 'confirmed',
    payment_status: 'unpaid'
  });
  assert.match(unpaidSummary, /790฿ · สถานะ: ยืนยันคิวแล้ว \/ รอชำระ \(unpaid\)/);
  assert.equal(ctx.build(null), '');
});

test('AG-20 GA4 auto-loader validates real G-IDs, skips placeholder, avoids duplicate config.js loader, and is idempotent', () => {
  const configSrc = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  assert.doesNotMatch(configSrc, /googletagmanager\.com\/gtag\/js/, 'config.js must not run a duplicate unvalidated GA4 loader');

  const fnMatch = scriptSrc.match(/function isValidGa4Id\(id\)\{[\s\S]*?\nfunction track\(/);
  assert.ok(fnMatch, 'isValidGa4Id and initGa4 must exist in script.js');

  const appended = [];
  const win = {};
  const ctx = {
    APP: {},
    window: win,
    document: {
      createElement: (tag) => ({ tag }),
      head: { appendChild: (el) => appended.push(el) }
    }
  };
  vm.runInNewContext(`${fnMatch[0].replace(/\nfunction track\($/, '')}\nthis.isValidGa4Id=isValidGa4Id; this.initGa4=initGa4;`, ctx);

  assert.equal(ctx.isValidGa4Id(''), false);
  assert.equal(ctx.isValidGa4Id('G-XXXXXXXXXX'), false);
  assert.equal(ctx.isValidGa4Id('UA-12345'), false);
  assert.equal(ctx.isValidGa4Id('G-AB12CD34EF'), true);

  assert.equal(ctx.initGa4({ ga4Id: 'G-XXXXXXXXXX' }), false);
  assert.equal(appended.length, 0);

  assert.equal(ctx.initGa4({ ga4Id: 'G-AB12CD34EF' }), true);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].async, true);
  assert.equal(appended[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF');
  assert.equal(typeof win.gtag, 'function');
  assert.ok(Array.isArray(win.dataLayer) && win.dataLayer.length >= 2);
  // Idempotent on repeat call
  assert.equal(ctx.initGa4({ ga4Id: 'G-AB12CD34EF' }), true);
  assert.equal(appended.length, 1);
});

test('AG-20 LINE OA Rich Menu schema/PNG spec + negative guards, Customer Auth preflight parity, and X OAuth scope override', async () => {
  const richMenu = require(path.join(ROOT, 'scripts', 'kk-line-richmenu-deploy.js'));
  const preflight = require(path.join(ROOT, 'scripts', 'kk-customer-auth-preflight.js'));
  const xStore = require(path.join(ROOT, 'server', 'kk-x-token-store.js'));

  const schema = richMenu.loadSchema();
  assert.equal(schema.size.width, 2500);
  assert.equal(schema.size.height, 1686);
  assert.ok(schema.chatBarText.length >= 1 && schema.chatBarText.length <= 14);
  assert.equal(schema.areas.length, 4);
  // v3 A+BCD layout: Zone A full-width top banner (Review on X) + B/C/D bottom 3 tiles
  assert.deepEqual(schema.areas[0].bounds, { x: 0, y: 0, width: 2500, height: 843 });
  assert.equal(schema.areas[0].action.uri, 'https://x.com/hashtag/%E0%B8%A3%E0%B8%B5%E0%B8%A7%E0%B8%B4%E0%B8%A7kkphone?src=hashtag_click');
  assert.deepEqual(schema.areas[1].bounds, { x: 0, y: 843, width: 833, height: 843 });
  assert.equal(schema.areas[1].action.uri, 'https://kk-phone-rental.vercel.app/?login=1');
  assert.deepEqual(schema.areas[2].bounds, { x: 833, y: 843, width: 834, height: 843 });
  assert.equal(schema.areas[2].action.text, 'ติดต่อแอดมิน');
  assert.deepEqual(schema.areas[3].bounds, { x: 1667, y: 843, width: 833, height: 843 });
  assert.equal(schema.areas[3].action.text, 'คำถามที่พบบ่อย');
  assert.equal(richMenu.isAllowedRichMenuUri('https://x.com/hashtag/other'), false);
  assert.equal(richMenu.isAllowedRichMenuUri('https://x.com/evil'), false);
  assert.equal(richMenu.isAllowedRichMenuUri('https://x.com/hashtag/%E0%B8%A3%E0%B8%B5%E0%B8%A7%E0%B8%B4%E0%B8%A7kkphone?evil=1'), false);
  for (const area of schema.areas) {
    assert.ok(area.action.label.length >= 1 && area.action.label.length <= 20);
  }

  // Negative schema guards: >14 chatBarText, bad URI host, non-integer bounds
  assert.throws(() => richMenu.validateSchema({ ...schema, chatBarText: '123456789012345' }), /14-char/);
  assert.throws(() => richMenu.validateSchema({ ...schema, areas: [{ bounds: { x: 0, y: 0, width: 100, height: 100 }, action: { type: 'uri', label: 'Evil', uri: 'https://evil.example.com/' } }] }), /allowlist/);
  assert.throws(() => richMenu.validateSchema({ ...schema, areas: [{ bounds: { x: '0', y: 0, width: 100, height: 100 }, action: { type: 'message', label: 'Bad', text: 'hi' } }] }), /bounds/);

  // Negative applyRichMenu guards: missing token, corrupt buffer, mismatched/unsupported contentType, >1MB, + partial failure DELETE cleanup
  await assert.rejects(() => richMenu.applyRichMenu({ token: '', schema, imageBuffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x00, 0x00]) }), /LINE_CHANNEL_ACCESS_TOKEN/);
  await assert.rejects(() => richMenu.applyRichMenu({ token: 'tok_test', schema, imageBuffer: Buffer.from('not-an-image-buffer') }), /valid PNG or JPEG/);
  await assert.rejects(() => richMenu.applyRichMenu({ token: 'tok_test', schema, imageBuffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x00, 0x00]), contentType: 'image/png' }), /mismatch/);
  await assert.rejects(() => richMenu.applyRichMenu({ token: 'tok_test', schema, imageBuffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x00, 0x00]), contentType: 'image/webp' }), /mismatch/);
  await assert.rejects(() => richMenu.applyRichMenu({ token: 'tok_test', schema, imageBuffer: Buffer.alloc(richMenu.MAX_LINE_BYTES + 1, 0xff) }), /exceeds 1 MB/);
  const calls = [];
  let uploadedContentType = '';
  await assert.rejects(() => richMenu.applyRichMenu({
    token: 'tok_test',
    schema,
    imageBuffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x00, 0x00]),
    fetchImpl: async (url, opts) => {
      calls.push(`${opts && opts.method || 'GET'} ${url}`);
      if (url.endsWith('/v2/bot/richmenu')) return { ok: true, status: 200, json: async () => ({ richMenuId: 'richmenu-orphan-1' }) };
      if (url.includes('/content')) {
        uploadedContentType = opts && opts.headers && opts.headers['Content-Type'];
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  }), /richmenu-orphan-1 \(cleanup=true\)/);
  assert.equal(uploadedContentType, 'image/jpeg');
  assert.ok(calls.some(c => c.startsWith('DELETE https://api.line.me/v2/bot/richmenu/richmenu-orphan-1')));

  // JPEG/PNG inspectImageBuffer edge cases + variantPaths checks
  assert.throws(() => richMenu.inspectImageBuffer(Buffer.from('tiny')), /too short/);
  assert.throws(() => richMenu.inspectImageBuffer(Buffer.alloc(32, 0x41)), /Unsupported/);
  assert.throws(() => richMenu.inspectImageBuffer(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), Buffer.alloc(24)])), /SOF/);
  // Truncated SOF segment (segLen=2 < 8) must fail closed instead of reading past segment boundary
  const badSof = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x02, 0x08, 0x06, 0x96, 0x09, 0xc4]), Buffer.alloc(16)]);
  assert.throws(() => richMenu.inspectImageBuffer(badSof), /SOF/);
  // Standalone markers (TEM 0x01, RST0 0xD0) + progressive SOF2 (0xC2) must parse cleanly
  const validProgJpg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0x01, 0xff, 0xd0, 0xff, 0xc2, 0x00, 0x0b, 0x08, 0x06, 0x96, 0x09, 0xc4, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]),
    Buffer.alloc(8)
  ]);
  const progMeta = richMenu.inspectImageBuffer(validProgJpg);
  assert.equal(progMeta.contentType, 'image/jpeg');
  assert.equal(progMeta.width, 2500);
  assert.equal(progMeta.height, 1686);
  assert.equal(richMenu.variantPaths().variant, 'kk-richmenu-v3');
  assert.equal(richMenu.variantPaths('kk-richmenu-v1').variant, 'kk-richmenu-v1');
  assert.equal(richMenu.variantPaths('kk-richmenu-v2').variant, 'kk-richmenu-v2');

  const v3Path = path.join(ROOT, 'ops', 'line-richmenu', 'kk-richmenu-v3.jpg');
  const v3Buf = fs.readFileSync(v3Path);
  const v3Meta = richMenu.inspectImageBuffer(v3Buf);
  assert.equal(v3Meta.contentType, 'image/jpeg');
  assert.equal(v3Meta.width, 2500);
  assert.equal(v3Meta.height, 1686);
  assert.ok(v3Meta.bytes <= richMenu.MAX_LINE_BYTES);

  // Active GA4 Measurement ID in config.js
  const cfgSrc = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
  assert.match(cfgSrc, /ga4Id:\s*"G-ZYRHVW1RSB"/);

  // Customer Auth preflight positive + negative parity checks
  const validEnv = {
    KK_CUSTOMER_LOGIN_ENABLED: 'true',
    KK_LINE_LOGIN_PROVIDER_VERIFIED: 'true',
    KK_CUSTOMER_AUTH_MIGRATION_VERIFIED: 'true',
    KK_LINE_LOGIN_CHANNEL_ID: '2001234567',
    KK_LINE_LOGIN_CHANNEL_SECRET: 'sec_demo_value',
    KK_LINE_LOGIN_PROVIDER_ID: 'prov_123',
    KK_LINE_LOGIN_CALLBACK_URL: 'https://kk-phone-rental.vercel.app/api/kk-customer-auth?action=callback',
    KK_CUSTOMER_AUTH_SESSION_SECRET: 'a'.repeat(48),
    KK_CUSTOMER_AUTH_SUPABASE_URL: 'https://mxjnjujqjybqughsnqbz.supabase.co',
    KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY: 's'.repeat(32)
  };
  assert.equal(preflight.inspectCustomerAuthEnv(validEnv).ready, true);
  assert.equal(preflight.inspectCustomerAuthEnv({ ...validEnv, KK_LINE_LOGIN_CHANNEL_ID: ' 2001234567 ' }).ready, false);
  assert.equal(preflight.inspectCustomerAuthEnv({ ...validEnv, KK_LINE_LOGIN_CALLBACK_URL: 'https://kk-phone-rental.vercel.app/api/kk-customer-auth?action=callback#frag' }).ready, false);
  assert.equal(preflight.inspectCustomerAuthEnv({ ...validEnv, KK_CUSTOMER_AUTH_SUPABASE_URL: 'https://evil.example.com' }).ready, false);
  assert.equal(preflight.inspectCustomerAuthEnv({ ...validEnv, KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY: 'short' }).ready, false);

  // X OAuth2 supports optional KK_X_OAUTH_SCOPES override while preserving DEFAULT_SCOPES
  const defaultUrl = new URL(xStore.buildXAuthorizeUrl({
    state: 'st1',
    codeChallenge: 'cc1',
    env: { KK_X_CLIENT_ID: 'cid123' }
  }));
  assert.equal(defaultUrl.searchParams.get('scope'), xStore.DEFAULT_SCOPES);
  const customUrl = new URL(xStore.buildXAuthorizeUrl({
    state: 'st1',
    codeChallenge: 'cc1',
    env: { KK_X_CLIENT_ID: 'cid123', KK_X_OAUTH_SCOPES: 'tweet.read tweet.write users.read offline.access' }
  }));
  assert.equal(customUrl.searchParams.get('scope'), 'tweet.read tweet.write users.read offline.access');
});

test('AG-21 Front-door Storefront LINE Login button, non-blocking frontDoorLineLoginEnabled, ?login=1 auto-start, and LINE Smart FAQ trigger', () => {
  const cfg = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');
  const faq = require(path.join(ROOT, 'server', 'line-booking-faq.js'));

  assert.match(cfg, /customerLoginEnabled:\s*false/);
  assert.match(cfg, /frontDoorLineLoginEnabled:\s*true/);
  assert.match(html, /id="hero-line-login-btn" href="\/api\/kk-customer-auth\?action=start"/);
  assert.match(scriptSrc, /function syncFrontDoorLineLogin\(\)/);
  assert.match(scriptSrc, /function renderFrontDoorLineLogin\(\)/);
  assert.match(scriptSrc, /REQUESTED_AUTO_LOGIN/);
  assert.match(polishCss, /html \.v3-hero-actions \.v3-line-login\{[\s\S]*?box-sizing:border-box!important;[\s\S]*?min-height:44px!important;/);
  assert.match(polishCss, /html\[data-theme="dark"\] \.v3-header \.header-portal-btn\.is-line-login:hover\{[\s\S]*?background:(?:#05b34c|#03632b)!important;/);

  const faqMatch = faq.matchFaqQuery('คำถามที่พบบ่อย');
  assert.ok(faqMatch && faqMatch.topicId === 'howto' && faqMatch.lang === 'th');
  const faqEn = faq.matchFaqQuery('FAQ');
  assert.ok(faqEn && faqEn.topicId === 'howto' && faqEn.lang === 'en');
  // Negative guards: never intercept booking drafts, booking IDs, or admin handoff
  assert.equal(faq.matchFaqQuery('ติดต่อแอดมิน'), null);
  assert.equal(faq.matchFaqQuery('BK-20261217-003'), null);
  assert.equal(faq.matchFaqQuery('สนใจเช่ามือถือ งาน: Concert'), null);
});

test('AG-23 Storefront responsive closure fixes 320px header/TH pill clipping, EN month chevron overlap, EN benefit minus wrap, and 44px tablet search target', () => {
  const polishCss = fs.readFileSync(path.join(ROOT, 'assets', 'kk-storefront-polish-20261209.css'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');

  // 768px/1024px desktop/tablet search input strictly >=44px
  assert.match(polishCss, /html \.browse-controls-shell \.event-search-wrap\{[\s\S]*?min-height:46px!important;[\s\S]*?height:46px!important;/);
  assert.match(polishCss, /html \.browse-controls-shell \.event-search\{[\s\S]*?min-height:44px!important;[\s\S]*?height:44px!important;/);

  // EN month select column widened to prevent chevron overlapping "All months"
  assert.match(polishCss, /html\[lang="en"\] \.status-filter-bar\{[\s\S]*?grid-template-columns:minmax\(118px,34fr\) 23fr 23fr 20fr!important;/);

  // <=360px (320px) header brand + TH pill unclipped fit, compact sticky shell <=22% height, >=150px card width (<=340px), and iOS 16px select font-size
  assert.match(polishCss, /@media\(max-width:360px\)\{[\s\S]*?html \.v3-header \.v3-brand-copy strong\{[\s\S]*?font-size:11\.5px!important;/);
  assert.match(polishCss, /@media\(max-width:360px\)\{[\s\S]*?html \.browse-controls-shell\{[\s\S]*?padding:6px 6px 7px!important;/);
  assert.match(polishCss, /@media\(max-width:360px\)\{[\s\S]*?html \.status-filter-bar\{[\s\S]*?grid-template-columns:minmax\(84px,28fr\) 21fr 24fr 27fr!important;/);
  assert.match(polishCss, /@media\(max-width:340px\)\{[\s\S]*?html \.poster-grid\{[\s\S]*?grid-template-columns:minmax\(0,1fr\)!important;/);
  assert.match(polishCss, /html \.status-filter-bar \.month-select\{[\s\S]*?font-size:16px!important;/);

  // EN benefit strip inserts Word Joiner U+2060 at render time so minus sign never splits from ฿40 / ฿100
  assert.match(scriptSrc, /benefits\[index\]\.textContent=tr\(key\)\.replace\(\/−฿\/g,"−\\u2060฿"\);/);
});
