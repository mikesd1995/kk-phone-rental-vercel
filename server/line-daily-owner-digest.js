'use strict';

// KK Phone Rental — Daily Owner Rental Digest (LINE Flex Card)
// Powers:
// 1. Scheduled 08:00 Asia/Bangkok push to Owner LINE (skips completely empty today+tomorrow days to save free 300/mo quota).
// 2. Owner-only FREE on-demand LINE chat commands ("งานวันนี้" / "งานพรุ่งนี้") via replyToken (0 push quota).
// 3. Authenticated Admin CRM manual trigger button ("ส่งสรุปเข้า LINE").
//
// Security invariants:
// - Read-only against Core Sheet via existing allowlisted private ranges only.
// - Owner chat command strictly requires verified webhook signature AND exact verified KK_OWNER_LINE_USER_ID match.
// - Never pushes to customer IDs; pushes ONLY to OwnerApproval.ownerTargetId(env).

const crypto = require('node:crypto');
const CorePrivacy = require('./core-sheet-private-reader');
const OwnerApproval = require('./line-booking-owner-approval');
const LineIdentity = require('./kk-line-identity');

const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const ACTIVE_STATUSES = new Set(['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded']);
const ADMIN_TODAY_URL = 'https://kk-phone-rental.vercel.app/admin/app#today';

const SEEN_EXECUTION_IDS = new Set();
const MAX_SEEN_EXECUTIONS = 200;

const TODAY_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู|สรุป)?(?:งาน|คิว|ปล่อยเช่า)วันนี้|today(?:\s+jobs?)?)(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;
const TOMORROW_CMD_RE = /^(?:(?:เช็ก|เช็ค|ดู|สรุป)?(?:งาน|คิว|ปล่อยเช่า)พรุ่งนี้|tomorrow(?:\s+jobs?)?)(?:\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ))*\s*[?!？]*$/iu;

function safeEqual(a, b) {
  const sa = Buffer.from(String(a || ''), 'utf8');
  const sb = Buffer.from(String(b || ''), 'utf8');
  if (!sa.length || sa.length !== sb.length) return false;
  return crypto.timingSafeEqual(sa, sb);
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
  const s = String(raw || '').trim();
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

function formatDateDisplay(isoKey) {
  const m = String(isoKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoKey || '-');
}

function formatPickupTime(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'ยังไม่ระบุเวลา (TBD)';
  let m = s.match(/^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})/);
  if (m) return `${m[1]}:${m[2]} น.`;
  m = s.match(/(?:^|\s)(\d{1,2}):(\d{2})/);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]} น.`;
  return s.slice(0, 24);
}

function pickupSortKey(raw) {
  const s = String(raw || '').trim();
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
  return String(pkgType || '').trim() || 'ไม่ระบุแพ็กเกจ';
}

function tableToObjects(values) {
  if (!Array.isArray(values) || values.length < 2) return [];
  const headers = (values[0] || []).map(h => String(h || '').trim().toLowerCase());
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    if (!r.some(cell => String(cell || '').trim() !== '')) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = String(r[c] == null ? '' : r[c]).trim();
    }
    out.push(obj);
  }
  return out;
}

function extractDigestFromTables({ bookingsValues, eventsValues, assetsValues, modelsValues, now = new Date() }) {
  const todayKey = bangkokDateKey(now, 0);
  const tomorrowKey = bangkokDateKey(now, 1);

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

  for (const b of tableToObjects(bookingsValues)) {
    const status = String(b.booking_status || '').toLowerCase().trim();
    if (!ACTIVE_STATUSES.has(status)) continue;
    const ev = eventMap[b.event_id] || {};
    const dateKey = normalizeDateKey(b.event_date) || ev.event_date || '';
    if (dateKey !== todayKey && dateKey !== tomorrowKey) continue;

    const phoneAsset = assetMap[b.phone_asset_id] || null;
    const lensAsset = assetMap[b.lens_asset_id] || null;
    const equipParts = [];
    if (phoneAsset) equipParts.push(`${phoneAsset.model_display} (${phoneAsset.asset_id})`);
    else if (b.phone_asset_id) equipParts.push(b.phone_asset_id);
    if (lensAsset) equipParts.push(`${lensAsset.model_display} (${lensAsset.asset_id})`);
    else if (b.lens_asset_id) equipParts.push(b.lens_asset_id);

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
      payment_status: b.payment_status || 'unpaid',
      package_price: b.package_price || '',
      amount_received: b.amount_received || ''
    };

    if (dateKey === todayKey) todayItems.push(item);
    else if (dateKey === tomorrowKey) tomorrowItems.push(item);
  }

  const sorter = (a, b) => a.pickup_sort.localeCompare(b.pickup_sort) || a.event_name.localeCompare(b.event_name);
  todayItems.sort(sorter);
  tomorrowItems.sort(sorter);

  return {
    today_key: todayKey,
    tomorrow_key: tomorrowKey,
    today_items: todayItems,
    tomorrow_items: tomorrowItems
  };
}

async function fetchDigestDataset({ env = process.env, now = new Date(), readValuesBatchFn, readValuesFn } = {}) {
  const sheetId = String(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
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
  return {
    items: [
      { type: 'action', action: { type: 'message', label: '📅 งานวันนี้', text: 'งานวันนี้' } },
      { type: 'action', action: { type: 'message', label: '📆 งานพรุ่งนี้', text: 'งานพรุ่งนี้' } }
    ]
  };
}

function clip(text, max) {
  const s = String(text || '').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function buildDailyDigestFlex({ mode = 'today', dataset, includeQuickReply = false }) {
  const isTomorrow = mode === 'tomorrow';
  const targetDate = isTomorrow ? dataset.tomorrow_key : dataset.today_key;
  const items = isTomorrow ? dataset.tomorrow_items : dataset.today_items;
  const tomorrowItems = dataset.tomorrow_items || [];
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
              uri: ADMIN_TODAY_URL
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
  const execKey = String(executionId || '').trim();
  if (execKey && SEEN_EXECUTION_IDS.has(execKey)) {
    return { ok: true, sent: false, skipped: true, reason: 'DUPLICATE_EXECUTION_ID', execution_id: execKey };
  }

  const token = String(env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
  const targetId = OwnerApproval.ownerTargetId(env);
  if (!token) throw Object.assign(new Error('LINE_CHANNEL_ACCESS_TOKEN is not configured'), { code: 'LINE_ACCESS_TOKEN_MISSING' });
  if (!targetId || !LineIdentity.isPushTarget(targetId)) {
    throw Object.assign(new Error('KK_OWNER_LINE_USER_ID is not configured or invalid'), { code: 'OWNER_TARGET_ID_INVALID' });
  }

  const dataset = await fetchDigestDataset({ env, now, readValuesBatchFn, readValuesFn });
  const todayCount = dataset.today_items.length;
  const tomorrowCount = dataset.tomorrow_items.length;

  if (!forceSend && todayCount === 0 && tomorrowCount === 0) {
    if (execKey) recordExecution(execKey);
    return {
      ok: true,
      sent: false,
      skipped: true,
      reason: 'NO_BOOKINGS_TODAY_OR_TOMORROW',
      mode,
      today_key: dataset.today_key,
      tomorrow_key: dataset.tomorrow_key,
      today_count: 0,
      tomorrow_count: 0
    };
  }

  const flexMsg = buildDailyDigestFlex({ mode, dataset, includeQuickReply: true });
  const resp = await fetchImpl(LINE_PUSH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ to: targetId, messages: [flexMsg] })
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
    mode,
    today_key: dataset.today_key,
    tomorrow_key: dataset.tomorrow_key,
    today_count: todayCount,
    tomorrow_count: tomorrowCount
  };
}

function recordExecution(execKey) {
  if (SEEN_EXECUTION_IDS.size >= MAX_SEEN_EXECUTIONS) {
    const oldest = SEEN_EXECUTION_IDS.values().next().value;
    if (oldest !== undefined) SEEN_EXECUTION_IDS.delete(oldest);
  }
  SEEN_EXECUTION_IDS.add(execKey);
}

function parseOwnerDigestCommand(text) {
  const raw = String(text || '');
  if (raw.includes('\n') || raw.includes('\r')) return null;
  const s = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 60) return null;
  if (TODAY_CMD_RE.test(s)) return { mode: 'today' };
  if (TOMORROW_CMD_RE.test(s)) return { mode: 'tomorrow' };
  return null;
}

async function handleOwnerDigestQuery(event, env = process.env, options = {}) {
  if (options.signatureVerified !== true) return { handled: false };
  const replyFn = options.replyFn;
  if (typeof replyFn !== 'function') return { handled: false };

  const text = event && event.message && event.message.type === 'text' ? event.message.text : '';
  const cmd = parseOwnerDigestCommand(text);
  if (!cmd) return { handled: false };

  const senderUserId = event && event.source && event.source.type === 'user' ? String(event.source.userId || '').trim() : '';
  const ownerId = OwnerApproval.ownerUserId(env);
  if (!LineIdentity.isUserId(senderUserId) || !LineIdentity.isUserId(ownerId) || !safeEqual(senderUserId, ownerId)) {
    // Strictly owner-only: never disclose store schedule or even confirm command existence to non-owners.
    return { handled: false };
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
    return {
      handled: true,
      status: cmd.mode === 'tomorrow' ? 'OWNER_DIGEST_TOMORROW_REPLIED' : 'OWNER_DIGEST_TODAY_REPLIED',
      mode: cmd.mode,
      today_count: dataset.today_items.length,
      tomorrow_count: dataset.tomorrow_items.length
    };
  } catch (err) {
    console.warn('[line-owner-digest]', JSON.stringify({ code: String(err && err.code || 'OWNER_DIGEST_FAILED').slice(0, 60) }));
    await replyFn(event.replyToken, {
      type: 'text',
      text: 'ไม่สามารถโหลดคิวปล่อยเช่าได้ชั่วคราว กรุณาลองใหม่อีกครั้งหรือเปิดดูในหน้า Admin ค่ะ\n' + ADMIN_TODAY_URL,
      quickReply: ownerQuickReplies()
    });
    return { handled: true, status: 'OWNER_DIGEST_UNAVAILABLE' };
  }
}

module.exports = {
  bangkokDateKey,
  normalizeDateKey,
  extractDigestFromTables,
  fetchDigestDataset,
  buildDailyDigestFlex,
  sendDailyOwnerDigest,
  parseOwnerDigestCommand,
  handleOwnerDigestQuery,
  _clearSeenExecutions: () => SEEN_EXECUTION_IDS.clear()
};
