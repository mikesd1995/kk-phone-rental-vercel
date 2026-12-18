'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const healthHandler = require('../api/kk-intelligence-health');
const { isModelRetiredOnDate, filterActiveFleetPackages } = require('../server/kk-fleet-sunset-guard');

test('/api/health returns 200 with KK env flags and 405 on POST (via vercel.json rewrite to kk-intelligence-health)', async () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const rewrites = Array.isArray(vercelCfg.rewrites) ? vercelCfg.rewrites : [];
  assert.ok(
    rewrites.some(r => r && r.source === '/api/health' && r.destination === '/api/kk-intelligence-health?probe=health'),
    'vercel.json must rewrite /api/health to /api/kk-intelligence-health?probe=health to keep <= 10 Hobby API slots'
  );

  const makeRes = () => {
    const headers = {};
    let body = '';
    return {
      statusCode: 0,
      headers,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      end(chunk) { body = String(chunk || ''); },
      payload() { return JSON.parse(body || '{}'); }
    };
  };

  const getRes = makeRes();
  await healthHandler({ method: 'GET', url: '/api/kk-intelligence-health?probe=health', query: { probe: 'health' } }, getRes);
  const payload = getRes.payload();
  assert.equal(getRes.statusCode, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.service, 'kk-phone-rental');
  assert.match(getRes.headers['cache-control'], /\bno-store\b/);
  assert.equal(typeof payload.checks.supabaseConfigured, 'boolean');
  assert.equal(typeof payload.checks.privateSheetReaderConfigured, 'boolean');
  assert.equal(typeof payload.checks.adminScriptConfigured, 'boolean');
  assert.equal(typeof payload.checks.telegramConfigured, 'boolean');

  const postRes = makeRes();
  await healthHandler({ method: 'POST', url: '/api/kk-intelligence-health?probe=health', query: { probe: 'health' } }, postRes);
  assert.equal(postRes.statusCode, 405);
});

test('Fleet sunset guard allows VIVO_X300_PRO on 2026-12-31 and blocks >= 2027-01-01', () => {
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '2026-12-31'), false);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '31/12/2026'), false);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '2027-01-01'), true);
  assert.equal(isModelRetiredOnDate('VIVO_X300_PRO', '01/01/2027'), true);
  assert.equal(isModelRetiredOnDate('VIVO_X500_PRO_MAX', '2027-05-16'), false);

  const pkgs = [
    { model_group: 'VIVO_X300_PRO', price: 790 },
    { model_group: 'VIVO_X500_PRO_MAX', price: 1090 }
  ];
  assert.equal(filterActiveFleetPackages(pkgs, '2026-12-31').length, 2);
  assert.deepEqual(filterActiveFleetPackages(pkgs, '2027-01-01'), [{ model_group: 'VIVO_X500_PRO_MAX', price: 1090 }]);
});
