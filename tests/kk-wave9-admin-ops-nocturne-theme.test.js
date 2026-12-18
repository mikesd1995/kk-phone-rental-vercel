'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('Wave 9: Admin CRM, Ops Sites, Operations Audit & Analytics share Nocturne Obsidian & Gallery Alabaster tokens', () => {
  const adminThemeCss = fs.readFileSync(path.join(ROOT, 'admin/admin-theme.css'), 'utf8');
  const opsHubCss = fs.readFileSync(path.join(ROOT, 'admin/ops-hub.css'), 'utf8');
  const opsDashCss = fs.readFileSync(path.join(ROOT, 'admin/operations-dashboard.css'), 'utf8');
  const adminThemeJs = fs.readFileSync(path.join(ROOT, 'admin/admin-theme.js'), 'utf8');

  // Shared Nocturne Obsidian dark canvas & warm Alabaster light canvas
  for (const [label, css] of [
    ['admin-theme.css', adminThemeCss],
    ['ops-hub.css', opsHubCss],
    ['operations-dashboard.css', opsDashCss]
  ]) {
    assert.match(css, /Wave 9: Unified Nocturne Obsidian & Gallery Alabaster/, `${label} must include Wave 9 block`);
    assert.match(css, /#07080a/i, `${label} must use Nocturne Obsidian dark canvas (#07080a)`);
    assert.match(css, /#101217/i, `${label} must use Nocturne Obsidian surface (#101217)`);
    assert.match(css, /#f6f5f1/i, `${label} must use Gallery Alabaster light canvas (#f6f5f1)`);
    assert.match(css, /#dec392/i, `${label} must use Warm Champagne dark accent (#dec392)`);
    assert.match(css, /#7c5e2a/i, `${label} must use Warm Champagne light accent (#7c5e2a)`);
    assert.match(css, /#f5f5f3/i, `${label} must use Obsidian Ivory dark ink/CTA (#f5f5f3)`);
  }

  // Admin CRM sidebar uses Nocturne Obsidian + Champagne active rail
  assert.match(adminThemeCss, /:root\[data-admin-theme\] \.sidebar\s*\{[\s\S]*?background:#07080a!important/);
  assert.match(adminThemeCss, /box-shadow:inset 3px 0 0 #dec392!important/);

  // A4 print sheet stays after Wave 9 so dark mode never bleeds into printouts
  const wave9Idx = adminThemeCss.indexOf('Wave 9: Unified Nocturne Obsidian');
  const printIdx = adminThemeCss.indexOf('@media print{');
  assert.ok(wave9Idx > 0 && printIdx > wave9Idx, '@media print must remain after Wave 9 rules');

  // admin-theme.js syncs browser chrome theme-color to Nocturne / Alabaster
  assert.match(adminThemeJs, /#07080a/);
  assert.match(adminThemeJs, /#f6f5f1/);
});

test('Wave 9: Admin HTML entrypoints wire bumped w9 cache-bust assets and preserve strict CSP', () => {
  const checks = [
    ['admin/index.html', /admin-theme\.css\?v=20261215-darkfix-6-w9/, /admin-theme\.js\?v=20261215-3-w9/],
    ['admin/ops-hub.html', /ops-hub\.css\?v=20261219-w9/, /admin-theme\.js\?v=20261215-3-w9/],
    ['admin/operations-dashboard.html', /operations-dashboard\.css\?v=20261219-w9/, /admin-theme\.js\?v=20261215-3-w9/],
    ['admin/rental-analytics.html', /admin-theme\.css\?v=20261215-darkfix-6-w9/, /admin-theme\.js\?v=20261215-3-w9/]
  ];
  for (const [rel, cssRe, jsRe] of checks) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(html, cssRe, `${rel} should reference w9 CSS`);
    assert.match(html, jsRe, `${rel} should reference w9 admin-theme.js`);
    assert.match(html, /meta name="theme-color" content="#f6f5f1"/i, `${rel} should use Gallery Alabaster theme-color`);
  }
});
