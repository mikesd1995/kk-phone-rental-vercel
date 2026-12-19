'use strict';

// KK Phone Rental — LINE Free Bilingual Smart FAQ + Quick Replies
// Uses ONLY LINE Reply API (replyToken) = ฿0 cost, 0 monthly push quota.
// Strictly conservative matching: only triggers on clear short FAQ questions,
// never intercepts booking requests, status lookups, or multi-line custom chats.

const CorePrivacy = require('./core-sheet-private-reader');
const {
  bangkokDateKey,
  normalizeDateKey,
  formatShortDayMonth,
  tableToObjects,
  clip
} = require('./kk-bangkok-date-utils');

const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const { getSiteOrigin } = require('./site-origin');
const storefront = lang => getSiteOrigin() + (lang === 'en' ? '/?lang=en' : '/');

const AVAIL_TH_RE = /(?:มีคิวว่างไหม|ดูคิวว่าง|คิวว่าง|งานไหนว่าง|มีงานอะไรบ้าง|เปิดจองงานไหน|ว่างไหม)/u;
const AVAIL_EN_RE = /\b(?:available\s+(?:dates?|events?|slots?)|upcoming\s+(?:events?|concerts?)|open\s+events?|what\s+events?\s+are\s+open|check\s+availability)\b/i;

const FAQ_TOPICS = [
  {
    id: 'deposit',
    th: /(?:มัดจำ|ค่ามัดจำ|ประกันเครื่อง|ค่าประกัน|ต้องจ่ายก่อนไหม|จ่ายเงินตอนไหน|โอนก่อนไหม)/u,
    en: /\b(?:deposit|insurance|pay\s+in\s+advance|when\s+do\s+i\s+pay|payment\s+policy)\b/i,
    get replyTh() { return '💳 นโยบายมัดจำและการชำระเงิน\n• ช่วงโปรโมชั่น: ฟรีประกันเครื่องและไม่ต้องวางมัดจำ เพียงกดติดตาม X (@KK_PhoneRental)\n• ชำระค่าเช่าเต็มจำนวนตอนรับเครื่องที่หน้างานค่ะ\n\nดูคิวว่างและจองได้ที่:\n' + storefront('th'); },
    get replyEn() { return '💳 Deposit & Payment Policy\n• Promo offer: No deposit and free device insurance — just follow us on X (@KK_PhoneRental).\n• Full payment is collected in person when you pick up the equipment at the venue.\n\nBrowse open dates & book:\n' + storefront('en'); }
  },
  {
    id: 'discount',
    th: /(?:ส่วนลด|โปรโมชั่น|โปรโมชัน|ลูกค้าใหม่|ลูกค้าเก่า|ลดกี่บาท|ลดเท่าไหร่)/u,
    en: /\b(?:discount|promo|promotion|coupon|returning\s+customer|first\s+time)\b/i,
    get replyTh() { return '🎟️ ส่วนลดพิเศษ KK Phone Rental\n• ลูกค้าใหม่: ลด 40 บาท\n• ลูกค้าเก่าที่มีรีวิว: ลด 100 บาท\n• ฟรีประกันเครื่อง & ไม่เก็บมัดจำ (เพียงฟอล X @KK_PhoneRental)\n\nเช็กงานและราคาหน้าเว็บ:\n' + storefront('th'); },
    get replyEn() { return '🎟️ KK Phone Rental Discounts\n• First-time customers: 40 THB off\n• Returning customers with a review: 100 THB off\n• Zero deposit & free device insurance (follow X @KK_PhoneRental)\n\nView events & prices:\n' + storefront('en'); }
  },
  {
    id: 'accessories',
    th: /(?:อุปกรณ์.*(?:อะไร|บ้าง)|มีอะไรให้บ้าง|แถมอะไร|พาวเวอร์แบงค์|แบตสำรอง|กระเป๋า|เซ็ตเช่า)/u,
    en: /\b(?:what'?s\s+included|included|accessories|power\s*bank|pouch|in\s+the\s+set)\b/i,
    get replyTh() { return '🎒 อุปกรณ์ที่ได้รับในเซ็ตเช่า\n• เซ็ตมือถือ: ตัวเครื่องมือถือ + กระเป๋าใส่มือถือ + แบตสำรอง (Powerbank)\n• หากเช่าเลนส์เสริมเพิ่ม: มีถุงใส่เลนส์และผ้าเช็ดเลนส์ให้ครบชุดค่ะ\n\nเลือกงานและแพ็กเกจ:\n' + storefront('th'); },
    get replyEn() { return '🎒 What’s Included in Your Rental\n• Phone set: Smartphone + carrying pouch + power bank\n• With add-on telephoto lens: Lens pouch + microfiber cleaning cloth\n\nSee available packages:\n' + storefront('en'); }
  },
  {
    id: 'pickup',
    th: /(?:รับเครื่องที่ไหน|คืนเครื่องที่ไหน|รับ-?คืนที่ไหน|รับของที่ไหน|ส่งแมสไหม|นัดรับยังไง|รับส่ง)/u,
    en: /\b(?:where\s+to\s+pick\s*up|pick\s*up\s+location|where.*return|delivery|meet\s*up)\b/i,
    get replyTh() { return '📍 การรับและคืนอุปกรณ์\n• รับและคืนอุปกรณ์ที่หน้างานคอนเสิร์ต/อีเวนต์เท่านั้น พร้อมสอนวิธีใช้งานเบื้องต้นก่อนเข้างานค่ะ\n• เวลานัดรับสามารถแจ้งล่วงหน้าหรือยืนยันใกล้วันงานได้ค่ะ\n\nเช็กคิวงานที่เปิดรับจอง:\n' + storefront('th'); },
    get replyEn() { return '📍 Pick-Up & Return\n• Venue pick-up and return only (right at the concert/event venue), including a quick walkthrough before the show.\n• You can confirm your preferred pick-up time when booking or closer to event day.\n\nBrowse events:\n' + storefront('en'); }
  },
  {
    id: 'documents',
    th: /(?:ใช้เอกสารอะไร|เอกสารอะไรบ้าง|บัตรประชาชน|พาสปอร์ต|ใบขับขี่)/u,
    en: /\b(?:documents?|id\s+card|passport|driver'?s?\s+licen[cs]e|what\s+do\s+i\s+need\s+to\s+bring)\b/i,
    replyTh: '🪪 เอกสารที่ใช้ในการเช่า\n• รูปถ่ายบัตรประชาชน / ใบขับขี่ / Passport คู่กับหลักฐานการเข้างาน (บัตรคอนเสิร์ต/สิทธิ์เข้างาน)\n• ถ่ายรูปคู่กับมือถือและอุปกรณ์อีกครั้งตอนรับเครื่องที่หน้างานค่ะ',
    replyEn: '🪪 Required Documents\n• A photo of your Thai ID card, driver’s licence, or passport together with your event-entry proof.\n• Plus a quick verification photo with the phone & accessories at venue pick-up.'
  },
  {
    id: 'drive',
    th: /(?:ไฟล์.*(?:กี่วัน|ไม่ชัด)|google\s*drive|ลิงก์รูป|ดาวน์โหลดรูป|เก็บไฟล์กี่วัน)/iu,
    en: /\b(?:google\s*drive|blurry|photo\s+quality|how\s+long.*(?:keep|store)|download\s+files?)\b/i,
    replyTh: '☁️ การรับไฟล์รูป/วิดีโอผ่าน Google Drive\n• ร้านเก็บไฟล์ไว้บน Google Drive ให้ฟรีประมาณ 30 วัน\n• แนะนำให้กด “ดาวน์โหลดลงเครื่อง” เพื่อความคมชัดสูงสุด (การดูผ่าน Preview บนเว็บจะถูกลดความละเอียดลงค่ะ)',
    replyEn: '☁️ Google Drive Photo/Video Delivery\n• Files are stored on Google Drive for approximately 30 days.\n• Please download files directly to your device for full original quality (web preview compresses resolution).'
  },
  {
    id: 'howto',
    th: /(?:เช่ายังไง|จองยังไง|วิธีเช่า|วิธีจอง|ขั้นตอนการเช่า|ขั้นตอนการจอง|คำถามที่พบบ่อย|คำถามยอดฮิต|ถามตอบ)/u,
    en: /\b(?:how\s+to\s+rent|how\s+to\s+book|booking\s+steps|how\s+does\s+it\s+work|faq|frequently\s+asked)\b/i,
    get replyTh() { return '📱 วิธีเช่ามือถือกับ KK Phone Rental (3 ขั้นตอนง่ายๆ)\n1. เปิดหน้าเว็บเลือกงานคอนเสิร์ต/แฟนมีทที่ต้องการ\n2. เลือกรุ่นมือถือ/แพ็กเกจเลนส์ แล้วกด “จองเลย” เพื่อส่งข้อความจองใน LINE นี้\n3. รอร้านยืนยันคิว แล้วนัดรับ-คืนและชำระเงินที่หน้างานได้เลยค่ะ\n\nเลือกงานและเช็กคิวว่าง:\n' + storefront('th'); },
    get replyEn() { return '📱 How to Rent (3 Easy Steps)\n1. Open our storefront and pick your concert or fan meeting.\n2. Choose your phone/lens package and tap “Book now” to send your request here on LINE.\n3. Wait for confirmation, then pick up, pay, and return right at the venue.\n\nBrowse events & availability:\n' + storefront('en'); }
  },
  {
    id: 'pricing',
    th: /(?:ราคาเท่าไหร่|เรทราคา|ค่าเช่าเท่าไหร่|กี่บาท|ขอราคา|ดูราคา|มีรุ่นไหนบ้าง|รุ่นอะไรบ้าง)/u,
    en: /\b(?:how\s+much|price|pricing|rates?|what\s+models?|available\s+models?)\b/i,
    get replyTh() { return '💰 ราคาและรุ่นที่ให้บริการ\n• รุ่นหลัก: Vivo X300 Pro และ Vivo X500 Pro Max (พร้อมตัวเลือกเลนส์ซูม 200mm / 400mm)\n• ราคาแตกต่างตามแต่ละงานและแพ็กเกจ สามารถเช็กราคาและคิวว่างแบบเรียลไทม์ได้ที่:\n' + storefront('th') + '\n\nลูกค้าใหม่ลด 40฿ · ลูกค้าเก่ามีรีวิวลด 100฿ ค่ะ'; },
    get replyEn() { return '💰 Pricing & Available Models\n• Models: Vivo X300 Pro & Vivo X500 Pro Max (with optional 200mm / 400mm telephoto lens bundles).\n• Exact pricing & live slot availability vary by event — check anytime at:\n' + storefront('en') + '\n\n40 THB off for new customers · 100 THB off for returning customers with a review.'; }
  }
];

function quickReplyItems(lang) {
  if (lang === 'en') {
    return {
      items: [
        { type: 'action', action: { type: 'message', label: '📅 Open Events', text: 'open events' } },
        { type: 'action', action: { type: 'message', label: '📋 My Booking', text: 'my booking' } },
        { type: 'action', action: { type: 'message', label: '💰 Pricing', text: 'pricing' } },
        { type: 'action', action: { type: 'message', label: '💳 Deposit?', text: 'deposit' } },
        { type: 'action', action: { type: 'message', label: '📱 How to rent', text: 'how to rent' } }
      ]
    };
  }
  return {
    items: [
      { type: 'action', action: { type: 'message', label: '📅 คิวว่างเร็วๆ นี้', text: 'คิวว่าง' } },
      { type: 'action', action: { type: 'message', label: '📋 เช็กคิวของฉัน', text: 'เช็กคิว' } },
      { type: 'action', action: { type: 'message', label: '💰 ดูราคา/รุ่น', text: 'ราคาเท่าไหร่' } },
      { type: 'action', action: { type: 'message', label: '💳 มีมัดจำไหม?', text: 'มีมัดจำไหม' } },
      { type: 'action', action: { type: 'message', label: '📱 วิธีเช่า', text: 'เช่ายังไง' } }
    ]
  };
}

function matchAvailabilityQuery(text) {
  const raw = String(text || '');
  if (raw.includes('\n') || raw.includes('\r')) return null;
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 100) return null;
  if (/\bBK-\d{8}-\d{3,4}\b/i.test(s)) return null;
  if (/(?:สนใจเช่ามือถือ|Interested in phone rental|Event:|งาน:)/i.test(s)) return null;
  const hasThai = /[\u0E00-\u0E7F]/.test(s);
  if (hasThai && AVAIL_TH_RE.test(s)) return { topicId: 'live_availability', lang: 'th' };
  if (!hasThai && AVAIL_EN_RE.test(s)) return { topicId: 'live_availability', lang: 'en' };
  return null;
}

function formatOpenEventsReply(webReadyValues, lang, now = new Date()) {
  const today = bangkokDateKey(now, 0);
  const en = lang === 'en';
  const open = [];
  const latest = new Map();
  for (const row of tableToObjects(webReadyValues)) {
    latest.set(String(row.event_id || '').trim(), row);
  }
  for (const [eid, row] of latest) {
    if (!eid) continue;
    const action = String(row.action_for_web || '').trim().toLowerCase();
    const status = String(row.booking_status_for_web || '').trim().toLowerCase();
    if (action !== 'show' || !['เปิดจอง', 'open'].includes(status)) continue;
    const dateKey = normalizeDateKey(row.event_date_text) || (eid.match(/^EVT-(\d{4})(\d{2})(\d{2})-/) ? `${eid.slice(4, 8)}-${eid.slice(8, 10)}-${eid.slice(10, 12)}` : '');
    if (dateKey && dateKey < today) continue;
    const phones = Number(String(row.available_phone_count || '0').replace(/,/g, '')) || 0;
    const lenses = Number(String(row.available_lens_count || '0').replace(/,/g, '')) || 0;
    if (!Number.isSafeInteger(phones) || phones <= 0) continue;
    open.push({
      event_id: eid,
      event_name: row.event_name || eid,
      event_date: dateKey || '9999-99-99',
      date_label: dateKey ? formatShortDayMonth(dateKey) : (row.event_date_text || '-'),
      phones,
      lenses,
      url: `${getSiteOrigin()}/event/${encodeURIComponent(eid)}${en ? '?lang=en' : ''}`
    });
  }
  open.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.event_name.localeCompare(b.event_name));
  if (!open.length) {
    return en
      ? `📅 Live Availability\nAll upcoming listed dates are currently full or being updated. Check full schedule anytime at:\n${storefront('en')}`
      : `📅 เช็กคิวว่างล่าสุด\nตอนนี้หน้าเว็บกำลังอัปเดตรอบงานใหม่ ดูตารางทั้งหมดและจองคิวหลุดได้ที่:\n${storefront('th')}`;
  }
  const top = open.slice(0, 5);
  const lines = top.map((ev, i) =>
    `${i + 1}. ${ev.date_label} · ${clip(ev.event_name, 46)}\n` +
    (en ? `   Slots: 📱${ev.phones} phone / 🔭${ev.lenses} lens\n` : `   คิวว่าง: มือถือ ${ev.phones} · เลนส์ ${ev.lenses}\n`) +
    `   👉 ${ev.url}`
  );
  const more = open.length > top.length
    ? (en ? `\n\n+${open.length - top.length} more open events at:\n${storefront('en')}` : `\n\n+ อีก ${open.length - top.length} งานที่ยังเปิดรับจอง ดูทั้งหมดที่:\n${storefront('th')}`)
    : (en ? `\n\nBrowse all events:\n${storefront('en')}` : `\n\nดูงานทั้งหมดและจองเลย:\n${storefront('th')}`);
  const header = en
    ? `📅 Upcoming Open Events (${open.length} available)`
    : `📅 งานคอนเสิร์ต/แฟนมีทที่ยังมีคิวว่าง (${open.length} งาน)`;
  return `${header}\n\n${lines.join('\n\n')}${more}`;
}

function matchFaqQuery(text) {
  const raw = String(text || '');
  if (raw.includes('\n') || raw.includes('\r')) return null;
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 100) return null;
  // Never intercept formatted booking drafts or explicit booking IDs.
  if (/\bBK-\d{8}-\d{3,4}\b/i.test(s)) return null;
  if (/(?:สนใจเช่ามือถือ|Interested in phone rental|Event:|งาน:)/i.test(s)) return null;

  const hasThai = /[\u0E00-\u0E7F]/.test(s);
  for (const topic of FAQ_TOPICS) {
    if (hasThai) {
      if (topic.th.test(s) || topic.en.test(s)) return { topicId: topic.id, lang: 'th', text: topic.replyTh };
    } else {
      if (topic.en.test(s)) return { topicId: topic.id, lang: 'en', text: topic.replyEn };
    }
  }
  return null;
}

async function handleFaqQuery(event, options = {}) {
  if (options.signatureVerified !== true) return { handled: false };
  const replyFn = options.replyFn;
  if (typeof replyFn !== 'function') return { handled: false };
  const text = event && event.message && event.message.type === 'text' ? event.message.text : '';

  const avail = matchAvailabilityQuery(text);
  if (avail) {
    const env = options.env || process.env;
    const sheetId = String(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
    const readValuesFn = options.readValuesFn || CorePrivacy.readValues;
    let replyText;
    try {
      const canRead = typeof options.readValuesFn === 'function' || (CorePrivacy.enabled(env) && CorePrivacy.state(env).configured);
      if (canRead) {
        const values = await readValuesFn({ sheetId, sheet: '08_Web_Ready', range: 'A4:K', env });
        replyText = formatOpenEventsReply(values, avail.lang, options.now || new Date());
      } else {
        replyText = avail.lang === 'en'
          ? `📅 Check live slot availability and book anytime at:\n${storefront('en')}`
          : `📅 เช็กคิวว่างแบบเรียลไทม์และเลือกงานที่ต้องการได้ที่:\n${storefront('th')}`;
      }
    } catch (_) {
      replyText = avail.lang === 'en'
        ? `📅 Check live slot availability and book anytime at:\n${storefront('en')}`
        : `📅 เช็กคิวว่างแบบเรียลไทม์และเลือกงานที่ต้องการได้ที่:\n${storefront('th')}`;
    }
    await replyFn(event.replyToken, {
      type: 'text',
      text: replyText,
      quickReply: quickReplyItems(avail.lang)
    });
    return { handled: true, status: 'FAQ_LIVE_AVAILABILITY_REPLIED', topic: 'live_availability', lang: avail.lang };
  }

  const match = matchFaqQuery(text);
  if (!match) return { handled: false };

  await replyFn(event.replyToken, {
    type: 'text',
    text: match.text,
    quickReply: quickReplyItems(match.lang)
  });
  return { handled: true, status: 'FAQ_AUTO_REPLIED', topic: match.topicId, lang: match.lang };
}

module.exports = {
  matchAvailabilityQuery,
  formatOpenEventsReply,
  matchFaqQuery,
  quickReplyItems,
  handleFaqQuery
};
