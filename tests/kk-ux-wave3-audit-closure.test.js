'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map(i => parseInt(clean.slice(i, i + 2), 16) / 255);
  const lin = rgb.map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(hex1, hex2) {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('UX Wave 3: /en and /en/ redirect cleanly to /?lang=en without touching /en/privacy/ or /en/terms/', () => {
  const cfg = JSON.parse(read('vercel.json'));
  assert.ok(Array.isArray(cfg.redirects), 'vercel.json must define redirects');
  const bySrc = new Map(cfg.redirects.map(r => [r.source, r]));
  assert.equal(bySrc.get('/en')?.destination, '/?lang=en');
  assert.equal(bySrc.get('/en/')?.destination, '/?lang=en');
  assert.equal(bySrc.get('/en')?.permanent, false);
  assert.equal(bySrc.get('/en/')?.permanent, false);
  assert.equal(fs.existsSync(path.join(ROOT, 'en/privacy/index.html')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'en/terms/index.html')), true);
});

test('UX Wave 3: mobile search zero-overlap, scrollable venue chips (all visible), modal icon clearance, smooth modal scroll & equal-height cards', () => {
  const css = read('assets/kk-storefront-polish-20261209.css');
  // Mobile search input leaves room for count pill
  assert.match(css, /html \.browse-controls-shell \.event-search\{\s*padding-right:126px!important;/);
  // Desktop focus-within ring on wrapper
  assert.match(css, /html \.browse-controls-shell \.event-search-wrap:focus-within\{/);
  // Modal nickname/phone input preserves >=36px left padding past the 12px+15px background icon
  const modalInputMatch = css.match(/html \.overlay \.kk-modal-input\{([^}]+)\}/);
  assert.ok(modalInputMatch, '.kk-modal-input override must exist');
  assert.doesNotMatch(modalInputMatch[1], /padding-inline\s*:/, 'must not overwrite left icon padding');
  const padLeft = modalInputMatch[1].match(/padding-left:\s*(\d+)px/);
  assert.ok(padLeft && Number(padLeft[1]) >= 34, 'left padding must clear the 27px icon edge');
  // Mobile venue chips on 375/390px+ wrap cleanly without clipping (all visible, never nth-child hidden)
  assert.doesNotMatch(css, /html \.kk-venue-chip:nth-child\(n\+2\)\{\s*display:none!important;/);
  assert.match(css, /html \.kk-quick-filter-row\{\s*display:flex!important;\s*flex-wrap:wrap!important;/);
  // Mobile modal scrolls smoothly as one body with sticky footer
  assert.match(css, /html #overlay \.modal\{[\s\S]*?overflow-y:auto!important;/);
  assert.match(css, /html #overlay \.phone-list\{[\s\S]*?overflow:visible!important;/);
  assert.match(css, /html #overlay \.modal-footer-actions\{[\s\S]*?position:sticky!important;/);
  // Equal-height cards scoped to stacked <=900px grid (preserving desktop horizontal split cards)
  assert.match(css, /html \.poster-grid\{\s*align-items:stretch!important;/);
  assert.match(css, /@media\(max-width:900px\)\{\s*html \.poster-grid \.concert-card\{/);
});

test('UX Wave 3: WCAG AA (>=4.5:1) LINE emerald contrast parsed directly from live CSS declarations', () => {
  const polish = read('assets/kk-storefront-polish-20261209.css');
  const style = read('style.css');
  const portalCss = read('portal/portal.css');
  assert.doesNotMatch(polish, /#06c755/i);
  assert.doesNotMatch(style, /#06c755/i);
  assert.doesNotMatch(portalCss, /#06c755/i);

  const extractHexes = (src, re, label) => {
    const m = src.match(re);
    assert.ok(m, `Missing CSS rule for ${label}`);
    const hexes = m[1].match(/#[0-9a-f]{6}/gi) || [];
    assert.ok(hexes.length > 0, `Expected hex background in ${label}`);
    return hexes;
  };
  const checkedColors = [
    ...extractHexes(polish, /\.v3-header \.header-portal-btn\.is-line-login\{([^}]+)\}/, 'header LINE CTA'),
    ...extractHexes(polish, /\.v3-header \.header-portal-btn\.is-line-login:hover\{([^}]+)\}/, 'header LINE CTA hover'),
    ...extractHexes(polish, /\.v3-hero-actions \.v3-line-login\.is-line-login\{([^}]+)\}/, 'hero LINE CTA'),
    ...extractHexes(portalCss, /(--p-line-green:\s*#[0-9a-f]{6})/i, 'portal --p-line-green'),
    ...extractHexes(portalCss, /(--p-line-green-hover:\s*#[0-9a-f]{6})/i, 'portal --p-line-green-hover'),
    ...extractHexes(style, /\.line-btn\{[^}]*background:(linear-gradient\([^)]+\))/i, 'footer .line-btn')
  ].filter(hex => hex.toLowerCase() !== '#ffffff');
  assert.ok(checkedColors.length >= 5, 'must verify all LINE button background colors');
  for (const bg of checkedColors) {
    const ratio = contrastRatio('#ffffff', bg);
    assert.ok(ratio >= 4.5, `Expected #ffffff on ${bg} to pass WCAG AA (>=4.5:1), got ${ratio.toFixed(2)}:1`);
  }
});

test('UX Wave 3: bilingual Event Modal lens guide, venue chips aria-label, and /portal/ EN title', () => {
  const html = read('index.html');
  const js = read('script.js');
  const portalJs = read('portal/portal.js');
  for (const id of ['kk-lens-guide-summary', 'kk-lens-guide-li1', 'kk-lens-guide-li2', 'kk-lens-guide-li3', 'kk-lens-guide-link']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
    assert.ok(js.includes(`#${id}`), `script.js must translate #${id}`);
  }
  assert.ok(js.includes('venue_chips_aria:"Filter by venue"'));
  assert.ok(js.includes('lens_guide_summary:"📸 Which lens fits your seat?'));
  assert.ok(portalJs.includes("document.title = state.lang === 'en'"));
});

test('UX Wave 3: /admin login shows reduced-motion-safe CSS loading state, preserves heading + back link, and keeps exact CSP script hash', () => {
  const html = read('admin-login.html');
  const css = read('admin-login.css');
  const cfg = JSON.parse(read('vercel.json'));
  assert.match(html, /<h1 class="gate-title">KK Admin<\/h1>/);
  assert.match(html, /<a class="back-link" href="\/">/);
  assert.match(css, /body:not\(\.ready\)::before\{/);
  assert.match(css, /@keyframes kkGateSpin/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{body:not\(\.ready\)::before\{animation:none;/);
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch);
  const hash = 'sha256-' + crypto.createHash('sha256').update(scriptMatch[1], 'utf8').digest('base64');
  const adminHdrs = cfg.headers.find(h => h.source === '/admin-login.html').headers;
  const csp = adminHdrs.find(h => h.key === 'Content-Security-Policy').value;
  assert.ok(csp.includes(`'${hash}'`), 'admin-login.html inline script hash must match vercel.json CSP');
});
