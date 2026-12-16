'use strict';

// KK Phone Rental — Authenticated Customer Portal Bookings Reader (READ-ONLY)
// Strict security invariants:
// 1. Matches rows strictly by server-verified LINE userId (customer_contact === lineUserId).
// 2. Reads private Core Sheet ONLY via CorePrivacy (never anonymous GViz).
// 3. Emits ONLY customer-safe allowlisted fields (zero phone numbers, staff notes, asset IDs, or other customers' rows).
// 4. Only exposes Google Drive links when file delivery is ready/uploaded/completed AND URL passes strict HTTPS Drive allowlist.

const CorePrivacy = require('./core-sheet-private-reader');
const LineIdentity = require('./kk-line-identity');

const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const ACTIVE_STATUSES = new Set(['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded']);
const BLOCKED_FILE_STATUSES = new Set(['cancelled', 'no_show']);
const FILE_READY_BOOKING_STATUSES = new Set(['uploaded', 'completed']);
const FILE_READY_TRANSFER_RE = /^(?:uploaded|ready|sent|delivered|completed|done|shared)$/i;
const MAX_PAST_BOOKINGS = 50;

function clean(v, max = 200) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let val = '';
  let quoted = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const next = s[i + 1];
    if (c === '"') {
      if (quoted && next === '"') {
        val += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (c === ',' && !quoted) {
      row.push(val);
      val = '';
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && next === '\n') i++;
      row.push(val);
      rows.push(row);
      row = [];
      val = '';
    } else {
      val += c;
    }
  }
  row.push(val);
  rows.push(row);
  return rows.filter(r => r.some(cell => String(cell || '').trim() !== ''));
}

function positivePrice(raw) {
  const s = clean(raw, 40).replace(/,/g, '');
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function safeDriveUrl(raw) {
  const s = clean(raw, 1000);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const host = u.hostname.toLowerCase();
    if (host !== 'drive.google.com' && host !== 'docs.google.com') return '';
    return u.href;
  } catch (_) {
    return '';
  }
}

function parseDateSortKey(raw) {
  const s = clean(raw, 40);
  let m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    let y = Number(m[1]);
    if (y > 2500) y -= 543;
    return `${String(y).padStart(4, '0')}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (m) {
    let y = Number(m[3]);
    if (y > 2500) y -= 543;
    return `${String(y).padStart(4, '0')}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return '9999-99-99';
}

function extractOwnedBookings(values, lineUserId, source = 'master') {
  if (!Array.isArray(values) || values.length < 2 || !LineIdentity.isUserId(lineUserId)) return [];
  const headers = (values[0] || []).map(h => clean(h, 80).toLowerCase().replace(/[\s\-]+/g, '_'));
  const col = name => headers.indexOf(name);
  const idx = {
    booking_id: col('booking_id'),
    booking_status: col('booking_status'),
    event_id: col('event_id'),
    customer_contact: col('customer_contact'),
    package_type: col('package_type'),
    pickup_time: col('pickup_time'),
    return_time: col('return_time'),
    payment_status: col('payment_status'),
    file_transfer_status: col('file_transfer_status'),
    drive_link: col('drive_link'),
    event_name: col('event_name'),
    event_date: col('event_date'),
    package_price: col('package_price')
  };
  if (idx.booking_id < 0 || idx.booking_status < 0 || idx.customer_contact < 0) return [];

  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    const contact = clean(r[idx.customer_contact], 120);
    if (contact !== lineUserId) continue;

    const bookingId = clean(r[idx.booking_id], 60);
    const status = clean(r[idx.booking_status], 40).toLowerCase();
    if (!bookingId || !status) continue;

    const fileStatus = idx.file_transfer_status >= 0 ? clean(r[idx.file_transfer_status], 40).toLowerCase() : '';
    const fileReady = !BLOCKED_FILE_STATUSES.has(status) && (FILE_READY_BOOKING_STATUSES.has(status) || FILE_READY_TRANSFER_RE.test(fileStatus));
    const driveUrl = fileReady && idx.drive_link >= 0 ? safeDriveUrl(r[idx.drive_link]) : '';

    out.push({
      booking_id: bookingId,
      event_id: idx.event_id >= 0 ? clean(r[idx.event_id], 120) : '',
      event_name: idx.event_name >= 0 ? clean(r[idx.event_name], 180) : '',
      event_date: idx.event_date >= 0 ? clean(r[idx.event_date], 40) : '',
      booking_status: status,
      package_type: idx.package_type >= 0 ? clean(r[idx.package_type], 60).toLowerCase() : '',
      package_price: idx.package_price >= 0 ? positivePrice(r[idx.package_price]) : null,
      payment_status: idx.payment_status >= 0 ? clean(r[idx.payment_status], 40).toLowerCase() : '',
      pickup_time: idx.pickup_time >= 0 ? clean(r[idx.pickup_time], 60) : '',
      return_time: idx.return_time >= 0 ? clean(r[idx.return_time], 60) : '',
      file_transfer_status: fileStatus,
      drive_link: driveUrl,
      source
    });
  }
  return out;
}

function shapePortalPayload(masterRows, archiveRows = []) {
  const seen = new Set();
  const merged = [];
  for (const item of [...masterRows, ...archiveRows]) {
    const key = `${item.booking_id}\u0000${item.event_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { source: _ignored, ...publicItem } = item;
    merged.push(publicItem);
  }

  const active = merged
    .filter(b => ACTIVE_STATUSES.has(b.booking_status))
    .sort((a, b) => parseDateSortKey(a.event_date).localeCompare(parseDateSortKey(b.event_date)));

  const past = merged
    .filter(b => !ACTIVE_STATUSES.has(b.booking_status))
    .sort((a, b) => parseDateSortKey(b.event_date).localeCompare(parseDateSortKey(a.event_date)))
    .slice(0, MAX_PAST_BOOKINGS);

  const all = [...active, ...past];
  return {
    active_bookings: active,
    past_bookings: past,
    summary: {
      active_count: active.length,
      completed_count: past.filter(b => b.booking_status === 'completed').length,
      files_ready_count: all.filter(b => Boolean(b.drive_link)).length,
      total_count: all.length
    }
  };
}

async function loadCustomerBookings(lineUserId, env = process.env, options = {}) {
  if (!LineIdentity.isUserId(lineUserId)) {
    const err = new Error('INVALID_CUSTOMER_IDENTITY');
    err.code = 'INVALID_CUSTOMER_IDENTITY';
    throw err;
  }
  const reader = typeof options.readCsv === 'function' ? options.readCsv : CorePrivacy.readCsv;
  if (typeof options.readCsv !== 'function') {
    const state = CorePrivacy.state(env);
    if (!CorePrivacy.enabled(env) || !state.configured) {
      const err = new Error('PORTAL_BOOKINGS_UNAVAILABLE');
      err.code = 'PORTAL_BOOKINGS_UNAVAILABLE';
      throw err;
    }
  }

  const sheetId = clean(env.GOOGLE_SHEET_ID, 120) || DEFAULT_SHEET_ID;
  const masterCsv = await reader({ sheetId, sheet: '00_Master_Booking', range: 'A4:X', env });
  const masterRows = extractOwnedBookings(parseCsv(masterCsv), lineUserId, 'master');

  let archiveRows = [];
  try {
    const archiveCsv = await reader({ sheetId, sheet: '12_Booking_Archive', range: 'A4:X', env });
    archiveRows = extractOwnedBookings(parseCsv(archiveCsv), lineUserId, 'archive');
  } catch (_) {
    archiveRows = [];
  }

  return shapePortalPayload(masterRows, archiveRows);
}

module.exports = {
  ACTIVE_STATUSES,
  safeDriveUrl,
  parseCsv,
  positivePrice,
  extractOwnedBookings,
  shapePortalPayload,
  loadCustomerBookings
};
