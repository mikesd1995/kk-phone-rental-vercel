'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Wave 5 Editorial Storefront: loads Plus Jakarta Sans + IBM Plex Sans Thai and caches bespoke Light/Dark studio hero assets', () => {
  const html = read('index.html');
  const css = read('assets/kk-storefront-polish-20261209.css');
  const sw = read('sw.js');

  assert.match(html, /family=IBM\+Plex\+Sans\+Thai/);
  assert.match(html, /family=Plus\+Jakarta\+Sans/);
  assert.match(html, /kk-storefront-polish-20261209\.css\?v=20261216-ag28-p2b-uxw3-award5b/);
  assert.match(sw, /kk-static-shell-v20261218-w5b/);

  for (const rel of [
    'assets/kk-hero-studio-dark-20261218.jpg',
    'assets/kk-hero-studio-light-20261218.jpg'
  ]) {
    const abs = path.join(ROOT, rel);
    assert.equal(fs.existsSync(abs), true, `Missing studio hero asset: ${rel}`);
    const size = fs.statSync(abs).size;
    assert.ok(size > 10000 && size < 120000, `Expected optimized JPEG (10–120KB) for ${rel}, got ${size} bytes`);
    assert.ok(css.includes('/' + rel), `CSS must reference /${rel}`);
  }
});

test('Wave 5 Editorial Storefront: eliminates legacy gridlines, desktop blue arc, and dark-mode cobalt header/filter bleed while preserving seamless blend & a11y', () => {
  const css = read('assets/kk-storefront-polish-20261209.css');
  const wave5 = css.slice(css.indexOf('18. Wave 5'));
  assert.ok(wave5.length > 5000, 'Section 18 Wave 5 design system must exist');

  // Atmospheric canvas overrides legacy 48px gridlines
  assert.match(wave5, /background-size:auto!important/);
  // Kills legacy V10 dark-mode diagonal blue arc
  assert.match(wave5, /html\[data-theme="dark"\] \.v3-hero\.kk-mock-hero::before[\s\S]*?display:none!important/);
  // Zero-seam studio hero blend in both Light (multiply) and Dark (lighten)
  assert.match(wave5, /html\[data-theme="light"\] \.v3-hero\.kk-mock-hero \.kk-hero-art[\s\S]*?mix-blend-mode:multiply!important/);
  assert.match(wave5, /html\[data-theme="dark"\] \.v3-hero\.kk-mock-hero \.kk-hero-art[\s\S]*?mix-blend-mode:lighten!important/);
  // Dark mode active language & filter pills use porcelain obsidian contrast instead of legacy cobalt blue
  assert.match(wave5, /html\[data-theme="dark"\] \.v3-header \.language-switch \.lang-btn\.active\{\s*background:#f5f5f3!important;\s*color:#080a0d!important;/);
  assert.match(wave5, /html\[data-theme="dark"\] \.status-filter-bar \.filter-btn\.active\{\s*background:#f5f5f3!important;\s*border-color:#f5f5f3!important;\s*color:#080a0d!important;/);
  // Preserves reduced-motion safety, unclipped EN desktop hero trust row, and WCAG AA LINE emerald
  assert.match(wave5, /max-height:none!important/);
  assert.match(wave5, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(wave5, /#047835/);
  assert.doesNotMatch(wave5, /#06c755/i);
});
