'use strict';

// Regression: OWNER_RETIRE_X300_20261208 (live 02_Assets!F5) retires vivo X300 Pro
// after 2026-12-31. Last rental date is 2026-12-31; non-rentable from 2027-01-01.
// Historical & Dec 2026 bookings and X500 Pro Max inventory must remain untouched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

function extract(name) {
  const begin = source.indexOf('function ' + name + '(');
  assert.ok(begin !== -1, 'function missing: ' + name);
  const end = source.indexOf('\n}\n', begin);
  assert.ok(end !== -1, 'function body not closed: ' + name);
  return source.slice(begin, end + 2);
}

function makeBuilders() {
  const sandbox = {
    kkDateKey_: v => String(v).replace(/-/g, ''),
    kkFormulaLensAssetCount_: row => 'LENS_STOCK_' + row,
    kkFormulaLensBookedCount_: row => 'LENS_HOLDS_' + row
  };
  vm.runInNewContext(
    [
      extract('kkPhone004StartDay_'),
      extract('kkX300RetireDay_'),
      extract('kkAssetDateEligible_'),
      extract('kkFormulaActiveBookingCount_'),
      extract('kkFormulaPhoneRawCount_'),
      extract('kkFormulaWebPackageAvailable_'),
      extract('kkWebPackageTemplateFormula_'),
      extract('kkFormulaWebPackageStatus_')
    ].join('\n\n'),
    sandbox,
    { timeout: 1000 }
  );
  return sandbox;
}

test('X300 retirement cutoff is exactly 2027-01-01 (31 Dec 2026 eligible, 1 Jan 2027 retired)', () => {
  const { kkX300RetireDay_, kkAssetDateEligible_ } = makeBuilders();
  assert.equal(kkX300RetireDay_(), 20270101);
  assert.equal(kkAssetDateEligible_('PHONE-001', 'phone', '2026-12-30'), true);
  assert.equal(kkAssetDateEligible_('PHONE-001', 'phone', '2026-12-31'), true);
  assert.equal(kkAssetDateEligible_('PHONE-001', 'phone', '2027-01-01'), false);
  assert.equal(kkAssetDateEligible_('PHONE-001', 'phone', '2027-01-16'), false);
  // X500 Pro Max units are unaffected by X300 retirement
  assert.equal(kkAssetDateEligible_('PHONE-003', 'phone', '2027-01-16'), true);
  assert.equal(kkAssetDateEligible_('PHONE-004', 'phone', '2027-01-16'), true);
});

test('Web Packages stock and status formulas retire VIVO_X300_PRO from 2027-01-01 without affecting X500', () => {
  const { kkFormulaPhoneRawCount_, kkFormulaWebPackageAvailable_, kkFormulaWebPackageStatus_ } = makeBuilders();
  const raw = kkFormulaPhoneRawCount_(3500);
  assert.match(raw, /D3500="VIVO_X300_PRO"/);
  assert.match(raw, /VALUE\(MID\(B3500,5,8\)\),0\)>=20270101/);
  assert.ok(raw.indexOf('20270101') < raw.indexOf("COUNTIFS('00_Master_Booking'"));

  const clamped = kkFormulaWebPackageAvailable_(3500, false);
  assert.match(clamped, /VIVO_X300_PRO/);
  assert.match(clamped, />=20270101/);

  const status = kkFormulaWebPackageStatus_(3500);
  assert.match(status, /AND\(D3500="VIVO_X300_PRO",IFERROR\(VALUE\(MID\(B3500,5,8\)\),0\)>=20270101\)/);
  assert.match(status, /"hidden"/);
});
