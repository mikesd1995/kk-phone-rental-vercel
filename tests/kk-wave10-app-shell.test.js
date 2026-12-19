'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Missing function ${name}`);
  let depth = 0;
  let inBrace = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') { depth += 1; inBrace = true; }
    else if (ch === '}') {
      depth -= 1;
      if (inBrace && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces for ${name}`);
}

test('Wave 10: Storefront & Portal ship unified 4-Tab App Navigation (Desktop Pill + Mobile Bottom Bar) with strict CSP hygiene', () => {
  const indexHtml = read('index.html');
  const portalHtml = read('portal/index.html');
  const polishCss = read('assets/kk-storefront-polish-20261209.css');
  const portalCss = read('portal/portal.css');

  // Storefront 4-tab desktop + mobile nav
  assert.match(indexHtml, /id="kk-desktop-app-nav"/);
  assert.match(indexHtml, /id="kk-app-bottom-nav"/);
  assert.match(indexHtml, /id="kk-bnav-explore"/);
  assert.match(indexHtml, /id="kk-bnav-queue"[^>]+href="\/portal\/"/);
  assert.match(indexHtml, /id="kk-bnav-drive"[^>]+href="\/portal\/#drive"/);
  assert.match(indexHtml, /id="kk-bnav-guide"[^>]+data-open-faq="1"/);

  // Urgent strip, view toggle, smart lens rec, and guide lens card
  assert.match(indexHtml, /id="kk-urgent-strip"/);
  assert.match(indexHtml, /id="kk-view-toggle"/);
  assert.match(indexHtml, /data-view="grid"/);
  assert.match(indexHtml, /data-view="list"/);
  assert.match(indexHtml, /id="kk-smart-lens-rec"/);
  assert.match(indexHtml, /id="kk-guide-lens-card"/);

  // Strict CSP hygiene: no new inline scripts or inline <style> blocks
  const inlineScripts = indexHtml.match(/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>/gi) || [];
  assert.equal(inlineScripts.length, 2, 'index.html must keep exactly the 2 CSP-hashed inline scripts');
  assert.doesNotMatch(indexHtml, /<style[\s>]/i);
  assert.doesNotMatch(portalHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(portalHtml, /<style[\s>]/i);

  // Portal 4-tab desktop + mobile nav
  assert.match(portalHtml, /id="portal-desktop-app-nav"/);
  assert.match(portalHtml, /id="portal-bottom-nav"/);
  assert.match(portalHtml, /id="portal-bnav-explore"[^>]+href="\/"/);
  assert.match(portalHtml, /id="portal-bnav-queue"[^>]+data-portal-nav="queue"/);
  assert.match(portalHtml, /id="portal-bnav-drive"[^>]+data-portal-nav="drive"/);
  assert.match(portalHtml, /id="portal-bnav-guide"[^>]+data-portal-nav="guide"/);

  // Wave 10 CSS sections present in both storefront and portal
  assert.match(polishCss, /23\. Wave 10 — App Shell v1/);
  assert.match(polishCss, /24\. Wave 10\.1 — Production Visual Audit Polish/);
  assert.match(polishCss, /#content\.is-list-view \.poster-grid/);
  assert.match(polishCss, /\.kk-app-bottom-nav/);
  assert.match(polishCss, /@keyframes kkSheetSlideUp/);
  assert.match(portalCss, /Wave 10 — Unified 4-Tab App Navigation/);
  assert.match(portalCss, /Wave 10\.1 — Portal Light\/Dark Contrast/);
  assert.match(portalCss, /html\[data-theme="light"\] \.portal-lang-btn\.active[\s\S]*?background:\s*#0d0f14/);
  assert.match(portalCss, /\.portal-bottom-nav/);
});

test('Wave 10: Smart Venue-to-Lens Recommendation accurately maps stadiums (400mm), halls (200mm), fanmeets, and fallback', () => {
  const scriptJs = read('script.js');
  assert.doesNotMatch(scriptJs, /#5B8DEF/i, 'Legacy cobalt stroke must be eliminated from script.js modal icons');

  const fnCode = extractFunction(scriptJs, 'recommendLensForVenue');
  const ctx = {
    tr: key => key,
    String
  };
  vm.createContext(ctx);
  vm.runInContext(fnCode, ctx);

  const stadium = ctx.recommendLensForVenue('Rajamangala National Stadium, Bangkok', 'TATTOO STADIUM');
  assert.equal(stadium.lensKey, '400mm');
  assert.equal(stadium.tone, '400');

  const impact = ctx.recommendLensForVenue('IMPACT Arena, Muang Thong Thani', 'WORLD TOUR');
  assert.equal(impact.lensKey, '400mm');

  const hall = ctx.recommendLensForVenue('Queen Sirikit National Convention Center (QSNCC)', 'PP KRIT CONCERT');
  assert.equal(hall.lensKey, '200mm');
  assert.equal(hall.tone, '200');

  const uob = ctx.recommendLensForVenue('UOB LIVE, EMSPHERE', 'LIVE IN BANGKOK');
  assert.equal(uob.lensKey, '200mm');

  const fanmeet = ctx.recommendLensForVenue('Phenix Grand Ballroom', '2026 ARTIST FANMEET IN BANGKOK');
  assert.equal(fanmeet.tone, 'fanmeet');

  const unknown = ctx.recommendLensForVenue('Secret Rooftop Studio', 'Acoustic Night');
  assert.equal(unknown.lensKey, '');
  assert.equal(unknown.tone, 'default');
});

test('Wave 10: Portal deep-links #drive/#files and PWA manifest/SW align with Nocturne Obsidian', () => {
  const portalJs = read('portal/portal.js');
  assert.match(portalJs, /function applyRequestedTabFromUrl/);
  assert.match(portalJs, /hash === '#drive'/);
  assert.match(portalJs, /window\.addEventListener\('hashchange', applyRequestedTabFromUrl\)/);

  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.background_color, '#07080a');
  assert.equal(manifest.theme_color, '#07080a');
  assert.ok(manifest.shortcuts.some(s => s.url === '/portal/#drive'), 'manifest.json must include /portal/#drive shortcut');

  const sw = read('sw.js');
  assert.match(sw, /kk-static-shell-v20261219-w8-9a-w10b/);
});
