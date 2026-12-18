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
const RETURN_COMPLETE_RE = /^(?:complete|completed|returned|done|ok|checked|checked_ok|verified|คืนแล้ว|คืนครบ)$/i;
const TIMELINE_RANK = Object.freeze({
  pending: 0,
  confirmed: 1,
  prepared: 2,
  picked_up: 3,
  returned: 4,
  uploaded: 5,
  completed: 6
});
const MAX_PAST_BOOKINGS = 50;

function deriveEffectiveBookingStatus(rawStatus, returnStatus = '', fileStatus = '', driveCleanedAt = '') {
  let status = clean(rawStatus, 40).toLowerCase();
  if (!status) return '';
  if (status === 'done' || status === 'finished' || status === 'เสร็จสิ้น' || status === 'จบงาน') status = 'completed';
  if (BLOCKED_FILE_STATUSES.has(status)) return status;

  const isReturned = RETURN_COMPLETE_RE.test(clean(returnStatus, 40));
  const isFileReady = FILE_READY_TRANSFER_RE.test(clean(fileStatus, 40)) || Boolean(clean(driveCleanedAt, 40));
  const curRank = Object.prototype.hasOwnProperty.call(TIMELINE_RANK, status) ? TIMELINE_RANK[status] : -1;

  if (isReturned && isFileReady) return 'completed';
  if (isFileReady && curRank >= 0 && curRank < TIMELINE_RANK.uploaded) return 'uploaded';
  if (isReturned && curRank >= 0 && curRank < TIMELINE_RANK.returned) return 'returned';
  return status;
}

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

function normalizeEventDate(raw) {
  const s = clean(raw, 40);
  if (!s) return '';
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (Number.isFinite(serial) && serial >= 40000 && serial <= 70000) {
      const ts = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000;
      const d = new Date(ts);
      const y = d.getUTCFullYear();
      const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
      const da = String(d.getUTCDate()).padStart(2, '0');
      return `${String(y).padStart(4, '0')}-${mo}-${da}`;
    }
  }
  let m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    let y = Number(m[1]);
    const mo = Number(m[2]);
    const da = Number(m[3]);
    if (y > 2500) y -= 543;
    const d = new Date(Date.UTC(y, mo - 1, da));
    if (y >= 2000 && y <= 2200 && d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da) {
      return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (m) {
    const da = Number(m[1]);
    const mo = Number(m[2]);
    let y = Number(m[3]);
    if (y > 2500) y -= 543;
    const d = new Date(Date.UTC(y, mo - 1, da));
    if (y >= 2000 && y <= 2200 && d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da) {
      return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  return s;
}

function isValidIsoDate(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const da = Number(m[3]);
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || da < 1 || da > 31) return false;
  const d = new Date(Date.UTC(y, mo - 1, da));
  return d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da;
}

function extractDriveUploadedAt(rawNote) {
  const s = clean(rawNote, 4000);
  const m = s.match(/\[KK_DRIVE_UP:(\d{4}-\d{2}-\d{2})\]/);
  if (!m) return '';
  const iso = normalizeEventDate(m[1]);
  return isValidIsoDate(iso) ? iso : '';
}

function extractDriveCleanedAt(rawNote) {
  const s = clean(rawNote, 4000);
  const m = s.match(/\[KK_DRIVE_CLEANED:(\d{4}-\d{2}-\d{2})\]/);
  if (!m) return '';
  const iso = normalizeEventDate(m[1]);
  return isValidIsoDate(iso) ? iso : '';
}

function parseDateSortKey(raw) {
  const norm = normalizeEventDate(raw);
  return isValidIsoDate(norm) ? norm : '9999-99-99';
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
    return_status: col('return_status'),
    file_transfer_status: col('file_transfer_status'),
    drive_link: col('drive_link'),
    staff_note: col('staff_note') >= 0 ? col('staff_note') : col('booking_note'),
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
    const rawStatus = clean(r[idx.booking_status], 40).toLowerCase();
    if (!bookingId || !rawStatus) continue;

    const returnStatus = idx.return_status >= 0 ? clean(r[idx.return_status], 40).toLowerCase() : '';
    const fileStatus = idx.file_transfer_status >= 0 ? clean(r[idx.file_transfer_status], 40).toLowerCase() : '';
    const driveCleanedAt = idx.staff_note >= 0 ? extractDriveCleanedAt(r[idx.staff_note]) : '';
    const status = deriveEffectiveBookingStatus(rawStatus, returnStatus, fileStatus, driveCleanedAt);
    const fileReady = !BLOCKED_FILE_STATUSES.has(status) && !driveCleanedAt && (FILE_READY_BOOKING_STATUSES.has(status) || FILE_READY_TRANSFER_RE.test(fileStatus));
    const driveUrl = fileReady && idx.drive_link >= 0 ? safeDriveUrl(r[idx.drive_link]) : '';
    const driveUploadedAt = driveUrl && idx.staff_note >= 0 ? extractDriveUploadedAt(r[idx.staff_note]) : '';

    out.push({
      booking_id: bookingId,
      event_id: idx.event_id >= 0 ? clean(r[idx.event_id], 120) : '',
      event_name: idx.event_name >= 0 ? clean(r[idx.event_name], 180) : '',
      event_date: idx.event_date >= 0 ? normalizeEventDate(r[idx.event_date]) : '',
      booking_status: status,
      return_status: returnStatus,
      package_type: idx.package_type >= 0 ? clean(r[idx.package_type], 60).toLowerCase() : '',
      package_price: idx.package_price >= 0 ? positivePrice(r[idx.package_price]) : null,
      payment_status: idx.payment_status >= 0 ? clean(r[idx.payment_status], 40).toLowerCase() : '',
      pickup_time: idx.pickup_time >= 0 ? clean(r[idx.pickup_time], 60) : '',
      return_time: idx.return_time >= 0 ? clean(r[idx.return_time], 60) : '',
      file_transfer_status: fileStatus,
      drive_link: driveUrl,
      drive_uploaded_at: driveUploadedAt,
      drive_cleaned_at: driveCleanedAt,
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
    const archiveCsv = await reader({ sheetId, sheet: '12_Booking_Archive', range: 'A1:Z', env });
    archiveRows = extractOwnedBookings(parseCsv(archiveCsv), lineUserId, 'archive');
  } catch (_) {
    archiveRows = [];
  }

  return shapePortalPayload(masterRows, archiveRows);
}

module.exports = {
  ACTIVE_STATUSES,
  safeDriveUrl,
  normalizeEventDate,
  isValidIsoDate,
  extractDriveUploadedAt,
  extractDriveCleanedAt,
  deriveEffectiveBookingStatus,
  parseCsv,
  positivePrice,
  extractOwnedBookings,
  shapePortalPayload,
  loadCustomerBookings
};
