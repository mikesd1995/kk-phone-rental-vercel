'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collectFiles, checkFileSyntax, runCheck } = require('../scripts/syntax-check.cjs');

test('syntax-check auto-discovers repository JS/CJS/MJS files including core modules and tests', () => {
  const root = path.resolve(__dirname, '..');
  const files = collectFiles(root).map(f => path.relative(root, f).replace(/\\/g, '/'));
  assert.ok(files.length >= 200, 'expected >=200 files, got ' + files.length);
  for (const mustHave of [
    'script.js',
    'admin/admin.js',
    'api/kk-data.js',
    'server/core-sheet-private-reader.js',
    'server/core-sheet-apps-script-reader.js',
    'cloudflare/kk-scanner-clock.mjs',
    'scripts/syntax-check.cjs'
  ]) {
    assert.ok(files.includes(mustHave), 'missing expected file: ' + mustHave);
  }
  assert.ok(files.every(f => !f.startsWith('node_modules/') && !f.startsWith('docs/')));
});

test('syntax-check catches invalid JavaScript syntax and passes valid files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-syntax-check-'));
  try {
    fs.mkdirSync(path.join(tmp, 'server'), { recursive: true });
    const good = path.join(tmp, 'server', 'good.js');
    const bad = path.join(tmp, 'server', 'bad.js');
    fs.writeFileSync(good, "'use strict';\nmodule.exports = () => 42;\n");
    fs.writeFileSync(bad, "'use strict';\nfunction broken( {\n");

    assert.equal(checkFileSyntax(good).ok, true);
    assert.equal(checkFileSyntax(bad).ok, false);

    const summary = runCheck(tmp);
    assert.equal(summary.ok, false);
    assert.equal(summary.checked, 2);
    assert.equal(summary.failed, 1);
    assert.match(summary.failures[0].file, /bad\.js$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
