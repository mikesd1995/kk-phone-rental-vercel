'use strict';

// KK Phone Rental — LINE Free Bilingual Smart FAQ + Quick Replies
// Uses ONLY LINE Reply API (replyToken) = ฿0 cost, 0 monthly push quota.
// Strictly conservative matching: only triggers on clear short FAQ questions,
// never intercepts booking requests, status lookups, or multi-line custom chats.

const STOREFRONT_TH = 'https://kk-phone-rental.vercel.app/';
const STOREFRONT_EN = 'https://kk-phone-rental.vercel.app/?lang=en';

const FAQ_TOPICS = [
  {
    id: 'deposit',
    th: /(?:มัดจำ|ค่ามัดจำ|ประกันเครื่อง|ค่าประกัน|ต้องจ่ายก่อนไหม|จ่ายเงินตอนไหน|โอนก่อนไหม)/u,
    en: /\b(?:deposit|insurance|pay\s+in\s+advance|when\s+do\s+i\s+pay|payment\s+policy)\b/i,
    replyTh: '💳 นโยบายมัดจำและการชำระเงิน\n• ช่วงโปรโมชั่น: ฟรีประกันเครื่องและไม่ต้องวางมัดจำ เพียงกดติดตาม X (@KK_PhoneRental)\n• ชำระค่าเช่าเต็มจำนวนตอนรับเครื่องที่หน้างานค่ะ\n\nดูคิวว่างและจองได้ที่:\n' + STOREFRONT_TH,
    replyEn: '💳 Deposit & Payment Policy\n• Promo offer: No deposit and free device insurance — just follow us on X (@KK_PhoneRental).\n• Full payment is collected in person when you pick up the equipment at the venue.\n\nBrowse open dates & book:\n' + STOREFRONT_EN
  },
  {
    id: 'discount',
    th: /(?:ส่วนลด|โปรโมชั่น|โปรโมชัน|ลูกค้าใหม่|ลูกค้าเก่า|ลดกี่บาท|ลดเท่าไหร่)/u,
    en: /\b(?:discount|promo|promotion|coupon|returning\s+customer|first\s+time)\b/i,
    replyTh: '🎟️ ส่วนลดพิเศษ KK Phone Rental\n• ลูกค้าใหม่: ลด 40 บาท\n• ลูกค้าเก่าที่มีรีวิว: ลด 100 บาท\n• ฟรีประกันเครื่อง & ไม่เก็บมัดจำ (เพียงฟอล X @KK_PhoneRental)\n\nเช็กงานและราคาหน้าเว็บ:\n' + STOREFRONT_TH,
    replyEn: '🎟️ KK Phone Rental Discounts\n• First-time customers: 40 THB off\n• Returning customers with a review: 100 THB off\n• Zero deposit & free device insurance (follow X @KK_PhoneRental)\n\nView events & prices:\n' + STOREFRONT_EN
  },
  {
    id: 'accessories',
    th: /(?:อุปกรณ์.*(?:อะไร|บ้าง)|มีอะไรให้บ้าง|แถมอะไร|พาวเวอร์แบงค์|แบตสำรอง|กระเป๋า|เซ็ตเช่า)/u,
    en: /\b(?:what'?s\s+included|included|accessories|power\s*bank|pouch|in\s+the\s+set)\b/i,
    replyTh: '🎒 อุปกรณ์ที่ได้รับในเซ็ตเช่า\n• เซ็ตมือถือ: ตัวเครื่องมือถือ + กระเป๋าใส่มือถือ + แบตสำรอง (Powerbank)\n• หากเช่าเลนส์เสริมเพิ่ม: มีถุงใส่เลนส์และผ้าเช็ดเลนส์ให้ครบชุดค่ะ\n\nเลือกงานและแพ็กเกจ:\n' + STOREFRONT_TH,
    replyEn: '🎒 What’s Included in Your Rental\n• Phone set: Smartphone + carrying pouch + power bank\n• With add-on telephoto lens: Lens pouch + microfiber cleaning cloth\n\nSee available packages:\n' + STOREFRONT_EN
  },
  {
    id: 'pickup',
    th: /(?:รับเครื่องที่ไหน|คืนเครื่องที่ไหน|รับ-?คืนที่ไหน|รับของที่ไหน|ส่งแมสไหม|นัดรับยังไง|รับส่ง)/u,
    en: /\b(?:where\s+to\s+pick\s*up|pick\s*up\s+location|where.*return|delivery|meet\s*up)\b/i,
    replyTh: '📍 การรับและคืนอุปกรณ์\n• รับและคืนอุปกรณ์ที่หน้างานคอนเสิร์ต/อีเวนต์เท่านั้น พร้อมสอนวิธีใช้งานเบื้องต้นก่อนเข้างานค่ะ\n• เวลานัดรับสามารถแจ้งล่วงหน้าหรือยืนยันใกล้วันงานได้ค่ะ\n\nเช็กคิวงานที่เปิดรับจอง:\n' + STOREFRONT_TH,
    replyEn: '📍 Pick-Up & Return\n• Venue pick-up and return only (right at the concert/event venue), including a quick walkthrough before the show.\n• You can confirm your preferred pick-up time when booking or closer to event day.\n\nBrowse events:\n' + STOREFRONT_EN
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
    th: /(?:เช่ายังไง|จองยังไง|วิธีเช่า|วิธีจอง|ขั้นตอนการเช่า|ขั้นตอนการจอง)/u,
    en: /\b(?:how\s+to\s+rent|how\s+to\s+book|booking\s+steps|how\s+does\s+it\s+work)\b/i,
    replyTh: '📱 วิธีเช่ามือถือกับ KK Phone Rental (3 ขั้นตอนง่ายๆ)\n1. เปิดหน้าเว็บเลือกงานคอนเสิร์ต/แฟนมีทที่ต้องการ\n2. เลือกรุ่นมือถือ/แพ็กเกจเลนส์ แล้วกด “จองเลย” เพื่อส่งข้อความจองใน LINE นี้\n3. รอร้านยืนยันคิว แล้วนัดรับ-คืนและชำระเงินที่หน้างานได้เลยค่ะ\n\nเลือกงานและเช็กคิวว่าง:\n' + STOREFRONT_TH,
    replyEn: '📱 How to Rent (3 Easy Steps)\n1. Open our storefront and pick your concert or fan meeting.\n2. Choose your phone/lens package and tap “Book now” to send your request here on LINE.\n3. Wait for confirmation, then pick up, pay, and return right at the venue.\n\nBrowse events & availability:\n' + STOREFRONT_EN
  },
  {
    id: 'pricing',
    th: /(?:ราคาเท่าไหร่|เรทราคา|ค่าเช่าเท่าไหร่|กี่บาท|ขอราคา|ดูราคา|มีรุ่นไหนบ้าง|รุ่นอะไรบ้าง)/u,
    en: /\b(?:how\s+much|price|pricing|rates?|what\s+models?|available\s+models?)\b/i,
    replyTh: '💰 ราคาและรุ่นที่ให้บริการ\n• รุ่นหลัก: Vivo X300 Pro และ Vivo X500 Pro Max (พร้อมตัวเลือกเลนส์ซูม 200mm / 400mm)\n• ราคาแตกต่างตามแต่ละงานและแพ็กเกจ สามารถเช็กราคาและคิวว่างแบบเรียลไทม์ได้ที่:\n' + STOREFRONT_TH + '\n\nลูกค้าใหม่ลด 40฿ · ลูกค้าเก่ามีรีวิวลด 100฿ ค่ะ',
    replyEn: '💰 Pricing & Available Models\n• Models: Vivo X300 Pro & Vivo X500 Pro Max (with optional 200mm / 400mm telephoto lens bundles).\n• Exact pricing & live slot availability vary by event — check anytime at:\n' + STOREFRONT_EN + '\n\n40 THB off for new customers · 100 THB off for returning customers with a review.'
  }
];

function quickReplyItems(lang) {
  if (lang === 'en') {
    return {
      items: [
        { type: 'action', action: { type: 'message', label: '📋 My Booking', text: 'my booking' } },
        { type: 'action', action: { type: 'message', label: '💰 Pricing', text: 'pricing' } },
        { type: 'action', action: { type: 'message', label: '💳 Deposit?', text: 'deposit' } },
        { type: 'action', action: { type: 'message', label: '📱 How to rent', text: 'how to rent' } }
      ]
    };
  }
  return {
    items: [
      { type: 'action', action: { type: 'message', label: '📋 เช็กคิวของฉัน', text: 'เช็กคิว' } },
      { type: 'action', action: { type: 'message', label: '💰 ดูราคา/รุ่น', text: 'ราคาเท่าไหร่' } },
      { type: 'action', action: { type: 'message', label: '💳 มีมัดจำไหม?', text: 'มีมัดจำไหม' } },
      { type: 'action', action: { type: 'message', label: '📱 วิธีเช่า', text: 'เช่ายังไง' } }
    ]
  };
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
  matchFaqQuery,
  quickReplyItems,
  handleFaqQuery
};
