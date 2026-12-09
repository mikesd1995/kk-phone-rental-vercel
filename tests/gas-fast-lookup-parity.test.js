'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

function extractFn(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'function not found: ' + name);
  const next = source.indexOf('\nfunction ', start + 1);
  return source.slice(start, next > start ? next : undefined);
}

function makeTextFinderSheet(rows) {
  let fullRangeReads = 0;
  let targetedReads = 0;
  function makeRange(row, col, numRows, numCols) {
    return {
      getValues() {
        if (numRows > 50) fullRangeReads++;
        else targetedReads++;
        return Array.from({ length: numRows }, (_, i) =>
          Array.from({ length: numCols }, (_, j) => (rows[row - 1 + i] && rows[row - 1 + i][col - 1 + j]) ?? '')
        );
      },
      createTextFinder(query) {
        let entire = false, exactCase = false;
        const finder = {
          matchEntireCell(v) { entire = Boolean(v); return finder; },
          matchCase(v) { exactCase = Boolean(v); return finder; },
          matchFormulaText() { return finder; },
          findAll() {
            const out = [];
            for (let i = 0; i < numRows; i++) {
              const r = row + i;
              for (let j = 0; j < numCols; j++) {
                const raw = String((rows[r - 1] && rows[r - 1][col - 1 + j]) ?? '');
                const a = exactCase ? raw : raw.toLowerCase();
                const b = exactCase ? String(query) : String(query).toLowerCase();
                if (entire ? a === b : a.includes(b)) out.push({ getRow: () => r });
              }
            }
            return out;
          }
        };
        return finder;
      }
    };
  }
  return {
    rows,
    getLastRow() { return rows.length; },
    getMaxRows() { return Math.max(rows.length, 100); },
    createTextFinder(q) { return makeRange(1, 1, rows.length, 1).createTextFinder(q); },
    getRange(r, c, h = 1, w = 1) { return makeRange(r, c, h, w); },
    stats() { return { fullRangeReads, targetedReads }; }
  };
}

test('TextFinder fast path reads only matching event packages instead of scanning 3800+ rows', () => {
  const pkgRows = Array.from({ length: 4 }, () => Array(14).fill(''));
  for (let i = 0; i < 600; i++) {
    const eid = 'EVT-20270101-FILLER-' + i;
    pkgRows.push([eid + '-TPL-1', eid, 'phone_only', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max', 'NONE', '', 1290, 2, 'available', 1, '', 2, '']);
  }
  const targetEvent = 'EVT-20270227-TAEYEON';
  pkgRows.push([targetEvent + '-TPL-X500', targetEvent, 'phone_only', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max', 'NONE', '', 1290, 2, 'available', 1, '', 2, '']);
  pkgRows.push([targetEvent + '-TPL-G2', targetEvent, 'phone_lens_bundle', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max', 'G2', '', 1590, 0, 'hidden', 2, '', 0, '']);

  const eventsRows = Array.from({ length: 4 }, () => Array(9).fill(''));
  eventsRows.push([targetEvent, 'TAEYEON', '2027-02-27', 'IMPACT', '', 'open', true, '', 'OK']);

  const bookingRows = Array.from({ length: 4 }, () => Array(20).fill(''));
  bookingRows.push(['BK-20270227-001', '', 'pending', targetEvent, 'Test', 'U' + 'a'.repeat(32)]);

  const sheets = {
    '09_Web_Packages': makeTextFinderSheet(pkgRows),
    '01_Events': makeTextFinderSheet(eventsRows),
    '00_Master_Booking': makeTextFinderSheet(bookingRows)
  };
  const ctx = {
    KK: { events: '01_Events', webPackages: '09_Web_Packages', bookings: '00_Master_Booking' },
    kkSheet_: name => sheets[name],
    kkIsTrue_: v => v === true || String(v).toUpperCase() === 'TRUE',
    kkIsRetiredG2LensGroup_: g => String(g || '').toUpperCase() === 'G2',
    kkBlank_: v => v === '' || v === null || v === undefined,
    kkRowBlank_: r => r.every(v => v === '' || v === null || v === undefined),
    kkGetValues_: () => { throw new Error('Should not fall back to full scan when TextFinder is available'); }
  };
  vm.createContext(ctx);
  for (const fn of ['kkGetEventById_', 'kkApiWebPackageRows_', 'kkTemplateIdFromWebPackageId_', 'kkNormalizeTemplateIdForEvent_', 'kkIsWebPackageBookable_', 'kkAssertWebPackageBookable_', 'kkFindBookingRow_', 'kkEmptyRows_']) {
    vm.runInContext(extractFn(fn), ctx);
  }

  const ev = ctx.kkGetEventById_(targetEvent);
  assert.equal(ev.event_name, 'TAEYEON');
  assert.throws(() => ctx.kkGetEventById_('EVT-MISSING'), /Event not found/);

  const row = ctx.kkAssertWebPackageBookable_(targetEvent, 'TPL-X500');
  assert.equal(row.price, 1290);
  assert.equal(sheets['09_Web_Packages'].stats().fullRangeReads, 0, 'must NOT read all 600+ rows');
  assert.equal(sheets['09_Web_Packages'].stats().targetedReads, 1, 'must read only the event contiguous block');

  assert.equal(ctx.kkFindBookingRow_('', 'BK-20270227-001'), 5);
  assert.throws(() => ctx.kkFindBookingRow_('', 'BK-UNKNOWN'), /Booking not found/);

  // Duplicate ID must still fail closed.
  bookingRows.push(['BK-20270227-001', '', 'pending', targetEvent]);
  assert.throws(() => ctx.kkFindBookingRow_('', 'BK-20270227-001'), /Duplicate booking_id/);

  // kkEmptyRows_ with filled key column reads only column 4 (1 targeted read, 0 wide 19-col reads).
  const beforeReads = sheets['00_Master_Booking'].stats().targetedReads;
  const emptyRows = ctx.kkEmptyRows_('00_Master_Booking', 4, 5, 2, 19, 1);
  assert.equal(emptyRows[0], 7);
  assert.equal(sheets['00_Master_Booking'].stats().targetedReads - beforeReads, 1);
});

test('kkLineInitialOutboxFindMany_ reads adjacent pair in one batch and rejects duplicates', () => {
  const outboxRows = [
    ['outbox_id', 'booking_id', 'kind', 'state', 'claim_key', 'provider_message_id', 'provider_request_id', 'recipient', 'request_id', 'context_json', 'context_hash', 'message_hash', 'updated_at', 'created_at'],
    ['ID-1', 'BK-1', 'OWNER_APPROVAL_PUSH', 'READY', '', '', '', 'U' + 'a'.repeat(32), 'line:' + 'a'.repeat(48), '{}', 'h', '', '', ''],
    ['ID-2', 'BK-1', 'CUSTOMER_PENDING_REPLY', 'READY', '', '', '', 'U' + 'b'.repeat(32), 'line:' + 'a'.repeat(48), '{}', 'h', '', '', '']
  ];
  const sh = makeTextFinderSheet(outboxRows);
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(extractFn('kkLineInitialOutboxFindMany_'), ctx);
  const pair = ctx.kkLineInitialOutboxFindMany_(sh, ['ID-1', 'ID-2']);
  assert.equal(pair[0].row, 2);
  assert.equal(pair[1].row, 3);
  assert.equal(pair[0].cells[2], 'OWNER_APPROVAL_PUSH');
  assert.equal(pair[1].cells[2], 'CUSTOMER_PENDING_REPLY');
  // 1 read for col A scan + 1 batch read for rows 2..3 = 2 total reads (instead of 4).
  assert.equal(sh.stats().targetedReads, 2);

  outboxRows.push(outboxRows[1].slice());
  assert.throws(() => ctx.kkLineInitialOutboxFindMany_(sh, ['ID-1', 'ID-2']), /LINE_INITIAL_OUTBOX_DUPLICATE_ID/);
});
