'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SW = require('../sw.js');

const ORIGIN = 'https://kk-phone-rental.vercel.app';

test('AG-10 PWA Service Worker strictly blocks caching of /api/*, /portal*, /admin*, POST, and cross-origin URLs', () => {
  const forbidden = [
    { url: `${ORIGIN}/api/kk-data?sheet=08_Web_Ready&range=A4:K`, method: 'GET' },
    { url: `${ORIGIN}/api/kk-customer-auth?action=session`, method: 'GET' },
    { url: `${ORIGIN}/api/kk-customer-auth?action=bookings`, method: 'GET' },
    { url: `${ORIGIN}/portal/`, method: 'GET' },
    { url: `${ORIGIN}/portal/portal.js`, method: 'GET' },
    { url: `${ORIGIN}/admin/app`, method: 'GET' },
    { url: `${ORIGIN}/admin-login.html`, method: 'GET' },
    { url: `${ORIGIN}/admin/admin.js`, method: 'GET' },
    { url: `${ORIGIN}/style.css`, method: 'POST' },
    { url: 'https://drive.google.com/drive/folders/abc123', method: 'GET' },
    { url: `${ORIGIN}/`, method: 'GET' },
    { url: `${ORIGIN}/event/EVT-20261220-DEMO`, method: 'GET' }
  ];
  for (const req of forbidden) {
    assert.equal(SW.isCacheableStaticRequest(req, ORIGIN), false, `Must NEVER cache: ${req.method} ${req.url}`);
  }

  // Portal & Admin navigations must NEVER be intercepted by storefront offline fallback
  assert.equal(SW.isStorefrontNavigation({ url: `${ORIGIN}/portal/`, method: 'GET', mode: 'navigate' }, ORIGIN), false);
  assert.equal(SW.isStorefrontNavigation({ url: `${ORIGIN}/admin/app`, method: 'GET', mode: 'navigate' }, ORIGIN), false);
  assert.equal(SW.isStorefrontNavigation({ url: `${ORIGIN}/`, method: 'GET', mode: 'navigate' }, ORIGIN), true);
});

test('AG-10 PWA Service Worker allows only immutable public static assets and ships valid manifest & vercel headers', () => {
  const allowed = [
    `${ORIGIN}/style.css?v=1`,
    `${ORIGIN}/script.js?v=1`,
    `${ORIGIN}/config.js`,
    `${ORIGIN}/assets/kk-storefront-polish-20261209.css?v=20261216`,
    `${ORIGIN}/assets/kk-hero-reference-20261016.svg`,
    `${ORIGIN}/manifest.json`,
    `${ORIGIN}/icon-192.png`,
    `${ORIGIN}/offline.html`
  ];
  for (const url of allowed) {
    assert.equal(SW.isCacheableStaticRequest({ url, method: 'GET' }, ORIGIN), true, `Should allow static asset: ${url}`);
  }

  const root = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  assert.ok(manifest.shortcuts.some(s => s.url === '/portal/'), 'manifest.json must include /portal/ shortcut');

  const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const swHeaderRule = (vercel.headers || []).find(h => h.source === '/sw.js');
  assert.ok(swHeaderRule, 'vercel.json must configure no-cache headers for /sw.js');
  assert.ok(swHeaderRule.headers.some(h => h.key === 'Cache-Control' && /no-store/i.test(h.value)));

  const offlineHtml = fs.readFileSync(path.join(root, 'offline.html'), 'utf8');
  assert.doesNotMatch(offlineHtml, /<script/i, 'offline.html must contain zero inline scripts');
});
