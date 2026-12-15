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
  assert.match(html, /kk-storefront-polish-20261209\.css\?v=20261215-ag19/);
  assert.match(html, /script\.js\?v=first-visit-terms-20261111-phase2-ux-pro-20261215-ag19/);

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
