'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createGasVm,
  SHEET_ID,
  READ_KEY,
  ADMIN_KEY,
  SCRIPT_URL
} = require('./core-private-reader-writer-off.test.js');

const kkData = require('../api/kk-data.js');
const AdminSheetFallback = require('../server/admin-sheet-fallback.js');
const RentalDashboardCore = require('../server/rental-dashboard-core.js');
const AdminGuard = require('../api/kk-admin-guard.js');
const AdminProxy = require('../server/admin-proxy.js');
const RentalDashboardV6 = require('../api/kk-rental-dashboard-v6.js');
const IntelligenceHealth = require('../api/kk-intelligence-health.js');
const privateSheets = require('../server/lib/private-google-sheets.js');
const { RANGE_SPECS } = require('../server/core-private-range-contract.js');

const ENV_OFF = {
  KK_CORE_SHEET_REQUIRE_PRIVATE: '1',
  KK_CORE_PRIVATE_TRANSPORT: 'apps-script',
  GOOGLE_SHEET_ID: SHEET_ID,
  KK_ADMIN_SCRIPT_URL: SCRIPT_URL,
  KK_CORE_PRIVATE_READ_KEY: READ_KEY,
  KK_ADMIN_API_KEY: ADMIN_KEY,
  KK_RENTAL_CANONICAL_QUOTES: '0',
  KK_CORE_CANONICAL_QUOTE_PRIVATE_ENABLED: '0',
  KK_ADMIN_PIN: '9999',
  KK_CRM_SHEET_ID: 'synthetic-crm-sheet-id-0001'
};

function makeRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: '',
    setHeader(k, v) { headers[String(k).toLowerCase()] = String(v); },
    end(s) { this.body = String(s == null ? '' : s); }
  };
}

async function withEnvAndGas(patch, fn) {
  const savedEnv = Object.fromEntries(Object.keys(patch).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const vmEnv = createGasVm({ props: { KK_CANONICAL_RUNTIME_ENABLED: '0' } });
  const origFetch = global.fetch;
  global.fetch = vmEnv.syntheticFetch;
  try {
    return await fn(vmEnv);
  } finally {
    global.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('consumer 1/7: api/kk-data serves public events & packages through real GAS VM OFF and redacts internal tokens', async () => {
  await withEnvAndGas(ENV_OFF, async vmEnv => {
    for (const [sheet, range] of [
      ['08_Web_Ready', 'A4:K'],
      ['09_Web_Packages', 'A4:N'],
      ['09_Web_Packages', 'A4:M'],
      ['09_Web_Packages', 'A4:L']
    ]) {
      const res = makeRes();
      await kkData({ method: 'GET', query: { sheet, range } }, res);
      assert.equal(res.statusCode, 200, sheet + '!' + range + ' -> ' + res.body);
      assert.equal(res.headers['x-kk-sheet-source'], 'private-owner-apps-script');
      assert.doesNotMatch(res.body, /OWNER_LOCKED_INTERNAL_ONLY|INTERNAL_PRICE_AUDIT_TOKEN/);
    }
    assert.equal(vmEnv.counters.reads, 4);
    assert.equal(vmEnv.counters.writes, 0);
    assert.equal(vmEnv.counters.flush, 0);
    assert.equal(vmEnv.counters.locks, 0);
  });
});

test('consumer 2/7: server/admin-sheet-fallback fetches complete Admin snapshot through real GAS VM OFF', async () => {
  await withEnvAndGas(ENV_OFF, async vmEnv => {
    AdminSheetFallback.clearSnapshotCache();
    const snap = await AdminSheetFallback.buildSnapshotUncached({
      sheetId: SHEET_ID,
      env: ENV_OFF
    });
    assert.ok(snap && typeof snap === 'object');
    const body = snap.data || snap;
    assert.ok(Array.isArray(body.events) && body.events.length >= 1);
    assert.ok(Array.isArray(body.bookings) && body.bookings.length >= 1);
    assert.ok(Array.isArray(body.assets) && body.assets.length >= 1);
    assert.equal(vmEnv.counters.reads, 11);
    assert.equal(vmEnv.counters.writes, 0);
    assert.equal(vmEnv.counters.locks, 0);
  });
});

test('consumer 3/7 + customer-history direct helper: server/rental-dashboard-core reads analytics and CRM history through real GAS VM OFF (quote gate disabled)', async () => {
  await withEnvAndGas(ENV_OFF, async vmEnv => {
    const res = makeRes();
    await RentalDashboardCore({ method: 'POST', headers: { 'x-admin-pin': '9999' }, body: {} }, res);
    assert.equal(res.statusCode, 200, res.body);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.ok, true);
    assert.ok(parsed.data);

    const history = await RentalDashboardCore.readCustomerHistoryProjection(ENV_OFF);
    assert.equal(history.master.length, 1);
    assert.equal(history.archive.length, 1);
    assert.equal(history.master[0].booking_id, 'BK-001');
    assert.equal(history.archive[0].booking_id, 'BK-000');
    assert.equal(vmEnv.counters.reads, 4);
    assert.equal(vmEnv.counters.writes, 0);
    assert.equal(vmEnv.counters.locks, 0);
    assert.equal(vmEnv.counters.flush, 0);
  });
});

test('consumer 4/7: api/kk-admin-guard fetchLeanEventIndex reads 3 lean ranges through real GAS VM OFF', async () => {
  await withEnvAndGas(ENV_OFF, async vmEnv => {
    const idx = await AdminGuard._test.fetchLeanEventIndex(SHEET_ID);
    assert.equal(idx.events.length, 20);
    assert.equal(idx.expected, 20);
    assert.equal(idx.visibility_locks.length, 1);
    assert.equal(vmEnv.counters.reads, 3);
    assert.equal(vmEnv.counters.writes, 0);
    assert.equal(vmEnv.counters.locks, 0);
  });
});

test('consumer 5/7: server/admin-proxy checkPublicDiagnosticFeeds validates 3 feeds through real GAS VM OFF without upstream health call', async () => {
  await withEnvAndGas(ENV_OFF, async vmEnv => {
    const rows = await AdminProxy._test.checkPublicDiagnosticFeeds(SHEET_ID);
    assert.equal(rows.length, 3);
    assert.ok(rows.every(r => r.status === 'OK'), JSON.stringify(rows));
    assert.equal(vmEnv.counters.reads, 3);
    assert.equal(vmEnv.counters.writes, 0);
    assert.equal(vmEnv.counters.locks, 0);
  });
});

test('consumers 6/7 & 7/7: api/kk-rental-dashboard-v6 and api/kk-intelligence-health reconcile Core datasets through real GAS VM OFF without external CRM network', async () => {
  const origPrivateRead = privateSheets.readValues;
  // Stub ONLY the separate CRM sheet read (mirroring synthetic Core rows) so zero external network occurs.
  privateSheets.readValues = async ({ range }) => {
    const tab = String(range).split('!')[0];
    if (tab.includes('Rental_Dashboard_Data')) {
      return [
        RANGE_SPECS.find(s => s.sheet === '_Rental_Dashboard_Data').orderedHeaders.slice(),
        ['MASTER', 'BK-001', '2026-12-01', 'confirmed', 'EVT-20261220-TEST', 'KK Test Concert', '2026-12-20', 'phone:0812345678', 'Test Customer', '0812345678', 'LINE', 'phone_only', 'paid', '790', '2026-12'],
        ['ARCHIVE', 'BK-000', '2026-11-01', 'completed', 'EVT-20261110-OLD', 'Old Concert', '2026-11-10', 'phone:0812345678', 'Test Customer', '0812345678', 'LINE', 'phone_only', 'paid', '590', '2026-11']
      ];
    }
    if (tab.includes('Events')) {
      const h = RANGE_SPECS.find(s => s.dataset === 'events_analytics').orderedHeaders.slice();
      const row = ['EVT-20261220-TEST', 'KK Test Concert', '2026-12-20', 'Test Hall', '', 'open', 'TRUE', 'Public copy', 'OK'];
      while (row.length < h.length) row.push('');
      return [h, row.slice(0, h.length)];
    }
    const h = RANGE_SPECS.find(s => s.dataset === 'event_archive').orderedHeaders.slice();
    const row = ['2026-11-20', '5', 'EVT-20261110-OLD', 'Old Concert', '2026-11-10', 'Old Hall', '', 'closed', 'FALSE', '', 'OK'];
    while (row.length < h.length) row.push('');
    return [h, row.slice(0, h.length)];
  };
  try {
    await withEnvAndGas(ENV_OFF, async vmEnv => {
      const r6 = await RentalDashboardV6._test.reconcileRuntimeDatasets({
        coreSheetId: SHEET_ID,
        crmSheetId: ENV_OFF.KK_CRM_SHEET_ID,
        env: ENV_OFF
      });
      assert.equal(r6.ok, true, JSON.stringify(r6));
      const rHealth = await IntelligenceHealth._test.reconcileRuntimeDatasets({
        coreSheetId: SHEET_ID,
        crmSheetId: ENV_OFF.KK_CRM_SHEET_ID,
        env: ENV_OFF
      });
      assert.equal(rHealth.ok, true, JSON.stringify(rHealth));
      assert.equal(vmEnv.counters.reads, 4);
      assert.equal(vmEnv.counters.writes, 0);
      assert.equal(vmEnv.counters.locks, 0);
      assert.equal(vmEnv.counters.flush, 0);
    });
  } finally {
    privateSheets.readValues = origPrivateRead;
  }
});
