'use strict';

// KK Phone Rental — Telegram Growth Studio Bot (Direct to Vercel, zero Make.com, ฿0/mo)
// Strictly owner-locked (KK_OWNER_TELEGRAM_CHAT_ID + X-Telegram-Bot-Api-Secret-Token).
// Flows:
//   1. Promo Image + Caption Studio -> 1-tap Post Now / Prime Time Queue / Regen / TH-EN / Reply-to-edit
//   2. Auto Event Discovery Radar -> 1-tap Approve to 01_Events (via GAS createEvent) -> 1-tap Promo
//   3. Scheduled Prime Time X Poster + X OAuth Health Check

const crypto = require('node:crypto');
const AlertHub = require('./kk-agent-alert-hub');
const PromoCard = require('./kk-promo-card-renderer');
const XPublisher = require('./kk-x-publisher');
const GrowthStore = require('./kk-growth-store');
const CorePrivacy = require('./core-sheet-private-reader');
const {
  bangkokDateKey,
  normalizeDateKey,
  formatDateDisplay,
  tableToObjects,
  clip
} = require('./kk-bangkok-date-utils');

const SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';
const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const TG_API_BASE = 'https://api.telegram.org';

function text(v) {
  return String(v == null ? '' : v).trim();
}

function resolveBotToken(env = process.env) {
  return text(env.KK_TELEGRAM_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN);
}

function resolveOwnerChatId(env = process.env) {
  const raw = text(env.KK_OWNER_TELEGRAM_CHAT_ID);
  return /^-?\d{4,25}$/.test(raw) ? raw : '';
}

function expectedWebhookSecret(env = process.env) {
  const explicit = text(env.KK_TELEGRAM_WEBHOOK_SECRET);
  if (explicit) return explicit;
  const token = resolveBotToken(env);
  if (!token) return '';
  return crypto.createHash('sha256').update(`kk-tg-webhook:${token}`).digest('hex').slice(0, 32);
}

function verifyWebhookSecret(providedHeader, env = process.env) {
  const expected = expectedWebhookSecret(env);
  const actual = text(providedHeader);
  if (!expected || !actual) return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isOwnerChat(chatId, env = process.env) {
  const owner = resolveOwnerChatId(env);
  const actual = text(chatId);
  return Boolean(owner && actual && actual === owner);
}

function normalizeEventFingerprint(name, dateKey) {
  const normName = text(name)
    .toLowerCase()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, ' ')
    .trim()
    .slice(0, 64);
  return `${normalizeDateKey(dateKey) || 'nodate'}|${normName}`;
}

function makeTelegramClient({ env = process.env, fetchImpl = fetch } = {}) {
  const token = resolveBotToken(env);
  if (!token) {
    throw Object.assign(new Error('KK_TELEGRAM_BOT_TOKEN is not configured'), { code: 'TELEGRAM_TOKEN_MISSING' });
  }
  const base = `${TG_API_BASE}/bot${token}`;

  async function callJson(method, body) {
    const res = await fetchImpl(`${base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok || parsed.ok === false) {
      throw Object.assign(
        new Error(`Telegram ${method} failed (${res.status}): ${text(parsed.description).slice(0, 180)}`),
        { code: 'TELEGRAM_API_ERROR', status: res.status }
      );
    }
    return parsed.result;
  }

  async function sendMessage(chatId, msgText, replyMarkup) {
    const body = {
      chat_id: chatId,
      text: String(msgText || '').slice(0, 4096),
      disable_web_page_preview: false
    };
    if (replyMarkup) body.reply_markup = replyMarkup;
    return callJson('sendMessage', body);
  }

  async function sendPhoto(chatId, pngBuffer, caption, replyMarkup) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('photo', new Blob([pngBuffer], { type: 'image/png' }), 'kk-promo-card.png');
    if (caption) form.append('caption', String(caption).slice(0, 1024));
    if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup));
    const res = await fetchImpl(`${base}/sendPhoto`, {
      method: 'POST',
      body: form
    });
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok || parsed.ok === false) {
      throw Object.assign(
        new Error(`Telegram sendPhoto failed (${res.status}): ${text(parsed.description).slice(0, 180)}`),
        { code: 'TELEGRAM_API_ERROR', status: res.status }
      );
    }
    return parsed.result;
  }

  async function editMessageCaption(chatId, messageId, caption, replyMarkup) {
    const body = {
      chat_id: chatId,
      message_id: Number(messageId),
      caption: String(caption || '').slice(0, 1024)
    };
    if (replyMarkup) body.reply_markup = replyMarkup;
    return callJson('editMessageCaption', body);
  }

  async function editMessageReplyMarkup(chatId, messageId, replyMarkup) {
    return callJson('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: Number(messageId),
      reply_markup: replyMarkup || { inline_keyboard: [] }
    });
  }

  async function answerCallbackQuery(callbackQueryId, alertText = '') {
    try {
      await callJson('answerCallbackQuery', {
        callback_query_id: String(callbackQueryId),
        text: String(alertText || '').slice(0, 180),
        show_alert: false
      });
    } catch (_) {
      // Never fail webhook flow if callback toast expired.
    }
  }

  return {
    sendMessage,
    sendPhoto,
    editMessageCaption,
    editMessageReplyMarkup,
    answerCallbackQuery
  };
}

function menuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🎨 ทำรูปโพสต์งานคิวว่าง', callback_data: 'menu:promo' },
        { text: '📅 คิวรอโพสต์ X', callback_data: 'menu:queue' }
      ],
      [
        { text: '🔍 งานใหม่รออนุมัติ', callback_data: 'menu:scans' },
        { text: '📡 เช็กสถานะ X Token', callback_data: 'menu:xstatus' }
      ]
    ]
  };
}

function promoKeyboard(itemId, nextIdx = 1) {
  return {
    inline_keyboard: [
      [
        { text: '🚀 โพสต์ลง X ทันที', callback_data: `p:post:${itemId}` },
        { text: '⏰ คิวเวลาทอง', callback_data: `p:sched:${itemId}` }
      ],
      [
        { text: '🔄 ร่างแคปชันใหม่', callback_data: `p:regen:${itemId}` },
        { text: '🌐 สลับ TH/EN', callback_data: `p:lang:${itemId}` }
      ],
      [
        { text: '⏭️ งานถัดไป', callback_data: `p:next:${nextIdx}` },
        { text: '❌ ข้าม', callback_data: `p:skip:${itemId}` }
      ]
    ]
  };
}

function scanApprovalKeyboard(itemId) {
  return {
    inline_keyboard: [
      [
        { text: '✅ อนุมัติขึ้นหน้าเว็บเลย', callback_data: `s:approve:${itemId}` },
        { text: '❌ ข้ามงานนี้', callback_data: `s:skip:${itemId}` }
      ]
    ]
  };
}

async function createEventViaGas(candidate, { env = process.env, fetchImpl = fetch } = {}) {
  const scriptUrl = text(env.KK_ADMIN_SCRIPT_URL);
  const apiKey = text(env.KK_ADMIN_API_KEY);
  if (!scriptUrl || !apiKey) {
    throw Object.assign(new Error('KK_ADMIN_SCRIPT_URL and KK_ADMIN_API_KEY are required'), { code: 'GAS_CONFIG_MISSING' });
  }
  const payload = {
    action: 'createEvent',
    api_key: apiKey,
    event_name: text(candidate.event_name),
    event_date: normalizeDateKey(candidate.event_date) || text(candidate.event_date),
    venue: text(candidate.venue || 'Bangkok'),
    poster_image_url: text(candidate.poster_url),
    status: 'open',
    active_on_web: true,
    note: clip(text(candidate.note || (candidate.source_url ? `Source: ${candidate.source_url}` : 'Approved via Telegram Growth Studio')), 240)
  };
  const res = await fetchImpl(scriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'follow',
    body: JSON.stringify(payload)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) {
    throw Object.assign(
      new Error(`GAS createEvent failed (${res.status}): ${text(body.error || body.message).slice(0, 180)}`),
      { code: 'GAS_CREATE_EVENT_FAILED', status: res.status }
    );
  }
  const eventId = text((body.data && body.data.event_id) || body.event_id);
  return { ok: true, event_id: eventId, raw: body };
}

async function fetchLiveEventsIndex({ env = process.env, readValuesFn } = {}) {
  const sheetId = text(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID);
  const reader = readValuesFn || CorePrivacy.readValues;
  const rows = await reader({ sheetId, sheet: '01_Events', range: 'A4:I', env });
  const existing = new Set();
  for (const r of tableToObjects(rows)) {
    const eid = text(r.event_id);
    if (!eid) continue;
    existing.add(normalizeEventFingerprint(r.event_name, r.event_date));
  }
  return existing;
}

async function sendPromoPreviewForCandidate({
  candidate,
  chatId,
  nextIdx = 1,
  lang = 'th',
  variantIndex = 0,
  store,
  tg,
  env = process.env,
  now = new Date(),
  fetchImpl = fetch,
  renderPngFn = PromoCard.renderPromoCardPng
}) {
  const todayKey = bangkokDateKey(now, 0);
  const captionText = XPublisher.buildPromoCaption(candidate, { lang, variantIndex });
  const dedupKey = `promo:${candidate.event_id}:${todayKey}`;

  const item = await store.upsertItem({
    kind: 'promo_x',
    status: 'pending',
    dedup_key: dedupKey,
    event_id: candidate.event_id,
    event_name: candidate.event_name,
    event_date: candidate.event_date,
    venue: candidate.venue || '',
    poster_url: candidate.poster_url || '',
    min_price: Number(candidate.min_price) || 0,
    lang,
    variant_index: variantIndex,
    caption_text: captionText,
    telegram_chat_id: String(chatId),
    meta: {
      phones: Number(candidate.phones) || 0,
      lenses: Number(candidate.lenses) || 0,
      days_away: Number(candidate.days_away) || 0
    }
  });

  const pngBuffer = await renderPngFn({
    eventId: candidate.event_id,
    posterUrl: candidate.poster_url || '',
    eventName: candidate.event_name,
    eventDate: formatDateDisplay(candidate.event_date),
    venue: candidate.venue || 'Bangkok',
    minPrice: Number(candidate.min_price) || 0,
    phones: Number(candidate.phones) || 0,
    lenses: Number(candidate.lenses) || 0,
    lang,
    env,
    fetchImpl
  });

  const previewCaption = `${captionText}\n\n💡 Reply รูปนี้พร้อมข้อความใหม่ได้ทันทีเพื่อแก้แคปชันก่อนโพสต์`;
  const sentMsg = await tg.sendPhoto(chatId, pngBuffer, previewCaption, promoKeyboard(item.id, nextIdx));
  if (sentMsg && sentMsg.message_id) {
    await store.updateById(item.id, {
      telegram_chat_id: String(chatId),
      telegram_message_id: Number(sentMsg.message_id)
    });
  }
  return { item, message_id: sentMsg && sentMsg.message_id };
}

async function handlePromoPick({
  chatId,
  index = 0,
  eventId = '',
  skipRecent = false,
  store,
  tg,
  env = process.env,
  now = new Date(),
  fetchImpl = fetch,
  readValuesBatchFn,
  renderPngFn
}) {
  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn });
  let list = dataset.social_candidates || [];
  if (!list.length) {
    await tg.sendMessage(chatId, '🎉 ไม่มีงานใน 14 วันข้างหน้าที่ยังมีคิวว่างแล้ว (เต็มครบทุกงาน!)', menuKeyboard());
    return { sent: false, reason: 'NO_OPEN_EVENTS' };
  }

  let picked = null;
  let nextIdx = 1;
  if (eventId) {
    picked = list.find(c => c.event_id === eventId) || null;
  }
  if (!picked) {
    if (skipRecent) {
      const recent = await store.listRecentPublishedEventIds(5).catch(() => []);
      const recentSet = new Set(recent.map(r => text(r.event_id)).filter(Boolean));
      const fresh = list.filter(c => !recentSet.has(c.event_id));
      if (!fresh.length) {
        return { sent: false, skipped: true, reason: 'ALL_RECENTLY_PROMOTED' };
      }
      list = fresh;
    }
    const safeIdx = ((Number(index) || 0) % list.length + list.length) % list.length;
    picked = list[safeIdx];
    nextIdx = (safeIdx + 1) % list.length;
  }

  const sent = await sendPromoPreviewForCandidate({
    candidate: picked,
    chatId,
    nextIdx,
    lang: 'th',
    variantIndex: 0,
    store,
    tg,
    env,
    now,
    fetchImpl,
    renderPngFn
  });
  return { sent: true, event_id: picked.event_id, item_id: sent.item.id, total_candidates: list.length };
}

async function handleTelegramUpdate(update, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || new Date();
  const store = options.store || GrowthStore.createGrowthStore({ env, fetchImpl });
  const tg = options.tg || makeTelegramClient({ env, fetchImpl });
  const renderPngFn = options.renderPngFn || PromoCard.renderPromoCardPng;
  const publishXFn = options.publishXFn || XPublisher.publishToX;
  const checkXFn = options.checkXFn || XPublisher.checkXAuthStatus;
  const createEventFn = options.createEventFn || createEventViaGas;

  // 1) Inline button callback_query
  if (update && update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message && cq.message.chat && cq.message.chat.id;
    const messageId = cq.message && cq.message.message_id;
    if (!isOwnerChat(chatId, env)) {
      return { ok: true, ignored: 'NON_OWNER_CALLBACK' };
    }
    const data = text(cq.data);
    await tg.answerCallbackQuery(cq.id, 'กำลังดำเนินการ...');

    if (data === 'menu:promo') {
      return handlePromoPick({ chatId, index: 0, store, tg, env, now, fetchImpl, readValuesBatchFn: options.readValuesBatchFn, renderPngFn });
    }
    if (data === 'menu:queue') {
      const scheduled = await store.listQueue({ kind: 'promo_x', status: 'scheduled', limit: 10 });
      const pendingScans = await store.listQueue({ kind: 'scan_event', status: 'pending', limit: 10 });
      const lines = ['📅 สรุปคิว KK Growth Studio'];
      lines.push(`\n🚀 คิวรอโพสต์ X (${scheduled.length} รายการ):`);
      if (!scheduled.length) lines.push('• ยังไม่มีคิวตั้งเวลา');
      scheduled.forEach((s, i) => {
        const when = s.scheduled_for ? new Date(s.scheduled_for).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) : '-';
        lines.push(`${i + 1}. ${clip(s.event_name, 40)} · ⏰ ${when}`);
      });
      lines.push(`\n🔍 งานใหม่รออนุมัติขึ้นเว็บ (${pendingScans.length} งาน):`);
      if (!pendingScans.length) lines.push('• ไม่มีงานค้างรออนุมัติ');
      pendingScans.forEach((c, i) => lines.push(`${i + 1}. ${formatDateDisplay(c.event_date)} · ${clip(c.event_name, 40)}`));
      await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
      return { ok: true, action: 'menu:queue' };
    }
    if (data === 'menu:scans') {
      const pending = await store.listQueue({ kind: 'scan_event', status: 'pending', limit: 5 });
      if (!pending.length) {
        await tg.sendMessage(chatId, '🔍 ตอนนี้ไม่มีงานคอนเสิร์ตใหม่ค้างรออนุมัติครับ (ระบบสแกนอัตโนมัติทุกเช้า 09:00 น.)', menuKeyboard());
        return { ok: true, action: 'menu:scans', count: 0 };
      }
      for (const cand of pending) {
        const msg = [
          '🔍 งานใหม่รออนุมัติขึ้นหน้าเว็บ',
          `🎤 ${cand.event_name}`,
          `📅 ${formatDateDisplay(cand.event_date)}`,
          `📍 ${cand.venue || 'Bangkok'}`,
          cand.meta && cand.meta.source_url ? `🔗 ${cand.meta.source_url}` : ''
        ].filter(Boolean).join('\n');
        await tg.sendMessage(chatId, msg, scanApprovalKeyboard(cand.id));
      }
      return { ok: true, action: 'menu:scans', count: pending.length };
    }
    if (data === 'menu:xstatus') {
      const st = await checkXFn({ env, fetchImpl });
      const msg = st.ok
        ? `✅ X OAuth Token ปกติพร้อมโพสต์!\nบัญชี: @${st.username} (${st.name})`
        : `⚠️ X OAuth Token ยังไม่พร้อม: ${st.code}\nรายละเอียด: ${st.error}`;
      await tg.sendMessage(chatId, msg, menuKeyboard());
      return { ok: true, action: 'menu:xstatus', x_ok: st.ok };
    }

    // Promo actions: p:<action>:<arg>
    if (data.startsWith('p:next:')) {
      const idx = Number(data.slice('p:next:'.length)) || 0;
      return handlePromoPick({ chatId, index: idx, store, tg, env, now, fetchImpl, readValuesBatchFn: options.readValuesBatchFn, renderPngFn });
    }
    if (data.startsWith('p:event:')) {
      const eid = data.slice('p:event:'.length);
      return handlePromoPick({ chatId, eventId: eid, store, tg, env, now, fetchImpl, readValuesBatchFn: options.readValuesBatchFn, renderPngFn });
    }
    if (data.startsWith('p:regen:') || data.startsWith('p:lang:')) {
      const isLang = data.startsWith('p:lang:');
      const itemId = data.slice(isLang ? 'p:lang:'.length : 'p:regen:'.length);
      const item = await store.getById(itemId);
      if (!item) {
        await tg.sendMessage(chatId, 'ไม่พบฉบับร่างนี้แล้วครับ กด /promo เพื่อสร้างใหม่ได้เลย', menuKeyboard());
        return { ok: true, action: 'promo_not_found' };
      }
      const nextLang = isLang ? (item.lang === 'en' ? 'th' : 'en') : (item.lang || 'th');
      const nextVar = isLang ? (Number(item.variant_index) || 0) : ((Number(item.variant_index) || 0) + 1) % 3;
      const newCaption = XPublisher.buildPromoCaption(item, { lang: nextLang, variantIndex: nextVar });
      await store.updateById(item.id, { lang: nextLang, variant_index: nextVar, caption_text: newCaption });
      const preview = `${newCaption}\n\n💡 Reply รูปนี้พร้อมข้อความใหม่ได้ทันทีเพื่อแก้แคปชันก่อนโพสต์`;
      if (messageId) {
        await tg.editMessageCaption(chatId, messageId, preview, promoKeyboard(item.id, 1)).catch(async () => {
          await tg.sendMessage(chatId, preview, promoKeyboard(item.id, 1));
        });
      }
      return { ok: true, action: isLang ? 'p:lang' : 'p:regen', item_id: item.id, lang: nextLang, variant_index: nextVar };
    }
    if (data.startsWith('p:sched:')) {
      const itemId = data.slice('p:sched:'.length);
      const item = await store.getById(itemId);
      if (!item) return { ok: true, action: 'promo_not_found' };
      const slot = XPublisher.nextBangkokPrimeSlot(now);
      await store.updateById(item.id, { status: 'scheduled', scheduled_for: slot.iso });
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(
        chatId,
        `⏰ ตั้งคิวโพสต์ลง X เรียบร้อย!\n🎤 ${item.event_name}\n🕒 กำหนดโพสต์: ${slot.label_th}\n(ระบบจะโพสต์อัตโนมัติและส่งลิงก์กลับมาให้ตรวจครับ)`,
        menuKeyboard()
      );
      return { ok: true, action: 'p:sched', item_id: item.id, scheduled_for: slot.iso };
    }
    if (data.startsWith('p:post:')) {
      const itemId = data.slice('p:post:'.length);
      const item = await store.getById(itemId);
      if (!item) return { ok: true, action: 'promo_not_found' };
      if (item.status === 'published' && item.x_post_url) {
        await tg.sendMessage(chatId, `✅ โพสต์นี้ถูกโพสต์ลง X ไปแล้วครับ:\n${item.x_post_url}`);
        return { ok: true, action: 'p:post_already_published', post_url: item.x_post_url };
      }
      try {
        const pngBuffer = await renderPngFn({
          eventId: item.event_id,
          posterUrl: item.poster_url || '',
          eventName: item.event_name,
          eventDate: formatDateDisplay(item.event_date),
          venue: item.venue || 'Bangkok',
          minPrice: Number(item.min_price) || 0,
          phones: Number(item.meta && item.meta.phones) || 0,
          lenses: Number(item.meta && item.meta.lenses) || 0,
          lang: item.lang || 'th',
          env,
          fetchImpl
        });
        const pub = await publishXFn({ caption: item.caption_text, pngBuffer, env, fetchImpl });
        await store.updateById(item.id, {
          status: 'published',
          x_post_id: pub.post_id,
          x_post_url: pub.post_url,
          error_message: null
        });
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        const mediaNote = pub.media_attached
          ? '🖼️ แนบรูป Promo Card 1080×1350 สำเร็จ'
          : '🔗 แสดงภาพโปสเตอร์ผ่านการ์ด OG ลิงก์ /event/... (บัญชี X ยังไม่เปิดสิทธิ์ media.write)';
        await tg.sendMessage(chatId, `🚀 โพสต์ลง X (@KK_PhoneRental) สำเร็จแล้ว!\n${mediaNote}\n🔗 ${pub.post_url}`, menuKeyboard());
        return { ok: true, action: 'p:post', post_id: pub.post_id, post_url: pub.post_url, media_attached: pub.media_attached };
      } catch (err) {
        await store.updateById(item.id, { status: 'failed', error_message: text(err && err.message).slice(0, 240) });
        await tg.sendMessage(chatId, `❌ โพสต์ลง X ไม่สำเร็จ: ${text(err && err.message).slice(0, 220)}`, menuKeyboard());
        return { ok: false, action: 'p:post_failed', error: text(err && err.message) };
      }
    }
    if (data.startsWith('p:skip:')) {
      const itemId = data.slice('p:skip:'.length);
      await store.updateById(itemId, { status: 'skipped' });
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(chatId, '👌 ข้ามโพสต์นี้เรียบร้อยครับ', menuKeyboard());
      return { ok: true, action: 'p:skip', item_id: itemId };
    }

    // Event scanner approval actions: s:<approve|skip>:<id>
    if (data.startsWith('s:approve:')) {
      const itemId = data.slice('s:approve:'.length);
      const item = await store.getById(itemId);
      if (!item) return { ok: true, action: 'scan_not_found' };
      if (item.status === 'published' && item.published_event_id) {
        await tg.sendMessage(chatId, `✅ งานนี้ขึ้นหน้าเว็บไปแล้วครับ:\n${SITE_ORIGIN}/event/${encodeURIComponent(item.published_event_id)}`);
        return { ok: true, action: 's:already_published', event_id: item.published_event_id };
      }
      try {
        const created = await createEventFn({
          event_name: item.event_name,
          event_date: item.event_date,
          venue: item.venue,
          poster_url: item.poster_url,
          source_url: item.meta && item.meta.source_url
        }, { env, fetchImpl });
        const newEventId = created.event_id;
        await store.updateById(item.id, {
          status: 'published',
          published_event_id: newEventId,
          error_message: null
        });
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        const link = newEventId ? `${SITE_ORIGIN}/event/${encodeURIComponent(newEventId)}` : `${SITE_ORIGIN}/`;
        const kb = newEventId
          ? { inline_keyboard: [[{ text: '🎨 ทำรูปโพสต์งานนี้ลง X เลย', callback_data: `p:event:${newEventId}` }]] }
          : menuKeyboard();
        await tg.sendMessage(
          chatId,
          `✅ อนุมัติขึ้นหน้าเว็บเรียบร้อย!\n🎤 ${item.event_name}\n📅 ${formatDateDisplay(item.event_date)}\n🆔 ${newEventId || '(บันทึกใน 01_Events แล้ว)'}\n🔗 ${link}`,
          kb
        );
        return { ok: true, action: 's:approve', event_id: newEventId };
      } catch (err) {
        await store.updateById(item.id, { status: 'failed', error_message: text(err && err.message).slice(0, 240) });
        await tg.sendMessage(chatId, `❌ เพิ่มงานลง Core Sheet ไม่สำเร็จ: ${text(err && err.message).slice(0, 220)}`, menuKeyboard());
        return { ok: false, action: 's:approve_failed', error: text(err && err.message) };
      }
    }
    if (data.startsWith('s:skip:')) {
      const itemId = data.slice('s:skip:'.length);
      await store.updateById(itemId, { status: 'skipped' });
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(chatId, '👌 ข้ามงานนี้แล้ว (ระบบจะไม่แจ้งซ้ำ)', menuKeyboard());
      return { ok: true, action: 's:skip', item_id: itemId };
    }
    return { ok: true, ignored: 'UNKNOWN_CALLBACK' };
  }

  // 2) Message / command / Reply-to-photo caption edit
  const msg = update && update.message;
  if (!msg || !msg.chat) return { ok: true, ignored: 'NO_MESSAGE' };
  const chatId = msg.chat.id;
  if (!isOwnerChat(chatId, env)) {
    return { ok: true, ignored: 'NON_OWNER_MESSAGE' };
  }
  const rawText = text(msg.text);

  // Reply-to-photo custom caption edit!
  if (msg.reply_to_message && rawText && !rawText.startsWith('/')) {
    const target = await store.findByTelegramMessage(chatId, msg.reply_to_message.message_id);
    if (target && target.kind === 'promo_x' && target.status !== 'published') {
      await store.updateById(target.id, { caption_text: rawText });
      await tg.sendMessage(
        chatId,
        `✏️ อัปเดตแคปชันให้แล้วครับ:\n\n${rawText}\n\nกดยืนยันโพสต์ด้านล่างได้เลย:`,
        promoKeyboard(target.id, 1)
      );
      return { ok: true, action: 'reply_caption_updated', item_id: target.id };
    }
  }

  const cmd = rawText.split(/\s+/)[0].toLowerCase().replace(/@[a-z0-9_]+$/i, '');
  if (cmd === '/promo' || rawText === 'ทำรูปโพสต์' || rawText === 'โพสต์โปรโมต') {
    return handlePromoPick({ chatId, index: 0, store, tg, env, now, fetchImpl, readValuesBatchFn: options.readValuesBatchFn, renderPngFn });
  }
  if (cmd === '/xstatus') {
    const st = await checkXFn({ env, fetchImpl });
    const reply = st.ok
      ? `✅ X OAuth Token ปกติพร้อมโพสต์!\nบัญชี: @${st.username} (${st.name})`
      : `⚠️ X OAuth Token ยังไม่พร้อม: ${st.code}\nรายละเอียด: ${st.error}`;
    await tg.sendMessage(chatId, reply, menuKeyboard());
    return { ok: true, action: 'cmd:xstatus', x_ok: st.ok };
  }
  if (cmd === '/queue') {
    const scheduled = await store.listQueue({ kind: 'promo_x', status: 'scheduled', limit: 10 });
    const pendingScans = await store.listQueue({ kind: 'scan_event', status: 'pending', limit: 10 });
    await tg.sendMessage(
      chatId,
      `📅 คิวรอโพสต์ X: ${scheduled.length} รายการ\n🔍 งานใหม่รออนุมัติขึ้นเว็บ: ${pendingScans.length} งาน`,
      menuKeyboard()
    );
    return { ok: true, action: 'cmd:queue' };
  }
  if (cmd === '/start' || cmd === '/menu' || cmd === '/help' || rawText === 'เมนู') {
    const welcome = [
      '🚀 KK Phone Rental — Growth Studio Bot',
      'ศูนย์สแกนงานใหม่ ทำรูปโพสต์โปรโมต และอนุมัติโพสต์ลง X (@KK_PhoneRental)',
      '',
      '• /promo — สร้างรูปการ์ดโปรโมต + แคปชันงานคิวว่างพร้อมปุ่มโพสต์ X',
      '• /queue — ดูคิวรอโพสต์ X และงานใหม่รออนุมัติขึ้นเว็บ',
      '• /xstatus — เช็กสถานะการเชื่อมต่อ X API',
      '• Reply รูปตัวอย่าง — แก้แคปชันเองก่อนกดโพสต์'
    ].join('\n');
    await tg.sendMessage(chatId, welcome, menuKeyboard());
    return { ok: true, action: 'cmd:menu' };
  }

  return { ok: true, ignored: 'UNMATCHED_TEXT' };
}

async function handleCronTask(payload = {}, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || new Date();
  const task = text(payload.task).toLowerCase();
  const ownerChatId = resolveOwnerChatId(env);
  if (!ownerChatId) {
    throw Object.assign(new Error('KK_OWNER_TELEGRAM_CHAT_ID is not configured'), { code: 'OWNER_CHAT_MISSING' });
  }
  const store = options.store || GrowthStore.createGrowthStore({ env, fetchImpl });
  const tg = options.tg || makeTelegramClient({ env, fetchImpl });
  const renderPngFn = options.renderPngFn || PromoCard.renderPromoCardPng;
  const publishXFn = options.publishXFn || XPublisher.publishToX;

  if (task === 'promo_radar') {
    return handlePromoPick({
      chatId: ownerChatId,
      index: 0,
      skipRecent: payload.force !== true,
      store,
      tg,
      env,
      now,
      fetchImpl,
      readValuesBatchFn: options.readValuesBatchFn,
      renderPngFn
    });
  }

  if (task === 'post_scheduled') {
    const due = await store.listDueScheduled(now.toISOString(), 5);
    const results = [];
    for (const item of due) {
      try {
        const pngBuffer = await renderPngFn({
          eventId: item.event_id,
          posterUrl: item.poster_url || '',
          eventName: item.event_name,
          eventDate: formatDateDisplay(item.event_date),
          venue: item.venue || 'Bangkok',
          minPrice: Number(item.min_price) || 0,
          phones: Number(item.meta && item.meta.phones) || 0,
          lenses: Number(item.meta && item.meta.lenses) || 0,
          lang: item.lang || 'th',
          env,
          fetchImpl
        });
        const pub = await publishXFn({ caption: item.caption_text, pngBuffer, env, fetchImpl });
        await store.updateById(item.id, {
          status: 'published',
          x_post_id: pub.post_id,
          x_post_url: pub.post_url,
          error_message: null
        });
        await tg.sendMessage(
          ownerChatId,
          `⏰🚀 โพสต์คิวเวลาทองลง X สำเร็จแล้ว!\n🎤 ${item.event_name}\n🔗 ${pub.post_url}`
        );
        results.push({ id: item.id, ok: true, post_url: pub.post_url });
      } catch (err) {
        await store.updateById(item.id, { status: 'failed', error_message: text(err && err.message).slice(0, 240) });
        await tg.sendMessage(
          ownerChatId,
          `❌ โพสต์คิวเวลาทองไม่สำเร็จ (${item.event_name}): ${text(err && err.message).slice(0, 200)}`
        );
        results.push({ id: item.id, ok: false, error: text(err && err.message) });
      }
    }
    return { ok: true, task: 'post_scheduled', processed: results.length, results };
  }

  if (task === 'scan_events') {
    const incoming = Array.isArray(payload.candidates) ? payload.candidates : [];
    const existingSet = await fetchLiveEventsIndex({ env, readValuesFn: options.readValuesFn });
    const todayKey = bangkokDateKey(now, 0);
    const sentItems = [];
    for (const raw of incoming) {
      if (sentItems.length >= 5) break;
      const name = text(raw.event_name || raw.title);
      const dateKey = normalizeDateKey(raw.event_date);
      if (!name || !dateKey || dateKey < todayKey) continue;
      const fp = normalizeEventFingerprint(name, dateKey);
      if (existingSet.has(fp)) continue;

      const dedupKey = `scan:${fp}`;
      const existingRow = await store.getByDedupKey(dedupKey);
      if (existingRow) continue;

      const item = await store.upsertItem({
        kind: 'scan_event',
        status: 'pending',
        dedup_key: dedupKey,
        event_name: name,
        event_date: dateKey,
        venue: text(raw.venue || 'Bangkok'),
        poster_url: text(raw.poster_url || ''),
        min_price: Number(raw.suggested_min_price) || 590,
        lang: 'th',
        telegram_chat_id: ownerChatId,
        meta: {
          source_url: text(raw.source_url || ''),
          source_name: text(raw.source_name || 'Public Event Feed')
        }
      });

      const pngBuffer = await renderPngFn({
        posterUrl: item.poster_url || '',
        eventName: item.event_name,
        eventDate: formatDateDisplay(item.event_date),
        venue: item.venue || 'Bangkok',
        minPrice: Number(item.min_price) || 590,
        badgeLabel: 'NEW EVENT FOUND',
        lang: 'th',
        env,
        fetchImpl
      });
      const caption = [
        '🔍 สแกนพบงานคอนเสิร์ต/แฟนมีทใหม่!',
        `🎤 ${item.event_name}`,
        `📅 ${formatDateDisplay(item.event_date)}`,
        `📍 ${item.venue}`,
        item.meta && item.meta.source_url ? `🔗 แหล่งที่มา: ${item.meta.source_url}` : '',
        '',
        'กดอนุมัติเพื่อเพิ่มลง 01_Events และเปิดรับจองหน้าเว็บทันที:'
      ].filter(Boolean).join('\n');

      const sentMsg = await tg.sendPhoto(ownerChatId, pngBuffer, caption, scanApprovalKeyboard(item.id));
      if (sentMsg && sentMsg.message_id) {
        await store.updateById(item.id, { telegram_message_id: Number(sentMsg.message_id) });
      }
      sentItems.push({ id: item.id, event_name: item.event_name, event_date: item.event_date });
    }
    return { ok: true, task: 'scan_events', received: incoming.length, sent: sentItems.length, items: sentItems };
  }

  throw Object.assign(new Error(`Unknown cron task: ${task}`), { code: 'UNKNOWN_CRON_TASK' });
}

module.exports = {
  resolveBotToken,
  resolveOwnerChatId,
  expectedWebhookSecret,
  verifyWebhookSecret,
  isOwnerChat,
  normalizeEventFingerprint,
  makeTelegramClient,
  createEventViaGas,
  handleTelegramUpdate,
  handleCronTask
};
