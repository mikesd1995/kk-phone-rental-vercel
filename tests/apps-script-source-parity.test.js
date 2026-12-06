'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const cli = resolve(__dirname, '../scripts/check-apps-script-source-parity.js');
const code = (source, name = 'Code') => ({ name, type: 'SERVER_JS', source });
const manifest = (source = '{"timeZone":"Asia/Bangkok"}') => ({ name: 'appsscript', type: 'JSON', source });
const app = (...files) => ({ files });
const baseline = app(code('function doGet() {\n  return 1;\n}\n'), manifest());

function run(t, expected, observed, { omitObserved = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kk-apps-script-parity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const candidate = join(dir, 'reviewed.json');
  const readback = join(dir, 'native-private-export.json');
  writeFileSync(candidate, JSON.stringify(expected));
  if (!omitObserved) writeFileSync(readback, typeof observed === 'string' ? observed : JSON.stringify(observed));
  const result = spawnSync(process.execPath, [cli, candidate, readback], { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  return { status: result.status, report: JSON.parse(result.stdout), stdout: result.stdout };
}

test('identical complete sources match despite API metadata and file order', (t) => {
  const observed = { scriptId: 'PRIVATE-ID', ...app(manifest(), code(baseline.files[0].source)) };
  const { status, report, stdout } = run(t, baseline, observed);
  assert.equal(status, 0);
  assert.equal(report.result, 'match');
  assert.match(report.reviewed_sha256, /^[0-9a-f]{64}$/);
  assert.equal(report.reviewed_sha256, report.readback_sha256);
  assert.equal(report.native_booking_verified, false);
  assert.ok(!stdout.includes('PRIVATE-ID'));
});

test('exact decoded source parity distinguishes different line endings', (t) => {
  const observed = app(code(baseline.files[0].source.replace(/\n/g, '\r\n')), manifest());
  const { status, report } = run(t, baseline, observed);
  assert.equal(status, 1);
  assert.equal(report.result, 'mismatch');
  assert.equal(report.differences.changed, 1);
  assert.notEqual(report.reviewed_sha256, report.readback_sha256);
});

test('a changed handler cannot pass because it keeps the same release label', (t) => {
  const { status, report, stdout } = run(t, baseline, app(code('return "PRIVATE-CONTENT";'), manifest()));
  assert.equal(status, 1);
  assert.equal(report.result, 'mismatch');
  assert.deepEqual(report.differences, { changed: 1, missing: 0, extra: 0 });
  assert.ok(!stdout.includes('PRIVATE-CONTENT'));
});

test('manifest changes count as source drift', (t) => {
  const { status, report } = run(t, baseline, app(baseline.files[0], manifest('{"timeZone":"UTC"}')));
  assert.equal(status, 1);
  assert.equal(report.differences.changed, 1);
});

test('missing and extra files are detected without publishing file names', (t) => {
  const { status, report, stdout } = run(t, baseline, app(code('foo()', 'PrivateHelper'), manifest()));
  assert.equal(status, 1);
  assert.deepEqual(report.differences, { changed: 0, missing: 1, extra: 1 });
  assert.ok(!stdout.includes('PrivateHelper'));
});

test('a duplicate name cannot hide a changed file', (t) => {
  const { status, report } = run(t, baseline, app(code('different'), ...baseline.files));
  assert.equal(status, 2);
  assert.equal(report.result, 'invalid_readback');
});

test('missing manifest makes even two identical snapshots incomplete', (t) => {
  const missing = app(baseline.files[0]);
  const { status, report } = run(t, missing, missing);
  assert.equal(status, 2);
  assert.equal(report.result, 'invalid_reviewed');
});

test('missing export is not evidence and never prints the filesystem path', (t) => {
  const { status, report, stdout } = run(t, baseline, null, { omitObserved: true });
  assert.equal(status, 2);
  assert.equal(report.result, 'invalid_readback');
  assert.ok(!stdout.includes('native-private-export.json'));
});

test('invalid JSON is rejected without echoing content', (t) => {
  const { status, report, stdout } = run(t, baseline, 'PRIVATE-NOT-JSON');
  assert.equal(status, 2);
  assert.equal(report.result, 'invalid_readback');
  assert.ok(!stdout.includes('PRIVATE-NOT-JSON'));
});

test('only exact file contents match; final newline is significant', (t) => {
  const { status, report } = run(t, baseline, app(code(baseline.files[0].source.trimEnd()), manifest()));
  assert.equal(status, 1);
  assert.equal(report.differences.changed, 1);
});

test('an unreadable manifest is invalid evidence, not an acceptable match', (t) => {
  const malformed = app(baseline.files[0], manifest('true'));
  const { status, report } = run(t, baseline, malformed);
  assert.equal(status, 2);
  assert.equal(report.result, 'invalid_readback');
});

test('a source snapshot with missing file contents cannot be used as evidence', (t) => {
  const metadataOnly = app({ name: 'Code', type: 'SERVER_JS' }, manifest());
  const { status, report } = run(t, baseline, metadataOnly);
  assert.equal(status, 2);
  assert.equal(report.result, 'invalid_readback');
});
