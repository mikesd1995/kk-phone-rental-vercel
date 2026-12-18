'use strict';

const { getSiteOrigin } = require('./site-origin');

// KK Phone Rental — LINE Self-Service Booking Status Lookup (READ-ONLY, FREE replyToken)
// Strict security invariants:
// 1. Only triggers on explicit self-service status queries (never intercepts normal chat or bookings).
// 2. Matches rows STRICTLY by authenticated 1-on-1 LINE userId (event.source.userId === customer_contact).
// 3. Never discloses whether a BK-... ID belongs to another customer (no existence oracle).
// 4. Never emits customer_phone, customer_contact, staff_note, drive_link, or asset IDs.
// 5. Replies ONLY via LINE Reply API (0 monthly Push quota).

const CorePrivacy = require('./core-sheet-private-reader');
const LineIdentity = require('./kk-line-identity');

const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const ACTIVE_STATUSES = new Set(['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded']);
const BK_ID_RE = /^BK-\d{8}-\d{3,4}$/i;

const TH_KEYWORD_RE = /^(?:เช็กคิว|เช็คคิว|เช็กสถานะ|เช็คสถานะ|สถานะคิว|สถานะการจอง|ดูคิว(?:ของฉัน)?|ตรวจสอบ(?:คิว|การจอง))(?:\s+(BK-\d{8}-\d{3,4}))?(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ|นะ|นะคะ|นะครับ))*\s*[?!？]*$/iu;
const EN_KEYWORD_RE = /^(?:check\s+booking|my\s+bookings?|booking\s+status|check\s+status|status|check)(?:\s+(BK-\d{8}-\d{3,4}))?(?:\s+please)?\s*[?!]*$/i;

function parseStatusQuery(text) {
  const s = String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 80 || s.includes('\n')) return null;

  let m = s.match(TH_KEYWORD_RE);
  if (m) {
    return { lang: 'th', booking_id: m[1] ? m[1].toUpperCase() : '' };
  }
  m = s.match(EN_KEYWORD_RE);
  if (m) {
    // Bare "check" without a booking_id is too broad for normal English chat.
    if (/^check(?:\s+please)?\s*[?!]*$/i.test(s)) return null;
    return { lang: 'en', booking_id: m[1] ? m[1].toUpperCase() : '' };
  }
  return null;
}

function statusLabel(status, lang) {
  const st = String(status || '').trim().toLowerCase();
  const en = lang === 'en';
  const map = {
    pending: en ? '⏳ Pending confirmation' : '⏳ รอร้านยืนยันคิว',
    confirmed: en ? '✅ Confirmed' : '✅ ยืนยันคิวแล้ว',
    prepared: en ? '📦 Equipment prepared' : '📦 เตรียมอุปกรณ์เรียบร้อย',
    picked_up: en ? '📱 Picked up (in use)' : '📱 รับอุปกรณ์แล้ว',
    returned: en ? '🔄 Returned (uploading files)' : '🔄 คืนอุปกรณ์แล้ว (รอส่งไฟล์)',
    uploaded: en ? '☁️ Files uploaded' : '☁️ อัปโหลดไฟล์เรียบร้อย',
    completed: en ? '🎉 Completed' : '🎉 เสร็จสิ้นแล้ว',
    cancelled: en ? '❌ Cancelled' : '❌ ยกเลิกแล้ว',
    no_show: en ? '⚠️ No show' : '⚠️ ไม่มารับตามนัด'
  };
  return map[st] || (en ? 'In progress' : 'อยู่ระหว่างดำเนินการ');
}

function packageLabel(packageType, lang) {
  const pkg = String(packageType || '').trim().toLowerCase();
  const en = lang === 'en';
  if (pkg === 'phone_lens_bundle') return en ? 'Phone + Lens Bundle' : 'มือถือ + เลนส์เสริม';
  if (pkg === 'phone_only') return en ? 'Phone Only' : 'เฉพาะมือถือ';
  if (pkg === 'lens_only') return en ? 'Lens Only' : 'เฉพาะเลนส์เสริม';
  return String(packageType || '').trim() || (en ? 'Rental package' : 'แพ็กเกจเช่า');
}

function formatBaht(raw, lang) {
  const n = Number(String(raw || '').replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n <= 0) return '';
  const formatted = n.toLocaleString('en-US');
  return lang === 'en' ? `${formatted} THB` : `${formatted} บาท`;
}

function parseDateSortKey(raw) {
  const s = String(raw || '').trim();
  let m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (m) {
    let y = Number(m[3]);
    if (y > 2500) y -= 543;
    return `${String(y).padStart(4, '0')}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return '9999-99-99';
}

function filterOwnedBookings(values, senderUserId, requestedBookingId) {
  if (!Array.isArray(values) || values.length < 2 || !LineIdentity.isUserId(senderUserId)) return [];
  const headers = (values[0] || []).map(h => String(h || '').trim().toLowerCase());
  const idx = {
    booking_id: headers.indexOf('booking_id'),
    booking_status: headers.indexOf('booking_status'),
    customer_contact: headers.indexOf('customer_contact'),
    package_type: headers.indexOf('package_type'),
    pickup_time: headers.indexOf('pickup_time'),
    event_name: headers.indexOf('event_name'),
    event_date: headers.indexOf('event_date'),
    package_price: headers.indexOf('package_price')
  };
  if (idx.booking_id < 0 || idx.booking_status < 0 || idx.customer_contact < 0) return [];

  const targetId = requestedBookingId && BK_ID_RE.test(requestedBookingId) ? requestedBookingId.toUpperCase() : '';
  const owned = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    const contact = String(r[idx.customer_contact] || '').trim();
    if (contact !== senderUserId) continue;
    const bookingId = String(r[idx.booking_id] || '').trim();
    const status = String(r[idx.booking_status] || '').trim().toLowerCase();
    if (!bookingId || !status) continue;
    if (targetId && bookingId.toUpperCase() !== targetId) continue;
    owned.push({
      booking_id: bookingId,
      booking_status: status,
      event_name: idx.event_name >= 0 ? String(r[idx.event_name] || '').trim() : '',
      event_date: idx.event_date >= 0 ? String(r[idx.event_date] || '').trim() : '',
      package_type: idx.package_type >= 0 ? String(r[idx.package_type] || '').trim() : '',
      package_price: idx.package_price >= 0 ? String(r[idx.package_price] || '').trim() : '',
      pickup_time: idx.pickup_time >= 0 ? String(r[idx.pickup_time] || '').trim() : ''
    });
  }

  if (targetId) return owned.slice(0, 1);

  const active = owned
    .filter(b => ACTIVE_STATUSES.has(b.booking_status))
    .sort((a, b) => parseDateSortKey(a.event_date).localeCompare(parseDateSortKey(b.event_date)));
  if (active.length) return active.slice(0, 3);

  const completed = owned
    .filter(b => b.booking_status === 'completed')
    .sort((a, b) => parseDateSortKey(b.event_date).localeCompare(parseDateSortKey(a.event_date)));
  return completed.slice(0, 1);
}

function buildStatusReplyText(bookings, query) {
  const en = query && query.lang === 'en';
  const requestedId = query && query.booking_id ? query.booking_id : '';
  if (!bookings || !bookings.length) {
    if (en) {
      return requestedId
        ? `No booking matching ${requestedId} was found for this LINE account.\nIf you booked under another account or need assistance, please message our staff here.`
        : `No active bookings were found for this LINE account.\nBrowse available dates and book anytime at:\n${getSiteOrigin()}/?lang=en`;
    }
    return requestedId
      ? `ไม่พบรายการจอง ${requestedId} ที่ผูกกับบัญชี LINE นี้ค่ะ\nหากจองผ่านช่องทางอื่นหรือต้องการให้แอดมินช่วยตรวจสอบ พิมพ์แจ้งชื่อเล่นและวันงานไว้ได้เลยนะคะ`
      : `ยังไม่พบคิวจองที่กำลังดำเนินการสำหรับบัญชี LINE นี้ค่ะ\nสามารถดูคิวว่างและจองได้ที่:\n${getSiteOrigin()}/`;
  }

  const header = en
    ? (bookings.length === 1 ? '📋 Your Booking Status' : `📋 Your Bookings (${bookings.length})`)
    : (bookings.length === 1 ? '📋 สถานะการจองของคุณ' : `📋 รายการจองของคุณ (${bookings.length} คิว)`);

  const blocks = bookings.map(b => {
    const lines = [
      `${en ? 'Booking ID' : 'รหัสจอง'}: ${b.booking_id}`,
      `${en ? 'Status' : 'สถานะ'}: ${statusLabel(b.booking_status, query.lang)}`
    ];
    if (b.event_name) lines.push(`${en ? 'Event' : 'งาน'}: ${b.event_name}`);
    if (b.event_date) lines.push(`${en ? 'Date' : 'วันที่'}: ${b.event_date}`);
    lines.push(`${en ? 'Package' : 'แพ็กเกจ'}: ${packageLabel(b.package_type, query.lang)}`);
    const priceText = formatBaht(b.package_price, query.lang);
    if (priceText) lines.push(`${en ? 'Price' : 'ราคา'}: ${priceText}`);
    if (b.pickup_time) lines.push(`${en ? 'Pick-up' : 'เวลารับ'}: ${b.pickup_time}`);
    return lines.join('\n');
  });

  const footer = en
    ? 'If you need to update your pick-up time or details, reply here and our team will assist you.'
    : 'หากต้องการแจ้งเวลารับเครื่องหรือแก้ไขรายละเอียด พิมพ์แจ้งไว้ในแชทนี้ได้เลยนะคะ';

  return `${header}\n\n${blocks.join('\n──────────\n')}\n\n${footer}`;
}

async function handleStatusQuery(event, env = process.env, options = {}) {
  const text = event && event.message && event.message.type === 'text' ? event.message.text : '';
  const query = parseStatusQuery(text);
  if (!query) return { handled: false };

  if (options.signatureVerified !== true) return { handled: false };
  const replyFn = options.replyFn;
  if (typeof replyFn !== 'function') return { handled: false };

  const senderUserId = event && event.source && event.source.type === 'user' ? String(event.source.userId || '').trim() : '';
  if (!LineIdentity.isUserId(senderUserId)) {
    const msg = query.lang === 'en'
      ? 'Please check your booking status from a 1-on-1 chat with our LINE OA.'
      : 'กรุณาเช็กสถานะการจองจากแชทส่วนตัวกับ LINE OA ค่ะ';
    await replyFn(event.replyToken, { type: 'text', text: msg });
    return { handled: true, status: 'STATUS_LOOKUP_PRIVATE_CHAT_REQUIRED', count: 0 };
  }

  const sheetId = String(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
  const readValuesFn = options.readValuesFn || CorePrivacy.readValues;
  if (!options.readValuesFn && (!CorePrivacy.enabled(env) || !CorePrivacy.state(env).configured)) {
    return { handled: false };
  }

  try {
    const values = await readValuesFn({ sheetId, sheet: '00_Master_Booking', range: 'A4:X', env });
    const owned = filterOwnedBookings(values, senderUserId, query.booking_id);
    const replyText = buildStatusReplyText(owned, query);
    await replyFn(event.replyToken, { type: 'text', text: replyText });
    return { handled: true, status: owned.length ? 'STATUS_LOOKUP_FOUND' : 'STATUS_LOOKUP_EMPTY', count: owned.length };
  } catch (err) {
    console.warn('[line-status-lookup]', JSON.stringify({ code: String(err && err.code || 'STATUS_LOOKUP_FAILED').slice(0, 60) }));
    const fallback = query.lang === 'en'
      ? 'We could not load your booking status right now. Please wait a moment or message our team here.'
      : 'ระบบไม่สามารถตรวจสอบสถานะคิวได้ชั่วคราวค่ะ กรุณารอสักครู่หรือแจ้งชื่อเล่นและวันงานไว้ให้แอดมินช่วยเช็กให้นะคะ';
    await replyFn(event.replyToken, { type: 'text', text: fallback });
    return { handled: true, status: 'STATUS_LOOKUP_UNAVAILABLE', count: 0 };
  }
}

module.exports = {
  parseStatusQuery,
  statusLabel,
  packageLabel,
  filterOwnedBookings,
  buildStatusReplyText,
  handleStatusQuery
};
