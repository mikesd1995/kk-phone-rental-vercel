'use strict';

const { getSiteOrigin } = require('../server/site-origin');

// KK Phone Rental public-data proxy.
// Transitional security model:
//   1) Prefer authenticated read-only Google Sheets API when service-account credentials exist.
//   2) Keep the historical public GViz fallback until private-reader acceptance is proven.
//   3) KK_PUBLIC_SHEET_REQUIRE_PRIVATE=1 fails closed and disables the public fallback.
// This lets production migrate the Core workbook to private access without coupling the cutover
// to an unverified credential/configuration change.

const {installRuntimeWarningTracer}=require('../server/runtime-warning-tracer');
installRuntimeWarningTracer('kk-data');
const privateSheets = require('../server/lib/private-google-sheets');
const CorePrivacy = require('../server/core-sheet-private-reader.js');
const TestTarget = require('../server/kk-line-booking-test-target');
const FleetSunset = require('../server/kk-fleet-sunset-guard');
// Load LINE-only dependencies only for the legacy webhook route, not public feed reads.

const KK_APP_VERSION = 'v16.7.0_CRM_PRO_PHASE3_9_5_4_BOOKING_STOCK_RESERVATION_FIX';
const DEFAULT_SHEET_ID = TestTarget.PRODUCTION_SHEET_ID;

// Warm-instance SWR cache + single-flight coalescing ONLY for the two public
// derived feeds (08_Web_Ready & 09_Web_Packages). Scoped per global.fetch
// reference via WeakMap so unit tests that stub global.fetch never collide.
// Errors are NEVER cached (fail-closed preserved).
const FEED_CACHE_FRESH_MS = 30000;
const FEED_CACHE_MAX_ENTRIES = 16;
const FEED_CACHE_BY_FETCH = new WeakMap();
const FEED_INFLIGHT_BY_FETCH = new WeakMap();

function feedCacheStore() {
  const fn = typeof global.fetch === 'function' ? global.fetch : null;
  if (!fn || isTrue(process.env.KK_PUBLIC_DATA_CACHE_DISABLED)) return null;
  let store = FEED_CACHE_BY_FETCH.get(fn);
  if (!store) { store = new Map(); FEED_CACHE_BY_FETCH.set(fn, store); }
  let inflight = FEED_INFLIGHT_BY_FETCH.get(fn);
  if (!inflight) { inflight = new Map(); FEED_INFLIGHT_BY_FETCH.set(fn, inflight); }
  return { store, inflight };
}

function clearFeedCache() {
  const fn = typeof global.fetch === 'function' ? global.fetch : null;
  if (!fn) return;
  FEED_CACHE_BY_FETCH.delete(fn);
  FEED_INFLIGHT_BY_FETCH.delete(fn);
}

const ALLOWED = {
  // Customer-facing derived feeds only. Internal package templates and event override tables
  // must never be exposed through this unauthenticated endpoint.
  '08_Web_Ready': new Set(['A4:K']),
  '09_Web_Packages': new Set(['A4:N', 'A4:M', 'A4:L']),
};

function isTrue(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const input = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function csvCell(value) {
  const text = String(value == null ? '' : value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function serializeCsvRows(rows) {
  return rows.map(row => row.map(csvCell).join(',')).join('\n');
}

function looksInternalPublicText(value) {
  const text = String(value == null ? '' : value).normalize('NFKC').trim();
  if (!text) return false;

  // Fail closed on machine-readable/internal annotations. Customer-facing prose should
  // never contain long ALL_CAPS snake-case operational tokens such as
  // OWNER_PRICE_ADJUST_2026-09-28_BIG_EVENT_COLLISION.
  const machineToken = /(?:^|[\s([{|])(?:[A-Z][A-Z0-9-]{1,})(?:_[A-Z0-9-]+){1,}(?=$|[\s)\]}.,;:|])/;
  if (machineToken.test(text)) return true;

  return /(?:^|\b)v\d+(?:\.\d+){1,3}\b|capacity\s*(?:tight|blocked|readback)|exact\s+capacity|readback|owner[_\s-]?locked|core\s+promotion|promotion\s+repair|reopened\s+after|manifest|write\s+transaction|pass[_\s-]?200|policy\s+version|restored\s+\d{4}-\d{2}-\d{2}|scanner\s+raw|verifier\s+backlog|machine[_\s-]?sot|manual[_\s-]?cutover|internal[_\s-]?(?:note|only)|override[_\s-]?(?:note|reason)/i.test(text);
}

function sanitizePublicTextValue(value) {
  const text = String(value == null ? '' : value).replace(/\[INQUIRY_ONLY\]|\bINQUIRY_ONLY\b/ig, '').trim();
  // Prevent contact details accidentally copied into owner-facing notes/templates
  // from becoming public via the derived feeds. Never copy the raw value to logs.
  const contact=/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+66|0)[\s().-]?[689](?:[\s().-]?\d){8}\b/i;
  return looksInternalPublicText(text)||contact.test(text) ? '' : text;
}

function applyFleetSunsetToPackageRow(row, colIndex) {
  if (!row || !colIndex) return false;
  const eventDate =
    (colIndex.eventDateIndex >= 0 ? normalizePublicDate(row[colIndex.eventDateIndex]) : '') ||
    (colIndex.eventIdIndex >= 0 ? dateFromEventId(row[colIndex.eventIdIndex]) : '');
  if (!eventDate) return false;
  const retired = FleetSunset.isPackageRetiredOnDate({
    model_group: colIndex.modelGroupIndex >= 0 ? row[colIndex.modelGroupIndex] : '',
    model_display: colIndex.modelDisplayIndex >= 0 ? row[colIndex.modelDisplayIndex] : '',
    package_id: colIndex.packageIdIndex >= 0 ? row[colIndex.packageIdIndex] : ''
  }, eventDate);
  if (!retired) return false;
  if (colIndex.statusIndex >= 0) row[colIndex.statusIndex] = 'hidden';
  if (colIndex.availableIndex >= 0) row[colIndex.availableIndex] = '0';
  if (colIndex.rawAvailableIndex >= 0) row[colIndex.rawAvailableIndex] = '0';
  return true;
}

// Preserve the booking restriction before removing internal notes. The browser
// recognizes "inquiry", while the LINE resolver accepts only available/open.
function projectPackageControls(row, cols, textIndexes) {
  applyFleetSunsetToPackageRow(row, cols);
  if (!textIndexes.some(i => /\bINQUIRY_ONLY\b/i.test(String(row[i] || '')))) return;
  row[cols.priceIndex] = '';
  const status = String(row[cols.statusIndex] || '').trim().toLowerCase();
  if (status === 'available' || status === 'open') row[cols.statusIndex] = 'inquiry';
}

function sanitizePublicCsv(sheet, text) {
  const rows = parseCsvRows(text);
  if (!rows.length) return {text:'',dropped:0,redacted:0,invalid:true};
  const header = rows[0].map(v => String(v || '').trim().toLowerCase());
  const idx = name => header.indexOf(name);
  let required = [];
  if (sheet === '08_Web_Ready') required = ['event_id', 'event_name'];
  if (sheet === '09_Web_Packages') required = ['package_id', 'event_id', 'package_type'];
  if (!required.length) return {text: String(text || ''), dropped: 0, redacted: 0};

  const requiredIndexes = required.map(idx);
  if (requiredIndexes.some(i => i < 0)) return {text:'',dropped:0,redacted:0,invalid:true};

  const publicTextFields = sheet === '08_Web_Ready'
    ? ['event_note', 'line_message_template']
    : ['web_note', 'package_note', 'use_case'];
  const publicTextIndexes = publicTextFields.map(idx).filter(i => i >= 0);

  const body = rows.slice(1);
  const identityRows = body.filter(row => requiredIndexes.every(i => String(row[i] || '').trim() !== ''));
  const kept = sheet === '09_Web_Packages'
    ? identityRows.filter(row => {
        const statusIndex=idx('package_status');
        const availableIndex=idx('available_count');
        const priceIndex=idx('price');
        const sortIndex=idx('sort_order');
        if(statusIndex<0||availableIndex<0||priceIndex<0) return false;
        const status=String(row[statusIndex]||'').trim().toLowerCase();
        const available=Number(String(row[availableIndex]||'').replace(/,/g,''));
        const price=Number(String(row[priceIndex]||'').replace(/,/g,''));
        const sort=sortIndex<0||String(row[sortIndex]||'').trim()==='' ? 0 : Number(String(row[sortIndex]).replace(/,/g,''));
        return ['available','full','hidden','open'].includes(status) &&
          Number.isFinite(available) && available>=0 &&
          Number.isFinite(price) && price>=0 &&
          Number.isFinite(sort);
      })
    : identityRows;
  const pkgSunsetCols = sheet === '09_Web_Packages' ? {
    packageIdIndex: idx('package_id'),
    eventIdIndex: idx('event_id'),
    eventDateIndex: idx('event_date_text'),
    modelGroupIndex: idx('model_group'),
    modelDisplayIndex: idx('model_display'),
    statusIndex: idx('package_status'),
    availableIndex: idx('available_count'),
    rawAvailableIndex: idx('raw_available_count'),
    priceIndex: idx('price')
  } : null;

  let redacted = 0;
  const cleaned = kept.map(row => {
    const next = row.slice();
    if (pkgSunsetCols) projectPackageControls(next, pkgSunsetCols, publicTextIndexes);
    for (const i of publicTextIndexes) {
      const before = String(next[i] == null ? '' : next[i]);
      const after = sanitizePublicTextValue(before);
      if (before.trim() && !after) redacted++;
      next[i] = after;
    }
    return next;
  });
  return {
    text: serializeCsvRows([rows[0], ...cleaned]),
    dropped: body.length - kept.length,
    redacted,
  };
}

function bangkokTodayISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const get = type => (parts.find(p => p.type === type) || {}).value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function normalizePublicDate(value) {
  const text = String(value || '').trim();
  let m = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (m) {
    let year = Number(m[3]);
    if (year > 2500) year -= 543;
    return `${String(year).padStart(4,'0')}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
  }
  m = text.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    let year = Number(m[1]);
    if (year > 2500) year -= 543;
    return `${String(year).padStart(4,'0')}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[3])).padStart(2,'0')}`;
  }
  return '';
}

function dateFromEventId(eventId) {
  const m = String(eventId || '').match(/^EVT-(\d{4})(\d{2})(\d{2})-/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

function filterPastPublicCsv(sheet, text, options = {}) {
  if (options.showPast) return {text: String(text || ''), dropped: 0};
  const rows = parseCsvRows(text);
  if (!rows.length) return {text: String(text || ''), dropped: 0};
  const header = rows[0].map(v => String(v || '').trim().toLowerCase());
  const eventIdIndex = header.indexOf('event_id');
  const eventDateIndex = header.indexOf('event_date_text');
  if (eventIdIndex < 0) return {text: String(text || ''), dropped: 0};
  const today = bangkokTodayISO(options.now);
  const body = rows.slice(1);
  const kept = body.filter(row => {
    let date = '';
    if (sheet === '08_Web_Ready' && eventDateIndex >= 0) date = normalizePublicDate(row[eventDateIndex]);
    if (!date) date = dateFromEventId(row[eventIdIndex]);
    return !date || date >= today;
  });
  return {text: serializeCsvRows([rows[0], ...kept]), dropped: body.length - kept.length};
}

function projectPublicFeedSinglePass(sheet, rawText, options = {}) {
  if (!csvHeaderLooksValid(sheet, rawText)) return { invalidSchema: true };
  const rows = validatedPublicFeedRows(sheet, rawText);
  if (!rows) return { invalidSchema: true };

  const header = rows[0].map(v => String(v || '').trim().toLowerCase());
  const idx = name => header.indexOf(name);
  let required = [];
  if (sheet === '08_Web_Ready') required = ['event_id', 'event_name'];
  if (sheet === '09_Web_Packages') required = ['package_id', 'event_id', 'package_type'];
  const requiredIndexes = required.map(idx);
  if (required.length && requiredIndexes.some(i => i < 0)) return { invalidProjection: true };

  const publicTextFields = sheet === '08_Web_Ready'
    ? ['event_note', 'line_message_template']
    : ['web_note', 'package_note', 'use_case'];
  const publicTextIndexes = publicTextFields.map(idx).filter(i => i >= 0);

  const statusIndex = sheet === '09_Web_Packages' ? idx('package_status') : -1;
  const availableIndex = sheet === '09_Web_Packages' ? idx('available_count') : -1;
  const rawAvailableIndex = sheet === '09_Web_Packages' ? idx('raw_available_count') : -1;
  const priceIndex = sheet === '09_Web_Packages' ? idx('price') : -1;
  const sortIndex = sheet === '09_Web_Packages' ? idx('sort_order') : -1;
  const eventIdIndex = idx('event_id');
  const eventDateIndex = idx('event_date_text');
  const pkgSunsetCols = sheet === '09_Web_Packages' ? {
    packageIdIndex: idx('package_id'),
    eventIdIndex,
    eventDateIndex,
    modelGroupIndex: idx('model_group'),
    modelDisplayIndex: idx('model_display'),
    statusIndex,
    availableIndex,
    rawAvailableIndex,
    priceIndex
  } : null;
  const today = options.showPast ? '' : bangkokTodayISO(options.now);

  const body = rows.slice(1);
  const kept = [];
  let dropped = 0;
  let pastDropped = 0;
  let redacted = 0;

  for (let r = 0; r < body.length; r++) {
    const row = body[r];
    if (required.length && !requiredIndexes.every(i => String(row[i] || '').trim() !== '')) {
      dropped++;
      continue;
    }
    if (sheet === '09_Web_Packages') {
      if (statusIndex < 0 || availableIndex < 0 || priceIndex < 0) { dropped++; continue; }
      const status = String(row[statusIndex] || '').trim().toLowerCase();
      const available = Number(String(row[availableIndex] || '').replace(/,/g, ''));
      const price = Number(String(row[priceIndex] || '').replace(/,/g, ''));
      const sort = sortIndex < 0 || String(row[sortIndex] || '').trim() === '' ? 0 : Number(String(row[sortIndex]).replace(/,/g, ''));
      if (!['available', 'full', 'hidden', 'open'].includes(status) ||
          !Number.isFinite(available) || available < 0 ||
          !Number.isFinite(price) || price < 0 ||
          !Number.isFinite(sort)) {
        dropped++;
        continue;
      }
    }
    if (today && eventIdIndex >= 0) {
      let date = '';
      if (sheet === '08_Web_Ready' && eventDateIndex >= 0) date = normalizePublicDate(row[eventDateIndex]);
      if (!date) date = dateFromEventId(row[eventIdIndex]);
      if (date && date < today) {
        pastDropped++;
        continue;
      }
    }
    const next = row.slice();
    if (pkgSunsetCols) projectPackageControls(next, pkgSunsetCols, publicTextIndexes);
    for (let k = 0; k < publicTextIndexes.length; k++) {
      const col = publicTextIndexes[k];
      const before = String(next[col] == null ? '' : next[col]);
      const after = sanitizePublicTextValue(before);
      if (before.trim() && !after) redacted++;
      next[col] = after;
    }
    kept.push(next);
  }
  return {
    ok: true,
    text: serializeCsvRows([rows[0], ...kept]),
    dropped,
    redacted,
    pastDropped
  };
}

// Browser-only projection, applied after canonical validation and shared cache.
 // Keep the legacy full feed unchanged for admin, scanner and external consumers.
function compactStorefrontFeed(sheet, text) {
  const rows = validatedPublicFeedRows(sheet, text);
  if (!rows) return { text, dropped: 0 };
  const header = rows[0].map(v => String(v || '').trim().toLowerCase());
  const eventIndex = header.indexOf('event_id');
  const actionIndex = header.indexOf(sheet === '08_Web_Ready' ? 'action_for_web' : 'package_status');
  if (eventIndex < 0 || actionIndex < 0) return { text, dropped: 0 };
  const body = rows.slice(1);
  const eventId = row => String(row[eventIndex] || '').trim();
  const action = row => String(row[actionIndex] || '').trim().toLowerCase();
  let kept;
  if (sheet === '08_Web_Ready') {
    // Last occurrence is authoritative, including hidden tombstones.
    const seen = new Set();
    kept = [];
    for (let i = body.length - 1; i >= 0; i--) {
      const row = body[i], id = eventId(row);
      if (seen.has(id)) continue;
      seen.add(id);
      if (action(row) === 'show' || action(row) === 'show_full') kept.push(row);
    }
    kept.reverse();
  } else if (sheet === '09_Web_Packages') {
    // Apply the last visibility decision before dropping hidden markers.
    // Keep visible duplicates for canonical disambiguation. If no package
    // remains, send one marker so legacy fallback pricing cannot reappear.
    const pkgIndex = header.indexOf('package_id');
    const packageId = row => String(row[pkgIndex] || '').trim();
    const hidden = new Set();
    for (const row of body) {
      const id = packageId(row);
      if (action(row) === 'hidden') hidden.add(id);
      else hidden.delete(id);
    }
    const eligible = body.filter(row => action(row) === 'hidden' || !hidden.has(packageId(row)));
    const visible = new Set(eligible.filter(row => action(row) !== 'hidden').map(eventId));
    const seen = new Set();
    kept = eligible.filter(row => {
      if (action(row) !== 'hidden') return true;
      const id = eventId(row);
      if (visible.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  } else return { text, dropped: 0 };
  return { text: serializeCsvRows([rows[0], ...kept]), dropped: body.length - kept.length };
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeShareEventId(value) {
  const id = String(value || '').trim();
  return /^EVT-[A-Za-z0-9_-]{6,160}$/.test(id) ? id : '';
}

function requestQueryValue(req, key) {
  let parsed;
  try { parsed = new URL(String(req && req.url || '/'), 'https://kk-local.invalid'); }
  catch (_err) { parsed = new URL('/', 'https://kk-local.invalid'); }
  const values = parsed.searchParams.getAll(key);
  if (values.length > 1) return '';
  if (values.length === 1) return String(values[0] || '');

  // Unit-test/local compatibility only: read an own data property without
  // touching Vercel's IncomingMessage.prototype query getter.
  try {
    const desc = req && Object.getOwnPropertyDescriptor(req, 'query');
    const query = desc && Object.prototype.hasOwnProperty.call(desc, 'value') ? desc.value : null;
    if (query && typeof query === 'object' && Object.prototype.hasOwnProperty.call(query, key)) {
      const value = query[key];
      return Array.isArray(value) ? '' : String(value || '');
    }
  } catch (_err) {}

  // Preserve the public share route even if the platform exposes the original
  // rewritten pathname rather than destination query parameters.
  if (key === 'eventShare') {
    const match = String(parsed.pathname || '').match(/^\/event\/(EVT-[A-Za-z0-9_-]{6,160})\/?$/);
    if (match) return match[1];
  }
  return '';
}

function parseThaiSlashDateIso(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  let y = Number(m[3]);
  if (y > 2400) y -= 543;
  const mo = Number(m[2]);
  const d = Number(m[1]);
  if (y < 2024 || y > 2035 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function safeJsonLd(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderEventSharePage(eventId, text, lang) {
  const isEn = String(lang || '').trim().toLowerCase() === 'en';
  const rows = parseCsvRows(text);
  const header = (rows[0] || []).map(v => String(v || '').trim());
  const objects = rows.slice(1).map(row => {
    const out = {};
    header.forEach((key, index) => { out[key] = row[index] == null ? '' : row[index]; });
    return out;
  });
  // Match the compact feed. A later hidden row supersedes an earlier listing.
  const latest = objects.findLast(row => String(row.event_id || '').trim() === eventId);
  const event = latest && ['show','show_full'].includes(String(latest.action_for_web || '').trim().toLowerCase())
    ? latest : null;
  const site = getSiteOrigin();
  const target = site + '/?event=' + encodeURIComponent(eventId) + (isEn ? '&lang=en' : '');
  const shareUrl = site + '/event/' + encodeURIComponent(eventId) + (isEn ? '?lang=en' : '');
  const eventName = event && String(event.event_name || '').trim() ? String(event.event_name).trim() : 'KK Phone Rental';
  const title = event && event.event_name ? event.event_name + ' | KK Phone Rental' : 'KK Phone Rental';
  const availPhones = Number(String(event?.available_phone_count || '').replace(/,/g, ''));
  const isOpen = Number.isSafeInteger(availPhones) && availPhones > 0 &&
    String(event?.action_for_web || '').trim().toLowerCase() === 'show' &&
    ['เปิดจอง', 'open'].includes(String(event?.booking_status_for_web || '').trim().toLowerCase());
  const shareAction = !event ? (isEn ? 'View schedule →' : 'ดูตารางงาน →')
    : isOpen ? (isEn ? 'View packages & book →' : 'เปิดดูแพ็กเกจและจองเลย →')
      : (isEn ? 'View waitlist →' : 'ดูวิธีรอคิวหลุด →');
  const desc = event
    ? (isEn
      ? [event.event_name, event.event_date_text ? 'Date: ' + event.event_date_text : '', event.venue ? 'Venue: ' + event.venue : '', isOpen ? 'Check live availability and book via LINE OA with KK Phone Rental' : 'Join the waitlist via LINE OA'].filter(Boolean).join(' · ').slice(0, 280)
      : [event.event_name, event.event_date_text ? 'วันที่ ' + event.event_date_text : '', event.venue ? 'ที่ ' + event.venue : '', isOpen ? 'ดูรายละเอียดและจองผ่าน LINE OA กับ KK Phone Rental' : 'ลงชื่อรอคิวหลุดผ่าน LINE OA'].filter(Boolean).join(' · ').slice(0, 280))
    : (isEn
      ? 'Phone & telephoto lens rental for concerts and fan meets in Thailand. Check live slots and book via LINE OA.'
      : 'เช่ามือถือสำหรับคอนเสิร์ต แฟนมีท และอีเวนต์ ดูคิวว่างและจองผ่าน LINE OA');
  const rawImg = event && String(event.poster_image_url || '').trim();
  let safePoster = '';
  if (rawImg) {
    try {
      const u = new URL(rawImg);
      if (u.protocol === 'https:' && !u.username && !u.password) safePoster = u.toString();
    } catch (_) {}
  }
  const image = safePoster || (site + '/assets/kk-brand-hero-final-20260920.png');

  const statusLabel = event
    ? (isOpen
      ? (isEn ? `${availPhones} phone${availPhones === 1 ? '' : 's'} available` : `ว่าง ${availPhones} เครื่อง`)
      : (isEn ? 'Waitlist open' : 'รอคิวหลุด'))
    : (isEn ? 'Live Schedule' : 'ตารางงานล่าสุด');
  const startDateIso = event ? parseThaiSlashDateIso(event.event_date_text) : '';
  const ldJson = event ? safeJsonLd({
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: eventName,
    ...(startDateIso ? { startDate: startDateIso } : {}),
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    ...(event.venue ? { location: { '@type': 'Place', name: String(event.venue).trim() } } : {}),
    image: [image],
    description: desc,
    url: shareUrl,
    organizer: { '@type': 'Organization', name: 'KK Phone Rental', url: site },
    offers: {
      '@type': 'Offer',
      url: target,
      priceCurrency: 'THB',
      availability: isOpen ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut'
    }
  }) : '';
  const dateText = event && event.event_date_text ? String(event.event_date_text).trim() : '';
  const venueText = event && event.venue ? String(event.venue).trim() : '';
  return '<!doctype html><html lang="' + (isEn ? 'en' : 'th') + '"><head>' +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escapeHtml(title) + '</title>' +
    '<meta name="description" content="' + escapeHtml(desc) + '">' +
    '<link rel="canonical" href="' + escapeHtml(target) + '">' +
    '<link rel="icon" type="image/png" href="/favicon.png">' +
    '<link rel="stylesheet" href="/assets/kk-event-share.css?v=20261218-w4">' +
    '<meta http-equiv="refresh" content="0;url=' + escapeHtml(target) + '">' +
    '<meta property="og:type" content="website">' +
    '<meta property="og:site_name" content="KK Phone Rental">' +
    '<meta property="og:locale" content="' + (isEn ? 'en_US' : 'th_TH') + '">' +
    '<meta property="og:title" content="' + escapeHtml(title) + '">' +
    '<meta property="og:description" content="' + escapeHtml(desc) + '">' +
    '<meta property="og:url" content="' + escapeHtml(shareUrl) + '">' +
    '<meta property="og:image" content="' + escapeHtml(image) + '">' +
    '<meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:title" content="' + escapeHtml(title) + '">' +
    '<meta name="twitter:description" content="' + escapeHtml(desc) + '">' +
    '<meta name="twitter:image" content="' + escapeHtml(image) + '">' +
    (ldJson ? '<script type="application/ld+json">' + ldJson + '</script>' : '') +
    '</head><body><main class="ev-card">' +
    '<header class="ev-top"><a class="ev-brand" href="' + escapeHtml(site + '/') + '"><span class="ev-mark" aria-hidden="true">KK</span><span>KK Phone Rental</span></a>' +
    '<span class="ev-status ' + (isOpen ? 'is-open' : 'is-full') + '">' + escapeHtml(statusLabel) + '</span></header>' +
    '<section class="ev-hero">' +
    '<img class="ev-poster" src="' + escapeHtml(image) + '" alt="' + escapeHtml(eventName) + '" width="120" height="150">' +
    '<div class="ev-info"><h1 class="ev-title">' + escapeHtml(eventName) + '</h1>' +
    (dateText ? '<p class="ev-meta">📅 ' + escapeHtml(dateText) + '</p>' : '') +
    (venueText ? '<p class="ev-meta">📍 ' + escapeHtml(venueText) + '</p>' : '') +
    '<div class="ev-pills"><span class="ev-pill">' + (isEn ? 'Zero deposit' : 'ไม่เก็บมัดจำล่วงหน้า') + '</span>' +
    '<span class="ev-pill">' + (isEn ? 'Venue pickup & return' : 'รับ–คืนหน้างาน') + '</span></div></div></section>' +
    '<div class="ev-actions"><a class="ev-cta" href="' + escapeHtml(target) + '">' + escapeHtml(shareAction) + '</a>' +
    '<p class="ev-note">' + (isEn ? 'Checking the latest schedule…' : 'กำลังเปิดตารางงานล่าสุด…') + '</p></div>' +
    '</main></body></html>';
}

function renderSitemapXml(text) {
  const site = getSiteOrigin();
  const rows = parseCsvRows(text);
  const header = (rows[0] || []).map(v => String(v || '').trim().toLowerCase());
  const idIdx = header.indexOf('event_id');
  const actionIdx = header.indexOf('action_for_web');
  const today = bangkokTodayISO();

  const urls = [
    { loc: site + '/', changefreq: 'daily', priority: '1.0' },
    { loc: site + '/?lang=en', changefreq: 'daily', priority: '0.9' },
    { loc: site + '/terms/', changefreq: 'monthly', priority: '0.5' },
    { loc: site + '/privacy/', changefreq: 'monthly', priority: '0.5' },
    { loc: site + '/en/terms/', changefreq: 'monthly', priority: '0.5' },
    { loc: site + '/en/privacy/', changefreq: 'monthly', priority: '0.5' }
  ];

  if (idIdx >= 0 && actionIdx >= 0) {
    const latest = new Map();
    for (const row of rows.slice(1)) {
      const id = safeShareEventId(row[idIdx]);
      if (id) latest.set(id, String(row[actionIdx] || '').trim().toLowerCase());
    }
    for (const [id, action] of latest) {
      if (action !== 'show' && action !== 'show_full') continue;
      urls.push({
        loc: site + '/?event=' + encodeURIComponent(id),
        lastmod: today,
        changefreq: 'daily',
        priority: '0.8'
      });
    }
  }

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map(u =>
      '  <url>\n' +
      '    <loc>' + escapeHtml(u.loc) + '</loc>\n' +
      (u.lastmod ? '    <lastmod>' + escapeHtml(u.lastmod) + '</lastmod>\n' : '') +
      '    <changefreq>' + u.changefreq + '</changefreq>\n' +
      '    <priority>' + u.priority + '</priority>\n' +
      '  </url>'
    ).join('\n') +
    '\n</urlset>\n';
}

const PUBLIC_FEED_HEADERS=Object.freeze({
  '08_Web_Ready':Object.freeze(['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template']),
  '09_Web_Packages':Object.freeze(['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'])
});
function validatedPublicFeedRows(sheet,text){
  const expected=PUBLIC_FEED_HEADERS[sheet];
  const rows=parseCsvRows(text);
  if(!expected||rows.length===0)return null;
  const header=rows[0].map(x=>String(x||'').trim().toLowerCase());
  if(header.length<=(sheet==='08_Web_Ready'?10:11)||header.length>expected.length
    ||header.some((name,i)=>name!==expected[i] && !(sheet==='09_Web_Packages' && i===11 && name==='package_note'))
    ||rows.slice(1).some(row=>row.length>header.length))return null;
  return rows;
}
function csvHeaderLooksValid(sheet, text) {
  const firstLine = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '';
  const normalized = firstLine.toLowerCase();
  if (sheet === '08_Web_Ready') {
    return normalized.includes('event_id') && normalized.includes('poster_image_url') && normalized.includes('action_for_web');
  }
  if (sheet === '09_Web_Packages') {
    return normalized.includes('package_id') && normalized.includes('event_id') && normalized.includes('available_count');
  }
  return true;
}

function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 12000);
  return fetch(url, Object.assign({}, options || {}, { signal: controller.signal }))
    .finally(() => clearTimeout(timer));
}

function send(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-KK-App-Version', KK_APP_VERSION);
  res.end(body);
}

function privateReaderConfigured(env = process.env) {
  return !!privateSheets.credentialsFromEnv(env);
}

async function readPrivateCsv(sheetId, sheet, range) {
  return privateSheets.readValuesCsv({
    sheetId,
    range: `${sheet}!${range}`,
  });
}

async function readPublicGvizCsv(sheetId, sheet, range) {
  const url = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(sheetId) +
    '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(sheet) +
    '&range=' + encodeURIComponent(range) +
    '&t=' + Date.now();
  const upstream = await fetchWithTimeout(url, {
    headers: { 'User-Agent': 'KK-Phone-Rental-Vercel-Proxy/16.7.0' },
  }, 12000);
  const text = await upstream.text();
  if (!upstream.ok) {
    const err = new Error(text || 'Google Sheets upstream error');
    err.httpStatus = upstream.status;
    throw err;
  }
  return text;
}

module.exports = async function handler(req, res) {
  const requestStarted = Date.now();
  if (requestQueryValue(req, '__kk_line_webhook') === '1') return require('../server/line-booking-webhook')(req, res);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (req.method !== 'GET') return send(res, 405, 'Method Not Allowed');

  const sitemapMode = String(requestQueryValue(req, 'mode') || '').trim().toLowerCase() === 'sitemap';
  const eventShareId = sitemapMode ? '' : safeShareEventId(requestQueryValue(req, 'eventShare'));
  const sheet = (eventShareId || sitemapMode) ? '08_Web_Ready' : String(requestQueryValue(req, 'sheet') || '').trim();
  const range = (eventShareId || sitemapMode) ? 'A4:K' : String(requestQueryValue(req, 'range') || '').trim();
  const showPast = (eventShareId || sitemapMode) ? false : isTrue(requestQueryValue(req, 'showPast'));
  if (!ALLOWED[sheet] || !ALLOWED[sheet].has(range)) {
    return send(res, 400, 'Sheet/range not allowed');
  }

  const envSheetId = String(process.env.GOOGLE_SHEET_ID || '').trim();
  const privateEnvSheetId = String(process.env.KK_CRM_SHEET_ID || '').trim();
  const corePrivateStrict=CorePrivacy.enabled(process.env);
  // A scoped rehearsal must not reach the storefront's default workbook or
  // public GViz fallback, even when inherited deployment config is incomplete.
  const lineTestMode=process.env.KK_LINE_BOOKING_TEST_MODE;
  const lineTestSheet=process.env.KK_LINE_BOOKING_TEST_SHEET_ID;
  const lineTestConfigured=(lineTestMode!==undefined && lineTestMode!=='false') || lineTestSheet!==undefined;
  if(lineTestConfigured && !TestTarget.workbookId(process.env)){
    res.setHeader('X-KK-Sheet-Source', 'line-test-source-unverified');
    return send(res, 503, 'LINE test data source is not verified.');
  }
  if(!corePrivateStrict && envSheetId && privateEnvSheetId && envSheetId!==privateEnvSheetId){
    res.setHeader('X-KK-Sheet-Source', 'sheet-id-config-conflict');
    return send(res, 503, 'Public-data reader Sheet ID configuration conflicts.');
  }
  // Private Core and CRM are separate workbooks. In strict Core mode the
  // independent canonical Core ID takes precedence without a false CRM conflict.
  const sheetId = corePrivateStrict ? envSheetId : (envSheetId || privateEnvSheetId || DEFAULT_SHEET_ID);
  const requirePrivate = corePrivateStrict || isTrue(process.env.KK_PUBLIC_SHEET_REQUIRE_PRIVATE);
  const coreState=CorePrivacy.state(process.env);
  const privateState = corePrivateStrict ? {
    configured:coreState.configured,
    authMode:coreState.authMode,
    sheetIdState:coreState.explicitSheetId?'CORE_SHEET_ID_EXPLICIT':'CORE_SHEET_ID_MISSING'
  } : privateSheets.configState(process.env);
  const hasPrivateReader = privateState.configured;

  // Non-secret runtime diagnostics for cutover acceptance. Never expose email, key,
  // token, Sheet ID, or credential material; only coarse readiness classifications.
  res.setHeader('X-KK-Private-Reader-Configured', hasPrivateReader ? '1' : '0');
  res.setHeader('X-KK-Private-Reader-Auth', privateState.authMode);
  res.setHeader('X-KK-Private-Reader-Sheet-State', privateState.sheetIdState);
  res.setHeader('X-KK-Private-Reader-Strict', requirePrivate ? '1' : '0');

  // Deliberately do not expose even a partial Sheet ID in response headers.
  // The old X-KK-Sheet-ID value also used a Unicode ellipsis, which Node rejects as an HTTP header value.
  res.setHeader('X-KK-Sheet-Config', envSheetId ? 'env' : (privateEnvSheetId ? 'private-env' : 'default'));

  if (!sheetId) {
    return send(res, 500, 'Public data source is not configured.');
  }

  const bypassCache = lineTestConfigured || isTrue(requestQueryValue(req, '_fresh'));
  const cacheEnv = bypassCache ? null : feedCacheStore();
  const cacheKeyFor = (sh, rg) => cacheEnv
    ? [sheetId, sh, rg, showPast ? '1' : '0', requirePrivate ? '1' : '0', privateState.authMode, corePrivateStrict ? coreState.transport : 'legacy'].join('|')
    : '';
  const cacheKey = cacheKeyFor(sheet, range);

  const storeProjectedInCache = (key, projected, guard) => {
    if (!cacheEnv || !key || (guard && guard.expired)) return;
    if (cacheEnv.store.size >= FEED_CACHE_MAX_ENTRIES && !cacheEnv.store.has(key)) {
      const oldestKey = cacheEnv.store.keys().next().value;
      if (oldestKey !== undefined) cacheEnv.store.delete(oldestKey);
    }
    cacheEnv.store.set(key, projected);
  };

  // Single-flight dual-tab batch prefetch: when strict Apps Script private reader is active
  // on compact storefront feeds (script.js sends compact=1 for 08_Web_Ready!A4:K + 09_Web_Packages!A4:N),
  // coalesce both feeds into ONE privateCoreReadBatch GAS RPC to eliminate competing cold GAS locks
  // while keeping non-compact standalone staging/diagnostic single-range callers on privateCoreRead.
  const isCompactStorefrontQuery = isTrue(requestQueryValue(req, 'compact'));
  const canDualBatch = Boolean(
    isCompactStorefrontQuery &&
    cacheEnv &&
    hasPrivateReader &&
    corePrivateStrict &&
    coreState.transport === 'apps-script' &&
    !showPast &&
    !eventShareId &&
    !sitemapMode &&
    ((sheet === '08_Web_Ready' && range === 'A4:K') || (sheet === '09_Web_Packages' && range === 'A4:N')) &&
    typeof CorePrivacy.readCsvBatch === 'function'
  );
  const dualBatchInflightKey = canDualBatch
    ? ['dual-batch', sheetId, privateState.authMode, coreState.transport].join('|')
    : '';

  const withDeadline = (promise, ms, code, guard) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (guard) guard.expired = true;
        reject(Object.assign(new Error(code), { code }));
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  };
  const totalBudgetMs = Math.max(300, Number(process.env.KK_DATA_TOTAL_BUDGET_MS) || 18000);
  const batchDeadlineMs = Math.min(totalBudgetMs, Math.max(200, Number(process.env.KK_DATA_BATCH_DEADLINE_MS) || 12000));

  const runDualBatchPrefetch = async (deadlineMs = batchDeadlineMs) => {
    const batchItems = [
      { sheet: '08_Web_Ready', range: 'A4:K' },
      { sheet: '09_Web_Packages', range: 'A4:N' }
    ];
    const guard = { expired: false };
    const upstreamStarted = Date.now();
    const csvList = await withDeadline(
      CorePrivacy.readCsvBatch({ sheetId, items: batchItems }),
      deadlineMs,
      'UPSTREAM_BATCH_TIMEOUT',
      guard
    );
    if (guard.expired) throw Object.assign(new Error('UPSTREAM_BATCH_TIMEOUT'), { code: 'UPSTREAM_BATCH_TIMEOUT' });
    const upstreamMs = Date.now() - upstreamStarted;
    if (!Array.isArray(csvList) || csvList.length !== 2 || !csvList[0] || !csvList[1]) {
      throw new Error('BATCH_EMPTY');
    }
    const outBySheet = {};
    for (let i = 0; i < batchItems.length; i++) {
      const item = batchItems[i];
      const projectStarted = Date.now();
      const singlePass = projectPublicFeedSinglePass(item.sheet, csvList[i], { showPast: false });
      const projectMs = Date.now() - projectStarted;
      if (singlePass.invalidSchema || singlePass.invalidProjection) {
        throw new Error('BATCH_PROJECTION_INVALID');
      }
      const projected = {
        ok: true,
        text: singlePass.text,
        source: 'private-owner-apps-script',
        dropped: singlePass.dropped,
        redacted: singlePass.redacted,
        pastDropped: singlePass.pastDropped,
        upstreamMs,
        projectMs,
        ts: Date.now()
      };
      storeProjectedInCache(cacheKeyFor(item.sheet, item.range), projected, guard);
      outBySheet[item.sheet] = projected;
    }
    return outBySheet;
  };

  const fetchAndProject = async (guard = null) => {
    const upstreamStarted = Date.now();
    let rawText = '';
    let readSource = '';
    let readPrivateError = null;

    if (hasPrivateReader) {
      try {
        rawText = corePrivateStrict
          ? await CorePrivacy.readCsv({sheetId,sheet,range})
          : await readPrivateCsv(sheetId, sheet, range);
        readSource = corePrivateStrict && coreState.transport==='apps-script' ? 'private-owner-apps-script' : 'private-service-account';
      } catch (err) {
        readPrivateError = err;
        if (requirePrivate) {
          return { ok: false, status: 503, source: 'private-read-failed', message: 'Private public-data reader is unavailable.' };
        }
      }
    } else if (requirePrivate) {
      return { ok: false, status: 503, source: 'private-not-configured', message: 'Private public-data reader is not configured.' };
    }

    if (!rawText) {
      if (requirePrivate) {
        return { ok: false, status: 503, source: 'private-empty', message: 'Private public-data reader returned no usable data.' };
      }
      try {
        rawText = await readPublicGvizCsv(sheetId, sheet, range);
        readSource = readPrivateError ? 'public-gviz-fallback-after-private-error' : 'public-gviz-fallback';
      } catch (err) {
        const status = Number(err && err.httpStatus) || 502;
        const message = err && err.name === 'AbortError'
          ? 'Google Sheets public-data proxy timed out.'
          : 'Public data source is unavailable.';
        return { ok: false, status, source: 'unavailable', message };
      }
    }

    const upstreamMs = Date.now() - upstreamStarted;
    const projectStarted = Date.now();
    const singlePass = projectPublicFeedSinglePass(sheet, rawText, { showPast });
    const projectMs = Date.now() - projectStarted;
    if (singlePass.invalidSchema) {
      return { ok: false, status: 502, source: readSource || 'unknown', message: 'Google Sheets returned an invalid public-data schema.' };
    }
    if (singlePass.invalidProjection) {
      return { ok: false, status: 502, source: 'invalid-public-projection', message: 'Public-data projection schema rejected.' };
    }
    const projected = {
      ok: true,
      text: singlePass.text,
      source: readSource,
      dropped: singlePass.dropped,
      redacted: singlePass.redacted,
      pastDropped: singlePass.pastDropped,
      upstreamMs,
      projectMs,
      ts: Date.now()
    };
    storeProjectedInCache(cacheKey, projected, guard);
    return projected;
  };

  const timeoutFailure = () => ({
    ok: false,
    status: 503,
    source: 'upstream-timeout',
    message: 'Public data upstream timed out.'
  });

  const runSingleFlight = (deadlineMs) => {
    const remainingMs = Number.isFinite(deadlineMs)
      ? deadlineMs
      : (totalBudgetMs - (Date.now() - requestStarted));
    if (remainingMs <= 80) return Promise.resolve(timeoutFailure());
    let pending = cacheEnv.inflight.get(cacheKey);
    if (!pending) {
      const guard = { expired: false };
      pending = withDeadline(fetchAndProject(guard), remainingMs, 'UPSTREAM_TOTAL_TIMEOUT', guard)
        .catch(err => {
          if (err && err.code === 'UPSTREAM_TOTAL_TIMEOUT') return timeoutFailure();
          throw err;
        })
        .finally(() => {
          if (cacheEnv.inflight.get(cacheKey) === pending) cacheEnv.inflight.delete(cacheKey);
        });
      cacheEnv.inflight.set(cacheKey, pending);
    }
    return withDeadline(pending, remainingMs, 'UPSTREAM_TOTAL_TIMEOUT')
      .catch(err => (err && err.code === 'UPSTREAM_TOTAL_TIMEOUT') ? timeoutFailure() : Promise.reject(err));
  };

  const runCoalesced = () => {
    if (!cacheEnv || !cacheKey) {
      const remainingMs = totalBudgetMs - (Date.now() - requestStarted);
      if (remainingMs <= 80) return Promise.resolve(timeoutFailure());
      const guard = { expired: false };
      return withDeadline(fetchAndProject(guard), remainingMs, 'UPSTREAM_TOTAL_TIMEOUT', guard)
        .catch(err => (err && err.code === 'UPSTREAM_TOTAL_TIMEOUT') ? timeoutFailure() : Promise.reject(err));
    }
    if (canDualBatch && dualBatchInflightKey) {
      const remainingMs = totalBudgetMs - (Date.now() - requestStarted);
      if (remainingMs <= 80) return Promise.resolve(timeoutFailure());
      const effectiveBatchMs = Math.min(batchDeadlineMs, remainingMs);
      let batchPending = cacheEnv.inflight.get(dualBatchInflightKey);
      if (!batchPending) {
        batchPending = runDualBatchPrefetch(effectiveBatchMs).finally(() => {
          if (cacheEnv.inflight.get(dualBatchInflightKey) === batchPending) {
            cacheEnv.inflight.delete(dualBatchInflightKey);
          }
        });
        cacheEnv.inflight.set(dualBatchInflightKey, batchPending);
      }
      return withDeadline(batchPending, remainingMs, 'UPSTREAM_BATCH_TIMEOUT')
        .then(bySheet => (bySheet && bySheet[sheet]) ? bySheet[sheet] : runSingleFlight())
        .catch(err => {
          const elapsed = Date.now() - requestStarted;
          if ((err && err.code === 'UPSTREAM_BATCH_TIMEOUT') || elapsed >= Math.floor(totalBudgetMs * 0.6)) {
            return timeoutFailure();
          }
          return runSingleFlight();
        });
    }
    return runSingleFlight();
  };

  let result;
  let cacheStatus = 'miss';
  const cached = cacheEnv && cacheKey ? cacheEnv.store.get(cacheKey) : null;
  const ageMs = cached ? (Date.now() - cached.ts) : Infinity;
  if (cached && ageMs < FEED_CACHE_FRESH_MS) {
    result = cached;
    cacheStatus = 'hit';
  } else {
    result = await runCoalesced();
  }

  if (!result || !result.ok) {
    res.setHeader('X-KK-Sheet-Source', (result && result.source) || 'unavailable');
    return send(res, (result && result.status) || 503, (result && result.message) || 'Public data source is unavailable.');
  }

  const compact = !eventShareId && !sitemapMode && isTrue(requestQueryValue(req, 'compact'));
  const projection = compact ? compactStorefrontFeed(sheet, result.text) : { text: result.text, dropped: 0 };
  const text = projection.text;
  if (compact) res.setHeader('X-KK-Compact-Rows-Dropped', String(projection.dropped));
  const source = result.source;
  if (result.dropped > 0) {
    res.setHeader('X-KK-Public-Rows-Dropped', String(result.dropped));
  }
  if (result.redacted > 0) {
    res.setHeader('X-KK-Public-Fields-Redacted', String(result.redacted));
  }
  if (result.pastDropped > 0) {
    res.setHeader('X-KK-Past-Rows-Dropped', String(result.pastDropped));
  }

  res.setHeader('X-KK-Sheet-Source', source);
  res.setHeader('X-KK-Feed-Cache', cacheStatus);
  // Only durations and bounded cache classifications; never expose credentials or row data.
  const timings = ['handler;dur=' + (Date.now() - requestStarted)];
  if (cacheStatus === 'miss') {
    if (Number.isFinite(result.upstreamMs)) timings.push('upstream;dur=' + result.upstreamMs);
    if (Number.isFinite(result.projectMs)) timings.push('projection;dur=' + result.projectMs);
  }
  res.setHeader('Server-Timing', timings.join(', '));
  if (sitemapMode) {
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    return send(res, 200, renderSitemapXml(text), 'application/xml; charset=utf-8');
  }
  if (eventShareId) {
    const shareLang = String(requestQueryValue(req, 'lang') || '').trim().toLowerCase() === 'en' ? 'en' : 'th';
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
    return send(res, 200, renderEventSharePage(eventShareId, text, shareLang), 'text/html; charset=utf-8');
  }
  if (sheet === '09_Web_Packages') {
    res.setHeader('X-KK-Package-Price-Source', '09_Web_Packages-direct-no-proxy-override');
  }
  res.setHeader('Cache-Control', 'no-store, max-age=0, must-revalidate');
  return send(res, 200, text, 'text/csv; charset=utf-8');
};

module.exports._test = {
  ALLOWED,
  clearFeedCache,
  compactStorefrontFeed,
  validatedPublicFeedRows,
  isTrue,
  parseCsvRows,
  serializeCsvRows,
  looksInternalPublicText,
  sanitizePublicTextValue,
  sanitizePublicCsv,
  projectPublicFeedSinglePass,
  filterPastPublicCsv,
  bangkokTodayISO,
  normalizePublicDate,
  dateFromEventId,
  escapeHtml,
  safeShareEventId,
  requestQueryValue,
  renderEventSharePage,
  renderSitemapXml,
  csvHeaderLooksValid,
  privateReaderConfigured,
};
