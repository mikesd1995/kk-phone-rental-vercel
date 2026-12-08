'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { RANGE_SPECS } = require('../server/core-private-range-contract.js');
const Core = require('../server/core-sheet-private-reader.js');
const Preflight = require('../scripts/core-private-cutover-preflight.cjs');

const CODE_GS_PATH = path.join(__dirname, '../apps-script/Code.gs');
const SHEET_ID = 'synthetic-canonical-sheet-off-0001';
const SCRIPT_ID = 'synthetic-canonical-script-off-0001';
const READ_KEY = 'r'.repeat(48);
const ADMIN_KEY = 'a'.repeat(48);
const SCRIPT_URL = 'https://script.google.com/macros/s/synthetic_off_0001/exec';

function buildSheetRow(spec) {
  const header = Array.from(spec.orderedHeaders);
  if (spec.sheet === '01_Events') {
    const row = ['EVT-20261220-TEST', 'KK Test Concert', '2026-12-20', 'Test Hall', '', 'open', 'TRUE', 'Public copy', 'OK'];
    while (row.length < header.length) row.push('');
    return [header, row.slice(0, header.length)];
  }
  if (spec.sheet === '08_Web_Ready') {
    const rows = [header];
    for (let i = 1; i <= 20; i++) {
      const id = 'EVT-202612' + String(i).padStart(2, '0') + '-TEST';
      const note = i === 1 ? 'Normal note OWNER_LOCKED_INTERNAL_ONLY' : 'Normal note';
      rows.push([id, 'KK Test Concert ' + i, String(i).padStart(2, '0') + '/12/2026', 'Test Hall', '', note, '2', '1', 'เปิดจอง', 'show', 'จองเลย'].slice(0, header.length));
    }
    return rows;
  }
  if (spec.sheet === '09_Web_Packages') {
    const row = ['PKG-1', 'EVT-20261220-TEST', 'phone_only', 'S25U', 'Galaxy S25 Ultra', '', '', '790', '2', 'open', '1', 'พร้อมส่ง INTERNAL_PRICE_AUDIT_TOKEN', '2', 'คอนเสิร์ต'];
    return [header, row.slice(0, header.length)];
  }
  if (spec.sheet === '10_Admin_Health_Check') {
    return [header, ['Source Count — Events', '20', 'OK', ''].slice(0, header.length)];
  }
  if (spec.sheet === '18_Event_Visibility_Locks') {
    const row = ['LOCK-1', 'EVT-20261220-TEST', 'KK Test Concert', '2026-12-20', 'Test Hall', 'kk-test-concert|2026-12-20', 'OPEN', '', '2026-12-01', '2026-12-01', 'owner', 'FALSE', 'fixture', ''];
    return [header, row.slice(0, header.length)];
  }
  if (spec.sheet === '_Rental_Dashboard_Data') {
    return [
      header,
      ['MASTER', 'BK-001', '2026-12-01', 'confirmed', 'EVT-20261220-TEST', 'KK Test Concert', '2026-12-20', 'phone:0812345678', 'Test Customer', '0812345678', 'LINE', 'phone_only', 'paid', '790', '2026-12'],
      ['ARCHIVE', 'BK-000', '2026-11-01', 'completed', 'EVT-20261110-OLD', 'Old Concert', '2026-11-10', 'phone:0812345678', 'Test Customer', '0812345678', 'LINE', 'phone_only', 'paid', '590', '2026-11']
    ];
  }
  if (spec.sheet === '13_Event_Archive') {
    const row = ['2026-11-20', '5', 'EVT-20261110-OLD', 'Old Concert', '2026-11-10', 'Old Hall', '', 'closed', 'FALSE', '', 'OK'];
    while (row.length < header.length) row.push('');
    return [header, row.slice(0, header.length)];
  }
  if (spec.sheet === '00_Master_Booking') {
    const row = ['BK-001', '2026-12-01', 'confirmed', 'EVT-20261220-TEST', 'Test Customer', 'U1234567890abcdef', '0812345678', 'LINE', 'phone_only', 'PH-01', '', '10:00', '22:00', 'paid', '790', 'pending', 'pending', '', '0', '', 'KK Test Concert', '2026-12-20', 'CUST-1', '790'];
    return [header, row.slice(0, header.length)];
  }
  if (spec.sheet === '02_Assets') {
    return [header, ['PH-01', 'phone', 'S25U', 'SN-001', 'active', '', 'TRUE'].slice(0, header.length)];
  }
  if (spec.sheet === '03_Packages') {
    return [header, ['TPL-1', 'S25U', 'phone_only', '', '790', 'Galaxy S25 Ultra', '', 'TRUE', '1', 'คอนเสิร์ต'].slice(0, header.length)];
  }
  if (spec.sheet === '04_Event_Overrides') {
    return [header, ['EVT-20261220-TEST', 'TPL-1', '790', 'TRUE', '', '1', ''].slice(0, header.length)];
  }
  if (spec.sheet === '11_Customer_Stats') {
    return [header, ['phone:0812345678', 'Test Customer', 'U1234567890abcdef', '0812345678', '2', '2026-11-10', '2026-12-20', 'KK Test Concert'].slice(0, header.length)];
  }
  if (spec.sheet === 'Model_Master') {
    return [header, ['S25U', 'Galaxy S25 Ultra', 'phone', 'TRUE', ''].slice(0, header.length)];
  }
  return [header, header.map((_, i) => 'val_' + i)];
}

function createGasVm(opts = {}) {
  const source = fs.readFileSync(CODE_GS_PATH, 'utf8');
  const script = new vm.Script(source, { filename: 'Code.gs' });
  const props = {
    KK_CANONICAL_RUNTIME_ENABLED: '0',
    KK_CANONICAL_WORKBOOK_ID: SHEET_ID,
    KK_CANONICAL_VERIFIED_BINDING: SCRIPT_ID + ':' + SHEET_ID,
    KK_CORE_PRIVATE_READ_ENABLED: '1',
    KK_CORE_PRIVATE_READ_KEY: READ_KEY,
    KK_ADMIN_API_KEY: ADMIN_KEY,
    ...opts.props
  };
  const counters = {
    open: 0,
    reads: 0,
    writes: 0,
    flush: 0,
    locks: 0,
    propsWrites: 0,
    logs: 0
  };
  const sheetMap = new Map();
  for (const spec of RANGE_SPECS) {
    if (!sheetMap.has(spec.sheet)) {
      sheetMap.set(spec.sheet, buildSheetRow(spec));
    }
  }
  const workbook = {
    getId: () => opts.openedId || SHEET_ID,
    getSheetByName(name) {
      if (opts.missingSheet === name) return null;
      const baseSpec = RANGE_SPECS.find(s => s.sheet === name);
      if (!baseSpec) return null;
      return {
        getLastRow: () => opts.lastRow !== undefined ? opts.lastRow : 6,
        getRange(a1) {
          counters.reads++;
          const m = String(a1).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
          const endCol = m ? m[3] : '';
          const colNum = s => s.split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0);
          const width = m ? (colNum(endCol) - colNum(m[1]) + 1) : baseSpec.width;
          const matchingSpec = RANGE_SPECS.find(s => s.sheet === name && s.width === width) || baseSpec;
          const rows = buildSheetRow(matchingSpec);
          return {
            getDisplayValues: () => rows.map(r => r.slice(0, width)),
            setValues() { counters.writes++; throw new Error('UNEXPECTED_WRITE'); },
            setValue() { counters.writes++; throw new Error('UNEXPECTED_WRITE'); }
          };
        },
        appendRow() { counters.writes++; throw new Error('UNEXPECTED_APPEND'); }
      };
    },
    insertSheet() { counters.writes++; throw new Error('UNEXPECTED_INSERT_SHEET'); }
  };
  const properties = {
    getProperty: k => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
    setProperty(k, v) { counters.propsWrites++; props[k] = v; },
    deleteProperty(k) { counters.propsWrites++; delete props[k]; }
  };
  const context = vm.createContext({
    PropertiesService: {
      getScriptProperties: () => properties,
      getDocumentProperties() { throw new Error('document properties unavailable in web app'); }
    },
    ScriptApp: { getScriptId: () => opts.scriptId || SCRIPT_ID },
    SpreadsheetApp: {
      getActive() { throw new Error('no active spreadsheet'); },
      getActiveSpreadsheet() { throw new Error('no active spreadsheet in web app'); },
      openById(id) {
        counters.open++;
        if (opts.openFails) throw new Error('synthetic open error');
        return workbook;
      },
      flush() { counters.flush++; }
    },
    LockService: {
      getDocumentLock() { counters.locks++; throw new Error('document lock unavailable'); },
      getScriptLock() { counters.locks++; throw new Error('script lock must not be acquired on private read'); }
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput(value) { return { value, setMimeType() { return this; } }; }
    },
    Logger: { log() { counters.logs++; } }
  });
  script.runInContext(context, { timeout: 2000 });
  function post(payload) {
    return JSON.parse(context.doPost({ postData: { contents: JSON.stringify(payload) } }).value);
  }
  function syntheticFetch(url, options) {
    if (url !== SCRIPT_URL) {
      return Promise.reject(new Error('BLOCKED_NON_CANONICAL_NETWORK'));
    }
    assert.equal(options.method, 'POST');
    const parsed = post(JSON.parse(options.body));
    return Promise.resolve({
      ok: true,
      status: 200,
      url: 'https://script.googleusercontent.com/macros/echo',
      json: async () => parsed
    });
  }
  return { context, props, counters, post, syntheticFetch };
}

if (require.main === module) {
test('real GAS VM allows all 19 exact privateCoreRead pairs when canonical writer runtime is OFF (0)', async () => {
  const vmEnv = createGasVm({ props: { KK_CANONICAL_RUNTIME_ENABLED: '0' } });
  const env = {
    KK_CORE_SHEET_REQUIRE_PRIVATE: '1',
    KK_CORE_PRIVATE_TRANSPORT: 'apps-script',
    GOOGLE_SHEET_ID: SHEET_ID,
    KK_ADMIN_SCRIPT_URL: SCRIPT_URL,
    KK_CORE_PRIVATE_READ_KEY: READ_KEY,
    KK_ADMIN_API_KEY: ADMIN_KEY
  };
  const origFetch = global.fetch;
  global.fetch = vmEnv.syntheticFetch;
  try {
    const out = await Preflight.probe({ env });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.datasets_checked, 19);
    assert.equal(out.passed, 19);
    assert.equal(out.failed, 0);
    assert.equal(vmEnv.counters.reads, 19);
    assert.equal(vmEnv.counters.writes, 0);
    assert.equal(vmEnv.counters.flush, 0);
    assert.equal(vmEnv.counters.locks, 0);
    assert.equal(vmEnv.counters.propsWrites, 0);
  } finally {
    global.fetch = origFetch;
  }
});

test('real GAS VM allows privateCoreRead when canonical runtime is ON (1) and rejects malformed/missing runtime flags before opening workbook', () => {
  const onVm = createGasVm({ props: { KK_CANONICAL_RUNTIME_ENABLED: '1' } });
  const okRes = onVm.post({
    action: 'privateCoreRead',
    readKey: READ_KEY,
    coreSheetId: SHEET_ID,
    sheet: '08_Web_Ready',
    range: 'A4:K'
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.spreadsheet_id, SHEET_ID);
  assert.equal(onVm.counters.writes, 0);
  assert.equal(onVm.counters.flush, 0);

  for (const badFlag of ['', null, undefined, 'true', 'false', 'yes', '2', ' 0', '0 ', '1 ']) {
    const badVm = createGasVm({ props: { KK_CANONICAL_RUNTIME_ENABLED: badFlag } });
    const res = badVm.post({
      action: 'privateCoreRead',
      readKey: READ_KEY,
      coreSheetId: SHEET_ID,
      sheet: '08_Web_Ready',
      range: 'A4:K'
    });
    assert.equal(res.ok, false, 'must deny malformed runtime flag: ' + String(badFlag));
    assert.equal(res.error_code, 'PRIVATE_CORE_READ_UNAVAILABLE');
    assert.equal(badVm.counters.open, 0, 'must fail before opening workbook for flag: ' + String(badFlag));
    assert.equal(badVm.counters.reads, 0);
    assert.equal(badVm.counters.writes, 0);
    assert.equal(badVm.counters.locks, 0);
  }
});

test('real GAS VM blocks all writers, preflight, and locks when canonical runtime is OFF (0), even when private reader is enabled', () => {
  const offVm = createGasVm({ props: { KK_CANONICAL_RUNTIME_ENABLED: '0', KK_CORE_PRIVATE_READ_ENABLED: '1' } });
  for (const action of ['snapshot', 'phase1Health', 'createBooking', 'createLineBookingPending', 'decideLineBookingPending', 'updateEvent', 'cleanupOldData']) {
    const res = offVm.post({ action, apiKey: ADMIN_KEY });
    assert.equal(res.ok, false, action + ' must fail when runtime is OFF');
  }
  assert.throws(() => offVm.context.kkCanonicalWorkbook_(), /CANONICAL_RUNTIME_DISABLED/);
  assert.throws(() => offVm.context.kkAcquireDocumentLock_('writer', 2000), /CANONICAL_RUNTIME_DISABLED/);
  assert.throws(() => offVm.context.kkTryDocumentLock_('bg', 2000), /CANONICAL_RUNTIME_DISABLED/);
  assert.equal(offVm.counters.open, 0);
  assert.equal(offVm.counters.writes, 0);
  assert.equal(offVm.counters.locks, 0);
  assert.equal(offVm.counters.flush, 0);
});

test('real GAS VM denies disabled read flag, wrong key, bad owner binding, spoofed coreSheetId, and unapproved range BEFORE opening workbook', () => {
  const cases = [
    { name: 'read flag OFF', opts: { props: { KK_CORE_PRIVATE_READ_ENABLED: '0' } }, payload: {} },
    { name: 'read flag empty', opts: { props: { KK_CORE_PRIVATE_READ_ENABLED: '' } }, payload: {} },
    { name: 'empty readKey', opts: {}, payload: { readKey: '' } },
    { name: 'whitespace readKey', opts: {}, payload: { readKey: ' ' + READ_KEY } },
    { name: 'truncated readKey', opts: {}, payload: { readKey: READ_KEY.slice(0, 16) } },
    { name: 'admin key supplied as readKey', opts: {}, payload: { readKey: ADMIN_KEY } },
    { name: 'missing owner binding', opts: { props: { KK_CANONICAL_VERIFIED_BINDING: '' } }, payload: {} },
    { name: 'script ID mismatch', opts: { scriptId: 'wrong-script-id-000000000001' }, payload: {} },
    { name: 'spoofed coreSheetId', opts: {}, payload: { coreSheetId: 'foreign-sheet-id-00000000001' } },
    { name: 'unapproved range', opts: {}, payload: { sheet: '00_Master_Booking', range: 'A1:Z' } },
    { name: 'unapproved sheet', opts: {}, payload: { sheet: '99_Secret_Tab', range: 'A1:Z' } }
  ];
  for (const c of cases) {
    const vmEnv = createGasVm(c.opts);
    const res = vmEnv.post({
      action: 'privateCoreRead',
      readKey: READ_KEY,
      coreSheetId: SHEET_ID,
      sheet: '08_Web_Ready',
      range: 'A4:K',
      ...c.payload
    });
    assert.equal(res.ok, false, c.name);
    assert.equal(res.error_code, 'PRIVATE_CORE_READ_UNAVAILABLE', c.name);
    assert.equal(vmEnv.counters.open, 0, c.name + ' must deny before SpreadsheetApp.openById');
    assert.equal(vmEnv.counters.reads, 0, c.name);
    assert.equal(vmEnv.counters.writes, 0, c.name);
    assert.equal(vmEnv.counters.flush, 0, c.name);
  }

  // Returned workbook ID mismatch check after openById
  const mismatchVm = createGasVm({ openedId: 'unexpected-returned-sheet-id-01' });
  const mismatchRes = mismatchVm.post({
    action: 'privateCoreRead',
    readKey: READ_KEY,
    coreSheetId: SHEET_ID,
    sheet: '08_Web_Ready',
    range: 'A4:K'
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.error_code, 'PRIVATE_CORE_READ_UNAVAILABLE');
  assert.equal(mismatchVm.counters.open, 1);
  assert.equal(mismatchVm.counters.reads, 0);
  assert.doesNotMatch(JSON.stringify(mismatchRes), /synthetic-canonical|unexpected-returned/);
});
}

module.exports = { createGasVm, SHEET_ID, SCRIPT_ID, READ_KEY, ADMIN_KEY, SCRIPT_URL };
