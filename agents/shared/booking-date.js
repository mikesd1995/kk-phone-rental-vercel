'use strict';

// Shared Bangkok booking/event date parser for Agents OS workers.
// Handles ISO (YYYY-MM-DD), DMY (DD/MM/YYYY), Buddhist Era years (>2500),
// Thai short/full month strings (e.g. "16 ธ.ค. 2569"), English month strings,
// and EVT-YYYYMMDD / BK-YYYYMMDD identifier fallbacks.

const FleetSunsetGuard = require('../../server/kk-fleet-sunset-guard');

const THAI_MONTH_MAP = Object.freeze({
  'ม.ค.': 1, 'มกราคม': 1, 'มค': 1,
  'ก.พ.': 2, 'กุมภาพันธ์': 2, 'กพ': 2,
  'มี.ค.': 3, 'มีนาคม': 3, 'มีค': 3,
  'เม.ย.': 4, 'เมษายน': 4, 'เมย': 4,
  'พ.ค.': 5, 'พฤษภาคม': 5, 'พค': 5,
  'มิ.ย.': 6, 'มิถุนายน': 6, 'มิย': 6,
  'ก.ค.': 7, 'กรกฎาคม': 7, 'กค': 7,
  'ส.ค.': 8, 'สิงหาคม': 8, 'สค': 8,
  'ก.ย.': 9, 'กันยายน': 9, 'กย': 9,
  'ต.ค.': 10, 'ตุลาคม': 10, 'ตค': 10,
  'พ.ย.': 11, 'พฤศจิกายน': 11, 'พย': 11,
  'ธ.ค.': 12, 'ธันวาคม': 12, 'ธค': 12
});

const EN_MONTH_MAP = Object.freeze({
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12
});

function formatIso(year, month, day) {
  let y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return '';
  if (y > 2500) y -= 543;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseFlexibleDateIso(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return '';

  const base = FleetSunsetGuard.normalizeDateIso(raw);
  if (base) return base;

  // BK-YYYYMMDD-NNN or EVT-YYYYMMDD-...
  const idMatch = raw.match(/(?:^|[^A-Z0-9])(?:EVT|BK)-(\d{4})(\d{2})(\d{2})(?:[^0-9]|$)/i);
  if (idMatch) return formatIso(idMatch[1], idMatch[2], idMatch[3]);

  // Thai month format: "16 ธ.ค. 2569" / "16 ธันวาคม 2026"
  const thMatch = raw.match(/(\d{1,2})\s+([^\d\s,]+)\s+(\d{4})/);
  if (thMatch) {
    const mon = THAI_MONTH_MAP[thMatch[2]] || EN_MONTH_MAP[thMatch[2].toLowerCase().replace(/\.$/, '')];
    if (mon) return formatIso(thMatch[3], mon, thMatch[1]);
  }

  // English "Dec 16, 2026"
  const enMatch = raw.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (enMatch) {
    const mon = EN_MONTH_MAP[enMatch[1].toLowerCase()];
    if (mon) return formatIso(enMatch[3], mon, enMatch[2]);
  }

  return '';
}

function resolveBookingDateIso(row) {
  if (!row || typeof row !== 'object') return '';
  return (
    parseFlexibleDateIso(row.event_date) ||
    parseFlexibleDateIso(row.event_date_text) ||
    parseFlexibleDateIso(row.event_id) ||
    parseFlexibleDateIso(row.booking_id)
  );
}

module.exports = {
  parseFlexibleDateIso,
  resolveBookingDateIso
};
