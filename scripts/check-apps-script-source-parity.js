'use strict';

// Offline content comparison. These inputs cannot authenticate the version,
// project binding, runtime, or test receipts and never authorize release.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');

const types = new Set(['SERVER_JS', 'HTML', 'JSON']);
const manifestKey = 'JSON:appsscript';

function readSnapshot(path) {
  const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
  if (!Array.isArray(input?.files) || !input.files.length) throw new Error('invalid snapshot');
  const files = new Map();
  for (const file of input.files) {
    const { name, type, source } = file ?? {};
    if (typeof name !== 'string' || !name.trim() || !types.has(type) || typeof source !== 'string') {
      throw new Error('invalid file');
    }
    const key = type + ':' + name;
    if (files.has(key)) throw new Error('duplicate file');
    files.set(key, source);
  }
  if (!files.has(manifestKey) || !input.files.some(({ type, source }) => type === 'SERVER_JS' && source.trim())) {
    throw new Error('incomplete snapshot');
  }
  const manifest = JSON.parse(files.get(manifestKey));
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('invalid manifest');
  return files;
}

function digest(files) {
  const entries = Array.from(files.keys()).sort().map((key) => [key, files.get(key)]);
  return createHash('sha256').update(JSON.stringify(entries), 'utf8').digest('hex');
}

function compare(reviewed, readback) {
  const differences = { changed: 0, missing: 0, extra: 0 };
  for (const [key, source] of reviewed) {
    if (!readback.has(key)) differences.missing++;
    else if (readback.get(key) !== source) differences.changed++;
  }
  for (const key of readback.keys()) {
    if (!reviewed.has(key)) differences.extra++;
  }
  return {
    result: Object.values(differences).some(Boolean) ? 'mismatch' : 'match',
    reviewed_sha256: digest(reviewed),
    readback_sha256: digest(readback),
    differences
  };
}

function run(args) {
  if (args.length !== 2) return { result: 'usage', usage: 'node scripts/check-apps-script-source-parity.js reviewed.json readback.json' };
  const [reviewedPath, readbackPath] = args;
  let reviewed;
  let readback;
  try { reviewed = readSnapshot(reviewedPath); } catch { return { result: 'invalid_reviewed' }; }
  try { readback = readSnapshot(readbackPath); } catch { return { result: 'invalid_readback' }; }
  return compare(reviewed, readback);
}

const report = { schema: 'kk_apps_script_source_parity_v2', comparison: 'exact_decoded_source', ...run(process.argv.slice(2)), native_booking_verified: false };
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.result === 'match' ? 0 : report.result === 'mismatch' ? 1 : 2;
