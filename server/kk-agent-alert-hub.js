'use strict';

// KK Phone Rental — KKPhoneAgent Alert Hub (READ-ONLY, ฿0 Cost)
// Powers 3 operational radars for the owner on KKPhoneAgent:
// 1. Social Media / X Promo Radar ("งานว่างโปรโมต" / "social"): upcoming open events (<=14d) with available stock + /event/<id> OG share links.
// 2. Booking Risk & Missing-Data Radar ("คิวเสี่ยง" / "risk"): missing contact, <=7d TBD pickup, unassigned assets, pending Drive upload.
// 3. 30-Day Google Drive Expiry Tracker ("ไดรฟ์" / "drive"): bookings with drive_link >= 23 days past event_date (approaching/past 30-day retention).
//
// Strictly read-only against existing allowlisted Core ranges via CorePrivacy.

const CorePrivacy = require('./core-sheet-private-reader');
const {
  text,
  clip,
  bangkokDateKey,
  normalizeDateKey,
  dateDiffDays,
  formatDateDisplay,
  formatShortDayMonth,
  tableToObjects
} = require('./kk-bangkok-date-utils');

const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';
const ADMIN_OVERVIEW_URL = SITE_ORIGIN + '/admin/app#overview';
const ADMIN_EDIT_URL = SITE_ORIGIN + '/admin/app#edit-booking';
const ACTIVE_STATUSES = new Set(['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded']);

const SOCIAL_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู)?(?:งานว่าง(?:โปรโมต)?|โปรโมต|งานโปรโมต|โพสต์|social(?:\s+promo)?|promo))(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;
const RISK_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู)?(?:คิวเสี่ยง|งานเสี่ยง|ข้อมูลไม่ครบ|แจ้งเตือน|alerts?|risks?))(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;
const DRIVE_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู)?(?:ไดรฟ์|ไฟล์ครบ\s*30\s*วัน|ลบไฟล์|google\s*drive|drive(?:\s+expiry)?))(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;

function parseAlertCommand(input) {
  const raw = String(input || '');
  if (raw.includes('\n') || raw.includes('\r')) return null;
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 60) return null;
  if (SOCIAL_CMD_RE.test(s)) return { kind: 'social' };
  if (RISK_CMD_RE.test(s)) return { kind: 'risk' };
  if (DRIVE_CMD_RE.test(s)) return { kind: 'drive' };
  return null;
}

function isX300SunsetViolated(dateKey, pkg = {}) {
  if (!dateKey || dateKey < '2027-01-01') return false;
  const hay = `${pkg.model_group || ''} ${pkg.model_display || ''} ${pkg.package_id || ''}`;
  return /x\s*300/i.test(hay);
}

function extractActiveBookingCountsByDate({ bookingsValues = [], eventsValues = [] } = {}) {
  const eventDates = {};
  for (const e of tableToObjects(eventsValues)) {
    if (e.event_id) eventDates[e.event_id] = normalizeDateKey(e.event_date);
  }
  const counts = new Map();
  for (const b of tableToObjects(bookingsValues)) {
    const status = String(b.booking_status || '').toLowerCase();
    if (!ACTIVE_STATUSES.has(status)) continue;
    const dateKey = normalizeDateKey(b.event_date) || eventDates[b.event_id] || '';
    if (!dateKey) continue;
    counts.set(dateKey, (counts.get(dateKey) || 0) + 1);
  }
  return counts;
}

function extractSocialPromoCandidates({
  webReadyValues,
  webPackagesValues,
  bookingsValues = [],
  eventsValues = [],
  excludeBookedDates = false,
  now = new Date(),
  windowDays = 14
}) {
  const todayKey = bangkokDateKey(now, 0);
  const bookingCountsByDate = extractActiveBookingCountsByDate({ bookingsValues, eventsValues });
  const pkgByEvent = new Map();
  for (const p of tableToObjects(webPackagesValues)) {
    const eid = p.event_id;
    if (!eid) continue;
    const eventDateHint = eid.match(/^EVT-(\d{4})(\d{2})(\d{2})-/)
      ? `${eid.slice(4, 8)}-${eid.slice(8, 10)}-${eid.slice(10, 12)}`
      : '';
    const status = String(p.package_status || '').toLowerCase();
    const avail = Number(String(p.available_count || '0').replace(/,/g, '')) || 0;
    const price = Number(String(p.price || '0').replace(/,/g, '')) || 0;
    const sortOrder = Number(String(p.sort_order || '99').replace(/,/g, '')) || 99;
    if (status === 'hidden' || status === 'full' || avail <= 0) continue;
    if (eventDateHint && isX300SunsetViolated(eventDateHint, p)) continue;
    let entry = pkgByEvent.get(eid);
    if (!entry) { entry = { minPrice: Infinity, openPackages: 0, packages: [] }; pkgByEvent.set(eid, entry); }
    entry.openPackages++;
    if (price > 0 && price < entry.minPrice) entry.minPrice = price;
    entry.packages.push({
      package_id: text(p.package_id),
      package_type: text(p.package_type),
      model_group: text(p.model_group),
      model_display: text(p.model_display),
      lens_group: text(p.lens_group),
      lens_display: text(p.lens_display),
      price,
      available_count: avail,
      sort_order: sortOrder
    });
  }

  const candidates = [];
  for (const ev of tableToObjects(webReadyValues)) {
    const eid = ev.event_id;
    if (!eid) continue;
    const action = String(ev.action_for_web || '').toLowerCase();
    const status = String(ev.booking_status_for_web || '').toLowerCase();
    if (action === 'hide' || status === 'full') continue;
    const dateKey = normalizeDateKey(ev.event_date_text) || (eid.match(/^EVT-(\d{4})(\d{2})(\d{2})-/) ? `${eid.slice(4, 8)}-${eid.slice(8, 10)}-${eid.slice(10, 12)}` : '');
    const daysAway = dateDiffDays(todayKey, dateKey);
    if (daysAway === null || daysAway < 0 || daysAway > windowDays) continue;

    const activeBookingsOnDate = bookingCountsByDate.get(dateKey) || 0;
    if (excludeBookedDates && activeBookingsOnDate > 0) continue;

    const phones = Number(String(ev.available_phone_count || '0').replace(/,/g, '')) || 0;
    const lenses = Number(String(ev.available_lens_count || '0').replace(/,/g, '')) || 0;
    const pkgInfo = pkgByEvent.get(eid);
    if (phones <= 0 && lenses <= 0) continue;
    const openPackages = pkgInfo
      ? pkgInfo.packages
          .filter(pkg => !isX300SunsetViolated(dateKey, pkg))
          .sort((a, b) => a.sort_order - b.sort_order || a.price - b.price)
      : [];
    if (pkgByEvent.size > 0 && !openPackages.length) continue;

    const computedMin = openPackages.reduce((m, x) => (x.price > 0 && x.price < m ? x.price : m), Infinity);
    const minPrice = Number.isFinite(computedMin) ? computedMin : 0;
    const shareUrl = `${SITE_ORIGIN}/event/${encodeURIComponent(eid)}`;
    candidates.push({
      event_id: eid,
      event_name: ev.event_name || eid,
      event_date: dateKey,
      days_away: daysAway,
      venue: ev.venue || '',
      poster_url: text(ev.poster_image_url),
      available_phones: phones,
      available_lenses: lenses,
      phones,
      lenses,
      min_price: minPrice,
      open_packages: openPackages,
      has_active_booking_on_date: activeBookingsOnDate > 0,
      active_bookings_on_date: activeBookingsOnDate,
      share_url: shareUrl
    });
  }

  candidates.sort((a, b) => a.days_away - b.days_away || b.available_phones - a.available_phones || a.event_name.localeCompare(b.event_name));
  return candidates;
}

function extractRiskBookings({ bookingsValues, eventsValues, now = new Date() }) {
  const todayKey = bangkokDateKey(now, 0);
  const eventMap = {};
  for (const e of tableToObjects(eventsValues)) {
    if (!e.event_id) continue;
    eventMap[e.event_id] = {
      event_name: e.event_name || e.event_id,
      event_date: normalizeDateKey(e.event_date),
      venue: e.venue || ''
    };
  }

  const risks = [];
  for (const b of tableToObjects(bookingsValues)) {
    const status = String(b.booking_status || '').toLowerCase();
    if (!ACTIVE_STATUSES.has(status)) continue;
    const ev = eventMap[b.event_id] || {};
    const dateKey = normalizeDateKey(b.event_date) || ev.event_date || '';
    const daysAway = dateKey ? dateDiffDays(todayKey, dateKey) : null;
    const flags = [];
    let severity = 3;

    if (!b.customer_name || (!b.customer_contact && !b.customer_phone)) {
      flags.push('ขาดชื่อ/ช่องทางติดต่อ');
      severity = Math.min(severity, 1);
    }
    if (daysAway !== null && daysAway >= 0 && daysAway <= 7 && !b.pickup_time && ['pending', 'confirmed', 'prepared'].includes(status)) {
      flags.push('ยังไม่ระบุเวลารับ (≤7 วัน)');
      severity = Math.min(severity, 2);
    }
    const pkgType = String(b.package_type || '').toLowerCase();
    const needsPhone = pkgType !== 'lens_only';
    const needsLens = pkgType === 'phone_lens_bundle' || pkgType === 'lens_only';
    if (daysAway !== null && daysAway >= 0 && daysAway <= 7 && ['confirmed', 'prepared', 'picked_up'].includes(status)) {
      if ((needsPhone && !b.phone_asset_id) || (needsLens && !b.lens_asset_id)) {
        flags.push('ยังไม่ล็อก Asset (≤7 วัน)');
        severity = Math.min(severity, 1);
      }
    }
    if ((status === 'returned' || status === 'uploaded') && !/^https:\/\//i.test(b.drive_link || '')) {
      flags.push('คืนเครื่องแล้ว/ยังไม่แนบลิงก์ Drive');
      severity = Math.min(severity, 1);
    }

    if (flags.length) {
      risks.push({
        booking_id: b.booking_id || '',
        booking_status: status,
        event_id: b.event_id || '',
        event_name: b.event_name || ev.event_name || b.event_id || 'ไม่ระบุชื่องาน',
        event_date: dateKey,
        days_away: daysAway,
        customer_name: b.customer_name || 'ไม่ระบุชื่อ',
        severity,
        flags
      });
    }
  }

  risks.sort((a, b) => a.severity - b.severity || (a.days_away ?? 999) - (b.days_away ?? 999) || a.event_name.localeCompare(b.event_name));
  return risks;
}

function extractDriveExpiryItems({ bookingsValues, eventsValues, now = new Date(), warnDays = 23, expireDays = 30 }) {
  const todayKey = bangkokDateKey(now, 0);
  const eventMap = {};
  for (const e of tableToObjects(eventsValues)) {
    if (e.event_id) eventMap[e.event_id] = { event_name: e.event_name || e.event_id, event_date: normalizeDateKey(e.event_date) };
  }

  const items = [];
  for (const b of tableToObjects(bookingsValues)) {
    const status = String(b.booking_status || '').toLowerCase();
    if (status === 'cancelled' || status === 'no_show') continue;
    const link = text(b.drive_link);
    if (!/^https:\/\//i.test(link)) continue;
    const ev = eventMap[b.event_id] || {};
    const dateKey = normalizeDateKey(b.event_date) || ev.event_date || '';
    if (!dateKey) continue;
    const ageDays = dateDiffDays(dateKey, todayKey);
    if (ageDays === null || ageDays < warnDays) continue;

    items.push({
      booking_id: b.booking_id || '',
      customer_name: b.customer_name || 'ไม่ระบุชื่อ',
      event_name: b.event_name || ev.event_name || b.event_id || 'ไม่ระบุชื่องาน',
      event_date: dateKey,
      age_days: ageDays,
      expired: ageDays > expireDays,
      drive_link: link
    });
  }

  items.sort((a, b) => b.age_days - a.age_days || a.event_name.localeCompare(b.event_name));
  return items;
}

async function fetchAlertDataset({ env = process.env, now = new Date(), readValuesBatchFn, readValuesFn } = {}) {
  const sheetId = text(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID);
  const items = [
    { sheet: '00_Master_Booking', range: 'A4:X' },
    { sheet: '01_Events', range: 'A4:I' },
    { sheet: '08_Web_Ready', range: 'A4:K' },
    { sheet: '09_Web_Packages', range: 'A4:N' }
  ];

  let tables;
  if (typeof readValuesBatchFn === 'function') {
    tables = await readValuesBatchFn({ sheetId, items, env });
  } else if (typeof readValuesFn === 'function') {
    tables = await Promise.all(items.map(it => readValuesFn({ sheetId, sheet: it.sheet, range: it.range, env })));
  } else if (CorePrivacy.state(env).transport === 'apps-script') {
    tables = await CorePrivacy.readValuesBatch({ sheetId, items, env });
  } else {
    tables = await Promise.all(items.map(it => CorePrivacy.readValues({ sheetId, sheet: it.sheet, range: it.range, env })));
  }

  const bookingsValues = tables[0] || [];
  const eventsValues = tables[1] || [];
  const webReadyValues = tables[2] || [];
  const webPackagesValues = tables[3] || [];

  return {
    today_key: bangkokDateKey(now, 0),
    bookings_values: bookingsValues,
    events_values: eventsValues,
    web_ready_values: webReadyValues,
    web_packages_values: webPackagesValues,
    social_candidates: extractSocialPromoCandidates({
      webReadyValues,
      webPackagesValues,
      bookingsValues,
      eventsValues,
      now
    }),
    risk_bookings: extractRiskBookings({ bookingsValues, eventsValues, now }),
    drive_expiry: extractDriveExpiryItems({ bookingsValues, eventsValues, now })
  };
}

// Fast 2-tab reader (08_Web_Ready + 09_Web_Packages only, zero PII/master-booking read)
// for public Promo Card PNG rendering and lightweight availability revalidation.
async function fetchPublicPromoDataset({ env = process.env, now = new Date(), windowDays = 210, readValuesBatchFn, readValuesFn } = {}) {
  const sheetId = text(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID);
  const items = [
    { sheet: '08_Web_Ready', range: 'A4:K' },
    { sheet: '09_Web_Packages', range: 'A4:N' }
  ];

  let tables;
  if (typeof readValuesBatchFn === 'function') {
    tables = await readValuesBatchFn({ sheetId, items, env });
  } else if (typeof readValuesFn === 'function') {
    tables = await Promise.all(items.map(it => readValuesFn({ sheetId, sheet: it.sheet, range: it.range, env })));
  } else if (CorePrivacy.state(env).transport === 'apps-script') {
    tables = await CorePrivacy.readValuesBatch({ sheetId, items, env });
  } else {
    tables = await Promise.all(items.map(it => CorePrivacy.readValues({ sheetId, sheet: it.sheet, range: it.range, env })));
  }

  const webReadyValues = tables[0] || [];
  const webPackagesValues = tables[1] || [];
  return {
    today_key: bangkokDateKey(now, 0),
    web_ready_values: webReadyValues,
    web_packages_values: webPackagesValues,
    social_candidates: extractSocialPromoCandidates({ webReadyValues, webPackagesValues, now, windowDays })
  };
}

function agentHubQuickReplies() {
  return {
    items: [
      { type: 'action', action: { type: 'message', label: '📅 งานวันนี้', text: 'งานวันนี้' } },
      { type: 'action', action: { type: 'message', label: '📆 งานพรุ่งนี้', text: 'งานพรุ่งนี้' } },
      { type: 'action', action: { type: 'message', label: '🗓️ งานเดือนนี้', text: 'งานเดือนนี้' } },
      { type: 'action', action: { type: 'message', label: '⚠️ คิวเสี่ยง', text: 'คิวเสี่ยง' } },
      { type: 'action', action: { type: 'message', label: '📣 งานว่างโปรโมต', text: 'งานว่างโปรโมต' } },
      { type: 'action', action: { type: 'message', label: '☁️ Drive 30 วัน', text: 'ไดรฟ์' } }
    ]
  };
}

function buildSocialPromoFlex({ candidates = [], todayKey, includeQuickReply = true }) {
  const bodyContents = [];
  if (!candidates.length) {
    bodyContents.push({
      type: 'text',
      text: 'ไม่มีงานใน 14 วันข้างหน้าที่ยังมีคิวว่าง (เต็มครบทุกงานแล้ว 🎉)',
      size: 'sm',
      color: '#334155',
      wrap: true
    });
  } else {
    candidates.slice(0, 6).forEach((ev, idx) => {
      if (idx > 0) bodyContents.push({ type: 'separator', margin: 'md', color: '#E2E8F0' });
      const dayTag = ev.days_away === 0 ? 'วันนี้' : (ev.days_away === 1 ? 'พรุ่งนี้' : `อีก ${ev.days_away} วัน`);
      const priceText = ev.min_price > 0 ? `เริ่ม ${ev.min_price.toLocaleString('en-US')}฿` : 'เช็กราคาหน้าเว็บ';
      bodyContents.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? 'none' : 'md',
        contents: [
          { type: 'text', text: `${idx + 1}. ${clip(ev.event_name, 56)}`, weight: 'bold', size: 'sm', color: '#0F172A', wrap: true },
          { type: 'text', text: `📅 ${formatShortDayMonth(ev.event_date)} (${dayTag}) · ว่าง 📱${ev.available_phones} 🔭${ev.available_lenses} · ${priceText}`, size: 'xs', color: '#4338CA', margin: 'xs', wrap: true },
          { type: 'text', text: `🔗 ${ev.share_url}`, size: 'xxs', color: '#64748B', margin: 'xs', wrap: true }
        ]
      });
    });
    if (candidates.length > 6) {
      bodyContents.push({ type: 'text', text: `+ อีก ${candidates.length - 6} งานใน 14 วันข้างหน้า`, size: 'xs', color: '#64748B', margin: 'md' });
    }
  }

  const firstShare = candidates[0] ? candidates[0].share_url : SITE_ORIGIN;
  const msg = {
    type: 'flex',
    altText: clip(`📣 งานใกล้ถึงที่ยังมีคิวว่าง (${candidates.length} งานใน 14 วัน) · พร้อมโปรโมต X/Social`, 380),
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#4338CA',
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'KKPHONEAGENT · SOCIAL PROMO RADAR', size: 'xxs', color: '#C7D2FE', weight: 'bold' },
          { type: 'text', text: `📣 งานว่างพร้อมโปรโมต (${candidates.length} งาน)`, size: 'md', color: '#FFFFFF', weight: 'bold', margin: 'xs', wrap: true },
          { type: 'text', text: `ช่วง 14 วันข้างหน้า · อัปเดต ${formatDateDisplay(todayKey)} (แชร์ลิงก์มีโปสเตอร์ OG อัตโนมัติ)`, size: 'xs', color: '#E0E7FF', margin: 'xs', wrap: true }
        ]
      },
      body: { type: 'box', layout: 'vertical', paddingAll: 'lg', contents: bodyContents },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          { type: 'button', style: 'primary', color: '#4338CA', height: 'sm', action: { type: 'uri', label: candidates.length ? 'เปิดลิงก์งานแรกเพื่อแชร์' : 'เปิดหน้าเว็บหลัก', uri: firstShare } }
        ]
      }
    }
  };
  if (includeQuickReply) msg.quickReply = agentHubQuickReplies();
  return msg;
}

function buildRiskAlertsFlex({ risks = [], todayKey, includeQuickReply = true }) {
  const bodyContents = [];
  if (!risks.length) {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F0FDF4',
      cornerRadius: 'md',
      paddingAll: 'md',
      contents: [
        { type: 'text', text: '✅ ไม่พบคิวเสี่ยงหรือข้อมูลไม่ครบ!', weight: 'bold', size: 'sm', color: '#166534', wrap: true },
        { type: 'text', text: 'คิว active ทั้งหมดมีข้อมูลติดต่อ เวลารับ และ Asset เรียบร้อยดีครับ', size: 'xs', color: '#15803D', margin: 'xs', wrap: true }
      ]
    });
  } else {
    risks.slice(0, 8).forEach((r, idx) => {
      if (idx > 0) bodyContents.push({ type: 'separator', margin: 'md', color: '#E2E8F0' });
      const dateTag = r.event_date ? formatShortDayMonth(r.event_date) : 'ไม่ระบุวัน';
      bodyContents.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? 'none' : 'md',
        contents: [
          { type: 'text', text: `${idx + 1}. ${dateTag} · ${clip(r.event_name, 52)}`, weight: 'bold', size: 'xs', color: '#0F172A', wrap: true },
          { type: 'text', text: `👤 คุณ${clip(r.customer_name, 22)} (${r.booking_id || '-'})`, size: 'xs', color: '#334155', margin: 'xs', wrap: true },
          { type: 'text', text: `⚠️ ${r.flags.join(' · ')}`, size: 'xs', color: r.severity === 1 ? '#B91C1C' : '#B45309', weight: 'bold', margin: 'xs', wrap: true }
        ]
      });
    });
    if (risks.length > 8) {
      bodyContents.push({ type: 'text', text: `+ อีก ${risks.length - 8} รายการ ดูทั้งหมดใน Admin`, size: 'xs', color: '#64748B', margin: 'md' });
    }
  }

  const msg = {
    type: 'flex',
    altText: clip(`⚠️ คิวเสี่ยง / ข้อมูลไม่ครบ (${risks.length} รายการ) · ${formatDateDisplay(todayKey)}`, 380),
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: risks.length ? '#B45309' : '#15803D',
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'KKPHONEAGENT · BOOKING RISK RADAR', size: 'xxs', color: '#FEF3C7', weight: 'bold' },
          { type: 'text', text: `⚠️ คิวเสี่ยงต้องจัดการ (${risks.length} รายการ)`, size: 'md', color: '#FFFFFF', weight: 'bold', margin: 'xs', wrap: true },
          { type: 'text', text: `ตรวจข้อมูลติดต่อ · เวลารับ ≤7 วัน · Asset · ลิงก์ Drive`, size: 'xs', color: '#FFFBEB', margin: 'xs', wrap: true }
        ]
      },
      body: { type: 'box', layout: 'vertical', paddingAll: 'lg', contents: bodyContents },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          { type: 'button', style: 'primary', color: risks.length ? '#B45309' : '#15803D', height: 'sm', action: { type: 'uri', label: 'เปิด Admin · Action Center', uri: ADMIN_OVERVIEW_URL } }
        ]
      }
    }
  };
  if (includeQuickReply) msg.quickReply = agentHubQuickReplies();
  return msg;
}

function buildDriveExpiryFlex({ items = [], todayKey, includeQuickReply = true }) {
  const bodyContents = [];
  if (!items.length) {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F0F9FF',
      cornerRadius: 'md',
      paddingAll: 'md',
      contents: [
        { type: 'text', text: '✅ ไม่มีโฟลเดอร์ Google Drive ใกล้ครบ 30 วัน', weight: 'bold', size: 'sm', color: '#0C4A6E', wrap: true },
        { type: 'text', text: 'ระบบจะแจ้งเตือนเมื่อคิวที่มี drive_link ผ่านวันงานครบ 23 วันขึ้นไปครับ', size: 'xs', color: '#0369A1', margin: 'xs', wrap: true }
      ]
    });
  } else {
    items.slice(0, 6).forEach((it, idx) => {
      if (idx > 0) bodyContents.push({ type: 'separator', margin: 'md', color: '#E2E8F0' });
      const ageLabel = it.expired ? `🔴 เกิน 30 วันแล้ว (${it.age_days} วัน · ลบได้)` : `🟡 ครบ ${it.age_days} วัน (ใกล้ครบ 30 วัน)`;
      bodyContents.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? 'none' : 'md',
        contents: [
          { type: 'text', text: `${idx + 1}. คุณ${clip(it.customer_name, 22)} · ${clip(it.event_name, 42)}`, weight: 'bold', size: 'xs', color: '#0F172A', wrap: true },
          { type: 'text', text: `📅 วันงาน ${formatDateDisplay(it.event_date)} · ${ageLabel}`, size: 'xs', color: it.expired ? '#B91C1C' : '#B45309', margin: 'xs', wrap: true },
          { type: 'text', text: `🔗 ${clip(it.drive_link, 64)}`, size: 'xxs', color: '#0369A1', margin: 'xs', wrap: true }
        ]
      });
    });
    if (items.length > 6) {
      bodyContents.push({ type: 'text', text: `+ อีก ${items.length - 6} โฟลเดอร์ ดูทั้งหมดใน Admin`, size: 'xs', color: '#64748B', margin: 'md' });
    }
  }

  const msg = {
    type: 'flex',
    altText: clip(`☁️ ติดตามไฟล์ Google Drive ครบ 30 วัน (${items.length} โฟลเดอร์) · ${formatDateDisplay(todayKey)}`, 380),
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0E7490',
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'KKPHONEAGENT · DRIVE 30-DAY TRACKER', size: 'xxs', color: '#A5F3FC', weight: 'bold' },
          { type: 'text', text: `☁️ โฟลเดอร์ Drive ใกล้/ครบ 30 วัน (${items.length})`, size: 'md', color: '#FFFFFF', weight: 'bold', margin: 'xs', wrap: true },
          { type: 'text', text: `ช่วยเตือนลูกค้าดาวน์โหลดก่อนลบประหยัดพื้นที่ · ${formatDateDisplay(todayKey)}`, size: 'xs', color: '#CFFAFE', margin: 'xs', wrap: true }
        ]
      },
      body: { type: 'box', layout: 'vertical', paddingAll: 'lg', contents: bodyContents },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          { type: 'button', style: 'primary', color: '#0E7490', height: 'sm', action: { type: 'uri', label: 'เปิด Admin · จัดการ Booking', uri: ADMIN_EDIT_URL } }
        ]
      }
    }
  };
  if (includeQuickReply) msg.quickReply = agentHubQuickReplies();
  return msg;
}

function buildMorningAlertStrip({ risks = [], driveItems = [], socialCandidates = [] }) {
  const parts = [];
  if (risks.length) parts.push(`⚠️ คิวเสี่ยง ${risks.length}`);
  if (driveItems.length) parts.push(`☁️ Drive 30 วัน ${driveItems.length}`);
  if (socialCandidates.length) parts.push(`📣 งานว่าง 14 วัน ${socialCandidates.length}`);
  if (!parts.length) return null;
  return {
    type: 'box',
    layout: 'vertical',
    margin: 'md',
    backgroundColor: '#FEF3C7',
    cornerRadius: 'md',
    paddingAll: 'sm',
    contents: [
      { type: 'text', text: `🛰️ Alert Hub: ${parts.join(' · ')}`, weight: 'bold', size: 'xs', color: '#92400E', wrap: true },
      { type: 'text', text: 'แตะปุ่มลัดด้านล่างเพื่อดูรายละเอียดฟรี (0 โควต้า)', size: 'xxs', color: '#B45309', margin: 'xs', wrap: true }
    ]
  };
}

module.exports = {
  isX300SunsetViolated,
  extractActiveBookingCountsByDate,
  parseAlertCommand,
  extractSocialPromoCandidates,
  extractRiskBookings,
  extractDriveExpiryItems,
  fetchAlertDataset,
  fetchPublicPromoDataset,
  agentHubQuickReplies,
  buildSocialPromoFlex,
  buildRiskAlertsFlex,
  buildDriveExpiryFlex,
  buildMorningAlertStrip
};
