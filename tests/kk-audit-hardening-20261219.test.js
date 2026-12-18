'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const healthHandler = require('../api/health');
const { isModelRetiredOnDate, filterActiveFleetPackages } = require('../server/kk-fleet-sunset-guard');

test('/api/health returns 200 with KK env flags and 405 on POST', () => {
  const headers = {};
  let statusCode = 0;
  let payload = null;
  const res = {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(code) { statusCode = code; return this; },
    json(obj) { payload = obj; return this; }
  };

  healthHandler({ method: 'GET' }, res);
  assert.equal(statusCode, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.service, 'kk-phone-rental');
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(typeof payload.checks.supabaseConfigured, 'boolean');
  assert.equal(typeof payload.checks.privateSheetReaderConfigured, 'boolean');
  assert.equal(typeof payload.checks.adminScriptConfigured, 'boolean');
  assert.equal(typeof payload.checks.telegramConfigured, 'boolean');

  healthHandler({ method: 'POST' }, res);
  assert.equal(statusCode, 405);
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

test('vercel.json is valid JSON and does not set no-store on root /', () => {
  if (!fs.existsSync('vercel.json')) return;
  const cfg = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  for (const rule of (cfg.headers || [])) {
    if (rule.source === '/' || rule.source === '/index.html') {
      for (const h of (rule.headers || [])) {
        if (/^cache-control$/i.test(h.key)) {
          assert.doesNotMatch(h.value, /no-store/i);
        }
      }
    }
  }
});
