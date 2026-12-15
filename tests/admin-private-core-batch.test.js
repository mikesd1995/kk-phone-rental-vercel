'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const AdminFallback = require('../server/admin-sheet-fallback');
const CorePrivacy = require('../server/core-sheet-private-reader');
const { RANGE_SPECS } = require('../server/core-private-range-contract');

const SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const READ_KEY = 'A'.repeat(40);
const SCRIPT_URL = 'https://script.google.com/macros/s/AKfycb_SYNTHETIC_BATCH_TEST/exec';

function makeEnv() {
  return {
    GOOGLE_SHEET_ID: SHEET_ID,
    KK_CORE_SHEET_REQUIRE_PRIVATE: '1',
    KK_CORE_PRIVATE_TRANSPORT: 'apps-script',
    KK_ADMIN_SCRIPT_URL: SCRIPT_URL,
    KK_CORE_PRIVATE_READ_KEY: READ_KEY,
    KK_ADMIN_API_KEY: 'B'.repeat(40)
  };
}

function headerRowFor(sheet, range) {
  const spec = RANGE_SPECS.find(s => s.sheet === sheet && s.range === range);
  assert.ok(spec, `missing RANGE_SPEC for ${sheet}!${range}`);
  return spec.orderedHeaders.slice();
}

test('admin snapshot uses 3 balanced parallel privateCoreReadBatch calls covering all 11 Admin specs', async () => {
  const calls = [];
  const requestedSheets = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.action);
    assert.equal(body.action, 'privateCoreReadBatch');
    body.items.forEach(it => requestedSheets.push(it.sheet));
    return {
      ok: true,
      status: 200,
      url,
      headers: { get: () => null },
      json: async () => ({
        ok: true,
        data: {
          spreadsheet_id: SHEET_ID,
          items: body.items.map(it => ({
            spreadsheet_id: SHEET_ID,
            sheet: it.sheet,
            range: it.range,
            values: [headerRowFor(it.sheet, it.range)]
          }))
        }
      })
    };
  };
  const snap = await AdminFallback.buildSnapshotUncached({ sheetId: SHEET_ID, env: makeEnv(), fetchImpl });
  assert.deepEqual(calls, ['privateCoreReadBatch', 'privateCoreReadBatch', 'privateCoreReadBatch']);
  assert.equal(requestedSheets.length, Object.keys(AdminFallback.SPECS).length);
  assert.equal(snap.snapshot_source, 'direct-sheet-private-owner-apps-script-readonly-fallback');
  assert.deepEqual(snap.events, []);
  assert.deepEqual(snap.bookings, []);
});

test('CorePrivacy.readValuesBatch rejects out-of-allowlist range before hitting GAS', async () => {
  let called = 0;
  await assert.rejects(
    () => CorePrivacy.readValuesBatch({
      sheetId: SHEET_ID,
      items: [{ sheet: '00_Master_Booking', range: 'A1:ZZ999' }],
      env: makeEnv(),
      fetchImpl: async () => { called++; throw new Error('should not call'); }
    }),
    err => err && err.code === 'CORE_PRIVATE_RANGE_INVALID'
  );
  assert.equal(called, 0);
});

test('GAS kkApiPrivateCoreReadBatch_ reads both live stock feeds afresh after external edits and still caches reference tabs', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  let openCalls = 0;
  let stock = '1';
  const cacheStore = new Map();
  const sandbox = {
    console,
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => ({
          KK_CORE_PRIVATE_READ_ENABLED: '1',
          KK_CANONICAL_RUNTIME_ENABLED: '1',
          KK_CORE_PRIVATE_READ_KEY: READ_KEY,
          KK_CANONICAL_WORKBOOK_ID: SHEET_ID,
          KK_CANONICAL_VERIFIED_BINDING: '1dSxVSGm8GJvAxdCqacY7-lzT6IhbGC5cqcq0Wh9j1d3z4Hsz_Fhw4vL9:' + SHEET_ID
        }[k] || '')
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => cacheStore.get(k) || null,
        put: (k, v) => cacheStore.set(k, v),
        getAll: ks => Object.fromEntries(ks.filter(k => cacheStore.has(k)).map(k => [k, cacheStore.get(k)])),
        putAll: obj => Object.entries(obj).forEach(([k, v]) => cacheStore.set(k, v))
      })
    },
    Utilities: {
      computeDigest: (_alg, s) => Array.from(Buffer.from(s)),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      newBlob: d => ({ _d: d }),
      gzip: b => ({ getBytes: () => Buffer.from(b._d, 'utf8') }),
      ungzip: b => ({ getDataAsString: () => Buffer.from(b._d).toString('utf8') }),
      base64Encode: bytes => Buffer.from(bytes).toString('base64'),
      base64Decode: str => Buffer.from(str, 'base64'),
      formatDate: () => '09/12/2026'
    },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok' },
    ScriptApp: { getScriptId: () => '1dSxVSGm8GJvAxdCqacY7-lzT6IhbGC5cqcq0Wh9j1d3z4Hsz_Fhw4vL9' },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({ getId: () => SHEET_ID }),
      openById: id => {
        openCalls++;
        return {
          getId: () => id,
          getSheetByName: name => ({
            getLastRow: () => 5,
            getRange: () => ({
              getDisplayValues: () => [['hdr'], ['val']],
              getValues: () => [['hdr'], [name === '08_Web_Ready' || name === '09_Web_Packages' ? stock : 'val']]
            })
          })
        };
      }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const cacheableItems = [
    { sheet: '08_Web_Ready', range: 'A4:K' },
    { sheet: '09_Web_Packages', range: 'A4:N' }
  ];
  const r1 = sandbox.kkApiPrivateCoreReadBatch_({ coreSheetId: SHEET_ID, items: cacheableItems });
  assert.equal(r1.data.spreadsheet_id, SHEET_ID);
  assert.equal(r1.data.items.length, 2);
  assert.equal(openCalls, 1, 'cold batch opens workbook exactly once for multiple tabs');

  assert.equal(r1.data.items[0].values[1][0], '1');
  assert.equal(r1.data.items[1].values[1][0], '1');
  // Model an external Sheets API cancellation, without a GAS write/cache invalidation.
  stock = '2';
  const r2 = sandbox.kkApiPrivateCoreReadBatch_({ coreSheetId: SHEET_ID, items: cacheableItems });
  assert.equal(r2.data.items.length, 2);
  assert.equal(openCalls, 2, 'live stock batch reopens workbook once');
  assert.equal(r2.data.items[0].values[1][0], '2');
  assert.equal(r2.data.items[1].values[1][0], '2');
  assert.equal(sandbox.kkApiPrivateCoreRead_({ coreSheetId: SHEET_ID, sheet: '08_Web_Ready', range: 'A4:K' }).data.values[1][0], '2');
  assert.equal(openCalls, 3, 'single read also bypasses live stock cache');

  const adminItems = [
    { sheet: '01_Events', range: 'A4:I' },
    { sheet: '02_Assets', range: 'A4:G' },
    { sheet: '08_Web_Ready', range: 'A4:K' }
  ];
  const r3 = sandbox.kkApiPrivateCoreReadBatch_({ coreSheetId: SHEET_ID, items: adminItems });
  assert.equal(r3.data.items.length, 3);
  assert.equal(openCalls, 4, 'mixed batch opens workbook only once for uncached tabs');
  sandbox.kkApiPrivateCoreReadBatch_({ coreSheetId: SHEET_ID, items: adminItems.slice(0, 2) });
  assert.equal(openCalls, 4, 'reference-only warm batch stays cached');
});

test('GAS 00_Master_Booking bounds getDisplayValues to populated rows instead of 1000 formula rows', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  const requestedRanges = [];
  const sandbox = {
    console,
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => ({
          KK_CORE_PRIVATE_READ_ENABLED: '1',
          KK_CANONICAL_RUNTIME_ENABLED: '1',
          KK_CORE_PRIVATE_READ_KEY: READ_KEY,
          KK_CANONICAL_WORKBOOK_ID: SHEET_ID,
          KK_CANONICAL_VERIFIED_BINDING: '1dSxVSGm8GJvAxdCqacY7-lzT6IhbGC5cqcq0Wh9j1d3z4Hsz_Fhw4vL9:' + SHEET_ID
        }[k] || '')
      })
    },
    CacheService: { getScriptCache: () => ({ get: () => null, getAll: () => ({}), putAll: () => {} }) },
    Utilities: {
      computeDigest: (_alg, s) => Array.from(Buffer.from(s)),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      formatDate: () => '09/12/2026'
    },
    Session: { getScriptTimeZone: () => 'Asia/Bangkok' },
    ScriptApp: { getScriptId: () => '1dSxVSGm8GJvAxdCqacY7-lzT6IhbGC5cqcq0Wh9j1d3z4Hsz_Fhw4vL9' },
    SpreadsheetApp: {
      openById: id => ({
        getId: () => id,
        getSheetByName: () => ({
          getLastRow: () => 1000,
          getRange: a1 => {
            requestedRanges.push(a1);
            if (a1 === 'A4:D1000') {
              const rows = Array.from({ length: 997 }, () => ['', '', '', '']);
              rows[0] = ['booking_id', 'created_at', 'booking_status', 'event_id'];
              rows[117] = ['BK-20261220-003', '09/12/2026', 'confirmed', 'EVT-TEST'];
              return { getValues: () => rows };
            }
            return { getDisplayValues: () => [['booking_id'], ['BK-20261220-003']] };
          }
        })
      })
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const res = sandbox.kkApiPrivateCoreReadBatch_({
    coreSheetId: SHEET_ID,
    items: [{ sheet: '00_Master_Booking', range: 'A4:X' }]
  });
  assert.equal(res.data.items.length, 1);
  assert.deepEqual(requestedRanges, ['A4:D1000', 'A4:X121']);
});

test('rental-dashboard-core coreCsvBatch uses one private readCsvBatch RPC for 3 analytics sheets', async () => {
  const RentalCore = require('../server/rental-dashboard-core.js');
  const origReadCsvBatch = CorePrivacy.readCsvBatch;
  const calls = [];
  CorePrivacy.readCsvBatch = async ({ sheetId, items }) => {
    calls.push({ sheetId, items });
    return items.map(it => `${it.sheet}\n1`);
  };
  try {
    const out = await RentalCore._test.coreCsvBatch(SHEET_ID, [
      { sheet: '_Rental_Dashboard_Data', range: 'A1:O' },
      { sheet: '01_Events', range: 'A4:Z' },
      { sheet: '13_Event_Archive', range: 'A1:Z' }
    ], makeEnv());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].items.length, 3);
    assert.deepEqual(out, ['_Rental_Dashboard_Data\n1', '01_Events\n1', '13_Event_Archive\n1']);
  } finally {
    CorePrivacy.readCsvBatch = origReadCsvBatch;
  }
});
