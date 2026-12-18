'use strict';

// KK Phone Rental — Daily & Monthly Owner Rental Digest (LINE Flex Card)
// Supports Dual-Bot separation:
// - Dedicated KKPhoneAgent Ops Bot when KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN + KK_AGENT_LINE_OWNER_USER_ID are set
//   (webhook: /api/line-webhook?bot=agent with KK_AGENT_LINE_CHANNEL_SECRET).
// - Seamless fallback to Shop OA (@827blnmo) when KK_AGENT_LINE_* is not yet configured.
// - Customer booking Confirm/Reject remains strictly on Shop OA (@827blnmo) so the bot can reply directly to customers.
//
// Security invariants:
// - Read-only against Core Sheet via existing allowlisted private ranges only.
// - Owner chat commands strictly require verified HMAC-SHA256 webhook signature AND exact verified Owner LINE userId.
// - Never pushes to customer IDs; pushes ONLY to resolved Owner target ID.

const crypto = require('node:crypto');
const CorePrivacy = require('./core-sheet-private-reader');
const OwnerApproval = require('./line-booking-owner-approval');
const LineIdentity = require('./kk-line-identity');
const AlertHub = require('./kk-agent-alert-hub');
const {
  text,
  clip,
  bangkokDateKey,
  normalizeDateKey,
  formatDateDisplay,
  formatShortDayMonth,
  formatMonthDisplay,
  tableToObjects
} = require('./kk-bangkok-date-utils');

const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const LINE_REPLY_URL = 'https://api.line.me/v2/bot/message/reply';
const ACTIVE_STATUSES = new Set(['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded']);
const { getSiteOrigin } = require('./site-origin');
const adminTodayUrl = () => getSiteOrigin() + '/admin/app#today';

const SEEN_EXECUTION_IDS = new Set();
const MAX_SEEN_EXECUTIONS = 200;

const TODAY_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู|สรุป)?(?:งาน|คิว|ปล่อยเช่า)วันนี้|today(?:\s+jobs?)?)(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;
const TOMORROW_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู|สรุป)?(?:งาน|คิว|ปล่อยเช่า)พรุ่งนี้|tomorrow(?:\s+jobs?)?)(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;
const MONTH_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู|สรุป)?(?:งาน|คิว|ปล่อยเช่า)เดือนนี้|(?:this\s+)?month(?:\s+jobs?)?)(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;
const MENU_CMD_RE = /^(?:เมนู|ช่วยเหลือ|คำสั่ง|help|menu)\s*[?!？]*$/iu;

function safeEqual(a, b) {
  const sa = Buffer.from(String(a || ''), 'utf8');
  const sb = Buffer.from(String(b || ''), 'utf8');
  if (!sa.length || sa.length !== sb.length) return false;
  return crypto.timingSafeEqual(sa, sb);
}

function validLineSignature(rawBuffer, signature, secret) {
  if (!Buffer.isBuffer(rawBuffer) || !text(signature) || !text(secret)) return false;
  const expected = crypto.createHmac('sha256', text(secret)).update(rawBuffer).digest('base64');
  return safeEqual(expected, text(signature));
}

function isDummyVerifyReplyToken(token) {
  return /^(?:0{32}|f{32})$/i.test(text(token));
}

function resolveOpsBotConfig(env = process.env) {
  const agentToken = text(env.KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN);
  const agentOwner = text(env.KK_AGENT_LINE_OWNER_USER_ID);
  const agentTarget = text(env.KK_AGENT_LINE_TARGET_ID) || agentOwner;
  const agentSecret = text(env.KK_AGENT_LINE_CHANNEL_SECRET);
  if (agentToken && LineIdentity.isUserId(agentOwner) && LineIdentity.isPushTarget(agentTarget)) {
    return {
      bot: 'kk_phone_agent',
      token: agentToken,
      ownerUserId: agentOwner,
      targetId: agentTarget,
      channelSecret: agentSecret
    };
  }
  return {
    bot: 'shop_oa',
    token: text(env.LINE_CHANNEL_ACCESS_TOKEN),
    ownerUserId: OwnerApproval.ownerUserId(env),
    targetId: OwnerApproval.ownerTargetId(env),
    channelSecret: text(env.LINE_CHANNEL_SECRET)
  };
}

function formatPickupTime(raw) {
  const s = text(raw);
  if (!s) return 'ยังไม่ระบุเวลา (TBD)';
  let m = s.match(/^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})/);
  if (m) return `${m[1]}:${m[2]} น.`;
  m = s.match(/(?:^|\s)(\d{1,2}):(\d{2})/);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]} น.`;
  return s.slice(0, 24);
}

function pickupSortKey(raw) {
  const s = text(raw);
  const m = s.match(/(?:^|\s|T)(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '99:99';
}

function statusBadgeText(status) {
  const st = String(status || '').toLowerCase().trim();
  const map = {
    pending: '⏳ รอยืนยัน',
    confirmed: '✅ ยืนยันแล้ว',
    prepared: '📦 เตรียมแล้ว',
    picked_up: '📱 รับเครื่องแล้ว',
    returned: '🔄 คืนเครื่องแล้ว',
    uploaded: '☁️ อัปโหลดแล้ว'
  };
  return map[st] || st || '-';
}

function paymentBadgeText(paymentStatus, priceRaw, receivedRaw) {
  const pay = String(paymentStatus || '').toLowerCase().trim();
  const price = Number(String(priceRaw || '').replace(/,/g, '').trim()) || 0;
  const received = Number(String(receivedRaw || '').replace(/,/g, '').trim()) || 0;
  if (pay === 'paid') return received > 0 ? `จ่ายแล้ว (${received.toLocaleString('en-US')}฿)` : 'จ่ายแล้ว';
  if (pay === 'partial') return `จ่ายบางส่วน (${received.toLocaleString('en-US')}฿)`;
  return price > 0 ? `ยังไม่จ่าย (${price.toLocaleString('en-US')}฿)` : 'ยังไม่จ่าย';
}

function packageFallbackLabel(pkgType) {
  const p = String(pkgType || '').toLowerCase().trim();
  if (p === 'phone_lens_bundle') return 'มือถือ + เลนส์';
  if (p === 'phone_only') return 'เฉพาะมือถือ';
  if (p === 'lens_only') return 'เฉพาะเลนส์';
  return text(pkgType) || 'ไม่ระบุแพ็กเกจ';
}

function extractDigestFromTables({ bookingsValues, eventsValues, assetsValues, modelsValues, now = new Date() }) {
  const todayKey = bangkokDateKey(now, 0);
  const tomorrowKey = bangkokDateKey(now, 1);
  const monthKey = todayKey.slice(0, 7);

  const modelMap = {};
  for (const m of tableToObjects(modelsValues)) {
    if (m.model_group) modelMap[m.model_group] = m.model_display || m.model_group;
  }

  const assetMap = {};
  for (const a of tableToObjects(assetsValues)) {
    if (!a.asset_id) continue;
    const display = modelMap[a.model_group] || a.model_group || a.asset_id;
    assetMap[a.asset_id] = { asset_id: a.asset_id, asset_type: a.asset_type, model_display: display };
  }

  const eventMap = {};
  for (const e of tableToObjects(eventsValues)) {
    if (!e.event_id) continue;
    eventMap[e.event_id] = {
      event_id: e.event_id,
      event_name: e.event_name || e.event_id,
      event_date: normalizeDateKey(e.event_date),
      venue: e.venue || ''
    };
  }

  const todayItems = [];
  const tomorrowItems = [];
  const monthItems = [];
  let monthCompletedCount = 0;

  for (const b of tableToObjects(bookingsValues)) {
    const status = String(b.booking_status || '').toLowerCase().trim();
    const ev = eventMap[b.event_id] || {};
    const dateKey = normalizeDateKey(b.event_date) || ev.event_date || '';
    if (!dateKey) continue;

    if (dateKey.slice(0, 7) === monthKey && status === 'completed') {
      monthCompletedCount++;
      continue;
    }
    if (!ACTIVE_STATUSES.has(status)) continue;

    const inToday = dateKey === todayKey;
    const inTomorrow = dateKey === tomorrowKey;
    const inMonth = dateKey.slice(0, 7) === monthKey;
    if (!inToday && !inTomorrow && !inMonth) continue;

    const phoneAsset = assetMap[b.phone_asset_id] || null;
    const lensAsset = assetMap[b.lens_asset_id] || null;
    const equipParts = [];
    if (phoneAsset) equipParts.push(`${phoneAsset.model_display} (${phoneAsset.asset_id})`);
    else if (b.phone_asset_id) equipParts.push(b.phone_asset_id);
    if (lensAsset) equipParts.push(`${lensAsset.model_display} (${lensAsset.asset_id})`);
    else if (b.lens_asset_id) equipParts.push(b.lens_asset_id);

    const compactEquip = [];
    if (phoneAsset) compactEquip.push(phoneAsset.model_display);
    else if (b.phone_asset_id) compactEquip.push(b.phone_asset_id);
    if (lensAsset) compactEquip.push(lensAsset.model_display);
    else if (b.lens_asset_id) compactEquip.push(b.lens_asset_id);

    const item = {
      booking_id: b.booking_id || '',
      booking_status: status,
      event_id: b.event_id || '',
      event_name: b.event_name || ev.event_name || b.event_id || 'ไม่ระบุชื่องาน',
      venue: ev.venue || '',
      event_date: dateKey,
      customer_name: b.customer_name || 'ไม่ระบุชื่อ',
      customer_phone: b.customer_phone || '',
      pickup_time: b.pickup_time || '',
      pickup_sort: pickupSortKey(b.pickup_time),
      package_type: b.package_type || '',
      equipment_label: equipParts.length ? equipParts.join(' + ') : `⚠️ ยังไม่ล็อก Asset (${packageFallbackLabel(b.package_type)})`,
      compact_equipment: compactEquip.length ? compactEquip.join(' + ') : packageFallbackLabel(b.package_type),
      payment_status: b.payment_status || 'unpaid',
      package_price: b.package_price || '',
      amount_received: b.amount_received || ''
    };

    if (inToday) todayItems.push(item);
    if (inTomorrow) tomorrowItems.push(item);
    if (inMonth) monthItems.push(item);
  }

  const daySorter = (a, b) => a.pickup_sort.localeCompare(b.pickup_sort) || a.event_name.localeCompare(b.event_name);
  const monthSorter = (a, b) => a.event_date.localeCompare(b.event_date) || daySorter(a, b);
  todayItems.sort(daySorter);
  tomorrowItems.sort(daySorter);
  monthItems.sort(monthSorter);

  return {
    today_key: todayKey,
    tomorrow_key: tomorrowKey,
    month_key: monthKey,
    today_items: todayItems,
    tomorrow_items: tomorrowItems,
    month_items: monthItems,
    month_completed_count: monthCompletedCount,
    risk_bookings: AlertHub.extractRiskBookings({ bookingsValues, eventsValues, now }),
    drive_expiry: AlertHub.extractDriveExpiryItems({ bookingsValues, eventsValues, now })
  };
}

async function fetchDigestDataset({ env = process.env, now = new Date(), readValuesBatchFn, readValuesFn } = {}) {
  const sheetId = text(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID);
  const items = [
    { sheet: '00_Master_Booking', range: 'A4:X' },
    { sheet: '01_Events', range: 'A4:I' },
    { sheet: '02_Assets', range: 'A4:G' },
    { sheet: 'Model_Master', range: 'A4:E' }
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

  return extractDigestFromTables({
    bookingsValues: tables[0] || [],
    eventsValues: tables[1] || [],
    assetsValues: tables[2] || [],
    modelsValues: tables[3] || [],
    now
  });
}

function ownerQuickReplies() {
  return AlertHub.agentHubQuickReplies();
}

function buildMonthDigestFlex({ dataset, includeQuickReply = false }) {
  const items = dataset.month_items || [];
  const completedCount = Number(dataset.month_completed_count || 0);
  const monthLabel = formatMonthDisplay(dataset.month_key);

  // Group by date + event_name for compact scannable monthly view
  const groups = [];
  const groupByKey = new Map();
  for (const b of items) {
    const key = `${b.event_date}|${b.event_id || b.event_name}`;
    let g = groupByKey.get(key);
    if (!g) {
      g = { date: b.event_date, event_name: b.event_name, venue: b.venue, rows: [] };
      groupByKey.set(key, g);
      groups.push(g);
    }
    g.rows.push(b);
  }

  const bodyContents = [];
  if (!items.length) {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F8FAFC',
      cornerRadius: 'md',
      paddingAll: 'md',
      contents: [
        {
          type: 'text',
          text: `เดือน ${monthLabel} ยังไม่มีคิว active คงเหลือ ✨`,
          weight: 'bold',
          size: 'sm',
          color: '#334155',
          wrap: true
        },
        {
          type: 'text',
          text: completedCount > 0 ? `ปิดงานสำเร็จในเดือนนี้แล้ว ${completedCount} คิว` : 'คิวว่างพร้อมรับงานใหม่ตลอดเดือน',
          size: 'xs',
          color: '#64748B',
          margin: 'xs',
          wrap: true
        }
      ]
    });
  } else {
    const shownGroups = groups.slice(0, 10);
    shownGroups.forEach((g, idx) => {
      if (idx > 0) bodyContents.push({ type: 'separator', margin: 'md', color: '#E2E8F0' });
      const block = [
        {
          type: 'text',
          text: `📅 ${formatShortDayMonth(g.date)} · ${clip(g.event_name, 52)} (${g.rows.length} คิว)`,
          weight: 'bold',
          size: 'xs',
          color: '#0F172A',
          wrap: true
        }
      ];
      g.rows.slice(0, 4).forEach(r => {
        const payIcon = String(r.payment_status).toLowerCase() === 'paid' ? '✅' : '💳';
        const timeShort = r.pickup_time ? formatPickupTime(r.pickup_time).replace(' น.', '') : 'TBD';
        block.push({
          type: 'text',
          text: `• ${timeShort} คุณ${clip(r.customer_name, 18)} · ${clip(r.compact_equipment, 34)} · ${payIcon}`,
          size: 'xxs',
          color: '#334155',
          margin: 'xs',
          wrap: true
        });
      });
      if (g.rows.length > 4) {
        block.push({
          type: 'text',
          text: `  + อีก ${g.rows.length - 4} คิวในงานนี้`,
          size: 'xxs',
          color: '#64748B',
          margin: 'xs'
        });
      }
      bodyContents.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? 'none' : 'md',
        contents: block
      });
    });

    if (groups.length > shownGroups.length) {
      bodyContents.push({
        type: 'text',
        text: `+ อีก ${groups.length - shownGroups.length} งานในเดือนนี้ ดูทั้งหมดในหน้า Admin`,
        size: 'xs',
        color: '#64748B',
        margin: 'md',
        wrap: true
      });
    }
  }

  const titleText = `🗓️ งานปล่อยเช่าเดือนนี้ (${items.length} คิว)`;
  const subtitleText = `${monthLabel} · ${groups.length} งาน active` + (completedCount > 0 ? ` · ปิดงานแล้ว ${completedCount} คิว` : '');

  const msg = {
    type: 'flex',
    altText: clip(`${titleText} · ${subtitleText}`, 380),
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: '#0F766E',
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'KK PHONE RENTAL · MONTHLY OPS', size: 'xxs', color: '#99F6E4', weight: 'bold' },
          { type: 'text', text: titleText, size: 'md', color: '#FFFFFF', weight: 'bold', margin: 'xs', wrap: true },
          { type: 'text', text: subtitleText, size: 'xs', color: '#CCFBF1', margin: 'xs', wrap: true }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        contents: bodyContents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#0F766E',
            height: 'sm',
            action: {
              type: 'uri',
              label: 'เปิด Admin · งานเดือนนี้',
              uri: adminTodayUrl()
            }
          }
        ]
      }
    }
  };
  if (includeQuickReply) msg.quickReply = ownerQuickReplies();
  return msg;
}

function buildDailyDigestFlex({ mode = 'today', dataset, includeQuickReply = false }) {
  if (mode === 'month') {
    return buildMonthDigestFlex({ dataset, includeQuickReply });
  }
  const isTomorrow = mode === 'tomorrow';
  const targetDate = isTomorrow ? dataset.tomorrow_key : dataset.today_key;
  const items = isTomorrow ? dataset.tomorrow_items : dataset.today_items;
  const tomorrowItems = dataset.tomorrow_items || [];
  const monthItems = dataset.month_items || [];
  const dateDisplay = formatDateDisplay(targetDate);

  const headerBg = isTomorrow ? '#312E81' : '#0F172A';
  const titleText = isTomorrow
    ? `📆 เตรียมเครื่องพรุ่งนี้ (${items.length} คิว)`
    : `📅 งานปล่อยเช่าวันนี้ (${items.length} คิว)`;

  const bodyContents = [];

  if (!items.length) {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#F8FAFC',
      cornerRadius: 'md',
      paddingAll: 'md',
      contents: [
        {
          type: 'text',
          text: isTomorrow ? 'พรุ่งนี้ยังไม่มีคิวปล่อยเช่า ✨' : 'วันนี้ไม่มีคิวปล่อยเช่า ✨',
          weight: 'bold',
          size: 'sm',
          color: '#334155',
          wrap: true
        },
        {
          type: 'text',
          text: `วันที่ ${dateDisplay} · คิวว่างพร้อมรับงานใหม่`,
          size: 'xs',
          color: '#64748B',
          margin: 'xs',
          wrap: true
        }
      ]
    });
  } else {
    const shown = items.slice(0, 8);
    shown.forEach((b, idx) => {
      if (idx > 0) bodyContents.push({ type: 'separator', margin: 'md', color: '#E2E8F0' });
      const custLine = `⏰ ${formatPickupTime(b.pickup_time)} · คุณ ${clip(b.customer_name, 26)}` + (b.customer_phone ? ` (${clip(b.customer_phone, 15)})` : '');
      const statusLine = `${statusBadgeText(b.booking_status)} · 💳 ${paymentBadgeText(b.payment_status, b.package_price, b.amount_received)}`;
      const block = [
        {
          type: 'text',
          text: `${idx + 1}. ${clip(b.event_name, 65)}`,
          weight: 'bold',
          size: 'sm',
          color: '#0F172A',
          wrap: true
        }
      ];
      if (b.venue) {
        block.push({
          type: 'text',
          text: `📍 ${clip(b.venue, 60)}`,
          size: 'xs',
          color: '#64748B',
          margin: 'xs',
          wrap: true
        });
      }
      block.push(
        { type: 'text', text: custLine, size: 'xs', color: '#1E293B', margin: 'xs', wrap: true },
        { type: 'text', text: `📱 ${clip(b.equipment_label, 70)}`, size: 'xs', color: '#1D4ED8', margin: 'xs', wrap: true },
        { type: 'text', text: statusLine, size: 'xs', color: String(b.payment_status).toLowerCase() === 'paid' ? '#15803D' : '#B45309', margin: 'xs', wrap: true }
      );
      bodyContents.push({
        type: 'box',
        layout: 'vertical',
        margin: idx === 0 ? 'none' : 'md',
        contents: block
      });
    });

    if (items.length > shown.length) {
      bodyContents.push({
        type: 'text',
        text: `+ อีก ${items.length - shown.length} คิว ดูรายการครบทั้งหมดใน Admin`,
        size: 'xs',
        color: '#64748B',
        margin: 'md',
        wrap: true
      });
    }
  }

  if (!isTomorrow && tomorrowItems.length > 0) {
    const uniqueEvents = [...new Set(tomorrowItems.map(x => clip(x.event_name, 38)))].slice(0, 3);
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      margin: 'lg',
      backgroundColor: '#EFF6FF',
      cornerRadius: 'md',
      paddingAll: 'sm',
      contents: [
        {
          type: 'text',
          text: `🔔 พรุ่งนี้ (${formatDateDisplay(dataset.tomorrow_key)}) มี ${tomorrowItems.length} คิวต้องเตรียมเครื่อง`,
          weight: 'bold',
          size: 'xs',
          color: '#1E40AF',
          wrap: true
        },
        {
          type: 'text',
          text: uniqueEvents.join(' · '),
          size: 'xxs',
          color: '#3B82F6',
          margin: 'xs',
          wrap: true
        }
      ]
    });
  }

  if (!isTomorrow && monthItems.length > 0) {
    bodyContents.push({
      type: 'text',
      text: `🗓️ เดือนนี้ (${formatMonthDisplay(dataset.month_key)}) มีคิว active รวม ${monthItems.length} คิว · พิมพ์ "งานเดือนนี้" เพื่อดูทั้งหมด`,
      size: 'xxs',
      color: '#475569',
      margin: 'md',
      wrap: true
    });
  }

  if (!isTomorrow) {
    const alertStrip = AlertHub.buildMorningAlertStrip({
      risks: dataset.risk_bookings || [],
      driveItems: dataset.drive_expiry || []
    });
    if (alertStrip) bodyContents.push(alertStrip);
  }

  const altParts = [titleText, `วันที่ ${dateDisplay}`];
  if (!isTomorrow && tomorrowItems.length > 0) altParts.push(`พรุ่งนี้ ${tomorrowItems.length} คิว`);

  const msg = {
    type: 'flex',
    altText: clip(altParts.join(' · '), 380),
    contents: {
      type: 'bubble',
      size: 'mega',
      header: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: headerBg,
        paddingAll: 'lg',
        contents: [
          { type: 'text', text: 'KK PHONE RENTAL · DAILY OPS', size: 'xxs', color: '#93C5FD', weight: 'bold' },
          { type: 'text', text: titleText, size: 'md', color: '#FFFFFF', weight: 'bold', margin: 'xs', wrap: true },
          { type: 'text', text: `วันที่ ${dateDisplay} (เวลาไทย)`, size: 'xs', color: '#CBD5E1', margin: 'xs' }
        ]
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'lg',
        contents: bodyContents
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        paddingAll: 'md',
        contents: [
          {
            type: 'button',
            style: 'primary',
            color: '#2563EB',
            height: 'sm',
            action: {
              type: 'uri',
              label: 'เปิด Admin · งานวันนี้',
              uri: adminTodayUrl()
            }
          }
        ]
      }
    }
  };

  if (includeQuickReply) msg.quickReply = ownerQuickReplies();
  return msg;
}

async function sendDailyOwnerDigest({
  mode = 'today',
  forceSend = false,
  executionId = '',
  env = process.env,
  now = new Date(),
  fetchImpl = fetch,
  readValuesBatchFn,
  readValuesFn
} = {}) {
  const safeMode = ['today', 'tomorrow', 'month', 'social', 'risk', 'drive'].includes(mode) ? mode : 'today';
  const execKey = text(executionId);
  if (execKey && SEEN_EXECUTION_IDS.has(execKey)) {
    return { ok: true, sent: false, skipped: true, reason: 'DUPLICATE_EXECUTION_ID', execution_id: execKey };
  }

  const botCfg = resolveOpsBotConfig(env);
  const telegram = text(env.KK_OWNER_DIGEST_TRANSPORT).toLowerCase() === 'telegram';
  const skipped = reason => ({ ok: true, sent: false, skipped: true, reason, mode: safeMode });
  if (!telegram && text(env.KK_LINE_NONCRITICAL_PUSH_DISABLED).toLowerCase() === 'true') {
    return skipped('NONCRITICAL_LINE_PUSH_DISABLED');
  }
  if (telegram) {
    // Explicit destination; never fall back to LINE on a Telegram failure.
    const GrowthBot = require('./kk-telegram-growth-bot');
    const chatId = GrowthBot.resolveOwnerChatId(env);
    if (!chatId || !GrowthBot.resolveBotToken(env)) {
      throw Object.assign(new Error('Owner Telegram destination is not configured'), { code: 'OWNER_TELEGRAM_NOT_CONFIGURED' });
    }
    const alertMode = ['social', 'risk', 'drive'].includes(safeMode);
    const data = alertMode
      ? await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn, readValuesFn })
      : await fetchDigestDataset({ env, now, readValuesBatchFn, readValuesFn });
    const counts = alertMode
      ? { count: (safeMode === 'social' ? data.social_candidates : safeMode === 'drive' ? data.drive_expiry : data.risk_bookings).length }
      : { today_count: data.today_items.length, tomorrow_count: data.tomorrow_items.length, month_count: data.month_items.length };
    if (!forceSend && safeMode === 'today' && !counts.today_count && !counts.tomorrow_count) {
      if (execKey) recordExecution(execKey);
      return { ...skipped('NO_BOOKINGS_TODAY_OR_TOMORROW'), bot: 'telegram', ...counts };
    }
    // Group-safe aggregate only; customer details stay behind authenticated Admin.
    const summary = alertMode ? 'จำนวนรายการ: ' + counts.count
      : 'วันนี้: ' + counts.today_count + ' | พรุ่งนี้: ' + counts.tomorrow_count + ' | เดือนนี้: ' + counts.month_count;
    let result;
    try {
      result = await GrowthBot.makeTelegramClient({ env, fetchImpl }).sendMessage(chatId,
        'KK Owner Digest · ' + safeMode + ' · ' + data.today_key + '\n' + summary + '\n' + getSiteOrigin(env) + '/admin/app#today');
    } catch (_) {
      throw Object.assign(new Error('Telegram digest delivery failed'), { code: 'TELEGRAM_DIGEST_DELIVERY_FAILED' });
    }
    if (!Number.isInteger(result?.message_id) || result.message_id <= 0) {
      throw Object.assign(new Error('Telegram delivery receipt unavailable'), { code: 'TELEGRAM_DIGEST_RECEIPT_MISSING' });
    }
    if (execKey) recordExecution(execKey);
    return { ok: true, sent: true, skipped: false, bot: 'telegram', mode: safeMode, today_key: data.today_key, ...counts };
  }
  if (!botCfg.token) throw Object.assign(new Error('LINE access token is not configured'), { code: 'LINE_ACCESS_TOKEN_MISSING' });
  if (!botCfg.targetId || !LineIdentity.isPushTarget(botCfg.targetId)) {
    throw Object.assign(new Error('Owner LINE target ID is not configured or invalid'), { code: 'OWNER_TARGET_ID_INVALID' });
  }

  // Optional quota guard for the selected LINE channel; reserve 20 messages.
  // Fail closed for non-critical digests when quota cannot be read.
  if (text(env.KK_LINE_NONCRITICAL_QUOTA_GUARD).toLowerCase() === 'true') {
    try {
      const opts = { headers: { Authorization: 'Bearer ' + botCfg.token }, signal: AbortSignal.timeout(5000) };
      const [quotaResponse, usageResponse] = await Promise.all([
        fetchImpl('https://api.line.me/v2/bot/message/quota', opts),
        fetchImpl('https://api.line.me/v2/bot/message/quota/consumption', opts)
      ]);
      if (!quotaResponse.ok || !usageResponse.ok) return skipped('LINE_QUOTA_UNAVAILABLE');
      const quota = await quotaResponse.json(), usage = await usageResponse.json();
      if (!Number.isSafeInteger(usage.totalUsage) || usage.totalUsage < 0) return skipped('LINE_QUOTA_UNAVAILABLE');
      if (quota.type !== 'none') {
        if (quota.type !== 'limited' || !Number.isSafeInteger(quota.value) || quota.value < 0) return skipped('LINE_QUOTA_UNAVAILABLE');
        if (usage.totalUsage >= Math.max(0, quota.value - 20)) return skipped('LINE_QUOTA_RESERVED');
      }
    } catch (_) {
      return skipped('LINE_QUOTA_UNAVAILABLE');
    }
  }

  if (['social', 'risk', 'drive'].includes(safeMode)) {
    const alertData = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn, readValuesFn });
    const flexMsg = safeMode === 'social'
      ? AlertHub.buildSocialPromoFlex({ candidates: alertData.social_candidates, todayKey: alertData.today_key, includeQuickReply: true })
      : (safeMode === 'drive'
        ? AlertHub.buildDriveExpiryFlex({ items: alertData.drive_expiry, todayKey: alertData.today_key, includeQuickReply: true })
        : AlertHub.buildRiskAlertsFlex({ risks: alertData.risk_bookings, todayKey: alertData.today_key, includeQuickReply: true }));
    const resp = await fetchImpl(LINE_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${botCfg.token}` },
      body: JSON.stringify({ to: botCfg.targetId, messages: [flexMsg] })
    });
    if (!resp.ok) {
      const bodyText = await resp.text().catch(() => '');
      throw Object.assign(new Error(`LINE push failed (${resp.status}): ${bodyText.slice(0, 180)}`), { code: 'LINE_PUSH_FAILED', status: resp.status });
    }
    if (execKey) recordExecution(execKey);
    return {
      ok: true,
      sent: true,
      skipped: false,
      bot: botCfg.bot,
      mode: safeMode,
      today_key: alertData.today_key,
      count: safeMode === 'social' ? alertData.social_candidates.length : (safeMode === 'drive' ? alertData.drive_expiry.length : alertData.risk_bookings.length)
    };
  }

  const dataset = await fetchDigestDataset({ env, now, readValuesBatchFn, readValuesFn });
  const todayCount = dataset.today_items.length;
  const tomorrowCount = dataset.tomorrow_items.length;
  const monthCount = dataset.month_items.length;

  if (!forceSend && safeMode === 'today' && todayCount === 0 && tomorrowCount === 0) {
    if (execKey) recordExecution(execKey);
    return {
      ok: true,
      sent: false,
      skipped: true,
      reason: 'NO_BOOKINGS_TODAY_OR_TOMORROW',
      bot: botCfg.bot,
      mode: safeMode,
      today_key: dataset.today_key,
      tomorrow_key: dataset.tomorrow_key,
      month_key: dataset.month_key,
      today_count: 0,
      tomorrow_count: 0,
      month_count: monthCount
    };
  }

  const flexMsg = buildDailyDigestFlex({ mode: safeMode, dataset, includeQuickReply: true });
  const resp = await fetchImpl(LINE_PUSH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${botCfg.token}`
    },
    body: JSON.stringify({ to: botCfg.targetId, messages: [flexMsg] })
  });
  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw Object.assign(new Error(`LINE push failed (${resp.status}): ${bodyText.slice(0, 180)}`), {
      code: 'LINE_PUSH_FAILED',
      status: resp.status
    });
  }

  if (execKey) recordExecution(execKey);
  return {
    ok: true,
    sent: true,
    skipped: false,
    bot: botCfg.bot,
    mode: safeMode,
    today_key: dataset.today_key,
    tomorrow_key: dataset.tomorrow_key,
    month_key: dataset.month_key,
    today_count: todayCount,
    tomorrow_count: tomorrowCount,
    month_count: monthCount
  };
}

function recordExecution(execKey) {
  if (SEEN_EXECUTION_IDS.size >= MAX_SEEN_EXECUTIONS) {
    const oldest = SEEN_EXECUTION_IDS.values().next().value;
    if (oldest !== undefined) SEEN_EXECUTION_IDS.delete(oldest);
  }
  SEEN_EXECUTION_IDS.add(execKey);
}

function parseOwnerDigestCommand(input) {
  const raw = String(input || '');
  if (raw.includes('\n') || raw.includes('\r')) return null;
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 60) return null;
  if (TODAY_CMD_RE.test(s)) return { mode: 'today' };
  if (TOMORROW_CMD_RE.test(s)) return { mode: 'tomorrow' };
  if (MONTH_CMD_RE.test(s)) return { mode: 'month' };
  return null;
}

async function replyLine(replyToken, message, token, fetchImpl = fetch) {
  const resp = await fetchImpl(LINE_REPLY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ replyToken, messages: [message] })
  });
  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw Object.assign(new Error(`LINE reply failed (${resp.status}): ${bodyText.slice(0, 180)}`), {
      code: 'LINE_REPLY_FAILED',
      status: resp.status
    });
  }
}

async function handleOwnerDigestQuery(event, env = process.env, options = {}) {
  if (options.signatureVerified !== true) return { handled: false };
  const replyFn = options.replyFn;
  if (typeof replyFn !== 'function') return { handled: false };

  const msgText = event && event.message && event.message.type === 'text' ? event.message.text : '';
  const cmd = parseOwnerDigestCommand(msgText);
  const alertCmd = options.allowAlertHub === true ? AlertHub.parseAlertCommand(msgText) : null;
  const isMenu = options.allowMenu === true && MENU_CMD_RE.test(String(msgText || '').normalize('NFC').trim());
  if (!cmd && !alertCmd && !isMenu) return { handled: false };

  const senderUserId = event && event.source && event.source.type === 'user' ? text(event.source.userId) : '';
  const expectedOwnerId = text(options.ownerUserId) || OwnerApproval.ownerUserId(env);
  if (!LineIdentity.isUserId(senderUserId) || !LineIdentity.isUserId(expectedOwnerId) || !safeEqual(senderUserId, expectedOwnerId)) {
    // Strictly owner-only: never disclose store schedule or even confirm command existence to non-owners.
    return { handled: false };
  }

  if (isMenu) {
    await replyFn(event.replyToken, {
      type: 'text',
      text: '🤖 KKPhoneAgent — ศูนย์บัญชาการหลังบ้าน (ฟรี 0 โควต้า)\n• "งานวันนี้" / "งานพรุ่งนี้" / "งานเดือนนี้" — เช็กคิวปล่อยเช่า\n• "คิวเสี่ยง" — เช็กคิวขาดข้อมูลติดต่อ/เวลารับ/Asset/ลิงก์ Drive\n• "งานว่างโปรโมต" — ดูงานใน 14 วันที่ยังมีคิวว่างพร้อมลิงก์แชร์ X\n• "ไดรฟ์" — เช็กโฟลเดอร์ Google Drive ใกล้/ครบ 30 วัน\n\nแตะปุ่มลัดด้านล่างได้เลยครับ 👇',
      quickReply: ownerQuickReplies()
    });
    return { handled: true, status: 'OWNER_OPS_MENU_REPLIED' };
  }

  if (alertCmd) {
    try {
      const alertData = await AlertHub.fetchAlertDataset({
        env,
        now: options.now || new Date(),
        readValuesBatchFn: options.alertReadValuesBatchFn || options.readValuesBatchFn,
        readValuesFn: options.alertReadValuesFn || options.readValuesFn
      });
      let flexMsg;
      if (alertCmd.kind === 'social') {
        flexMsg = AlertHub.buildSocialPromoFlex({ candidates: alertData.social_candidates, todayKey: alertData.today_key, includeQuickReply: true });
      } else if (alertCmd.kind === 'drive') {
        flexMsg = AlertHub.buildDriveExpiryFlex({ items: alertData.drive_expiry, todayKey: alertData.today_key, includeQuickReply: true });
      } else {
        flexMsg = AlertHub.buildRiskAlertsFlex({ risks: alertData.risk_bookings, todayKey: alertData.today_key, includeQuickReply: true });
      }
      await replyFn(event.replyToken, flexMsg);
      return {
        handled: true,
        status: `OWNER_ALERT_${alertCmd.kind.toUpperCase()}_REPLIED`,
        kind: alertCmd.kind
      };
    } catch (err) {
      console.warn('[line-owner-alert-hub]', JSON.stringify({ code: String(err && err.code || 'ALERT_HUB_FAILED').slice(0, 60) }));
      await replyFn(event.replyToken, {
        type: 'text',
        text: 'ไม่สามารถโหลดข้อมูล Alert Hub ได้ชั่วคราว กรุณาลองใหม่อีกครั้งหรือเปิดดูในหน้า Admin ค่ะ\n' + adminTodayUrl(),
        quickReply: ownerQuickReplies()
      });
      return { handled: true, status: 'OWNER_ALERT_UNAVAILABLE' };
    }
  }

  try {
    const dataset = await fetchDigestDataset({
      env,
      now: options.now || new Date(),
      readValuesBatchFn: options.readValuesBatchFn,
      readValuesFn: options.readValuesFn
    });
    const flexMsg = buildDailyDigestFlex({ mode: cmd.mode, dataset, includeQuickReply: true });
    await replyFn(event.replyToken, flexMsg);
    const statusMap = {
      today: 'OWNER_DIGEST_TODAY_REPLIED',
      tomorrow: 'OWNER_DIGEST_TOMORROW_REPLIED',
      month: 'OWNER_DIGEST_MONTH_REPLIED'
    };
    return {
      handled: true,
      status: statusMap[cmd.mode] || 'OWNER_DIGEST_TODAY_REPLIED',
      mode: cmd.mode,
      today_count: dataset.today_items.length,
      tomorrow_count: dataset.tomorrow_items.length,
      month_count: dataset.month_items.length
    };
  } catch (err) {
    console.warn('[line-owner-digest]', JSON.stringify({ code: String(err && err.code || 'OWNER_DIGEST_FAILED').slice(0, 60) }));
    await replyFn(event.replyToken, {
      type: 'text',
      text: 'ไม่สามารถโหลดคิวปล่อยเช่าได้ชั่วคราว กรุณาลองใหม่อีกครั้งหรือเปิดดูในหน้า Admin ค่ะ\n' + adminTodayUrl(),
      quickReply: ownerQuickReplies()
    });
    return { handled: true, status: 'OWNER_DIGEST_UNAVAILABLE' };
  }
}

async function handleAgentWebhook(req, res, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.statusCode = 405;
    return res.end('Method Not Allowed');
  }
  const secret = text(env.KK_AGENT_LINE_CHANNEL_SECRET);
  const token = text(env.KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN);
  const ownerId = text(env.KK_AGENT_LINE_OWNER_USER_ID);
  if (!secret || !token || !LineIdentity.isUserId(ownerId)) {
    res.statusCode = 503;
    return res.end('KKPhoneAgent webhook is not configured');
  }
  const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody || ''), 'utf8');
  const sig = req.headers && (req.headers['x-line-signature'] || req.headers['X-Line-Signature']);
  if (!validLineSignature(raw, sig, secret)) {
    res.statusCode = 401;
    return res.end('Invalid signature');
  }
  let payload;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.events)) {
      throw new Error('Invalid envelope');
    }
  } catch (_) {
    res.statusCode = 400;
    return res.end('Invalid JSON');
  }

  for (const event of payload.events) {
    if (!event || event.type !== 'message' || !event.replyToken || !event.message || event.message.type !== 'text') continue;
    if (isDummyVerifyReplyToken(event.replyToken)) continue;
    if (event.deliveryContext && event.deliveryContext.isRedelivery === true) continue;
    try {
      await handleOwnerDigestQuery(event, env, {
        signatureVerified: true,
        ownerUserId: ownerId,
        allowMenu: true,
        allowAlertHub: true,
        now: options.now,
        readValuesBatchFn: options.readValuesBatchFn,
        readValuesFn: options.readValuesFn,
        alertReadValuesBatchFn: options.alertReadValuesBatchFn,
        alertReadValuesFn: options.alertReadValuesFn,
        replyFn: (replyToken, msg) => replyLine(replyToken, msg, token, fetchImpl)
      });
    } catch (err) {
      if (err && err.code === 'LINE_REPLY_FAILED' && err.status === 400) continue;
      console.warn('[kk-agent-webhook]', JSON.stringify({ code: String(err && err.code || 'AGENT_EVENT_FAILED').slice(0, 60) }));
    }
  }

  res.statusCode = 200;
  return res.end('OK');
}

module.exports = {
  resolveOpsBotConfig,
  bangkokDateKey,
  normalizeDateKey,
  formatMonthDisplay,
  extractDigestFromTables,
  fetchDigestDataset,
  buildDailyDigestFlex,
  buildMonthDigestFlex,
  sendDailyOwnerDigest,
  parseOwnerDigestCommand,
  handleOwnerDigestQuery,
  handleAgentWebhook,
  _clearSeenExecutions: () => SEEN_EXECUTION_IDS.clear()
};
