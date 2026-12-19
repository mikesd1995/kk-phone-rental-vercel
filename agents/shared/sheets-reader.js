'use strict';

// Read-only Private Core Sheet Reader wrapper for KK Agents OS.
// Enforces AGENTS_OS_BLUEPRINT.md §1 Rule 4 (Least Privilege & Strict Data Firewall):
//   - Public/growth/sales roles may read ONLY whitelisted public operational tabs.
//   - Copilot/ops/sre roles may read whitelisted internal operational tabs (read-only).
//   - Private/non-rental tabs are unconditionally denied.

const CorePrivacy = require('../../server/core-sheet-private-reader.js');

const DEFAULT_CORE_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';

const TAB_RANGES = Object.freeze({
  '08_Web_Ready': 'A4:K',
  '09_Web_Packages': 'A4:N',
  '00_Master_Booking': 'A4:X',
  '02_Assets': 'A4:G',
  '10_Admin_Health_Check': 'A4:D',
  '01_Events': 'A4:I',
  '03_Packages': 'A4:J'
});

const PUBLIC_ALLOWED_TABS = Object.freeze(new Set([
  '08_Web_Ready',
  '09_Web_Packages'
]));

const INTERNAL_ALLOWED_TABS = Object.freeze(new Set([
  '08_Web_Ready',
  '09_Web_Packages',
  '00_Master_Booking',
  '02_Assets',
  '10_Admin_Health_Check',
  '01_Events',
  '03_Packages'
]));

const PUBLIC_ROLES = Object.freeze(new Set(['public', 'growth', 'sales', 'storefront']));
const INTERNAL_ROLES = Object.freeze(new Set(['copilot', 'ops', 'sre', 'command']));

function text(value) {
  return String(value == null ? '' : value).trim();
}

function assertTabAllowed(sheet, role = 'public') {
  const tab = text(sheet);
  const normalizedRole = text(role).toLowerCase() || 'public';
  if (PUBLIC_ROLES.has(normalizedRole)) {
    if (!PUBLIC_ALLOWED_TABS.has(tab)) {
      throw Object.assign(new Error(`Sheet firewall denied tab "${tab}" for role "${normalizedRole}"`), {
        code: 'SHEET_FIREWALL_DENIED',
        sheet: tab,
        role: normalizedRole
      });
    }
    return TAB_RANGES[tab];
  }
  if (INTERNAL_ROLES.has(normalizedRole)) {
    if (!INTERNAL_ALLOWED_TABS.has(tab)) {
      throw Object.assign(new Error(`Sheet firewall denied non-whitelisted tab "${tab}"`), {
        code: 'SHEET_FIREWALL_DENIED',
        sheet: tab,
        role: normalizedRole
      });
    }
    return TAB_RANGES[tab];
  }
  throw Object.assign(new Error(`Unknown sheet reader role "${normalizedRole}"`), {
    code: 'SHEET_FIREWALL_INVALID_ROLE',
    role: normalizedRole
  });
}

function rowsToObjects(values) {
  if (!Array.isArray(values) || values.length < 2) return [];
  const headers = values[0].map(h => text(h));
  const out = [];
  for (let i = 1; i < values.length; i += 1) {
    const row = values[i];
    if (!Array.isArray(row) || row.every(cell => !text(cell))) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      if (!headers[c]) continue;
      obj[headers[c]] = row[c] == null ? '' : String(row[c]);
    }
    out.push(obj);
  }
  return out;
}

function createSheetsReader(options = {}) {
  const env = options.env || process.env;
  const role = text(options.role || 'public').toLowerCase();
  const sheetId = text(options.sheetId || env.GOOGLE_SHEET_ID || DEFAULT_CORE_SHEET_ID);
  const coreReader = options.coreReader || CorePrivacy;

  async function readTabValues(sheet) {
    const range = assertTabAllowed(sheet, role);
    return coreReader.readValues({ sheetId, sheet: text(sheet), range, env });
  }

  async function readTabObjects(sheet) {
    const values = await readTabValues(sheet);
    return rowsToObjects(values);
  }

  return {
    role,
    sheetId,
    readTabValues,
    readTabObjects,
    readWebReady: () => readTabObjects('08_Web_Ready'),
    readWebPackages: () => readTabObjects('09_Web_Packages'),
    readMasterBookings: () => readTabObjects('00_Master_Booking'),
    readAdminHealthCheck: () => readTabObjects('10_Admin_Health_Check'),
    readAssets: () => readTabObjects('02_Assets')
  };
}

module.exports = {
  DEFAULT_CORE_SHEET_ID,
  TAB_RANGES,
  PUBLIC_ALLOWED_TABS,
  INTERNAL_ALLOWED_TABS,
  assertTabAllowed,
  rowsToObjects,
  createSheetsReader
};
