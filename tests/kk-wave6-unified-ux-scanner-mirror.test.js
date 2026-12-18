'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const Adapters = require('../server/kk-ultra-deep-public-web-adapters.js');

test('Wave 6: Portal, Event Share card, and Admin Login share unified Nocturne & Alabaster tokens with WCAG AA LINE emerald', () => {
  const portalHtml = read('portal/index.html');
  const portalCss = read('portal/portal.css');
  const eventShareCss = read('assets/kk-event-share.css');
  const adminLoginCss = read('admin-login.css');

  assert.match(portalHtml, /family=IBM\+Plex\+Sans\+Thai/);
  assert.match(portalHtml, /family=Plus\+Jakarta\+Sans/);
  assert.match(portalHtml, /portal\.css\?v=20261218-v9-uxw3-w\d+/);
  assert.match(portalCss, /--p-bg:\s*#f6f5f1/);
  assert.match(portalCss, /--p-bg:\s*#07080a/);
  assert.match(portalCss, /--p-accent:\s*#dec392/);
  assert.match(portalCss, /--p-line-green:\s*#047835/);

  assert.match(eventShareCss, /--bg:#f6f5f1/);
  assert.match(eventShareCss, /--bg:#07080a/);
  assert.match(eventShareCss, /--accent:#dec392/);
  assert.match(eventShareCss, /--cta:#047835/);

  assert.match(adminLoginCss, /--bg:#f6f5f1/);
  assert.match(adminLoginCss, /--bg:#07080a/);
  assert.match(adminLoginCss, /--accent:#dec392/);
});

test('Wave 6: Storefront quick-filter chips use monochrome SVG icons (zero raw ⚡/📍) and Event Modal includes bilingual Leica viewfinder lens grid', () => {
  const html = read('index.html');
  const js = read('script.js');
  const css = read('assets/kk-storefront-polish-20261209.css');

  assert.doesNotMatch(html, /id="soon-filter-btn"[^>]*>⚡/);
  assert.doesNotMatch(js, /b\.textContent="📍 "/);
  assert.doesNotMatch(js, /btn\.textContent="⚡ "/);
  assert.match(css, /html \.kk-soon-chip::before\{[\s\S]*?mask-image:url\("data:image\/svg\+xml/);
  assert.match(css, /html \.kk-venue-chip::before\{[\s\S]*?mask-image:url\("data:image\/svg\+xml/);

  for (const id of ['kk-lens-visual-grid', 'kk-lens-tile1-title', 'kk-lens-tile2-title', 'kk-lens-tile3-title']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.match(js, /lens_tile1_title:"Phone only"/);
  assert.match(js, /lens_tile2_title:"\+200mm lens"/);
  assert.match(js, /lens_tile3_title:"\+400mm lens"/);
});

test('Wave 6: LiveNation Tero adapter includes required siteId=www.livenationtero.co.th and resolves root-relative event URLs', () => {
  const src = read('server/kk-ultra-deep-public-web-adapters.js');
  assert.match(src, /api\/search\/events\?siteId=www\.livenationtero\.co\.th&location=bangkok&page=1/);

  const row = Adapters.normalizeLiveNationDocument({
    id: '1692297',
    name: 'Stray Kids World Tour <RUN IT BANGKOK>',
    eventDate: '2027-01-16T00:00:00Z',
    venue: { name: 'Impact Arena, Muang Thong Thani' },
    image: 'https://dynamicmedia.livenationinternational.com/a/h/h/demo.jpg',
    url: '/event/stray-kids-world-tour-run-it-bangkok--bangkok-tickets-edp1692297',
    localizations: [
      { cultureName: 'th-TH', url: '/event/stray-kids-world-tour-run-it-bangkok--bangkok-tickets-edp1692297' }
    ]
  });
  assert.ok(row, 'normalizeLiveNationDocument must accept root-relative LiveNation URLs');
  assert.equal(row.source_url, 'https://www.livenationtero.co.th/event/stray-kids-world-tour-run-it-bangkok--bangkok-tickets-edp1692297');
  assert.equal(row.event_date, '2027-01-16');
  assert.equal(row.poster_url, 'https://dynamicmedia.livenationinternational.com/a/h/h/demo.jpg');
});

test('Wave 6: Admin CRM Batch Drive Poster Mirror requires explicit confirmation, bounds to 5/batch, and fails closed on invalid input', async () => {
  const adminHtml = read('admin/index.html');
  const adminJs = read('admin/admin.js');
  const proxySrc = read('server/admin-proxy.js');

  assert.match(adminHtml, /id="batchMirrorPostersBtn"/);
  assert.match(adminJs, /listActiveExternalPosterEvents\(\)\.slice\(0,5\)/);
  assert.match(adminJs, /window\.confirm\(/);
  assert.match(proxySrc, /payload\.action === "mirrorExternalPoster"/);
  assert.match(proxySrc, /mirrorPosterToDriveViaGas/);

  // Behavioral check: mirrorExternalPoster rejects non-HTTPS URLs fail-closed with 400
  const adminProxy = require('../server/admin-proxy.js');
  const origPin = process.env.KK_ADMIN_PIN;
  process.env.KK_ADMIN_PIN = '778899';
  try {
    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      setHeader(k, v) { this.headers[String(k).toLowerCase()] = String(v); },
      end(chunk) { this.body = String(chunk || ''); }
    };
    const bodyStr = JSON.stringify({ action: 'mirrorExternalPoster', event_id: 'EVT-DEMO', poster_url: 'http://insecure.example/a.jpg' });
    const req = {
      method: 'POST',
      url: '/api/kk-admin',
      headers: { 'x-admin-pin': '778899' },
      on(ev, cb) {
        if (ev === 'data') cb(bodyStr);
        if (ev === 'end') cb();
      }
    };
    await adminProxy(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(JSON.parse(res.body).ok, false);
  } finally {
    if (origPin === undefined) delete process.env.KK_ADMIN_PIN;
    else process.env.KK_ADMIN_PIN = origPin;
  }
});
