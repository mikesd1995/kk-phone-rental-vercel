'use strict';

// Shared Bangkok (Asia/Bangkok, UTC+7) date, text clipping, and Sheets 2D-table helpers
// Reused by server/line-daily-owner-digest.js and server/kk-agent-alert-hub.js.

const THAI_MONTHS = Object.freeze(['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']);

function text(v) {
  return String(v === undefined || v === null ? '' : v).trim();
}

function clip(val, max) {
  const s = text(val);
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function bangkokDateKey(now = new Date(), offsetDays = 0) {
  const shifted = new Date(now.getTime() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(shifted);
  const get = type => (parts.find(p => p.type === type) || {}).value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function normalizeDateKey(raw) {
  const s = text(raw);
  if (!s) return '';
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
  return '';
}

function dateDiffDays(fromIso, toIso) {
  const a = String(fromIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const b = String(toIso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!a || !b) return null;
  const msA = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const msB = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((msB - msA) / 86400000);
}

function formatDateDisplay(isoKey) {
  const m = String(isoKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoKey || '-');
}

function formatShortDayMonth(isoKey) {
  const m = String(isoKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}` : String(isoKey || '-');
}

function formatMonthDisplay(monthKey) {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return String(monthKey || '-');
  const idx = Number(m[2]) - 1;
  return `${THAI_MONTHS[idx] || m[2]} ${m[1]}`;
}

function tableToObjects(values) {
  if (!Array.isArray(values) || values.length < 2) return [];
  const headers = (values[0] || []).map(h => text(h).toLowerCase());
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    if (!r.some(cell => text(cell) !== '')) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = text(r[c]);
    }
    out.push(obj);
  }
  return out;
}

module.exports = {
  THAI_MONTHS,
  text,
  clip,
  bangkokDateKey,
  normalizeDateKey,
  dateDiffDays,
  formatDateDisplay,
  formatShortDayMonth,
  formatMonthDisplay,
  tableToObjects
};
