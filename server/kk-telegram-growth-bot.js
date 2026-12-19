'use strict';

// KK Phone Rental — Telegram Growth Studio Bot & Owner Command Center (Direct to Vercel, zero Make.com, ฿0/mo)
// Strictly owner-locked (KK_OWNER_TELEGRAM_CHAT_ID + X-Telegram-Bot-Api-Secret-Token).
// Flows:
//   1. Promo Image + Caption Studio -> Revalidated 1-tap Post Now / Prime Time Queue / Regen / TH-EN / Reply-to-edit
//   2. Auto Event Discovery Radar -> Durable Queue Persistence BEFORE Telegram -> Owner Lock & Booking Conflict Guard -> GAS createEvent + Readback
//   3. Scheduled Prime Time X Poster + Live Storefront Revalidation + Content Planner + Emergency Pause (/pause, /resume)

const crypto = require('node:crypto');
const AlertHub = require('./kk-agent-alert-hub');
const PromoCard = require('./kk-promo-card-renderer');
const XPublisher = require('./kk-x-publisher');
const { createReceiptGuard, isBufferConfigured } = require('./kk-buffer-publisher');
const XTokenStore = require('./kk-x-token-store');
const GrowthStore = require('./kk-growth-store');
const { isDeepStrictEqual } = require('node:util');
const CorePrivacy = require('./core-sheet-private-reader');
const EventVisibilityGuard = require('./event-visibility-owner-guard');
const DailyDigest = require('./line-daily-owner-digest');
const CompetitorScanner = require('./kk-ultra-deep-competitor-price-scanner');
const CommercialPrep = require('./kk-discovery-commercial-prep');
const {
  bangkokDateKey,
  normalizeDateKey,
  formatDateDisplay,
  formatShortDayMonth,
  formatMonthDisplay,
  tableToObjects,
  clip
} = require('./kk-bangkok-date-utils');

const { getSiteOrigin } = require('./site-origin');
const DEFAULT_SHEET_ID = '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU';
const TG_API_BASE = 'https://api.telegram.org';

function safeTelegramSlice(input, max) {
  const value = String(input ?? '');
  if (value.length <= max) return value;
  let end = 0;
  for (const { segment } of new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(value)) {
    if (end + segment.length > max) break;
    end += segment.length;
  }
  return value.slice(0, end);
}

function fitsPromoCaption(item, caption) {
  const limit = item.meta?.card_type === 'weekly_calendar' ? 280 : 1024;
  return Boolean(text(caption)) && XPublisher.estimateXWeightedLength(text(caption)) <= limit;
}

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

// Fall back to canonical titles with presentation/sponsor noise removed; never infer from
// the same artist, venue or ticket page alone across different show dates.
function normalizeScanText(name) {
  return text(name).normalize('NFKC').toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/''/g, '"');
}

function scanTitleIdentity(name) {
  return normalizeScanText(name)
    .replace(/\s+[—–-]\s+day\s+\d+\s*$/iu, '')
    .replace(/\s+(?:live\s+)?in\s+bangkok\s*$/iu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
}

function scanTitleProfile(name) {
  const title = scanTitleIdentity(name);
  const stripped = normalizeScanText(name)
    .replace(/^.{2,70}?\bpresents?\s*[:\-–—]?\s*/iu, '')
    .replace(/\s+presented\s+by\s+.+$/iu, '');
  const m = stripped.match(/^(.+?)\s+[—–]\s+(.+)$/u);
  const base = m ? m[1].trim() : stripped;
  const suffix = m ? m[2].trim() : '';
  return {
    title,
    core: scanTitleIdentity(base),
    suffixNorm: scanTitleIdentity(suffix)
  };
}

function scanSourceIdentity(value) {
  try {
    const u = new URL(text(value));
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    if (!path) return '';
    // Only ticket/organizer/venue event-detail pages with ID-bearing paths, not a home
    // page, artist account, generic calendar, or query-only event ID.
    if (!/^(?:thaiticketmajor\.com|ticketmaster\.co\.th|eventpop\.me|theconcert\.com|livenationtero\.co\.th|impact\.co\.th)$/.test(host)) return '';
    if (!/^\/(?:concert|performance|sport|activity\/detail|e|(?:en\/)?event|en\/visitors\/event-calendar\/concert)\/.+/i.test(path)) return '';
    return host + path;
  } catch (_) { return ''; }
}

function scanIdentities(name, date, sourceUrls = []) {
  const dateKey = normalizeDateKey(date);
  if (!dateKey) return [];
  const title = scanTitleIdentity(name);
  const sources = sourceUrls.map(scanSourceIdentity).filter(Boolean);
  return [...(title ? [dateKey + '|title:' + title] : []), ...sources.map(x => dateKey + '|source:' + x)];
}

function scanItemIdentities(item) {
  return scanIdentities(item.event_name || item.title, item.event_date, [item.source_url || (item.meta && item.meta.source_url)]);
}

function scanTitlesRelated(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 16 && long.includes(short);
}

function scanProfilesMatch(a, b) {
  if (!a || !b) return false;
  if (a.title && b.title && (a.title === b.title || scanTitlesRelated(a.title, b.title))) return true;
  // Never collapse two events on the same date that carry distinct explicit subtitles after —/–.
  if (a.suffixNorm && b.suffixNorm && a.suffixNorm !== b.suffixNorm && !scanTitlesRelated(a.suffixNorm, b.suffixNorm)) {
    return false;
  }
  if (a.core && b.core && (a.core === b.core || scanTitlesRelated(a.core, b.core))) return true;
  if (a.title && b.core && scanTitlesRelated(a.title, b.core)) return true;
  if (a.core && b.title && scanTitlesRelated(a.core, b.title)) return true;
  return false;
}

function scanHoldReason(item, govCtx, todayKey) {
  const dateKey = normalizeDateKey(item.event_date);
  if (!dateKey || dateKey < todayKey) return 'SCAN_DATE_PASSED';
  const ids = scanItemIdentities(item);
  const profile = scanTitleProfile(item.event_name || item.title);
  const linked = ids.flatMap(key => govCtx.scanSources.get(key) || [])
    .filter(row => scanProfilesMatch(profile, row.profile || { title: row.title, core: row.title, suffixNorm: '' }));
  const sameDateRows = (govCtx.scanRowsByDate && govCtx.scanRowsByDate.get(dateKey)) || [];
  const sameDateMatches = sameDateRows.filter(row => scanProfilesMatch(profile, row.profile));
  if (
    ids.some(k => govCtx.scanLocked.has(k)) ||
    linked.some(row => row.locked) ||
    sameDateMatches.some(row => row.locked)
  ) return 'OWNER_VISIBILITY_LOCKED';
  if (
    ids.some(k => govCtx.scanExisting.has(k)) ||
    linked.length ||
    sameDateMatches.length
  ) return 'EVENT_ALREADY_CATALOGUED';
  return '';
}

function seenScanIdentity(registry, item, add = false) {
  const dateKey = normalizeDateKey(item.event_date);
  if (!dateKey) return false;
  const profile = scanTitleProfile(item.event_name || item.title);
  const keys = scanItemIdentities(item);
  const dateBucketKey = `date:${dateKey}`;
  const seenByKey = keys.some(k => (registry.get(k) || []).some(entry => scanProfilesMatch(entry, profile)));
  const seenByDate = (registry.get(dateBucketKey) || []).some(entry => scanProfilesMatch(entry, profile));
  const seen = seenByKey || seenByDate;
  if (add) {
    for (const k of keys) registry.set(k, [...(registry.get(k) || []), profile]);
    registry.set(dateBucketKey, [...(registry.get(dateBucketKey) || []), profile]);
  }
  return seen;
}

function uniquePendingScans(rows, govCtx, todayKey) {
  const used = new Map();
  // If an old alias was already delivered, don't replace it with a second card.
  const sorted = rows.slice().sort((a, b) =>
    Number(Boolean(b.telegram_message_id)) - Number(Boolean(a.telegram_message_id)) ||
    text(a.created_at).localeCompare(text(b.created_at)) || text(a.id).localeCompare(text(b.id)));
  return sorted.filter(item => {
    if (scanHoldReason(item, govCtx, todayKey)) return false;
    if (seenScanIdentity(used, item, true)) return false;
    return true;
  });
}

function candidatePhones(c) {
  return Number(c && (c.available_phones ?? c.phones ?? (c.meta && c.meta.phones))) || 0;
}

function candidateLenses(c) {
  return Number(c && (c.available_lenses ?? c.lenses ?? (c.meta && c.meta.lenses))) || 0;
}

function withMetaPatch(existingMeta, eventName, patch = {}) {
  const base = GrowthStore.appendAuditEntry(existingMeta, eventName);
  return Object.assign(base, patch);
}

const isItemActivelyLocked = GrowthStore.isHeld;

async function checkSystemPaused(store) {
  try {
    const state = await store.getPauseState();
    if (typeof state?.paused === 'boolean' && !state.uncertain) return state;
  } catch (_) { /* Unknown authorization is a hold. */ }
  return { paused: true, error: 'PAUSE_STATE_UNVERIFIED' };
}

async function claimItemExecution(store, item, allowedStatuses = ['pending', 'scheduled'], lifecycleState = 'EXECUTING') {
  if (!item?.id || typeof store?.claimForExecution !== 'function' || isItemActivelyLocked(item) ||
      !allowedStatuses.includes(item.status)) return null;
  return store.claimForExecution(item.id, allowedStatuses, { lifecycle_state: lifecycleState }, item);
}

async function notifyOwner(tg, ...args) {
  try {
    const result = await tg.sendMessage(...args);
    return Number.isSafeInteger(result?.message_id) && result.message_id > 0;
  } catch (_) {
    return false;
  }
}

function makeTelegramClient({ env = process.env, fetchImpl = fetch } = {}) {
  const token = resolveBotToken(env);
  if (!token) {
    throw Object.assign(new Error('KK_TELEGRAM_BOT_TOKEN is not configured'), { code: 'TELEGRAM_TOKEN_MISSING' });
  }
  const base = `${TG_API_BASE}/bot${token}`;

  async function fetchWithTimeout(url, init, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, Object.assign({}, init, { signal: controller.signal }));
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw Object.assign(new Error(`Telegram request timed out after ${timeoutMs}ms`), { code: 'TELEGRAM_API_TIMEOUT' });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function callJson(method, body) {
    const res = await fetchWithTimeout(`${base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, 12000);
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
      text: safeTelegramSlice(msgText, 4096),
      disable_web_page_preview: false
    };
    if (replyMarkup) body.reply_markup = replyMarkup;
    return callJson('sendMessage', body);
  }


  async function sendPhoto(chatId, imageBuffer, caption, replyMarkup, photoMeta = {}) {
    const rawMime = String(photoMeta && photoMeta.mime || 'image/png').trim().toLowerCase();
    const mime = rawMime === 'image/jpg'
      ? 'image/jpeg'
      : (/^image\/(?:png|jpeg|webp)$/.test(rawMime) ? rawMime : 'image/png');
    const defaultFilename = mime === 'image/jpeg'
      ? 'kk-event-poster.jpg'
      : (mime === 'image/webp' ? 'kk-event-poster.webp' : 'kk-promo-card.png');
    const rawName = text(photoMeta && photoMeta.filename);
    const filename = /^[a-zA-Z0-9._-]{1,80}$/.test(rawName) ? rawName : defaultFilename;
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('photo', new Blob([imageBuffer], { type: mime }), filename);
    if (caption) form.append('caption', safeTelegramSlice(caption, 1024));
    if (replyMarkup) form.append('reply_markup', JSON.stringify(replyMarkup));
    const res = await fetchWithTimeout(`${base}/sendPhoto`, {
      method: 'POST',
      body: form
    }, 20000);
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
      caption: safeTelegramSlice(caption, 1024)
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

function xAuthKeyboard(env = process.env, now = new Date()) {
  const url = XTokenStore.buildOwnerAuthStartUrl({ env, now, ttlSeconds: 900 });
  if (!url) return menuKeyboard();
  return {
    inline_keyboard: [
      [{ text: '🔗 เชื่อมต่อบัญชี X (@KK_PhoneRental) ใหม่', url }],
      [{ text: '📡 เช็กสถานะ X อีกครั้ง', callback_data: 'menu:xstatus' }]
    ]
  };
}

function menuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🎨 ทำรูปโพสต์งานคิวว่าง', callback_data: 'menu:promo' },
        { text: '🗓️ รูปปฏิทินงานว่าง', callback_data: 'menu:calendar' }
      ],
      [
        { text: '🔍 งานใหม่รออนุมัติ', callback_data: 'menu:scans' },
        { text: '💰 ตรวจราคา / คู่แข่ง', callback_data: 'menu:pricing' }
      ],
      [
        { text: '📅 คิว & ตารางโพสต์ X', callback_data: 'menu:queue' },
        { text: '📊 รายได้ & กำไรเดือนนี้', callback_data: 'menu:revenue' }
      ],
      [
        { text: '⚠️ คิวเสี่ยง / Booking', callback_data: 'menu:bookings' },
        { text: '📡 สถานะระบบ & X', callback_data: 'menu:status' }
      ]
    ]
  };
}

function promoKeyboard(itemId, nextIdx = 1, { isCalendar = false } = {}) {
  const rows = [
    [
      { text: '🚀 โพสต์ลง X ทันที', callback_data: `p:post:${itemId}` },
      { text: '⏰ คิวเวลาทอง', callback_data: `p:sched:${itemId}` }
    ],
    [
      { text: '🔄 ร่างแคปชันใหม่', callback_data: `p:regen:${itemId}` },
      { text: '🌐 สลับ TH/EN', callback_data: `p:lang:${itemId}` }
    ]
  ];
  if (!isCalendar) {
    rows.push([
      { text: '🎨 สลับสไตล์การ์ด', callback_data: `p:style:${itemId}` },
      { text: '⏭️ งานถัดไป', callback_data: `p:next:${nextIdx}` }
    ]);
    rows.push([{ text: '❌ ข้าม', callback_data: `p:skip:${itemId}` }]);
  } else {
    rows.push([{ text: '❌ ข้าม', callback_data: `p:skip:${itemId}` }]);
  }
  return { inline_keyboard: rows };
}

function pricingApprovalKeyboard(itemId) {
  return {
    inline_keyboard: [
      [
        { text: '✅ อนุมัติปรับราคาหน้าเว็บ', callback_data: `prc:approve:${itemId}` },
        { text: '❌ คงราคาเดิม', callback_data: `prc:skip:${itemId}` }
      ]
    ]
  };
}

function scanApprovalKeyboard(itemId, { sourceUrl = '' } = {}) {
  const rows = [
    [
      { text: '✅ อนุมัติขึ้นหน้าเว็บเลย', callback_data: `s:approve:${itemId}` },
      { text: '❌ ข้ามงานนี้', callback_data: `s:skip:${itemId}` }
    ]
  ];
  if (/^https:\/\//i.test(text(sourceUrl))) {
    rows.push([{ text: '🔗 ดูหลักฐานต้นทาง', url: text(sourceUrl) }]);
  }
  return { inline_keyboard: rows };
}

function scanConflictConfirmKeyboard(itemId) {
  return {
    inline_keyboard: [
      [
        { text: '⚠️ ยืนยันเปิดงาน (มี Booking วันนี้)', callback_data: `s:force:${itemId}` },
        { text: '❌ ระงับงานนี้', callback_data: `s:skip:${itemId}` }
      ]
    ]
  };
}

const POSTER_MIRROR_MAX_BYTES = Math.floor(2.8 * 1024 * 1024);
const POSTER_MIRROR_FETCH_BUDGET_MS = 15000;
const POSTER_MIRROR_TIMEOUT_MS = 15000;
const GAS_CREATE_EVENT_TIMEOUT_MS = 20000;

function driveUrlKind(url) {
  const raw = text(url);
  if (!raw) return '';
  try {
    const u = new URL(raw);
    if (u.hostname.toLowerCase() !== 'drive.google.com') return '';
    if (u.protocol !== 'https:') return 'invalid';
    if (/\/folders\//i.test(u.pathname)) return 'folder';
    const idParam = text(u.searchParams.get('id'));
    const fileMatch = u.pathname.match(/^\/file\/d\/([a-zA-Z0-9_-]{10,120})(?:\/|$)/);
    if (fileMatch) return 'file';
    if (['/thumbnail', '/uc', '/open'].includes(u.pathname) && /^[a-zA-Z0-9_-]{10,120}$/.test(idParam)) return 'file';
    return 'invalid';
  } catch {
    return '';
  }
}

// True only for a Google Drive FILE link that Code.gs kkPosterForWrite_ accepts as a poster.
function isGoogleDriveUrl(url) {
  return driveUrlKind(url) === 'file';
}

function scrubSecret(message, secret) {
  let out = text(message);
  const s = text(secret);
  if (s && s.length >= 6) out = out.split(s).join('[redacted]');
  return out;
}

function withTimeout(promise, ms, code) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(code), { code })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function buildSafePosterFilename(eventName, eventDate, mime) {
  const datePart = (normalizeDateKey(eventDate) || '').replace(/-/g, '') || '00000000';
  const slug = text(eventName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '') || 'event';
  const ext = mime === 'image/png' ? 'png' : (mime === 'image/webp' ? 'webp' : 'jpg');
  return `poster-${datePart}-${slug}.${ext}`;
}

function isStrictDrivePosterUrl(url) {
  const raw = text(url);
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'drive.google.com') return false;
    const id = text(u.searchParams.get('id'));
    return (u.pathname === '/thumbnail' || u.pathname === '/uc') && /^[a-zA-Z0-9_-]{10,120}$/.test(id);
  } catch {
    return false;
  }
}

async function mirrorPosterToDriveViaGas(
  { posterUrl, eventName = '', eventDate = '' },
  { env = process.env, fetchImpl = fetch, loadPosterBufferFn = PromoCard.loadPosterBuffer } = {}
) {
  const rawPoster = text(posterUrl);
  if (!rawPoster) {
    return { upload_dispatched: false, ok: false, skipped: true, poster_url: '', reason: 'NO_POSTER_URL' };
  }
  const driveKind = driveUrlKind(rawPoster);
  if (driveKind === 'file') {
    return { upload_dispatched: false, ok: false, skipped: true, poster_url: rawPoster, reason: 'ALREADY_GOOGLE_DRIVE' };
  }
  if (driveKind === 'folder' || driveKind === 'invalid') {
    return { upload_dispatched: false, ok: false, skipped: false, poster_url: '', reason: driveKind === 'folder' ? 'DRIVE_FOLDER_NOT_POSTER' : 'DRIVE_URL_NOT_FILE' };
  }
  const scriptUrl = text(env.KK_ADMIN_SCRIPT_URL);
  const apiKey = text(env.KK_ADMIN_API_KEY);
  if (!scriptUrl || !apiKey) {
    return { upload_dispatched: false, ok: false, skipped: true, poster_url: rawPoster, reason: 'GAS_CONFIG_MISSING' };
  }

  let loaded = null;
  try {
    loaded = await withTimeout(
      Promise.resolve(loadPosterBufferFn({
        posterUrl: rawPoster,
        env,
        fetchImpl,
        preferTelegramSafe: true
      })),
      POSTER_MIRROR_FETCH_BUDGET_MS,
      'POSTER_FETCH_TIMEOUT'
    );
  } catch (err) {
    return { upload_dispatched: false, ok: false, skipped: false, poster_url: rawPoster, reason: `POSTER_FETCH_ERROR: ${scrubSecret(err && err.message, apiKey).slice(0, 120)}` };
  }

  const imgBuf = loaded && (Buffer.isBuffer(loaded.buf) ? loaded.buf : (Buffer.isBuffer(loaded.buffer) ? loaded.buffer : null));
  if (!imgBuf || imgBuf.length === 0) {
    return { upload_dispatched: false, ok: false, skipped: false, poster_url: rawPoster, reason: 'POSTER_FETCH_UNAVAILABLE' };
  }
  if (imgBuf.length > POSTER_MIRROR_MAX_BYTES) {
    return { upload_dispatched: false, ok: false, skipped: false, poster_url: rawPoster, reason: 'POSTER_TOO_LARGE' };
  }
  const mime = text(loaded.mime || 'image/jpeg').toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    return { upload_dispatched: false, ok: false, skipped: false, poster_url: rawPoster, reason: `POSTER_MIME_UNSUPPORTED:${mime}` };
  }

  const fileName = buildSafePosterFilename(eventName, eventDate, mime);
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), POSTER_MIRROR_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      signal: ac ? ac.signal : undefined,
      body: JSON.stringify({
        action: 'uploadPoster',
        apiKey,
        fileName,
        mimeType: mime,
        base64: imgBuf.toString('base64')
      })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.ok !== true || body.mutation_outcome_uncertain === true ||
        body.data?.mutation_outcome_uncertain === true || body.data?.ok === false) {
      return { ok:false, skipped:false, poster_url:rawPoster, upload_dispatched:true,
        mutation_outcome_uncertain:true, reason:'GAS_UPLOAD_POSTER_UNCONFIRMED' };
    }
    const data = body.data || body;
    const driveUrl = text(data.poster_url || data.url);
    const fileId = text(data.file_id);
    if (!isStrictDrivePosterUrl(driveUrl) || fileId !== new URL(driveUrl).searchParams.get('id')) {
      return { ok:false, skipped:false, upload_dispatched:true, mutation_outcome_uncertain:true,
        poster_url:rawPoster, reason:'INVALID_DRIVE_POSTER_URL' };
    }
    return {
      ok: true,
      upload_dispatched: true,
      skipped: false,
      poster_url: driveUrl,
      file_id: fileId,
      view_url: text(data.view_url),
      original_poster_url: rawPoster
    };
  } catch (_) {
    return { ok:false, skipped:false, poster_url:rawPoster, upload_dispatched:true,
      mutation_outcome_uncertain:true, reason:'GAS_UPLOAD_POSTER_UNCONFIRMED' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function createEventViaGas(candidate, { env = process.env, fetchImpl = fetch } = {}) {
  const scriptUrl = text(env.KK_ADMIN_SCRIPT_URL);
  const apiKey = text(env.KK_ADMIN_API_KEY);
  if (!scriptUrl || !apiKey) {
    throw Object.assign(new Error('KK_ADMIN_SCRIPT_URL and KK_ADMIN_API_KEY are required'), { code: 'GAS_CONFIG_MISSING' });
  }
  const poster = text(candidate.poster_url || candidate.poster_image_url);
  const payload = {
    action: 'createEvent',
    apiKey,
    event_name: text(candidate.event_name),
    event_date: normalizeDateKey(candidate.event_date) || text(candidate.event_date),
    venue: text(candidate.venue || 'Bangkok'),
    poster_url: poster,
    poster_image_url: poster,
    status: 'open',
    active_on_web: true,
    note: clip(text(candidate.note || (candidate.source_url ? `Source: ${candidate.source_url}` : 'Approved via Telegram Growth Studio')), 240)
  };
  if (Array.isArray(candidate.event_price_overrides) && candidate.event_price_overrides.length) {
    payload.event_price_overrides = candidate.event_price_overrides;
  }
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), GAS_CREATE_EVENT_TIMEOUT_MS) : null;
  let res;
  let body;
  try {
    res = await fetchImpl(scriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      signal: ac ? ac.signal : undefined,
      body: JSON.stringify(payload)
    });
    try {
      body = await res.json();
    } catch (parseErr) {
      // Request may already have been applied by GAS: outcome is UNKNOWN, never success.
      throw Object.assign(
        new Error(`GAS createEvent response unconfirmed (${res.status}): ${scrubSecret(parseErr && (parseErr.name || parseErr.message), apiKey).slice(0, 80)}`),
        { code: 'GAS_CREATE_EVENT_UNCONFIRMED', status: res.status }
      );
    }
  } catch (err) {
    if (err && err.code === 'GAS_CREATE_EVENT_UNCONFIRMED') throw err;
    throw Object.assign(
      new Error(`GAS createEvent request unconfirmed: ${scrubSecret(err && (err.name === 'AbortError' ? 'timeout' : err.message), apiKey).slice(0, 120)}`),
      { code: 'GAS_CREATE_EVENT_UNCONFIRMED' }
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
  body = body && typeof body === 'object' ? body : {};
  if (!res.ok || body.ok !== true) {
    throw Object.assign(
      new Error(`GAS createEvent failed (${res.status}): ${scrubSecret(body.error || body.message, apiKey).slice(0, 180)}`),
      { code: 'GAS_CREATE_EVENT_FAILED', status: res.status }
    );
  }
  const eventId = text((body.data && body.data.event_id) || body.event_id);
  if (!eventId) {
    throw Object.assign(new Error('GAS createEvent returned no event_id (unconfirmed)'), { code: 'GAS_CREATE_EVENT_UNCONFIRMED', status: res.status });
  }
  return { ok: true, event_id: eventId, raw: body };
}

async function upsertEventOverrideViaGas(
  { event_id, template_id, override_price, override_note = '', active_override, sort_order_override, use_case_override },
  { env = process.env, fetchImpl = fetch } = {}
) {
  const scriptUrl = text(env.KK_ADMIN_SCRIPT_URL);
  const apiKey = text(env.KK_ADMIN_API_KEY);
  if (!scriptUrl || !apiKey) {
    throw Object.assign(new Error('KK_ADMIN_SCRIPT_URL and KK_ADMIN_API_KEY are required'), { code: 'GAS_CONFIG_MISSING' });
  }
  const cleanEventId = text(event_id);
  const cleanTemplateId = text(template_id);
  const priceNum = Math.round(Number(override_price));
  if (!cleanEventId || !cleanTemplateId || !Number.isFinite(priceNum) || priceNum < 300 || priceNum > 5000) {
    throw Object.assign(new Error('Invalid event_id, template_id, or override_price (must be 300-5000 THB)'), { code: 'PRICING_OVERRIDE_INVALID' });
  }
  const payload = {
    action: 'upsertEventOverride',
    apiKey,
    event_id: cleanEventId,
    template_id: cleanTemplateId,
    override_price: priceNum,
    override_note: clip(text(override_note || 'Approved via Telegram Command Center'), 160)
  };
  if (active_override !== undefined) payload.active_override = active_override;
  if (sort_order_override !== undefined && text(sort_order_override) !== '') payload.sort_order_override = Number(sort_order_override);
  if (use_case_override !== undefined) payload.use_case_override = text(use_case_override);
  const res = await fetchImpl(scriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'follow',
    body: JSON.stringify(payload)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.ok !== true) {
    throw Object.assign(
      new Error('GAS_OVERRIDE_UNCONFIRMED'),
      { code: 'GAS_UPSERT_OVERRIDE_FAILED', status: res.status }
    );
  }
  return { ok: true, event_id: cleanEventId, template_id: cleanTemplateId, override_price: priceNum, raw: body };
}

function isRowOwnerHiddenOrClosed(row = {}) {
  const active = EventVisibilityGuard.currentVisibility(row);
  if (active === false) return true;
  const status = text(row.event_status || row.status).toLowerCase();
  if (['closed', 'hidden', 'locked', 'cancelled', 'archived'].includes(status)) return true;
  const note = text(row.event_note || row.note);
  if (/\b(?:OWNER_LOCK|OWNER_HIDDEN|TOMBSTONE_LOCKED|PERMANENT_CLOSE)\b/i.test(note)) return true;
  return false;
}

async function fetchGovernanceContext({ env = process.env, readValuesFn, readValuesBatchFn, includeOverrides = false } = {}) {
  const sheetId = text(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID);
  let eventsRows = [];
  let bookingsRows = [];
  let overridesRows = [];
  const batchItems = [
    { sheet: '01_Events', range: 'A4:I' },
    { sheet: '00_Master_Booking', range: 'A4:X' },
    ...(includeOverrides ? [{ sheet: '04_Event_Overrides', range: 'A4:G' }] : [])
  ];

  if (typeof readValuesBatchFn === 'function') {
    const tables = await readValuesBatchFn({ sheetId, items: batchItems, env });
    eventsRows = tables[0] || [];
    bookingsRows = tables[1] || [];
    if (includeOverrides && Array.isArray(tables[2])) {
      const ovHeader = Array.isArray(tables[2][0]) ? tables[2][0].map(h => text(h).toLowerCase()) : [];
      if (ovHeader.includes('template_id') && ovHeader.includes('override_price')) overridesRows = tables[2];
    }
  } else if (typeof readValuesFn === 'function') {
    const reads = [
      readValuesFn({ sheetId, sheet: '01_Events', range: 'A4:I', env }),
      readValuesFn({ sheetId, sheet: '00_Master_Booking', range: 'A4:X', env }),
      ...(includeOverrides ? [readValuesFn({ sheetId, sheet: '04_Event_Overrides', range: 'A4:G', env })] : [])
    ];
    const [evRes, bkRes, ovRes] = await Promise.all(reads);
    eventsRows = evRes || [];
    const bkHeader = Array.isArray(bkRes && bkRes[0]) ? bkRes[0].map(h => text(h).toLowerCase()) : [];
    bookingsRows = bkHeader.includes('booking_status') ? bkRes : [];
    overridesRows = ovRes || [];
  } else if (CorePrivacy.state(env).transport === 'apps-script') {
    const tables = await CorePrivacy.readValuesBatch({ sheetId, items: batchItems, env });
    eventsRows = tables[0] || [];
    bookingsRows = tables[1] || [];
    overridesRows = tables[2] || [];
  } else {
    const reads = [
      CorePrivacy.readValues({ sheetId, sheet: '01_Events', range: 'A4:I', env }),
      CorePrivacy.readValues({ sheetId, sheet: '00_Master_Booking', range: 'A4:X', env }),
      ...(includeOverrides ? [CorePrivacy.readValues({ sheetId, sheet: '04_Event_Overrides', range: 'A4:G', env })] : [])
    ];
    const [evRes, bkRes, ovRes] = await Promise.all(reads);
    eventsRows = evRes || [];
    bookingsRows = bkRes || [];
    overridesRows = ovRes || [];
  }

  const bookingHeader = (bookingsRows[0] || []).map(v => text(v).toLowerCase());
  const bookingsVerified = ['booking_id', 'booking_status', 'event_id'].every(name => bookingHeader.includes(name));
  const existingAll = new Set();
  const ownerLocked = new Set();
  const eventIds = new Set();
  const scanExisting = new Set();
  const scanLocked = new Set();
  const scanSources = new Map();
  const scanRowsByDate = new Map();
  const catalogVerified = ['event_id', 'event_name', 'event_date'].every(name =>
    (eventsRows[0] || []).map(v => text(v).toLowerCase()).includes(name));
  for (const r of tableToObjects(eventsRows)) {
    const eid = text(r.event_id);
    if (!eid) continue;
    eventIds.add(eid);
    const fp = normalizeEventFingerprint(r.event_name, r.event_date);
    existingAll.add(fp);
    const locked = isRowOwnerHiddenOrClosed(r);
    const sourceUrls = text(r.event_note).match(/https:\/\/[^\s<>"'|]+/gi) || [];
    const profile = scanTitleProfile(r.event_name);
    const title = profile.title;
    const dateKey = normalizeDateKey(r.event_date);
    if (dateKey && (profile.title || profile.core)) {
      scanRowsByDate.set(dateKey, [...(scanRowsByDate.get(dateKey) || []), { event_id: eid, title, profile, locked }]);
    }
    for (const key of scanIdentities(r.event_name, r.event_date, sourceUrls)) {
      if (key.includes('|source:')) {
        // Notes also cite related events. Require a related title as well as
        // the same official detail URL and date before claiming equivalence.
        scanSources.set(key, [...(scanSources.get(key) || []), { title, profile, locked }]);
      } else {
        scanExisting.add(key);
        if (locked) scanLocked.add(key);
      }
    }
    if (locked) {
      ownerLocked.add(fp);
      ownerLocked.add(eid);
    }
  }

  const overridesByKey = new Map();
  for (const ov of tableToObjects(overridesRows)) {
    const eid = text(ov.event_id);
    const tid = text(ov.template_id);
    if (!eid || !tid) continue;
    overridesByKey.set(`${eid}|${tid}`, ov);
  }

  const bookingCountsByDate = bookingsRows.length
    ? AlertHub.extractActiveBookingCountsByDate({ bookingsValues: bookingsRows, eventsValues: eventsRows })
    : new Map();

  return {
    existingAll,
    scanExisting,
    scanLocked,
    scanSources,
    scanRowsByDate,
    catalogVerified,
    bookingsVerified,
    ownerLocked,
    eventIds,
    overridesByKey,
    bookingCountsByDate
  };
}

async function fetchLiveEventsIndex({ env = process.env, readValuesFn, readValuesBatchFn } = {}) {
  const ctx = await fetchGovernanceContext({ env, readValuesFn, readValuesBatchFn });
  return ctx.existingAll;
}

function calendarProjection(events) {
  if (!Array.isArray(events) || events.length < 1 || events.length > 6 ||
      events.some(ev => !ev || !text(ev.event_id) || !text(ev.event_name) ||
        !normalizeDateKey(ev.event_date) || !text(ev.venue) || !(Number(ev.min_price) > 0) ||
        candidatePhones(ev) <= 0 || ev.has_active_booking_on_date === true) ||
      new Set(events.map(ev => ev.event_id)).size !== events.length) return null;
  return events.map(ev => ({
    event_id: ev.event_id,
    event_name: ev.event_name,
    event_date: ev.event_date,
    date_display: formatShortDayMonth(ev.event_date),
    venue: ev.venue,
    min_price: ev.min_price,
    phones: candidatePhones(ev),
    lenses: candidateLenses(ev),
    open_packages: Array.isArray(ev.open_packages) ? ev.open_packages : []
  }));
}

function checkedCalendar(item, result) {
  if (item?.meta?.card_type !== 'weekly_calendar') return result;
  const saved = item.meta.calendar_events;
  const fresh = result?.ok === true ? calendarProjection(result.calendar_events) : null;
  // Compare the complete rendered input in original order. Storefront data
  // may veto a publication but may never substitute an unreviewed creative.
  if (!fresh || !isDeepStrictEqual(saved, fresh) || !text(item.caption_text)) {
    return { ok:false, code:'CALENDAR_REVIEW_REQUIRED',
      reason:'ปฏิทินเปลี่ยนหรือยืนยันรายการเดิมไม่ได้ กรุณาสร้าง /calendar และอนุมัติใหม่' };
  }
  return { ok:true, calendar_events:saved };
}

async function revalidatePromoItemBeforePublish(item, { env = process.env, now = new Date(), readValuesBatchFn, readValuesFn } = {}) {
  if (item && item.meta && item.meta.card_type === 'pricing_approval') {
    return { ok: false, code: 'NOT_PROMO_CARD', reason: 'รายการนี้เป็นการ์ดอนุมัติราคา ไม่ใช่โพสต์ X' };
  }
  const todayKey = bangkokDateKey(now, 0);
  const isCalendar = Boolean(item && item.meta && item.meta.card_type === 'weekly_calendar');
  const itemDate = normalizeDateKey(item && item.event_date);
  if (!isCalendar && itemDate && itemDate < todayKey) {
    return { ok: false, code: 'EVENT_EXPIRED', reason: `งานผ่านวันแสดงไปแล้ว (${formatDateDisplay(itemDate)})` };
  }

  const hasReader = typeof readValuesBatchFn === 'function' ||
    typeof readValuesFn === 'function' ||
    CorePrivacy.state(env).configured;
  if (!isCalendar && !text(item && item.event_id)) {
    return { ok:false, code:'EVENT_ID_REQUIRED', reason:'ไม่พบรหัสงานสำหรับตรวจคิวก่อนโพสต์' };
  }
  if (!hasReader) throw new Error('REVALIDATION_READER_UNAVAILABLE');

  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn, readValuesFn });
  if (isCalendar) {
    const openUnbooked = (dataset.social_candidates || []).filter(c => !c.has_active_booking_on_date);
    return checkedCalendar(item, { ok:true, calendar_events:openUnbooked.slice(0,6) });
  }
  const allOpen = AlertHub.extractSocialPromoCandidates({
    webReadyValues: dataset.web_ready_values || [],
    webPackagesValues: dataset.web_packages_values || [],
    bookingsValues: dataset.bookings_values || [],
    eventsValues: dataset.events_values || [],
    excludeBookedDates: false,
    now,
    windowDays: 210
  });
  const live = allOpen.find(c => c.event_id === item.event_id);
  if (!live) {
    return {
      ok: false,
      code: 'EVENT_HIDDEN_OR_FULL',
      reason: 'งานนี้ถูกซ่อนจากหน้าเว็บหรือคิวเต็มครบทุกเครื่องแล้ว'
    };
  }
  if (live.has_active_booking_on_date && !(item.meta && item.meta.allow_booked_date === true)) {
    return {
      ok: false,
      code: 'BOOKING_CONFLICT_ON_DATE',
      reason: `วันงาน (${formatDateDisplay(live.event_date)}) มี Booking เข้ามาแล้ว ${live.active_bookings_on_date} คิว`
    };
  }
  const draftPrice = Number(item.min_price) || 0;
  const livePrice = Number(live.min_price) || 0;
  if (draftPrice > 0 && livePrice > 0 && draftPrice !== livePrice) {
    return {
      ok: false,
      code: 'PRICE_CHANGED',
      old_price: draftPrice,
      new_price: livePrice,
      live,
      reason: `ราคาหน้าเว็บเปลี่ยนจาก ${draftPrice.toLocaleString('en-US')}฿ เป็น ${livePrice.toLocaleString('en-US')}฿`
    };
  }
  return { ok: true, live };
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
  const phones = candidatePhones(candidate);
  const lenses = candidateLenses(candidate);
  const captionText = XPublisher.buildPromoCaption(candidate, { lang, variantIndex });
  const dedupKey = `promo:${candidate.event_id}:${todayKey}`;
  const tgClient = tg || makeTelegramClient({ env, fetchImpl });

  // Never overwrite an already-published or scheduled promo row on the same day.
  const existing = typeof store.getByDedupKey === 'function'
    ? await store.getByDedupKey(dedupKey)
    : null;
  if (existing && (existing.status === 'published' || existing.status === 'scheduled')) {
    const msg = existing.status === 'published'
      ? `✅ งาน "${candidate.event_name}" ถูกโพสต์ลง X วันนี้ไปแล้วครับ:\n${existing.x_post_url || ''}`
      : `⏰ งาน "${candidate.event_name}" อยู่ในคิวตั้งเวลาโพสต์วันนี้แล้วครับ (กด /queue เพื่อตรวจคิว)`;
    await tgClient.sendMessage(chatId, msg, menuKeyboard());
    return { item: existing, already_committed: true, message_id: null };
  }
  if (existing && isItemActivelyLocked(existing)) {
    return { item: existing, already_committed: true, message_id: null };
  }

  // Persist draft in durable queue BEFORE rendering/sending to Telegram (preserving prior audit_trail if re-drafted).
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
    meta: withMetaPatch(existing && existing.meta, 'PROMO_DRAFT_PERSISTED', {
      executing_lock: null,
      lifecycle_state: 'PENDING_APPROVAL',
      phones,
      lenses,
      days_away: Number(candidate.days_away) || 0,
      template_style: 'canva',
      creative_version: (Number(existing && existing.meta && existing.meta.creative_version) || 0) + 1,
      open_packages: Array.isArray(candidate.open_packages) ? candidate.open_packages : []
    })
  }, existing);

  const pngBuffer = await renderPngFn({
    eventId: candidate.event_id,
    posterUrl: candidate.poster_url || '',
    eventName: candidate.event_name,
    eventDate: formatDateDisplay(candidate.event_date),
    venue: candidate.venue || 'Bangkok',
    minPrice: Number(candidate.min_price) || 0,
    phones,
    lenses,
    daysAway: Number.isFinite(Number(candidate.days_away)) ? Number(candidate.days_away) : null,
    openPackages: Array.isArray(candidate.open_packages) ? candidate.open_packages : [],
    templateStyle: 'canva',
    lang,
    env,
    fetchImpl
  });

  const liveStockLine = `📊 สต็อกหน้าเว็บจริง: มือถือ ${phones} · เลนส์ ${lenses}${Number(candidate.min_price) > 0 ? ` · เริ่ม ${Number(candidate.min_price).toLocaleString('en-US')}฿` : ''}`;
  const previewCaption = safeTelegramSlice(`${captionText}\n\n${liveStockLine}\n💡 Reply รูปนี้พร้อมข้อความใหม่ได้ทันทีเพื่อแก้แคปชันก่อนโพสต์`, 1020);
  const sentMsg = await tgClient.sendPhoto(chatId, pngBuffer, previewCaption, promoKeyboard(item.id, nextIdx));
  if (sentMsg && sentMsg.message_id) {
    await GrowthStore.persist(store, item, {
      telegram_chat_id: String(chatId),
      telegram_message_id: Number(sentMsg.message_id),
      meta: withMetaPatch(item.meta, 'TELEGRAM_PREVIEW_DELIVERED', {
        lifecycle_state: 'PENDING_APPROVAL',
        delivery_status: 'SENT'
      })
    });
  }
  return { item, message_id: sentMsg && sentMsg.message_id };
}

async function handlePromoPick({
  chatId,
  index = 0,
  eventId = '',
  searchQuery = '',
  skipRecent = false,
  excludeBookedDates = false,
  store,
  tg,
  env = process.env,
  now = new Date(),
  fetchImpl = fetch,
  readValuesBatchFn,
  renderPngFn
}) {
  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn });
  const cleanQuery = text(searchQuery).toLowerCase();
  const baseCandidates = (cleanQuery || eventId)
    ? AlertHub.extractSocialPromoCandidates({
        webReadyValues: dataset.web_ready_values || [],
        webPackagesValues: dataset.web_packages_values || [],
        bookingsValues: dataset.bookings_values || [],
        eventsValues: dataset.events_values || [],
        excludeBookedDates: false,
        now,
        windowDays: 210
      })
    : (dataset.social_candidates || []);

  let list = excludeBookedDates
    ? baseCandidates.filter(c => !c.has_active_booking_on_date)
    : baseCandidates;

  if (!list.length) {
    if (tg) {
      await tg.sendMessage(chatId, '🎉 ไม่มีงานใน 14 วันข้างหน้าที่พร้อมโปรโมตและยังมีคิวว่างแล้ว', menuKeyboard());
    }
    return { sent: false, reason: 'NO_OPEN_EVENTS' };
  }

  let picked = null;
  let nextIdx = 1;
  if (eventId) {
    picked = list.find(c => c.event_id === eventId) || null;
  } else if (cleanQuery) {
    picked = list.find(c =>
      `${c.event_name} ${c.event_id} ${c.venue}`.toLowerCase().includes(cleanQuery)
    ) || null;
    if (!picked) {
      if (tg) {
        await tg.sendMessage(chatId, `🔍 ไม่พบงานเปิดเช่าที่ยังมีคิวว่างตรงกับ "${text(searchQuery)}" ครับ`, menuKeyboard());
      }
      return { sent: false, reason: 'QUERY_NOT_FOUND', query: text(searchQuery) };
    }
  }
  if (!picked) {
    if (!eventId && !cleanQuery) {
      // Exclude events already published or scheduled today unless none remain
      const lookbackDays = skipRecent ? 5 : 1;
      const recent = await store.listRecentPublishedEventIds(lookbackDays).catch(() => []);
      const recentSet = new Set(recent.map(r => text(r.event_id)).filter(Boolean));
      const fresh = list.filter(c => !recentSet.has(c.event_id));
      if (!fresh.length && skipRecent) {
        return { sent: false, skipped: true, reason: 'ALL_RECENTLY_PROMOTED' };
      }
      if (fresh.length) list = fresh;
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
  return {
    sent: !sent.already_committed,
    already_committed: Boolean(sent.already_committed),
    event_id: picked.event_id,
    item_id: sent.item.id,
    total_candidates: list.length
  };
}

function buildScanApprovalCaption(item, { posterStatus = '' } = {}) {
  const meta = (item && item.meta) || {};
  const pkg = meta.recommended_packages || {};
  const priceHint = pkg.x500_pro_max
    ? `💰 แนะนำ X500: ${pkg.x500_pro_max}฿ | +200mm ${pkg.x500_200mm}฿ | +400mm ${pkg.x500_400mm}฿`
    : (item.min_price ? `💰 ราคาเริ่มต้นแนะนำ: ${item.min_price}฿` : '');
  const demandLine = meta.demand_tier
    ? `📈 Demand: ${meta.demand_tier}${Number.isFinite(Number(meta.demand_score)) ? ` (${meta.demand_score}/100)` : ''}${meta.source_name ? ` · ${meta.source_name}` : ''}`
    : (meta.source_name ? `📡 ต้นทาง: ${meta.source_name}` : '');
  const conflictWarning = meta.booking_conflict
    ? `⚠️ วันนี้มีคิวจองอยู่แล้ว ${Number(meta.active_bookings_on_date) || 1} คิว (กรุณาตรวจสต็อกก่อนเปิด)`
    : '✅ วันงานยังไม่มี Booking ชน · ไม่ติด Owner Lock';
  const posterNotice = posterStatus === 'missing'
    ? '🖼️ โปสเตอร์งาน: ยังไม่มีรูปจากแหล่งที่มา (เพิ่มรูปในหลังบ้านภายหลังได้)'
    : (posterStatus === 'unavailable'
      ? '⚠️ โหลดรูปโปสเตอร์ต้นฉบับไม่สำเร็จ — กรุณาตรวจลิงก์ต้นทางหรือใส่รูปเองหลังอนุมัติ'
      : '');
  const safeEventName = clip(item.event_name, 140);
  const safeVenue = clip(item.venue || 'Bangkok', 100);
  const safeSourceUrl = text(meta.source_url).slice(0, 260);
  return [
    '🔍 สแกนพบงานคอนเสิร์ต/แฟนมีตใหม่!',
    `🎤 ${safeEventName}`,
    `📅 ${formatDateDisplay(item.event_date)}`,
    `📍 ${safeVenue}`,
    demandLine,
    priceHint,
    conflictWarning,
    safeSourceUrl ? `🔗 แหล่งที่มา: ${safeSourceUrl}` : '',
    posterNotice,
    '',
    'กดอนุมัติเพื่อเพิ่มลง 01_Events และเปิดรับจองหน้าเว็บ:'
  ].filter(Boolean).join('\n');
}

function isTelegramPhotoMediaRejection(err) {
  if (!err || err.code !== 'TELEGRAM_API_ERROR') return false;
  if (Number(err.status) !== 400) return false;
  return /PHOTO_|IMAGE_|WEBP|FILE_PARTS|WRONG_FILE|TOO_BIG|DIMENSIONS|FAILED TO GET HTTP URL CONTENT/i.test(String(err.message || ''));
}

async function deliverScanApprovalCard({
  item,
  chatId,
  tg,
  store,
  env,
  fetchImpl,
  loadPosterBufferFn = PromoCard.loadPosterBuffer
}) {
  if (typeof store.claimScanDelivery === 'function') {
    item = await store.claimScanDelivery(item);
    if (!item) return null;
  }
  try {
    const sourceUrl = item && item.meta && item.meta.source_url;
    const keyboard = scanApprovalKeyboard(item.id, { sourceUrl });
    const rawPosterUrl = text(item && item.poster_url);

    // Send the raw official event poster (NOT the X promo template) so the owner inspects
    // the exact artwork that will be saved to 01_Events and never confuses it with an X post card.
    let poster = null;
    if (rawPosterUrl) {
      try {
        poster = await loadPosterBufferFn({
          eventId: '',
          posterUrl: rawPosterUrl,
          env,
          fetchImpl,
          preferTelegramSafe: true
        });
      } catch (_) {
        poster = null;
      }
    }

    let sentMsg = null;
    let deliveryMedia = 'text_no_poster';
    if (poster && Buffer.isBuffer(poster.buf) && poster.buf.length > 0) {
      const caption = buildScanApprovalCaption(item);
      const mime = poster.mime || 'image/jpeg';
      const filename = mime === 'image/png'
        ? 'kk-event-poster.png'
        : (mime === 'image/webp' ? 'kk-event-poster.webp' : 'kk-event-poster.jpg');
      try {
        sentMsg = await tg.sendPhoto(chatId, poster.buf, caption, keyboard, { mime, filename });
        deliveryMedia = 'raw_poster';
      } catch (photoErr) {
        if (!isTelegramPhotoMediaRejection(photoErr)) throw photoErr;
        const fallbackCaption = buildScanApprovalCaption(item, { posterStatus: 'unavailable' });
        sentMsg = await tg.sendMessage(chatId, fallbackCaption, keyboard);
        deliveryMedia = 'text_poster_rejected';
      }
    } else {
      const posterStatus = rawPosterUrl ? 'unavailable' : 'missing';
      const fallbackCaption = buildScanApprovalCaption(item, { posterStatus });
      sentMsg = await tg.sendMessage(chatId, fallbackCaption, keyboard);
      deliveryMedia = rawPosterUrl ? 'text_poster_unavailable' : 'text_no_poster';
    }

    if (!sentMsg || !sentMsg.message_id) throw new Error('SCAN_DELIVERY_RECEIPT_MISSING');
    const saved = typeof store.settleScanDelivery === 'function'
      ? await store.settleScanDelivery(item, { chatId, messageId: sentMsg.message_id, media: deliveryMedia })
      : await store.updateById(item.id, {
        telegram_chat_id: String(chatId), telegram_message_id: Number(sentMsg.message_id), error_message: null,
        meta: withMetaPatch(item.meta, 'SCAN_CARD_DELIVERED', {
          lifecycle_state: 'PENDING_APPROVAL', delivery_status: 'SENT', delivery_media: deliveryMedia,
          scan_delivery_attempt: null, last_delivery_error: null
        })
      });
    if (!saved) throw new Error('SCAN_DELIVERY_RECEIPT_NOT_SAVED');
    return sentMsg;
  } catch (err) {
    const definiteReject = err && err.code === 'TELEGRAM_API_ERROR' && [400, 401, 403, 429].includes(err.status);
    if (typeof store.settleScanDelivery === 'function') {
      await store.settleScanDelivery(item, { definiteReject, error: text(err?.message).slice(0, 200) }).catch(() => {});
    }
    throw err;
  }
}

async function sendPendingScanSummary({ chatId, tg, store, env, now, readValuesFn, readValuesBatchFn, action }) {
  try {
    const govCtx = await fetchGovernanceContext({ env, readValuesFn, readValuesBatchFn });
    if (!govCtx.catalogVerified) throw new Error('SCAN_CATALOG_UNVERIFIED');
    const all = await store.listQueue({ kind: 'scan_event', status: 'pending', limit: 100 });
    const pending = uniquePendingScans(all, govCtx, bangkokDateKey(now, 0));
    const lines = pending.slice(0, 10).map(c => {
      const state = c.telegram_message_id ? 'ใช้การ์ดเดิม'
        : c.meta?.scan_delivery_attempt ? 'รอตรวจผลการส่ง' : 'รอส่งการ์ด';
      return `• ${formatDateDisplay(c.event_date)} · ${clip(c.event_name, 70)} · ${state}`;
    });
    await tg.sendMessage(chatId, pending.length
      ? [`🔍 งานใหม่รอตรวจ (${pending.length} งาน)`, ...lines].join('\n')
      : '🔍 ไม่มีงานใหม่ค้างรออนุมัติครับ', menuKeyboard());
    return { ok: true, action, count: pending.length };
  } catch (_) {
    await tg.sendMessage(chatId, '⚠️ ยังตรวจคิวกับหน้าร้านไม่ได้ จึงไม่ส่งการ์ดอนุมัติซ้ำครับ', menuKeyboard());
    return { ok: false, action: 'scan_queue_read_failed' };
  }
}

function parseOwnerNaturalIntent(rawText) {
  const s = text(rawText).normalize('NFC').replace(/\s+/g, ' ');
  if (!s || s.startsWith('/') || s.length > 100) return null;
  if (/(?:ปฏิทินงาน|ตารางงานสัปดาห์|รูปปฏิทิน)/iu.test(s)) return 'calendar';
  if (/^(?:ทำรูปโพสต์|โพสต์โปรโมต|ขอภาพโปรโมต|สร้างภาพโปรโมต|ทำโพสต์)/iu.test(s)) return 'promo';
  if (/(?:ราคาคู่แข่ง|ตรวจราคา|เสนอราคา|ปรับราคา)/iu.test(s)) return 'pricing';
  if (/(?:รายงานกำไร|กำไรเดือนนี้|รายได้เดือนนี้|สรุปรายได้|สรุปยอด|รายงานธุรกิจ)/iu.test(s)) return 'revenue';
  if (/(?:มีงานใหม่|งานใหม่รออนุมัติ|สแกนงาน|รออนุมัติ)/iu.test(s)) return 'scans';
  if (/(?:จัดตารางโพสต์|วางคิวโพสต์|ตารางโพสต์)/iu.test(s)) return 'plan';
  if (/(?:คิวรอโพสต์|ดูคิวงาน)/iu.test(s)) return 'queue';
  if (/(?:วันนี้มี\s*booking|เช็ก\s*booking|คิวเสี่ยง|งานเสี่ยง|ใครจอง|ตรวจวันที่|เช็กวันที่|เช็กคิว|ดูคิววันที่|บุกกิ้ง)/iu.test(s)) return 'bookings';
  if (/(?:เช็กสต็อก|เครื่องว่าง|สต็อก|ไดรฟ์|ไฟล์ครบ\s*30)/iu.test(s)) return 'inventory';
  if (/(?:ระบบไหนมีปัญหา|สถานะระบบ|เช็กระบบ)/iu.test(s)) return 'status';
  if (/^(?:หยุดระบบ|หยุดระบบชั่วคราว|พักระบบ)$/iu.test(s)) return 'pause';
  if (/^(?:เปิดระบบ|ทำงานต่อ)$/iu.test(s)) return 'resume';
  return null;
}

function extractBookingDateQuery(rawText, now = new Date()) {
  const s = text(rawText).normalize('NFC').replace(/\s+/g, ' ');
  if (!s) return '';
  if (/พรุ่งนี้/iu.test(s)) return bangkokDateKey(now, 1);
  if (/วันนี้/iu.test(s) && !/\d{1,2}/.test(s)) return bangkokDateKey(now, 0);

  const iso = s.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) return normalizeDateKey(`${iso[1]}-${iso[2]}-${iso[3]}`);

  const dmy = s.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})\b/);
  if (dmy) {
    let y = Number(dmy[3]);
    if (y > 2400) y -= 543;
    return normalizeDateKey(`${y}-${String(Number(dmy[2])).padStart(2, '0')}-${String(Number(dmy[1])).padStart(2, '0')}`);
  }

  const dm = s.match(/\b(\d{1,2})[\/-](\d{1,2})\b/);
  const todayKey = bangkokDateKey(now, 0);
  const [curYear, curMonth, curDay] = todayKey.split('-').map(Number);
  if (dm) {
    const d = Number(dm[1]);
    const m = Number(dm[2]);
    if (d >= 1 && d <= 31 && m >= 1 && m <= 12) {
      const y = m < curMonth ? curYear + 1 : curYear;
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const dayOnly = s.match(/(?:วันที่|วัน|\/bookings|\/risk|ตรวจ|เช็กคิว|คิว|^)\s*(\d{1,2})(?:\s|$)/iu);
  if (dayOnly) {
    const d = Number(dayOnly[1]);
    if (d >= 1 && d <= 31) {
      let y = curYear;
      let m = curMonth;
      if (d < curDay) {
        m += 1;
        if (m > 12) { m = 1; y += 1; }
      }
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
        return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }
  }
  return '';
}

function extractNaturalSearchArg(rawText) {
  const s = text(rawText).normalize('NFC').replace(/\s+/g, ' ');
  const m = s.match(/^(?:ทำรูปโพสต์|โพสต์โปรโมต|ขอภาพโปรโมต|สร้างภาพโปรโมต|ทำโพสต์|ตรวจราคาคู่แข่ง|ตรวจราคา|เสนอราคา)(?:งาน)?\s+(.+)$/iu);
  if (!m) return '';
  const arg = text(m[1]).replace(/\s*(?:หน่อย|ด้วย|ค่ะ|คะ|ครับ|วันนี้|\d+\s*โพสต์)\s*$/iu, '').trim();
  if (/^(?:นี้|ล่าสุด|แรก)$/iu.test(arg)) return '';
  return arg.length >= 2 ? arg : '';
}

async function sendOwnerStatusReport({ chatId, store, tg, checkXFn, env, fetchImpl }) {
  let queueOk = true;
  let queueErr = '';
  const [pauseState, scheduled, pendingScans, xStatus] = await Promise.all([
    checkSystemPaused(store),
    store.listQueue({ kind: 'promo_x', status: 'scheduled', limit: 20 }).catch(err => {
      queueOk = false;
      queueErr = `${text(err && err.code) || 'ERROR'}${err && err.status ? `:${err.status}` : ''}`;
      return [];
    }),
    store.listQueue({ kind: 'scan_event', status: 'pending', limit: 20 }).catch(err => {
      queueOk = false;
      if (!queueErr) queueErr = `${text(err && err.code) || 'ERROR'}${err && err.status ? `:${err.status}` : ''}`;
      return [];
    }),
    checkXFn({ env, fetchImpl }).catch(err => ({ ok: false, code: 'X_CHECK_ERROR', error: text(err && err.message) }))
  ]);
  const unsentCount = pendingScans.filter(r => !r.telegram_message_id).length;
  const lines = [
    '🛰️ สถานะระบบ KK Growth Studio & Command Center',
    `• โหมดทำงานอัตโนมัติ: ${pauseState.paused ? '⏸️ PAUSED (หยุดชั่วคราวโดยเจ้าของ)' : '🟢 ACTIVE (ปกติ)'}`,
    `• Telegram Bot: ✅ เชื่อมต่อแล้ว`,
    `• Durable Queue (Supabase): ${queueOk ? '✅ พร้อมใช้งาน' : `❌ ขัดข้อง (${queueErr})`}`,
    `• ${isBufferConfigured(env) ? 'Buffer → X' : 'X API'} (@KK_PhoneRental): ${xStatus.ok ? `✅ พร้อมโพสต์ (@${xStatus.username})` : `⚠️ ${xStatus.code || 'ยังไม่พร้อม'}`}`,
    `• คิวรอโพสต์ X เวลาทอง: ${scheduled.length} รายการ`,
    `• งานใหม่รออนุมัติขึ้นเว็บ: ${pendingScans.length} งาน${unsentCount ? ` (รอส่งการ์ด ${unsentCount})` : ''}`
  ];
  const kb = {
    inline_keyboard: [
      [
        pauseState.paused
          ? { text: '▶️ เปิดระบบอัตโนมัติ (Resume)', callback_data: 'sys:resume' }
          : { text: '⏸️ หยุดระบบชั่วคราว (Emergency Pause)', callback_data: 'sys:pause' }
      ],
      ...menuKeyboard().inline_keyboard
    ]
  };
  await tg.sendMessage(chatId, lines.join('\n'), kb);
  return { ok: true, action: 'status', paused: pauseState.paused, queue_ok: queueOk, x_ok: Boolean(xStatus.ok) };
}

// Customer details on date-specific lookup are shown ONLY to the strictly allowlisted KK_OWNER_TELEGRAM_CHAT_ID
// (never to non-owner chats, never in Vercel console logs, and never in aggregate /revenue reports).
async function sendOwnerBookingsSummary({ chatId, dateQuery = '', tg, env, now, readValuesBatchFn }) {
  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn });

  if (dateQuery) {
    const eventsById = new Map();
    for (const ev of tableToObjects(dataset.events_values || [])) {
      if (ev.event_id) eventsById.set(text(ev.event_id), ev);
    }
    const matched = [];
    for (const b of tableToObjects(dataset.bookings_values || [])) {
      const st = text(b.booking_status).toLowerCase();
      if (!st || st === 'cancelled' || st === 'no_show') continue;
      const ev = eventsById.get(text(b.event_id));
      const dKey = normalizeDateKey(b.event_date) || normalizeDateKey(ev && ev.event_date) || '';
      if (dKey !== dateQuery) continue;
      matched.push({
        booking_id: text(b.booking_id) || 'NO-ID',
        event_name: text(b.event_name) || text(ev && ev.event_name) || text(b.event_id) || '-',
        customer_name: text(b.customer_name),
        customer_phone: text(b.customer_phone),
        customer_contact: text(b.customer_contact),
        channel: text(b.channel),
        package_type: text(b.package_type) || '-',
        phone_asset_id: text(b.phone_asset_id),
        lens_asset_id: text(b.lens_asset_id),
        pickup_time: text(b.pickup_time),
        booking_status: st,
        payment_status: text(b.payment_status) || '-',
        package_price: Number(String(b.package_price || '').replace(/,/g, '')) || 0
      });
    }
    const lines = [`📅 คิว Booking วันที่ ${formatDateDisplay(dateQuery)} (${matched.length} คิว Active)`];
    if (!matched.length) {
      lines.push('✅ ยังไม่มีคิว Active ในวันนี้ครับ');
    } else {
      matched.slice(0, 10).forEach((m, idx) => {
        const assets = [m.phone_asset_id, m.lens_asset_id].filter(Boolean).join(' + ') || 'ยังไม่ระบุ Asset';
        const pricePart = m.package_price ? ` · ${m.package_price.toLocaleString('en-US')}฿` : '';
        const pickupPart = m.pickup_time ? ` · รับ ${m.pickup_time}` : '';
        lines.push(`${idx + 1}. [${m.booking_id}] ${clip(m.event_name, 42)}`);
        const custParts = [];
        if (m.customer_name) custParts.push(`👤 ${m.customer_name}`);
        if (m.customer_phone) custParts.push(`📞 ${m.customer_phone}`);
        if (m.customer_contact) custParts.push(`${m.channel || 'ติดต่อ'}: ${m.customer_contact}`);
        if (custParts.length) lines.push(`   ${custParts.join(' · ')}`);
        lines.push(`   📱 ${m.package_type} (${assets})${pickupPart}${pricePart} · สถานะ: ${m.booking_status} (${m.payment_status})`);
      });
    }
    lines.push(`\n🔗 แก้ไข / จัดการคิว: ${getSiteOrigin()}/admin/app#bookings`);
    await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
    return { ok: true, action: 'bookings_by_date', date: dateQuery, count: matched.length };
  }

  const risks = dataset.risk_bookings || [];
  const lines = [`📋 สรุปคิวที่ต้องตรวจ / คิวเสี่ยง (${risks.length} รายการ)`];
  if (!risks.length) {
    lines.push('✅ ไม่พบคิวเสี่ยงหรือข้อมูลตกหล่นในช่วงนี้ครับ');
  } else {
    risks.slice(0, 8).forEach((r, idx) => {
      const dateStr = r.event_date ? formatDateDisplay(r.event_date) : '-';
      lines.push(`${idx + 1}. [${r.booking_id || 'NO-ID'}] ${clip(r.event_name, 34)} (${dateStr}) · สถานะ: ${r.booking_status}`);
      lines.push(`   ⚠️ ${r.flags.join(', ')}`);
    });
    lines.push(`\n🔒 ซ่อนข้อมูลติดต่อลูกค้าตามนโยบาย PII — ดูรายละเอียดเต็มที่: ${getSiteOrigin()}/admin/app#overview`);
  }
  await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
  return { ok: true, action: 'bookings', risk_count: risks.length };
}

async function sendOwnerInventoryAndDriveSummary({ chatId, tg, env, now, readValuesBatchFn }) {
  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn });
  const openEvents = dataset.social_candidates || [];
  const driveItems = dataset.drive_expiry || [];
  const lines = ['📦 สรุปคิวว่าง 14 วันข้างหน้า & Google Drive 30 วัน'];
  lines.push(`\n📱 งานเปิดเช่าที่ยังมีคิวว่าง (${openEvents.length} งาน):`);
  if (!openEvents.length) {
    lines.push('• คิวเต็มครบทุกงานใน 14 วันข้างหน้า');
  } else {
    openEvents.slice(0, 6).forEach((ev, i) => {
      const conflictTag = ev.has_active_booking_on_date ? ` · มีจองแล้ว ${ev.active_bookings_on_date}` : '';
      lines.push(`${i + 1}. ${formatDateDisplay(ev.event_date)} · ${clip(ev.event_name, 32)} (มือถือ ${ev.available_phones} / เลนส์ ${ev.available_lenses}${conflictTag})`);
    });
  }
  const expiredCount = driveItems.filter(d => d.expired).length;
  lines.push(`\n☁️ โฟลเดอร์ Drive ใกล้ครบ/เกิน 30 วัน: ${driveItems.length} รายการ (เกิน 30 วัน: ${expiredCount})`);
  if (driveItems.length) {
    lines.push(`จัดการได้ที่ Admin: ${getSiteOrigin()}/admin/app#overview`);
  }
  await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
  return { ok: true, action: 'inventory', open_events: openEvents.length, drive_expiry: driveItems.length };
}

async function sendOwnerPostingPlan({ chatId, store, tg, env, now, readValuesBatchFn }) {
  const [dataset, recent] = await Promise.all([
    AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn }),
    store.listRecentPublishedEventIds(3).catch(() => [])
  ]);
  const recentSet = new Set(recent.map(r => text(r.event_id)).filter(Boolean));
  const plan = XPublisher.buildDailyPostingPlan(dataset.social_candidates || [], { recentEventIds: recentSet });
  const lines = ['🗓️ แผนตารางโพสต์ X เวลาทองวันนี้ (คัดเฉพาะวันไม่มี Booking ชน)'];
  const assigned = (plan.assignments || []).filter(a => a && a.event);
  if (!assigned.length) {
    lines.push('• ไม่มีงานว่างที่ผ่านเกณฑ์จัดตารางโพสต์อัตโนมัติในขณะนี้');
  } else {
    assigned.forEach(a => {
      lines.push(`• ⏰ ${a.time} น. [${a.zone}] — ${clip(a.event, 42)} (คะแนน ${Math.round(Number(a.score || a.slot_score || 0))})`);
    });
    lines.push('\nกด "🎨 ทำรูปโพสต์งานคิวว่าง" เพื่อตรวจรูปและอนุมัติเข้าคิวเวลาทองได้เลยครับ');
  }
  await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
  return { ok: true, action: 'plan', assigned: assigned.length };
}

async function sendWeeklyCalendarPreview({
  chatId,
  store,
  tg,
  env = process.env,
  now = new Date(),
  readValuesBatchFn,
  renderWeeklyPngFn = PromoCard.renderWeeklyCalendarCardPng
}) {
  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn });
  const openEvents = (dataset.social_candidates || []).filter(c => !c.has_active_booking_on_date).slice(0, 6);
  if (!openEvents.length) {
    await tg.sendMessage(chatId, '🎉 ไม่มีงานคิวว่าง (ที่ไม่ชนวันจอง) สำหรับทำรูปปฏิทินใน 14 วันข้างหน้าครับ', menuKeyboard());
    return { ok: true, sent: false, reason: 'NO_CALENDAR_EVENTS' };
  }
  const calendarRows = calendarProjection(openEvents);
  if (!calendarRows) return { ok:false, sent:false, reason:'CALENDAR_DATA_INCOMPLETE' };
  const todayKey = bangkokDateKey(now, 0);
  const dedupKey = `promo:WEEKLY_CALENDAR:${todayKey}`;
  const existing = typeof store.getByDedupKey === 'function' ? await store.getByDedupKey(dedupKey) : null;
  if (isItemActivelyLocked(existing)) {
    return { ok: true, sent: false, locked_in_flight: true, item_id: existing.id };
  }
  if (existing && (existing.status === 'published' || existing.status === 'scheduled')) {
    await tg.sendMessage(chatId, `✅ ปฏิทินงานคิวว่างของวันนี้ถูกโพสต์/ตั้งคิวไปแล้วครับ:\n${existing.x_post_url || ''}`, menuKeyboard());
    return { ok: true, sent: false, already_committed: true, item_id: existing.id };
  }
  const captionText = XPublisher.buildWeeklyCalendarCaption(calendarRows, { lang: 'th' });
  const item = await store.upsertItem({
    kind: 'promo_x',
    status: 'pending',
    dedup_key: dedupKey,
    event_id: '',
    event_name: `ปฏิทินงานคิวว่าง (${calendarRows.length} งาน)`,
    event_date: calendarRows[0].event_date,
    venue: 'Bangkok',
    min_price: Number(calendarRows[0].min_price) || 0,
    lang: 'th',
    variant_index: 0,
    caption_text: captionText,
    telegram_chat_id: String(chatId),
    meta: withMetaPatch(existing && existing.meta, 'WEEKLY_CALENDAR_PERSISTED', {
      executing_lock: null,
      owner_custom_caption: false,
      card_type: 'weekly_calendar',
      lifecycle_state: 'PENDING_APPROVAL',
      creative_version: (Number(existing && existing.meta && existing.meta.creative_version) || 0) + 1,
      calendar_events: calendarRows
    })
  }, existing);
  const pngBuffer = await renderWeeklyPngFn({ events: calendarRows, lang: 'th' });
  const sentMsg = await tg.sendPhoto(
    chatId,
    pngBuffer,
    `${captionText}\n\n💡 Reply รูปนี้เพื่อปรับข้อความก่อนโพสต์ลง X ได้ทันที`,
    promoKeyboard(item.id, 1, { isCalendar: true })
  );
  if (sentMsg && sentMsg.message_id) {
    await GrowthStore.persist(store, item, { telegram_chat_id: String(chatId), telegram_message_id: Number(sentMsg.message_id) });
  }
  return { ok: true, action: 'calendar', sent: true, item_id: item.id, event_count: calendarRows.length };
}

function resolvePrimaryTemplateId(pkg = {}, dateKey = '') {
  const modelHay = `${pkg.model_group || ''} ${pkg.model_display || ''} ${pkg.package_id || ''}`.toLowerCase();
  const lensHay = `${pkg.lens_group || ''} ${pkg.lens_display || ''} ${pkg.package_type || ''}`.toLowerCase();
  if (/x\s*300/.test(modelHay) && (!dateKey || dateKey < '2027-01-01')) {
    return /lens|200|bundle/.test(lensHay) ? 'TPL-VIVO-X300-PRO-BUNDLE' : 'TPL-VIVO-X300-PRO-PHONE';
  }
  if (/400/.test(lensHay)) return 'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM';
  if (/200|lens|bundle/.test(lensHay) && !/none/.test(lensHay)) return 'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM';
  return 'TPL-VIVO-X500-PRO-MAX-PHONE';
}

function recommendTierPriceForTemplate(templateId, venue = '', name = '') {
  const hay = `${venue} ${name}`.toLowerCase();
  const isMass = /rajamangala|ราชมังคลา|impact\s*arena|อิมแพ็ค\s*อารีน่า|national\s*stadium|supachalasai|uob\s*live|qsncc/.test(hay);
  const isMid = !isMass && /thunder\s*dome|ธันเดอร์โดม|union\s*hall|ยูเนี่ยน\s*ฮอลล์|paragon\s*hall|พารากอน\s*ฮอลล์|bitec|ไบเทค|true\s*icon|ทรู\s*ไอคอน|mcc\s*hall/.test(hay);
  const table = isMass
    ? {
        'TPL-VIVO-X300-PRO-PHONE': 990,
        'TPL-VIVO-X300-PRO-BUNDLE': 1290,
        'TPL-VIVO-X500-PRO-MAX-PHONE': 1290,
        'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM': 1490,
        'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM': 1790
      }
    : (isMid
      ? {
          'TPL-VIVO-X300-PRO-PHONE': 890,
          'TPL-VIVO-X300-PRO-BUNDLE': 1090,
          'TPL-VIVO-X500-PRO-MAX-PHONE': 1090,
          'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM': 1290,
          'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM': 1490
        }
      : {
          'TPL-VIVO-X300-PRO-PHONE': 590,
          'TPL-VIVO-X300-PRO-BUNDLE': 690,
          'TPL-VIVO-X500-PRO-MAX-PHONE': 690,
          'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM': 890,
          'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM': 1090
        });
  return table[templateId] || 1090;
}

async function sendPricingApprovalCard({
  chatId,
  searchQuery = '',
  store,
  tg,
  env = process.env,
  now = new Date(),
  readValuesBatchFn,
  competitorScanFn
}) {
  const dataset = await AlertHub.fetchAlertDataset({ env, now, readValuesBatchFn });
  const allOpen = AlertHub.extractSocialPromoCandidates({
    webReadyValues: dataset.web_ready_values || [],
    webPackagesValues: dataset.web_packages_values || [],
    bookingsValues: dataset.bookings_values || [],
    eventsValues: dataset.events_values || [],
    excludeBookedDates: false,
    now,
    windowDays: 210
  });
  if (!allOpen.length) {
    await tg.sendMessage(chatId, '💰 ไม่มีงานเปิดเช่าบนหน้าเว็บสำหรับตรวจราคาในขณะนี้ครับ', menuKeyboard());
    return { ok: true, action: 'pricing', sent: false };
  }
  const q = text(searchQuery).toLowerCase();
  const target = q
    ? (allOpen.find(c => `${c.event_name} ${c.event_id} ${c.venue}`.toLowerCase().includes(q)) || null)
    : allOpen[0];
  if (!target) {
    await tg.sendMessage(chatId, `💰 ไม่พบงานเปิดเช่าที่ตรงกับ "${text(searchQuery)}" ครับ`, menuKeyboard());
    return { ok: true, action: 'pricing', sent: false, reason: 'QUERY_NOT_FOUND' };
  }

  const primaryPkg = (target.open_packages || []).find(p => /x\s*500/i.test(`${p.model_group} ${p.model_display}`)) ||
    (target.open_packages || [])[0] ||
    { model_display: 'แพ็กเกจหลักหน้าเว็บ', price: target.min_price || 0 };
  const templateId = resolvePrimaryTemplateId(primaryPkg, target.event_date);
  const templateLabelMap = {
    'TPL-VIVO-X300-PRO-PHONE': 'Vivo X300 Pro (เฉพาะเครื่อง)',
    'TPL-VIVO-X300-PRO-BUNDLE': 'Vivo X300 Pro + เลนส์เสริม',
    'TPL-VIVO-X500-PRO-MAX-PHONE': 'Vivo X500 Pro Max (เฉพาะเครื่อง)',
    'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM': 'Vivo X500 Pro Max + เลนส์ 200mm',
    'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM': 'Vivo X500 Pro Max + เลนส์ 400mm'
  };
  const packageLabel = primaryPkg && primaryPkg.model_display && primaryPkg.model_display !== 'แพ็กเกจหลักหน้าเว็บ'
    ? `${primaryPkg.model_display}${primaryPkg.lens_display && !/^none$/i.test(primaryPkg.lens_display) ? ` + ${primaryPkg.lens_display}` : ''}`
    : (templateLabelMap[templateId] || templateId);
  const currentPrice = Number(primaryPkg.price || target.min_price) || 0;

  let compRows = [];
  const activeCompScan = typeof competitorScanFn === 'function'
    ? competitorScanFn
    : (cand => Promise.race([
        CompetitorScanner.scanCandidate(cand, { max_results: 6, max_post_reads: 4, timeout_ms: 2500 }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('COMPETITOR_SCAN_BUDGET_EXCEEDED')), 3500))
      ]));
  const scanOut = await activeCompScan({
    event_key: target.event_id,
    title: target.event_name,
    event_date: target.event_date
  }).catch(() => null);
  compRows = (scanOut && Array.isArray(scanOut.evidence)) ? scanOut.evidence : (Array.isArray(scanOut) ? scanOut : []);

  const compStats = CommercialPrep.priceEvidence({ event_key: target.event_id }, compRows);
  const scopedMarket = (compStats.market_by_scope || []).find(s => s && s.template_id === templateId) ||
    ((compStats.market_by_scope || []).find(s => s && !s.template_id) || null);
  const scopedCount = scopedMarket ? Number(scopedMarket.independent_competitors) || 0 : 0;
  const scopedMin = scopedMarket ? scopedMarket.market_min : null;
  const scopedMedian = scopedMarket ? scopedMarket.market_median : null;
  const scopedMax = scopedMarket ? scopedMarket.market_max : null;
  const useExactMarketMedian = Boolean(scopedMarket && scopedMarket.complete === true && Number(scopedMedian) > 0);
  const presetPrice = recommendTierPriceForTemplate(templateId, target.venue, target.event_name);
  const recommendedPrice = useExactMarketMedian ? Math.round(Number(scopedMedian)) : presetPrice;
  const pricingSource = useExactMarketMedian ? 'EXACT_EVENT_MEDIAN' : 'PRESET_TIER';
  const netNewCustomer = Math.max(0, recommendedPrice - 40);
  const netReturningReview = Math.max(0, recommendedPrice - 100);

  const todayKey = bangkokDateKey(now, 0);
  const dedupKey = `pricing:${target.event_id}:${todayKey}`;
  const existing = typeof store.getByDedupKey === 'function' ? await store.getByDedupKey(dedupKey) : null;
  if (existing && (isItemActivelyLocked(existing) || existing.status !== 'pending')) {
    return { ok: true, sent: false, already_committed: true, item_id: existing.id };
  }
  const item = await store.upsertItem({
    kind: 'promo_x',
    status: 'pending',
    dedup_key: dedupKey,
    event_id: target.event_id,
    event_name: target.event_name,
    event_date: target.event_date,
    venue: target.venue,
    min_price: recommendedPrice,
    lang: 'th',
    telegram_chat_id: String(chatId),
    meta: withMetaPatch(existing && existing.meta, 'PRICING_CARD_CREATED', {
      executing_lock: null,
      card_type: 'pricing_approval',
      lifecycle_state: 'PENDING_APPROVAL',
      template_id: templateId,
      current_price: currentPrice,
      recommended_price: recommendedPrice,
      pricing_source: pricingSource,
      competitor_samples: scopedCount,
      competitor_min: scopedMin,
      competitor_median: scopedMedian,
      competitor_max: scopedMax
    })
  }, existing);

  const compSummary = scopedCount > 0
    ? `📊 ราคาคู่แข่ง (${scopedCount} ร้าน${useExactMarketMedian ? ' · ครบเกณฑ์ ≥3 ร้าน' : ' · ข้อมูลบางส่วน ใช้ Preset เป็นฐาน'}): ต่ำสุด ${scopedMin}฿ · กลาง ${scopedMedian}฿ · สูงสุด ${scopedMax}฿`
    : '📊 ราคาคู่แข่งตรงงาน/รุ่น: 0 ตัวอย่างที่ยืนยันได้ (ใช้นโยบาย Preset ของร้านเป็นฐานอ้างอิง)';
  const quoteProtectNote = target.active_bookings_on_date > 0
    ? `🔒 มี Booking เดิมวันงาน ${target.active_bookings_on_date} คิว (ระบบจะไม่แก้ราคาที่ตกลงกับลูกค้าเดิมแล้ว)`
    : '✅ ยังไม่มี Booking เดิมในวันงาน';

  const cardText = [
    '💰 การ์ดอนุมัติราคาเช่า (Pricing Intelligence)',
    `🎤 ${target.event_name}`,
    `📅 ${formatDateDisplay(target.event_date)} · 📍 ${target.venue || 'Bangkok'}`,
    `📦 แพ็กเกจหลัก: ${packageLabel} (${templateId})`,
    `• ราคาหน้าเว็บปัจจุบัน: ${currentPrice ? `${currentPrice.toLocaleString('en-US')}฿` : 'ยังไม่ระบุ'}`,
    `• ${compSummary}`,
    `• ราคาแนะนำ: ${recommendedPrice.toLocaleString('en-US')}฿`,
    `• รายรับสุทธิหลังส่วนลด: ลูกค้าใหม่ (-40) = ${netNewCustomer.toLocaleString('en-US')}฿ | ลูกค้าเก่ามีรีวิว (-100) = ${netReturningReview.toLocaleString('en-US')}฿`,
    `• ${quoteProtectNote}`,
    '',
    '💡 Reply ข้อความนี้ด้วยตัวเลขราคาใหม่ (เช่น 1190) เพื่อแก้ไขราคาก่อนกดอนุมัติ'
  ].join('\n');

  const sentMsg = await tg.sendMessage(chatId, cardText, pricingApprovalKeyboard(item.id));
  if (sentMsg && sentMsg.message_id) {
    await GrowthStore.persist(store, item, { telegram_chat_id: String(chatId), telegram_message_id: Number(sentMsg.message_id) });
  }
  return { ok: true, action: 'pricing', sent: true, item_id: item.id, event_id: target.event_id, recommended_price: recommendedPrice };
}

// Strictly aggregate financial & asset utilization summary from Core SOT — zero customer PII emitted.
async function sendOwnerRevenueAndProfitReport({ chatId, tg, env = process.env, now = new Date(), digestReadValuesBatchFn, readValuesBatchFn }) {
  const sheetId = text(env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID);
  const items = [
    { sheet: '00_Master_Booking', range: 'A4:X' },
    { sheet: '01_Events', range: 'A4:I' },
    { sheet: '02_Assets', range: 'A4:G' },
    { sheet: 'Model_Master', range: 'A4:E' }
  ];
  const reader = digestReadValuesBatchFn || readValuesBatchFn;
  let tables;
  if (typeof reader === 'function') {
    tables = await reader({ sheetId, items, env });
  } else if (CorePrivacy.state(env).transport === 'apps-script') {
    tables = await CorePrivacy.readValuesBatch({ sheetId, items, env });
  } else {
    tables = await Promise.all(items.map(it => CorePrivacy.readValues({ sheetId, sheet: it.sheet, range: it.range, env })));
  }

  const bookingsValues = tables[0] || [];
  const eventsValues = tables[1] || [];
  const assetsValues = tables[2] || [];
  const modelsValues = tables[3] || [];

  const digest = DailyDigest.extractDigestFromTables({ bookingsValues, eventsValues, assetsValues, modelsValues, now });
  const monthKey = digest.month_key;
  const monthLabel = formatMonthDisplay(monthKey);

  const eventDates = {};
  for (const e of tableToObjects(eventsValues)) {
    if (e.event_id) eventDates[e.event_id] = normalizeDateKey(e.event_date);
  }

  const parseMoney = v => Number(String(v == null ? '' : v).replace(/,/g, '').trim()) || 0;
  let monthCompletedRevenue = 0;
  let monthActiveQuoted = 0;
  let monthActiveCollected = 0;
  let allTimeCompletedRevenue = 0;
  let cancelledMonthCount = 0;

  for (const b of tableToObjects(bookingsValues)) {
    const status = text(b.booking_status).toLowerCase();
    const dateKey = normalizeDateKey(b.event_date) || eventDates[b.event_id] || '';
    const inMonth = dateKey.slice(0, 7) === monthKey;
    const received = parseMoney(b.amount_received);
    const quoted = parseMoney(b.package_price) || received;

    if (status === 'completed') {
      allTimeCompletedRevenue += received;
      if (inMonth) monthCompletedRevenue += received;
      continue;
    }
    if (status === 'cancelled' || status === 'no_show') {
      if (inMonth) cancelledMonthCount++;
      continue; // Never count cancelled / no_show as revenue
    }
    if (inMonth && ['pending', 'confirmed', 'prepared', 'picked_up', 'returned', 'uploaded'].includes(status)) {
      monthActiveQuoted += quoted;
      monthActiveCollected += received;
    }
  }

  let activePhones = 0;
  let activeLenses = 0;
  for (const a of tableToObjects(assetsValues)) {
    if (!text(a.asset_id)) continue;
    const st = text(a.status || a.asset_status || 'active').toLowerCase();
    if (['retired', 'inactive', 'broken', 'lost', 'repair', 'maintenance'].includes(st)) continue;
    if (text(a.rentable_now).toUpperCase() === 'FALSE') continue;
    const t = text(a.asset_type).toLowerCase();
    if (t.includes('lens')) activeLenses++;
    else activePhones++;
  }

  const outstandingMonth = Math.max(0, monthActiveQuoted - monthActiveCollected);
  const monthTotalPipeline = monthCompletedRevenue + monthActiveQuoted;
  const revPerPhone = activePhones > 0 ? Math.round(monthTotalPipeline / activePhones) : 0;

  const lines = [
    `📊 รายงานธุรกิจและรายรับประจำเดือน ${monthLabel}`,
    '',
    `💰 รายรับที่ปิดงานแล้วเดือนนี้ (${digest.month_completed_count} คิว): ${monthCompletedRevenue.toLocaleString('en-US')}฿`,
    `📈 คิว Active รอดำเนินการเดือนนี้ (${digest.month_items.length} คิว): ${monthActiveQuoted.toLocaleString('en-US')}฿`,
    `   • รับชำระแล้ว: ${monthActiveCollected.toLocaleString('en-US')}฿ | รอเก็บหน้างาน: ${outstandingMonth.toLocaleString('en-US')}฿`,
    `🎯 คาดการณ์รายรับสุทธิเดือนนี้รวม: ${monthTotalPipeline.toLocaleString('en-US')}฿ (ไม่นับคิวยกเลิก ${cancelledMonthCount} คิว)`,
    '',
    `📱 สต็อกอุปกรณ์จริงจาก 02_Assets: มือถือ ${activePhones} เครื่อง · เลนส์ ${activeLenses} ตัว`,
    activePhones > 0 ? `• รายรับเฉลี่ยต่อเครื่องเดือนนี้: ~${revPerPhone.toLocaleString('en-US')}฿ / เครื่อง` : '',
    `• รายรับปิดงานสะสมใน Master ปัจจุบัน: ${allTimeCompletedRevenue.toLocaleString('en-US')}฿`,
    `• คิวรับ-คืนวันนี้: ${digest.today_items.length} คิว | พรุ่งนี้: ${digest.tomorrow_items.length} คิว`,
    `• คิวเสี่ยงต้องตรวจ: ${digest.risk_bookings.length} รายการ | Drive ≥23 วัน: ${digest.drive_expiry.length} โฟลเดอร์`,
    '',
    `🔒 รายงานแบบ Aggregate (ปิดบัง PII ลูกค้า) — ดูบัญชีละเอียดที่: ${getSiteOrigin()}/admin/app#overview`
  ].filter(Boolean);

  await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
  return {
    ok: true,
    action: 'revenue',
    month_completed_revenue: monthCompletedRevenue,
    month_active_quoted: monthActiveQuoted,
    active_phones: activePhones,
    active_lenses: activeLenses
  };
}

async function handleTelegramUpdate(update, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || new Date();
  const store = options.store || GrowthStore.createGrowthStore({ env, fetchImpl });
  const tg = options.tg || makeTelegramClient({ env, fetchImpl });
  const renderPngFn = options.renderPngFn || PromoCard.renderPromoCardPng;
  const renderWeeklyPngFn = options.renderWeeklyPngFn || PromoCard.renderWeeklyCalendarCardPng;
  const loadPosterBufferFn = options.loadPosterBufferFn || PromoCard.loadPosterBuffer;
  const publishXFn = options.publishXFn || XPublisher.publishToX;
  const checkXFn = options.checkXFn || XPublisher.checkXAuthStatus;
  const createEventFn = options.createEventFn || createEventViaGas;
  const mirrorPosterFn = options.mirrorPosterFn !== undefined
    ? options.mirrorPosterFn
    : (options.createEventFn ? null : mirrorPosterToDriveViaGas);
  const upsertOverrideFn = options.upsertOverrideFn || upsertEventOverrideViaGas;

  // 1) Inline button callback_query
  if (update && update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message && cq.message.chat && cq.message.chat.id;
    const messageId = cq.message && cq.message.message_id;
    if (!isOwnerChat(chatId, env)) {
      return { ok: true, ignored: 'NON_OWNER_CALLBACK' };
    }
    const data = text(cq.data);
    const approvingEvent = data.startsWith('s:approve:') || data.startsWith('s:force:');
    // Pin this before the first provider call or queue claim. A bad domain
    // must never turn an already-created event into a failed queue item.
    const eventOrigin = approvingEvent ? getSiteOrigin(env) : '';
    await tg.answerCallbackQuery(cq.id, 'กำลังดำเนินการ...');

    if (data === 'sys:pause' || data === 'sys:resume') {
      const pause = data === 'sys:pause';
      if (typeof store.setPauseState === 'function') {
        await store.setPauseState({ paused: pause, actor: `telegram:${chatId}`, reason: 'owner_button' });
      }
      await tg.sendMessage(
        chatId,
        pause
          ? '⏸️ เปิดโหมด Emergency Pause แล้ว: ระงับการโพสต์และเขียนข้อมูลอัตโนมัติทั้งหมดชั่วคราว (คิวงานไม่สูญหาย กด /resume เมื่อต้องการเปิดต่อ)'
          : '▶️ ยกเลิก Emergency Pause แล้ว: ระบบกลับสู่โหมดทำงานตามการอนุมัติปกติ',
        menuKeyboard()
      );
      return { ok: true, action: data, paused: pause };
    }

    if (data === 'menu:promo') {
      return handlePromoPick({ chatId, index: 0, store, tg, env, now, fetchImpl, readValuesBatchFn: options.readValuesBatchFn, renderPngFn });
    }
    if (data === 'menu:calendar') {
      return sendWeeklyCalendarPreview({ chatId, store, tg, env, now, readValuesBatchFn: options.readValuesBatchFn, renderWeeklyPngFn });
    }
    if (data === 'menu:pricing') {
      return sendPricingApprovalCard({ chatId, store, tg, env, now, readValuesBatchFn: options.readValuesBatchFn, competitorScanFn: options.competitorScanFn });
    }
    if (data === 'menu:revenue') {
      return sendOwnerRevenueAndProfitReport({ chatId, tg, env, now, digestReadValuesBatchFn: options.digestReadValuesBatchFn, readValuesBatchFn: options.readValuesBatchFn });
    }
    if (data === 'menu:status') {
      return sendOwnerStatusReport({ chatId, store, tg, checkXFn, env, fetchImpl });
    }
    if (data === 'menu:bookings') {
      return sendOwnerBookingsSummary({ chatId, tg, env, now, readValuesBatchFn: options.readValuesBatchFn });
    }
    if (data === 'menu:plan') {
      return sendOwnerPostingPlan({ chatId, store, tg, env, now, readValuesBatchFn: options.readValuesBatchFn });
    }
    if (data === 'menu:queue') {
      const scheduled = await store.listQueue({ kind: 'promo_x', status: 'scheduled', limit: 10 });
      const rawPendingScans = await store.listQueue({ kind: 'scan_event', status: 'pending', limit: 100 });
      let pendingScans = rawPendingScans;
      try {
        const govCtx = await fetchGovernanceContext({ env, readValuesFn: options.readValuesFn, readValuesBatchFn: options.readValuesBatchFn });
        if (govCtx && govCtx.catalogVerified) {
          pendingScans = uniquePendingScans(rawPendingScans, govCtx, bangkokDateKey(now, 0));
        }
      } catch (_) {
        // Keep raw pending list if catalog lookup is transiently unavailable.
      }
      const pauseState = await checkSystemPaused(store);
      const lines = ['📅 สรุปคิว KK Growth Studio'];
      if (pauseState.paused) lines.push('⏸️ สถานะปัจจุบัน: PAUSED (หยุดส่งออกอัตโนมัติชั่วคราว)');
      lines.push(`\n🚀 คิวรอโพสต์ X (${scheduled.length} รายการ):`);
      if (!scheduled.length) lines.push('• ยังไม่มีคิวตั้งเวลา');
      scheduled.forEach((s, i) => {
        const when = s.scheduled_for ? new Date(s.scheduled_for).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) : '-';
        lines.push(`${i + 1}. ${clip(s.event_name, 40)} · ⏰ ${when}`);
      });
      lines.push(`\n🔍 งานใหม่รออนุมัติขึ้นเว็บ (${pendingScans.length} งาน):`);
      if (!pendingScans.length) lines.push('• ไม่มีงานค้างรออนุมัติ');
      pendingScans.slice(0, 10).forEach((c, i) => lines.push(`${i + 1}. ${formatDateDisplay(c.event_date)} · ${clip(c.event_name, 40)}`));
      await tg.sendMessage(chatId, lines.join('\n'), menuKeyboard());
      return { ok: true, action: 'menu:queue' };
    }
    if (data === 'menu:scans') {
      return sendPendingScanSummary({ chatId, tg, store, env, now, readValuesFn: options.readValuesFn,
        readValuesBatchFn: options.readValuesBatchFn, action: 'menu:scans' });
    }
    if (data === 'menu:xstatus') {
      const st = await checkXFn({ env, fetchImpl });
      const msg = st.ok
        ? `✅ ${isBufferConfigured(env) ? 'Buffer' : 'X OAuth Token'} พร้อมโพสต์!\nบัญชี: @${st.username} (${st.name})${st.source ? `\nแหล่งเก็บ: ${st.source}` : ''}${st.scope ? `\nสิทธิ์: ${st.scope}` : ''}`
        : `⚠️ ${isBufferConfigured(env) ? 'Buffer' : 'X OAuth Token'} ยังไม่พร้อม: ${st.code}\nรายละเอียด: ${st.error}${isBufferConfigured(env) ? '\nตรวจสอบ Buffer API key และ X channel' : '\n\nกดปุ่มด้านล่างเพื่อเชื่อมต่อบัญชี X ใหม่ (1 คลิก):'}`;
      await tg.sendMessage(chatId, msg, st.ok || isBufferConfigured(env) ? menuKeyboard() : xAuthKeyboard(env, now));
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
    if (data.startsWith('p:style:')) {
      const itemId = data.slice('p:style:'.length);
      const item = await store.getById(itemId);
      if (!item || isItemActivelyLocked(item) || item.status !== 'pending') {
        return { ok: true, action: 'promo_not_editable' };
      }
      const styles = ['canva', 'spotlight', 'urgency'];
      const curStyle = text(item.meta && item.meta.template_style) || 'canva';
      const nextStyle = styles[((styles.indexOf(curStyle) >= 0 ? styles.indexOf(curStyle) : 0) + 1) % styles.length];
      const nextVer = (Number(item.meta && item.meta.creative_version) || 1) + 1;
      const edited = await GrowthStore.persist(store, item, {
        meta: withMetaPatch(item.meta, 'CREATIVE_STYLE_SWITCHED', {
          template_style: nextStyle,
          creative_version: nextVer,
          lifecycle_state: 'PENDING_APPROVAL'
        })
      });
      const pngBuffer = await renderPngFn({
        eventId: item.event_id,
        posterUrl: item.poster_url || '',
        eventName: item.event_name,
        eventDate: formatDateDisplay(item.event_date),
        venue: item.venue || 'Bangkok',
        minPrice: Number(item.min_price) || 0,
        phones: candidatePhones(item),
        lenses: candidateLenses(item),
        daysAway: item.meta && item.meta.days_away,
        openPackages: Array.isArray(item.meta && item.meta.open_packages) ? item.meta.open_packages : [],
        templateStyle: nextStyle,
        lang: item.lang || 'th',
        env,
        fetchImpl
      });
      const sentMsg = await tg.sendPhoto(
        chatId,
        pngBuffer,
        `${item.caption_text}\n\n🎨 Creative v${nextVer} (${nextStyle}) · Reply รูปนี้เพื่อแก้แคปชันได้ทันที`,
        promoKeyboard(item.id, 1)
      );
      if (sentMsg && sentMsg.message_id) {
        await GrowthStore.persist(store, edited, { telegram_message_id: Number(sentMsg.message_id) });
      }
      return { ok: true, action: 'p:style', item_id: item.id, template_style: nextStyle, creative_version: nextVer };
    }
    if (data.startsWith('p:regen:') || data.startsWith('p:lang:')) {
      const isLang = data.startsWith('p:lang:');
      const itemId = data.slice(isLang ? 'p:lang:'.length : 'p:regen:'.length);
      const item = await store.getById(itemId);
      if (!item) {
        await tg.sendMessage(chatId, 'ไม่พบฉบับร่างนี้แล้วครับ กด /promo เพื่อสร้างใหม่ได้เลย', menuKeyboard());
        return { ok: true, action: 'promo_not_found' };
      }
      if (isItemActivelyLocked(item) || item.status !== 'pending') {
        return { ok: true, action: 'promo_not_editable' };
      }
      const isCalendar = Boolean(item.meta && item.meta.card_type === 'weekly_calendar');
      const nextLang = isLang ? (item.lang === 'en' ? 'th' : 'en') : (item.lang || 'th');
      const nextVar = isLang ? (Number(item.variant_index) || 0) : ((Number(item.variant_index) || 0) + 1) % 3;
      const newCaption = isCalendar
        ? XPublisher.buildWeeklyCalendarCaption((item.meta && item.meta.calendar_events) || [], { lang: nextLang, variantIndex: nextVar })
        : XPublisher.buildPromoCaption(item, { lang: nextLang, variantIndex: nextVar });
      const edited = await GrowthStore.persist(store, item, {
        lang: nextLang,
        variant_index: nextVar,
        caption_text: newCaption,
        meta: withMetaPatch(item.meta, isLang ? 'CAPTION_LANG_TOGGLED' : 'CAPTION_REGENERATED', {
          owner_custom_caption: false,
          lifecycle_state: 'PENDING_APPROVAL'
        })
      });
      const preview = `${newCaption}\n\n💡 Reply รูปนี้พร้อมข้อความใหม่ได้ทันทีเพื่อแก้แคปชันก่อนโพสต์`;
      const kb = promoKeyboard(item.id, 1, { isCalendar });
      if (messageId) {
        const sent = await tg.editMessageCaption(chatId, messageId, preview, kb)
          .catch(() => tg.sendMessage(chatId, preview, kb));
        if (sent?.message_id) await GrowthStore.persist(store, edited, { telegram_message_id: sent.message_id });
      }
      return { ok: true, action: isLang ? 'p:lang' : 'p:regen', item_id: item.id, lang: nextLang, variant_index: nextVar };
    }
    if (data.startsWith('p:sched:')) {
      const itemId = data.slice('p:sched:'.length);
      const item = await store.getById(itemId);
      if (!item) return { ok: true, action: 'promo_not_found' };
      if (isItemActivelyLocked(item)) return { ok: true, action: 'p:locked_in_flight' };
      if (item.status === 'published') {
        await tg.sendMessage(chatId, `✅ โพสต์นี้ถูกโพสต์ลง X ไปแล้วครับ:\n${item.x_post_url || ''}`, menuKeyboard());
        return { ok: true, action: 'p:already_published' };
      }
      if (item.status !== 'pending' || item.kind !== 'promo_x' || item.x_post_id || item.x_post_url ||
          item.meta?.card_type === 'pricing_approval') return { ok: false, action: 'p:sched_not_eligible' };
      if ((await checkSystemPaused(store)).paused) return { ok: false, action: 'p:sched_blocked_paused' };
      if (!fitsPromoCaption(item, item.caption_text)) return { ok: false, action: 'p:sched_invalid_caption' };
      const slot = XPublisher.nextBangkokPrimeSlot(now);
      await GrowthStore.persist(store, item, {
        status: 'scheduled',
        scheduled_for: slot.iso,
        meta: withMetaPatch(item.meta, 'APPROVED_FOR_SCHEDULE', {
          lifecycle_state: 'APPROVED',
          approved_at: now.toISOString()
        })
      });
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(
        chatId,
        `⏰ ตั้งคิวโพสต์ลง X เรียบร้อย!\n🎤 ${item.event_name}\n🕒 กำหนดโพสต์: ${slot.label_th}\n(ระบบจะตรวจสต็อกและราคาซ้ำก่อนโพสต์อัตโนมัติ และส่งลิงก์กลับมาให้ตรวจครับ)`,
        menuKeyboard()
      );
      return { ok: true, action: 'p:sched', item_id: item.id, scheduled_for: slot.iso };
    }
    if (data.startsWith('p:post:')) {
      const pauseState = await checkSystemPaused(store, { failClosed: true });
      if (pauseState.paused) {
        await tg.sendMessage(chatId, '⏸️ ระบบอยู่ในโหมด Emergency Pause (หรือไม่สามารถตรวจสถานะ Pause ได้) — กด /resume ก่อนโพสต์ลง X ครับ', menuKeyboard());
        return { ok: false, action: 'paused_block' };
      }
      const itemId = data.slice('p:post:'.length);
      const item = await store.getById(itemId);
      if (!item) return { ok: true, action: 'promo_not_found' };
      if (item.status === 'published' && item.x_post_url) {
        await tg.sendMessage(chatId, `✅ โพสต์นี้ถูกโพสต์ลง X ไปแล้วครับ:\n${item.x_post_url}`);
        return { ok: true, action: 'p:post_already_published', post_url: item.x_post_url };
      }

      if (item.kind !== 'promo_x' || item.meta?.card_type === 'pricing_approval' || item.x_post_id || item.x_post_url ||
          !fitsPromoCaption(item, item.caption_text)) return { ok:false, action:'p:post_not_eligible' };
      const claimed = await claimItemExecution(store, item, ['pending', 'scheduled'], 'REVALIDATING');
      if (!claimed) {
        return { ok: true, action: 'p:duplicate_callback_fenced', item_id: item.id };
      }

      let recheck;
      try {
        recheck = await revalidatePromoItemBeforePublish(claimed, {
          env,
          now,
          readValuesBatchFn: options.readValuesBatchFn,
          readValuesFn: options.readValuesFn
        });
      } catch (revalErr) {
        const errMsg = 'LIVE_DATA_UNAVAILABLE';
        await GrowthStore.persist(store, claimed, {
          error_message: `REVALIDATION_READ_ERROR: ${errMsg}`,
          meta: withMetaPatch(claimed.meta, 'REVALIDATION_TRANSIENT_ERROR', {
            executing_lock: null,
            lifecycle_state: item.status === 'scheduled' ? 'APPROVED' : 'PENDING_APPROVAL'
          })
        });
        await tg.sendMessage(chatId, `⚠️ ระบบไม่สามารถตรวจสต็อกหน้าร้านล่าสุดได้ชั่วคราว (${errMsg}) กรุณาลองกดโพสต์ใหม่อีกครั้งครับ`, menuKeyboard());
        return { ok: false, action: 'p:revalidation_read_error', error: errMsg };
      }

      if (!recheck.ok) {
        const isPriceDrift = recheck.code === 'PRICE_CHANGED';
        await GrowthStore.persist(store, claimed, {
          status: isPriceDrift || recheck.code === 'CALENDAR_REVIEW_REQUIRED' ? 'pending' : 'skipped',
          scheduled_for: null, telegram_message_id: null,
          min_price: isPriceDrift ? recheck.new_price : item.min_price,
          error_message: `REVALIDATION_${recheck.code}`,
          meta: withMetaPatch(claimed.meta, 'REVALIDATION_BLOCKED', {
            executing_lock: null,
            lifecycle_state: 'CONFLICT',
            conflict_code: recheck.code,
            conflict_reason: recheck.reason
          })
        });
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        await tg.sendMessage(
          chatId,
          `⚠️ ระงับการโพสต์ลง X เพื่อป้องกันข้อมูลคลาดเคลื่อน:\n• เหตุผล: ${recheck.reason}\n${isPriceDrift ? 'กรุณากด /promo เพื่อสร้างการ์ดราคาใหม่ก่อนอนุมัติครับ' : ''}`,
          menuKeyboard()
        );
        return { ok: false, action: 'p:revalidation_conflict', code: recheck.code };
      }

      const receiptGuard = createReceiptGuard(store, claimed, env);
      let persisting = false;
      try {
        const isCalendar = Boolean(item.meta && item.meta.card_type === 'weekly_calendar');
        const liveCand = recheck.live || null;
        const freshCalEvents = recheck.calendar_events;
        const captionToPost = item.caption_text;
        const pngBuffer = isCalendar
          ? await renderWeeklyPngFn({
              events: freshCalEvents,
              lang: item.lang || 'th'
            })
          : await renderPngFn({
              eventId: item.event_id,
              posterUrl: item.poster_url || '',
              eventName: item.event_name,
              eventDate: formatDateDisplay(item.event_date),
              venue: item.venue || 'Bangkok',
              minPrice: Number((liveCand && liveCand.min_price) || item.min_price) || 0,
              phones: liveCand ? candidatePhones(liveCand) : candidatePhones(item),
              lenses: liveCand ? candidateLenses(liveCand) : candidateLenses(item),
              daysAway: liveCand ? liveCand.days_away : (item.meta && item.meta.days_away),
              openPackages: Array.isArray((liveCand && liveCand.open_packages) || (item.meta && item.meta.open_packages))
                ? ((liveCand && liveCand.open_packages) || item.meta.open_packages)
                : [],
              templateStyle: text(item.meta && item.meta.template_style) || 'canva',
              lang: item.lang || 'th',
              env,
              fetchImpl
            });
        await GrowthStore.assertClaimCurrent(store, claimed);
        const pub = await publishXFn({ caption: captionToPost, pngBuffer, env, fetchImpl, ...receiptGuard.hooks });
        if (!GrowthStore.validXReceipt(pub) || !receiptGuard.matches(pub)) throw new Error('X_RECEIPT_INVALID');
        persisting = true;
        await GrowthStore.persist(store, claimed, {
          status: 'published',
          caption_text: captionToPost,
          x_post_id: pub.post_id,
          x_post_url: pub.post_url,
          error_message: null,
          meta: withMetaPatch(claimed.meta, 'X_PUBLISHED_VERIFIED', {
            executing_lock: null,
            lifecycle_state: 'COMPLETED',
            media_attached: Boolean(pub.media_attached),
            ...receiptGuard.successMeta(pub)
          })
        });
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        const mediaNote = pub.media_attached
          ? '🖼️ แนบรูป Promo Card สำเร็จ'
          : '🔗 แสดงภาพโปสเตอร์ผ่านการ์ด OG ลิงก์ /event/... (บัญชี X ยังไม่เปิดสิทธิ์ media.write)';
        const notified = await notifyOwner(tg, chatId, `🚀 โพสต์ลง X (@KK_PhoneRental) สำเร็จแล้ว!\n${mediaNote}\n🔗 ${pub.post_url}`, menuKeyboard());
        return { ok: true, notification_confirmed: notified, action: 'p:post', post_id: pub.post_id, post_url: pub.post_url, media_attached: pub.media_attached };
      } catch (err) {
        if (!persisting) await GrowthStore.markUnconfirmed(store, claimed, 'X_PUBLISH_UNCONFIRMED', receiptGuard.failureMeta(err)).catch(() => null);
        await tg.sendMessage(chatId, '⚠️ ยังยืนยันผลไม่ได้ กรุณาตรวจหลังบ้านก่อนดำเนินการต่อ ห้ามสั่งซ้ำ', menuKeyboard()).catch(() => {});
        return { ok: false, action: 'p:post_unconfirmed', reconciliation_required: true };
      }
    }
    if (data.startsWith('p:skip:')) {
      const itemId = data.slice('p:skip:'.length);
      const existing = await store.getById(itemId);
      if (isItemActivelyLocked(existing)) return { ok: true, action: 'p:locked_in_flight' };
      if (existing && existing.status === 'published') return { ok: true, action: 'p:already_published' };
      await GrowthStore.persist(store, existing, {
        status: 'skipped',
        meta: withMetaPatch(existing && existing.meta, 'OWNER_REJECTED', { lifecycle_state: 'REJECTED' })
      });
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(chatId, '👌 ข้ามโพสต์นี้เรียบร้อยครับ', menuKeyboard());
      return { ok: true, action: 'p:skip', item_id: itemId };
    }

    // Event scanner approval actions: s:<approve|force|skip>:<id>
    if (approvingEvent) {
      const pauseState = await checkSystemPaused(store, { failClosed: true });
      if (pauseState.paused) {
        await tg.sendMessage(chatId, '⏸️ ระบบอยู่ในโหมด Emergency Pause (หรือไม่สามารถตรวจสถานะ Pause ได้) — กด /resume ก่อนอนุมัติเพิ่มงานขึ้นเว็บครับ', menuKeyboard());
        return { ok: false, action: 'paused_block' };
      }
      const isForce = data.startsWith('s:force:');
      const itemId = data.slice(isForce ? 's:force:'.length : 's:approve:'.length);
      const item = await store.getById(itemId);
      if (!item || item.kind !== 'scan_event') return { ok: true, action: 'scan_not_found' };
      if (item.status === 'published' && item.published_event_id) {
        await tg.sendMessage(chatId, `✅ งานนี้ขึ้นหน้าเว็บไปแล้วครับ:\n${eventOrigin}/event/${encodeURIComponent(item.published_event_id)}`);
        return { ok: true, action: 's:already_published', event_id: item.published_event_id };
      }

      if (item.kind !== 'scan_event' || item.status !== 'pending') {
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        await tg.sendMessage(chatId, 'การ์ดนี้ไม่อยู่ในคิวอนุมัติแล้วครับ', menuKeyboard()).catch(() => {});
        return { ok: true, action: 's:closed_card' };
      }

      if (item.meta?.scan_delivery_attempt) {
        await tg.sendMessage(chatId, 'ระบบกำลังตรวจการส่งการ์ดนี้ ยังไม่เปิดงานขึ้นเว็บครับ', menuKeyboard());
        return { ok: true, action: 's:delivery_reconciling' };
      }

      // Require authoritative source reads before either Approve or Force can write.
      let govCtx;
      try {
        govCtx = await fetchGovernanceContext({
          env, readValuesFn: options.readValuesFn, readValuesBatchFn: options.readValuesBatchFn
        });
        if (!govCtx.catalogVerified) throw new Error('SCAN_CATALOG_UNVERIFIED');
      } catch (govErr) {
        const errMsg = text(govErr?.message).slice(0, 200);
        await tg.sendMessage(chatId, '⚠️ ตรวจข้อมูลหน้าร้านและ Booking ไม่ได้ จึงยังไม่เปิดงานครับ', menuKeyboard());
        return { ok: false, action: 's:governance_read_failed', error: errMsg };
      }

      const fp = normalizeEventFingerprint(item.event_name, item.event_date);
      const hold = govCtx ? scanHoldReason(item, govCtx, bangkokDateKey(now, 0)) : '';
      if (govCtx && (govCtx.ownerLocked.has(fp) || hold === 'OWNER_VISIBILITY_LOCKED')) {
        if (typeof store.skipScanIfIdle === 'function') {
          await store.skipScanIfIdle(item, 'BLOCKED_BY_OWNER_LOCK', 'OWNER_VISIBILITY_LOCKED');
        } else {
          await GrowthStore.persist(store, item, {
            status: 'skipped',
            error_message: 'OWNER_VISIBILITY_LOCKED',
            meta: withMetaPatch(item.meta, 'BLOCKED_BY_OWNER_LOCK', { lifecycle_state: 'CONFLICT' })
          });
        }
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        await tg.sendMessage(chatId, `🔒 ระงับการเปิดงาน "${item.event_name}" เนื่องจากตรงกับงานที่เจ้าของสั่งปิด/ซ่อนไว้ (Owner Lock)`, menuKeyboard());
        return { ok: false, action: 's:owner_locked_conflict' };
      }

      if (hold === 'EVENT_ALREADY_CATALOGUED' || hold === 'SCAN_DATE_PASSED') {
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        await tg.sendMessage(chatId, hold === 'EVENT_ALREADY_CATALOGUED'
          ? 'งานนี้มีในรายการของร้านแล้ว ไม่ต้องอนุมัติซ้ำครับ'
          : 'วันที่จัดงานผ่านไปแล้ว ระบบไม่ได้เปิดงานขึ้นหน้าร้านครับ', menuKeyboard());
        return { ok: true, action: 's:obsolete_card', reason: hold };
      }

      if (typeof store.listQueue === 'function') {
        const scanRows = await store.listQueue({ kind: 'scan_event', status: 'pending', eventDate: normalizeDateKey(item.event_date), limit: 100 });
        const unique = uniquePendingScans([...new Map([...scanRows, item].map(row => [row.id, row])).values()],
          govCtx, bangkokDateKey(now, 0));
        if (!unique.some(row => row.id === item.id)) {
          if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
          await tg.sendMessage(chatId, 'การ์ดนี้ซ้ำ ใช้การ์ดเดิมของงานนี้ได้เลยครับ', menuKeyboard());
          return { ok: true, action: 's:duplicate_alias_card' };
        }
      }

      if (!govCtx.bookingsVerified) {
        await tg.sendMessage(chatId, '⚠️ ตรวจข้อมูล Booking ไม่ครบ จึงยังไม่เปิดงานครับ', menuKeyboard());
        return { ok: false, action: 's:governance_read_failed', error: 'SCAN_BOOKING_UNVERIFIED' };
      }
      const liveBookingCount = (govCtx && govCtx.bookingCountsByDate.get(normalizeDateKey(item.event_date))) ||
        Number(item.meta && item.meta.active_bookings_on_date) || 0;
      const hasBookingConflict = liveBookingCount > 0 || Boolean(item.meta && item.meta.booking_conflict);
      if (hasBookingConflict && !isForce) {
        await tg.sendMessage(
          chatId,
          `⚠️ ตรวจพบ Booking ในวันงาน (${formatDateDisplay(item.event_date)}) จำนวน ${liveBookingCount || 1} คิว\nต้องการยืนยันเปิดงาน "${item.event_name}" บนหน้าเว็บหรือไม่?`,
          scanConflictConfirmKeyboard(item.id)
        );
        return { ok: true, action: 's:booking_conflict_confirm_required', item_id: item.id };
      }

      const claimed = await claimItemExecution(store, item, ['pending'], 'EXECUTING');
      if (!claimed) {
        return { ok: true, action: 's:duplicate_callback_fenced', item_id: item.id };
      }

      let persisting = false;
      let stage = 'GAS_POSTER_UPLOAD_UNCONFIRMED';
      try {
        await GrowthStore.assertClaimCurrent(store, claimed);
        const rawPosterUrl = text(item.poster_url);
        let finalPosterUrl = rawPosterUrl;
        let posterMirror = null;
        const rawDriveKind = driveUrlKind(rawPosterUrl);
        if (rawDriveKind === 'folder' || rawDriveKind === 'invalid') {
          // Code.gs rejects Drive folder / non-file links; publish without poster instead of failing the event.
          finalPosterUrl = '';
          posterMirror = { ok: false, skipped: false, poster_url: '', reason: rawDriveKind === 'folder' ? 'DRIVE_FOLDER_NOT_POSTER' : 'DRIVE_URL_NOT_FILE' };
        } else if (rawPosterUrl && rawDriveKind !== 'file' && typeof mirrorPosterFn === 'function') {
          posterMirror = await Promise.resolve(mirrorPosterFn(
            { posterUrl: rawPosterUrl, eventName: item.event_name, eventDate: item.event_date },
            { env, fetchImpl, loadPosterBufferFn }
          ));
          // After uploadPoster is attempted, any missing, partial or conflicting
          // receipt must stop the chain. Only a pre-dispatch miss can fall back.
          if (!posterMirror || posterMirror.mutation_outcome_uncertain === true ||
              (posterMirror.ok === true
                ? !isStrictDrivePosterUrl(posterMirror.poster_url) ||
                  posterMirror.file_id !== new URL(posterMirror.poster_url).searchParams.get('id')
                : posterMirror.upload_dispatched !== false)) {
            throw new Error('GAS_POSTER_UPLOAD_UNCONFIRMED');
          }
        }
        stage = 'GAS_CREATE_EVENT_UNCONFIRMED';
        const posterMirrored = Boolean(posterMirror && posterMirror.ok && isStrictDrivePosterUrl(posterMirror.poster_url));
        if (posterMirrored) finalPosterUrl = posterMirror.poster_url;
        await GrowthStore.assertClaimCurrent(store, claimed);
        const created = await createEventFn({
          event_name: item.event_name,
          event_date: item.event_date,
          venue: item.venue,
          poster_url: finalPosterUrl,
          source_url: item.meta && item.meta.source_url
        }, { env, fetchImpl });
        const newEventId = created.event_id;
        if (created.ok !== true || !/^EVT-[A-Z0-9-]+$/i.test(newEventId)) throw new Error('GAS_EVENT_ID_MISSING');

        // Post-write readback verification when Core reader is configured
        let readbackVerified = null;
        if (govCtx) {
          const postCtx = await fetchGovernanceContext({
            env,
            readValuesFn: options.readValuesFn,
            readValuesBatchFn: options.readValuesBatchFn
          }).catch(() => null);
          if (postCtx) {
            readbackVerified = postCtx.eventIds.has(newEventId);
          }
          if (!readbackVerified) throw new Error('GAS_EVENT_READBACK_UNVERIFIED');
        }

        const mirrorPatch = posterMirrored
          ? {
              poster_mirrored_to_drive: true,
              poster_mirrored_drive_file_id: posterMirror.file_id || '',
              poster_original_url: rawPosterUrl
            }
          : (posterMirror && !posterMirror.skipped
              ? {
                  poster_mirrored_to_drive: false,
                  poster_mirror_warning: scrubSecret(posterMirror.reason, env.KK_ADMIN_API_KEY).slice(0, 160)
                }
              : {});
        persisting = true;
        await GrowthStore.persist(store, claimed, {
          status: 'published',
          published_event_id: newEventId,
          poster_url: finalPosterUrl,
          error_message: null,
          meta: withMetaPatch(claimed.meta, 'GAS_CREATE_EVENT_COMPLETED', Object.assign({
            executing_lock: null,
            lifecycle_state: 'COMPLETED',
            verified_readback: readbackVerified,
            force_approved_over_booking: Boolean(hasBookingConflict && isForce)
          }, mirrorPatch))
        });
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        const link = newEventId ? `${eventOrigin}/event/${encodeURIComponent(newEventId)}` : `${eventOrigin}/`;
        const kb = newEventId
          ? { inline_keyboard: [[{ text: '🎨 ทำรูปโพสต์งานนี้ลง X เลย', callback_data: `p:event:${newEventId}` }]] }
          : menuKeyboard();
        const readbackLine = readbackVerified === true ? '\n🔍 Readback 01_Events: VERIFIED' : '';
        const posterLine = posterMirrored
          ? '\n🖼️ โปสเตอร์: บันทึกลง Google Drive (KK Phone Rental Posters) แล้ว'
          : (posterMirror && !posterMirror.skipped
              ? (finalPosterUrl
                  ? '\n🖼️ โปสเตอร์: ใช้ลิงก์ต้นทางชั่วคราว (อัปโหลดลง Drive ไม่สำเร็จ)'
                  : '\n🖼️ โปสเตอร์: ลิงก์เดิมเป็นโฟลเดอร์/ไม่ใช่ไฟล์รูป — เปิดงานแบบไม่มีโปสเตอร์ กรุณาอัปโหลดโปสเตอร์ในหลังบ้าน')
              : '');
        const notified = await notifyOwner(tg,
          chatId,
          `✅ อนุมัติขึ้นหน้าเว็บเรียบร้อย!\n🎤 ${item.event_name}\n📅 ${formatDateDisplay(item.event_date)}\n🆔 ${newEventId || '(บันทึกใน 01_Events แล้ว)'}${posterLine}${readbackLine}\n🔗 ${link}`,
          kb
        );
        return {
          ok: true, notification_confirmed: notified,
          action: 's:approve',
          event_id: newEventId,
          poster_url: finalPosterUrl,
          poster_mirrored: posterMirrored,
          readback_verified: readbackVerified
        };
      } catch (err) {
        if (!persisting) await GrowthStore.markUnconfirmed(store, claimed, stage).catch(() => null);
        await tg.sendMessage(chatId, '⚠️ ยังยืนยันผลไม่ได้ กรุณาตรวจหลังบ้านก่อนดำเนินการต่อ ห้ามสั่งซ้ำ', menuKeyboard()).catch(() => {});
        return { ok: false, action: 's:approve_unconfirmed', reconciliation_required: true };
      }
    }
    if (data.startsWith('s:skip:')) {
      const itemId = data.slice('s:skip:'.length);
      const existing = await store.getById(itemId);
      if (existing?.kind !== 'scan_event' || existing.status !== 'pending') return { ok: true, action: 's:closed_card' };
      if (isItemActivelyLocked(existing) || existing.meta?.scan_delivery_attempt) return { ok: true, action: 's:locked_in_flight' };
      const skipped = typeof store.skipScanIfIdle === 'function'
        ? await store.skipScanIfIdle(existing, 'OWNER_REJECTED_SCAN')
        : await GrowthStore.persist(store, existing, {
          status: 'skipped', meta: withMetaPatch(existing.meta, 'OWNER_REJECTED_SCAN', { lifecycle_state: 'REJECTED' })
        });
      if (!skipped) return { ok: true, action: 's:locked_in_flight' };
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(chatId, '👌 ข้ามงานนี้แล้ว (ระบบจะไม่แจ้งซ้ำ)', menuKeyboard());
      return { ok: true, action: 's:skip', item_id: itemId };
    }

    // Pricing approval actions: prc:<approve|skip>:<id>
    if (data.startsWith('prc:approve:')) {
      const pauseState = await checkSystemPaused(store, { failClosed: true });
      if (pauseState.paused) {
        await tg.sendMessage(chatId, '⏸️ ระบบอยู่ในโหมด Emergency Pause — กด /resume ก่อนอนุมัติปรับราคาครับ', menuKeyboard());
        return { ok: false, action: 'paused_block' };
      }
      const itemId = data.slice('prc:approve:'.length);
      const item = await store.getById(itemId);
      if (!item || !(item.meta && item.meta.card_type === 'pricing_approval')) {
        return { ok: true, action: 'pricing_not_found' };
      }
      if (item.status === 'published') {
        await tg.sendMessage(chatId, '✅ รายการปรับราคานี้ดำเนินการเสร็จแล้วครับ', menuKeyboard());
        return { ok: true, action: 'prc:already_applied' };
      }

      // Fail-closed Owner Lock & existing 04_Event_Overrides check (reader is mandatory!)
      const hasGovReader = typeof options.readValuesFn === 'function' ||
        typeof options.readValuesBatchFn === 'function' ||
        CorePrivacy.state(env).configured;
      if (!hasGovReader) {
        await tg.sendMessage(chatId, '⚠️ ระบบระงับการปรับราคาชั่วคราว เนื่องจากยังไม่ได้ตั้งค่า Core Reader สำหรับตรวจ Owner Lock ล่าสุดครับ', menuKeyboard());
        return { ok: false, action: 'prc:owner_lock_reader_unconfigured' };
      }
      let govCtx;
      try {
        govCtx = await fetchGovernanceContext({
          env,
          readValuesFn: options.readValuesFn,
          readValuesBatchFn: options.readValuesBatchFn,
          includeOverrides: true
        });
      } catch (govErr) {
        const errMsg = text(govErr && govErr.message).slice(0, 180);
        await tg.sendMessage(chatId, `⚠️ ไม่สามารถตรวจสถานะ Owner Lock ล่าสุดได้ (${errMsg}) กรุณาลองอีกครั้งครับ`, menuKeyboard());
        return { ok: false, action: 'prc:governance_read_failed', error: errMsg };
      }
      if (govCtx.ownerLocked.has(item.event_id) || govCtx.ownerLocked.has(normalizeEventFingerprint(item.event_name, item.event_date))) {
        await GrowthStore.persist(store, item, {
          status: 'skipped',
          error_message: 'OWNER_VISIBILITY_LOCKED',
          meta: withMetaPatch(item.meta, 'PRICING_BLOCKED_BY_OWNER_LOCK', { lifecycle_state: 'CONFLICT' })
        });
        await tg.sendMessage(chatId, `🔒 ระงับการปรับราคาเนื่องจากงาน "${item.event_name}" ติด Owner Lock`, menuKeyboard());
        return { ok: false, action: 'prc:owner_locked' };
      }

      const claimed = await claimItemExecution(store, item, ['pending'], 'EXECUTING');
      if (!claimed) return { ok: true, action: 'prc:duplicate_callback_fenced' };

      const templateId = text(item.meta && item.meta.template_id) || 'TPL-VIVO-X500-PRO-MAX-PHONE';
      const targetPrice = Math.round(Number(item.min_price || (item.meta && item.meta.recommended_price)));
      const existingOv = govCtx.overridesByKey && govCtx.overridesByKey.get(`${item.event_id}|${templateId}`);
      const overridePayload = {
        event_id: item.event_id,
        template_id: templateId,
        override_price: targetPrice,
        override_note: 'Approved via Telegram Pricing Card'
      };
      if (existingOv) {
        if (text(existingOv.active_override) !== '') {
          overridePayload.active_override = text(existingOv.active_override).toUpperCase() === 'TRUE';
        }
        if (text(existingOv.sort_order_override) !== '') {
          overridePayload.sort_order_override = Number(existingOv.sort_order_override);
        }
        if (text(existingOv.use_case_override) !== '') {
          overridePayload.use_case_override = text(existingOv.use_case_override);
        }
      }
      let persisting = false;
      try {
        await GrowthStore.assertClaimCurrent(store, claimed);
        const applied = await upsertOverrideFn(overridePayload, { env, fetchImpl });
        if (!applied?.ok || applied.event_id !== item.event_id || applied.template_id !== templateId ||
            applied.override_price !== targetPrice) throw new Error('OVERRIDE_ACK_INVALID');
        persisting = true;
        await GrowthStore.persist(store, claimed, {
          status: 'published',
          error_message: null,
          meta: withMetaPatch(claimed.meta, 'PRICING_OVERRIDE_COMPLETED', {
            executing_lock: null,
            lifecycle_state: 'COMPLETED',
            applied_price: applied.override_price
          })
        });
        if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
        const notified = await notifyOwner(tg,
          chatId,
          `✅ อัปเดตราคาหน้าเว็บสำเร็จ! (ไม่กระทบราคา Booking ลูกค้าเดิม)\n🎤 ${item.event_name}\n📦 ${templateId} → ${applied.override_price.toLocaleString('en-US')}฿`,
          menuKeyboard()
        );
        return { ok: true, notification_confirmed: notified, action: 'prc:approve', event_id: item.event_id, template_id: templateId, override_price: applied.override_price };
      } catch (err) {
        if (!persisting) await GrowthStore.markUnconfirmed(store, claimed, 'PRICING_OVERRIDE_UNCONFIRMED').catch(() => null);
        await tg.sendMessage(chatId, '⚠️ ยังยืนยันผลไม่ได้ กรุณาตรวจหลังบ้านก่อนดำเนินการต่อ ห้ามสั่งซ้ำ', menuKeyboard()).catch(() => {});
        return { ok: false, action: 'prc:approve_unconfirmed', reconciliation_required: true };
      }
    }
    if (data.startsWith('prc:skip:')) {
      const itemId = data.slice('prc:skip:'.length);
      const existing = await store.getById(itemId);
      if (isItemActivelyLocked(existing) || (existing && existing.status === 'published')) {
        return { ok: true, action: 'prc:not_editable' };
      }
      await GrowthStore.persist(store, existing, {
        status: 'skipped',
        meta: withMetaPatch(existing && existing.meta, 'OWNER_REJECTED_PRICING', { lifecycle_state: 'REJECTED' })
      });
      if (messageId) await tg.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {});
      await tg.sendMessage(chatId, '👌 คงราคาเดิมไว้เรียบร้อยครับ', menuKeyboard());
      return { ok: true, action: 'prc:skip', item_id: itemId };
    }
    return { ok: true, ignored: 'UNKNOWN_CALLBACK' };
  }

  // 2) Message / command / Reply-to-photo caption edit / Thai Natural Language Intents
  const msg = update && update.message;
  if (!msg || !msg.chat) return { ok: true, ignored: 'NO_MESSAGE' };
  const chatId = msg.chat.id;
  if (!isOwnerChat(chatId, env)) {
    return { ok: true, ignored: 'NON_OWNER_MESSAGE' };
  }
  const rawText = text(msg.text);

  // Reply-to-card custom caption edit OR numeric price override edit!
  if (msg.reply_to_message && rawText && !rawText.startsWith('/')) {
    const target = await store.findByTelegramMessage(chatId, msg.reply_to_message.message_id);
    if (target && target.kind === 'promo_x' && (target.status !== 'pending' || isItemActivelyLocked(target))) {
      return { ok: true, action: 'promo_not_editable' };
    }
    if (target && target.kind === 'promo_x') {
      if (target.meta && target.meta.card_type === 'pricing_approval') {
        const numTokens = rawText.replace(/,/g, '').match(/\d+/g) || [];
        const newPrice = numTokens.length === 1 ? Number(numTokens[0]) : NaN;
        if (!Number.isFinite(newPrice) || newPrice < 300 || newPrice > 5000) {
          await tg.sendMessage(chatId, '⚠️ กรุณาตอบกลับเป็นตัวเลขราคา 300–5,000 บาทเพียงค่าเดียว (เช่น 1190) ครับ');
          return { ok: false, action: 'pricing_reply_invalid' };
        }
        await GrowthStore.persist(store, target, {
          min_price: newPrice,
          meta: withMetaPatch(target.meta, 'OWNER_EDITED_PRICE', {
            recommended_price: newPrice,
            lifecycle_state: 'PENDING_APPROVAL'
          })
        });
        await tg.sendMessage(
          chatId,
          `✏️ ปรับราคาที่จะอนุมัติสำหรับ "${target.event_name}" เป็น ${newPrice.toLocaleString('en-US')}฿\n(สุทธิลูกค้าใหม่: ${(newPrice - 40).toLocaleString('en-US')}฿ | ลูกค้าเก่ามีรีวิว: ${(newPrice - 100).toLocaleString('en-US')}฿)\nกดยืนยันด้านล่างเพื่อบันทึกขึ้นเว็บ:`,
          pricingApprovalKeyboard(target.id)
        );
        return { ok: true, action: 'reply_price_updated', item_id: target.id, override_price: newPrice };
      }

      if (!fitsPromoCaption(target, rawText)) {
        await tg.sendMessage(chatId, '⚠️ แคปชันยาวเกินกำหนด กรุณาย่อข้อความแล้วส่งใหม่');
        return { ok:false, action:'reply_caption_invalid' };
      }
      await GrowthStore.persist(store, target, {
        caption_text: rawText,
        meta: withMetaPatch(target.meta, 'OWNER_REPLY_CAPTION_EDITED', {
          owner_custom_caption: true,
          lifecycle_state: 'PENDING_APPROVAL'
        })
      });
      const isCalendar = Boolean(target.meta && target.meta.card_type === 'weekly_calendar');
      const capLimit = isCalendar ? 280 : 1024;
      await tg.sendMessage(
        chatId,
        `✏️ อัปเดตแคปชันให้แล้วครับ (ความยาว X ~${XPublisher.estimateXWeightedLength(rawText)}/${capLimit}):\n\n${rawText}\n\nกดยืนยันโพสต์ด้านล่างได้เลย:`,
        promoKeyboard(target.id, 1, { isCalendar })
      );
      return { ok: true, action: 'reply_caption_updated', item_id: target.id };
    }
  }

  const cmd = rawText.split(/\s+/)[0].toLowerCase().replace(/@[a-z0-9_]+$/i, '');
  const cmdArg = rawText.startsWith('/') ? text(rawText.slice(rawText.split(/\s+/)[0].length)) : extractNaturalSearchArg(rawText);
  const nlIntent = parseOwnerNaturalIntent(rawText);

  if (cmd === '/pause' || nlIntent === 'pause') {
    if (typeof store.setPauseState === 'function') {
      await store.setPauseState({ paused: true, actor: `telegram:${chatId}`, reason: 'owner_command' });
    }
    await tg.sendMessage(
      chatId,
      '⏸️ เปิดโหมด Emergency Pause เรียบร้อย: ระบบหยุดส่งโพสต์อัตโนมัติและหยุดเขียนข้อมูลชั่วคราว (คิวรออนุมัติยังคงปลอดภัย กด /resume เพื่อทำงานต่อ)',
      menuKeyboard()
    );
    return { ok: true, action: 'cmd:pause', paused: true };
  }
  if (cmd === '/resume' || nlIntent === 'resume') {
    if (typeof store.setPauseState === 'function') {
      await store.setPauseState({ paused: false, actor: `telegram:${chatId}`, reason: 'owner_command' });
    }
    await tg.sendMessage(chatId, '▶️ ยกเลิก Emergency Pause แล้ว: ระบบกลับมาทำงานตามปกติครับ', menuKeyboard());
    return { ok: true, action: 'cmd:resume', paused: false };
  }
  if (cmd === '/status' || cmd === '/health' || nlIntent === 'status') {
    return sendOwnerStatusReport({ chatId, store, tg, checkXFn, env, fetchImpl });
  }
  if (cmd === '/calendar' || nlIntent === 'calendar') {
    return sendWeeklyCalendarPreview({ chatId, store, tg, env, now, readValuesBatchFn: options.readValuesBatchFn, renderWeeklyPngFn });
  }
  if (cmd === '/pricing' || cmd === '/competitors' || nlIntent === 'pricing') {
    return sendPricingApprovalCard({
      chatId,
      searchQuery: cmdArg,
      store,
      tg,
      env,
      now,
      readValuesBatchFn: options.readValuesBatchFn,
      competitorScanFn: options.competitorScanFn
    });
  }
  if (cmd === '/revenue' || cmd === '/report' || nlIntent === 'revenue') {
    return sendOwnerRevenueAndProfitReport({
      chatId,
      tg,
      env,
      now,
      digestReadValuesBatchFn: options.digestReadValuesBatchFn,
      readValuesBatchFn: options.readValuesBatchFn
    });
  }
  if (cmd === '/promo' || cmd === '/content' || cmd === '/images' || cmd === '/posts' || nlIntent === 'promo') {
    return handlePromoPick({
      chatId,
      index: 0,
      searchQuery: cmdArg,
      store,
      tg,
      env,
      now,
      fetchImpl,
      readValuesBatchFn: options.readValuesBatchFn,
      renderPngFn
    });
  }
  if (cmd === '/schedule' || cmd === '/plan' || nlIntent === 'plan') {
    return sendOwnerPostingPlan({ chatId, store, tg, env, now, readValuesBatchFn: options.readValuesBatchFn });
  }
  if (cmd === '/bookings' || cmd === '/risk' || nlIntent === 'bookings') {
    const dateQuery = extractBookingDateQuery(rawText, now);
    return sendOwnerBookingsSummary({
      chatId,
      chatType: text(msg.chat && msg.chat.type) || 'private',
      dateQuery,
      tg,
      env,
      now,
      readValuesBatchFn: options.readValuesBatchFn
    });
  }
  if (cmd === '/inventory' || cmd === '/drive' || nlIntent === 'inventory') {
    return sendOwnerInventoryAndDriveSummary({ chatId, tg, env, now, readValuesBatchFn: options.readValuesBatchFn });
  }
  if (cmd === '/scans' || cmd === '/events' || cmd === '/scan' || cmd === '/ultradeep' || nlIntent === 'scans') {
    return sendPendingScanSummary({ chatId, tg, store, env, now, readValuesFn: options.readValuesFn,
      readValuesBatchFn: options.readValuesBatchFn, action: 'cmd:scans' });
  }
  if (cmd === '/xauth') {
    const authUrl = XTokenStore.buildOwnerAuthStartUrl({ env, now, ttlSeconds: 900 });
    if (!authUrl) {
      await tg.sendMessage(chatId, '⚠️ ยังไม่ได้ตั้งค่า KK_X_CLIENT_SECRET หรือ KK_OWNER_TELEGRAM_CHAT_ID บน Vercel ครับ', menuKeyboard());
      return { ok: false, action: 'cmd:xauth_unconfigured' };
    }
    await tg.sendMessage(
      chatId,
      [
        '🔗 เชื่อมต่อบัญชี X (@KK_PhoneRental) ใหม่',
        '1) กดปุ่มด้านล่างแล้วกด "Authorize app" ในหน้า X',
        '2) ระบบจะเข้ารหัสและเก็บ Token ถาวรในฐานข้อมูล + หมุน Refresh Token อัตโนมัติทุกครั้ง (ไม่หมดอายุซ้ำ)',
        `3) ลิงก์นี้ใช้ได้เฉพาะคุณและหมดอายุใน 15 นาที`,
        `Callback URI: ${XTokenStore.CALLBACK_URL}`
      ].join('\n'),
      xAuthKeyboard(env, now)
    );
    return { ok: true, action: 'cmd:xauth' };
  }
  if (cmd === '/xstatus') {
    const st = await checkXFn({ env, fetchImpl });
    const reply = st.ok
      ? `✅ ${isBufferConfigured(env) ? 'Buffer' : 'X OAuth Token'} พร้อมโพสต์!\nบัญชี: @${st.username} (${st.name})${st.source ? `\nแหล่งเก็บ: ${st.source}` : ''}${st.scope ? `\nสิทธิ์: ${st.scope}` : ''}`
      : `⚠️ ${isBufferConfigured(env) ? 'Buffer' : 'X OAuth Token'} ยังไม่พร้อม: ${st.code}\nรายละเอียด: ${st.error}${isBufferConfigured(env) ? '\nตรวจสอบ Buffer API key และ X channel' : '\n\nกดปุ่มด้านล่างเพื่อเชื่อมต่อบัญชี X ใหม่ (1 คลิก):'}`;
    await tg.sendMessage(chatId, reply, st.ok || isBufferConfigured(env) ? menuKeyboard() : xAuthKeyboard(env, now));
    return { ok: true, action: 'cmd:xstatus', x_ok: st.ok };
  }
  if (cmd === '/queue' || cmd === '/approvals' || nlIntent === 'queue') {
    const scheduled = await store.listQueue({ kind: 'promo_x', status: 'scheduled', limit: 10 });
    const rawPendingScans = await store.listQueue({ kind: 'scan_event', status: 'pending', limit: 100 });
    let pendingScans = rawPendingScans;
    try {
      const govCtx = await fetchGovernanceContext({ env, readValuesFn: options.readValuesFn, readValuesBatchFn: options.readValuesBatchFn });
      if (govCtx && govCtx.catalogVerified) {
        pendingScans = uniquePendingScans(rawPendingScans, govCtx, bangkokDateKey(now, 0));
      }
    } catch (_) {
      // Keep raw pending list if catalog lookup is transiently unavailable.
    }
    const pauseState = await checkSystemPaused(store);
    await tg.sendMessage(
      chatId,
      `📅 คิวรอโพสต์ X: ${scheduled.length} รายการ\n🔍 งานใหม่รออนุมัติขึ้นเว็บ: ${pendingScans.length} งาน${pauseState.paused ? '\n⏸️ สถานะ: PAUSED' : ''}`,
      menuKeyboard()
    );
    return { ok: true, action: 'cmd:queue' };
  }
  if (cmd === '/start' || cmd === '/menu' || cmd === '/help' || rawText === 'เมนู') {
    const welcome = [
      '🚀 KK Phone Rental — Owner Telegram Command Center',
      'ศูนย์ควบคุม AI สแกนงานใหม่ ทำรูปโปรโมต วิเคราะห์ราคา ตรวจสต็อก/รายได้ และอนุมัติโพสต์ลง X (@KK_PhoneRental)',
      '',
      '• /status — ตรวจสุขภาพระบบ คิวรออนุมัติ และสถานะ Pause',
      '• /promo [ชื่องาน] — สร้างรูปการ์ดโปรโมต 1080×1350 + แคปชันงานคิวว่าง',
      '• /calendar — สร้างรูปปฏิทินงานคิวว่างประจำสัปดาห์ + แคปชัน X',
      '• /scans — ดูและอนุมัติงานคอนเสิร์ตใหม่ที่สแกนพบ',
      '• /pricing [ชื่องาน] — ตรวจราคาคู่แข่ง + การ์ดอนุมัติปรับราคา',
      '• /schedule — จัดตารางโพสต์ X เวลาทองอัตโนมัติ',
      '• /queue — ดูคิวรอโพสต์ X และงานรออนุมัติทั้งหมด',
      '• /revenue | /report — สรุปรายรับ สต็อกจริงจาก 02_Assets และผลดำเนินงานเดือนนี้',
      '• /bookings — ตรวจคิวเสี่ยงและสถานะงานใกล้ถึง (ปิดบัง PII)',
      '• /inventory — สรุปเครื่อง/เลนส์ว่าง 14 วัน & Drive 30 วัน',
      '• /xstatus — เช็กสถานะการเชื่อมต่อ X API',
      '• /xauth — ขอลิงก์ 1 คลิกเชื่อมต่อบัญชี X (@KK_PhoneRental) ใหม่',
      '• /pause | /resume — หยุดฉุกเฉิน / เปิดทำงานต่อ',
      '• Reply รูปตัวอย่าง / การ์ดราคา — แก้แคปชันหรือราคาเองก่อนกดยืนยัน'
    ].join('\n');
    await tg.sendMessage(chatId, welcome, menuKeyboard());
    return { ok: true, action: 'cmd:menu' };
  }

  if (rawText) {
    await tg.sendMessage(
      chatId,
      [
        `🤔 ยังไม่เข้าใจคำสั่ง "${clip(rawText, 40)}" ครับ`,
        'ลองพิมพ์ตัวอย่างเช่น:',
        '• 17 ใครจอง / ตรวจวันที่ 17 / /bookings 17',
        '• ขอภาพโปรโมตงาน Jasper / /promo',
        '• /calendar · /pricing · /revenue · /status',
        'หรือกดปุ่มเมนูด้านล่างได้เลยครับ'
      ].join('\n'),
      menuKeyboard()
    );
    return { ok: true, action: 'unmatched_help' };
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
  const renderPngFn = options.renderPngFn || PromoCard.renderPromoCardPng;
  const renderWeeklyPngFn = options.renderWeeklyPngFn || PromoCard.renderWeeklyCalendarCardPng;
  const loadPosterBufferFn = options.loadPosterBufferFn || PromoCard.loadPosterBuffer;
  const publishXFn = options.publishXFn || XPublisher.publishToX;

  // Scenario E: Emergency Pause halts scheduled writers cleanly (fail-closed if pause state store errors).
  const pauseState = await checkSystemPaused(store, { failClosed: true });

  // Scenario C: scan_events persists verified candidates into kk_growth_queue BEFORE touching Telegram!
  if (task === 'scan_events') {
    const incoming = Array.isArray(payload.candidates) ? payload.candidates : [];
    const govCtx = await fetchGovernanceContext({
      env,
      readValuesFn: options.readValuesFn,
      readValuesBatchFn: options.readValuesBatchFn
    });
    if (!govCtx.catalogVerified) throw new Error('SCAN_CATALOG_UNVERIFIED');
    const todayKey = bangkokDateKey(now, 0);

    // Phase 1: Durable Candidate Persistence (zero dependency on Telegram availability)
    const persistedNew = [];
    const [pending, recentAllScans] = await Promise.all([
      store.listQueue({ kind: 'scan_event', status: 'pending', limit: 100 }),
      store.listQueue({ kind: 'scan_event', limit: 100 }).catch(() => [])
    ]);
    const knownIdentities = new Map();
    const historyRows = [...pending, ...(Array.isArray(recentAllScans) ? recentAllScans : [])]
      .filter(row => row && ['pending', 'published', 'skipped'].includes(text(row.status)));
    historyRows.forEach(item => seenScanIdentity(knownIdentities, item, true));
    let skippedOwnerLocked = 0;
    for (const raw of incoming) {
      if (persistedNew.length >= 10) break;
      const name = text(raw.event_name || raw.title);
      const dateKey = normalizeDateKey(raw.event_date);
      if (!name || !dateKey || dateKey < todayKey) continue;
      const fp = normalizeEventFingerprint(name, dateKey);
      const hold = scanHoldReason(raw, govCtx, todayKey);
      if (govCtx.ownerLocked.has(fp) || hold === 'OWNER_VISIBILITY_LOCKED') {
        skippedOwnerLocked++;
        continue;
      }
      if (govCtx.existingAll.has(fp) || hold) continue;
      if (seenScanIdentity(knownIdentities, raw)) continue;

      const identity = scanTitleIdentity(name);
      if (!identity) continue;
      const dedupKey = `scan:${dateKey}|title:${crypto.createHash('sha256').update(identity).digest('hex')}`;
      const existingRow = await store.getByDedupKey(dedupKey) || await store.getByDedupKey(`scan:${fp}`);
      if (existingRow) continue;

      const activeBookingsOnDate = govCtx.bookingCountsByDate.get(dateKey) || 0;
      const persist = store.insertScanIfAbsent || store.upsertItem;
      const item = await persist({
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
        meta: withMetaPatch(null, 'SCAN_CANDIDATE_PERSISTED', {
          lifecycle_state: 'READY_FOR_REVIEW',
          delivery_status: 'PENDING_TELEGRAM',
          source_url: text(raw.source_url || ''),
          source_name: text(raw.source_name || 'Public Event Feed'),
          event_type: text(raw.event_type || 'CONCERT'),
          source_confidence: text(raw.source_confidence || 'VERIFIED_OFFICIAL_TICKETING'),
          demand_score: Number.isFinite(Number(raw.demand_score)) ? Number(raw.demand_score) : null,
          demand_tier: text(raw.demand_tier || ''),
          recommended_packages: raw.recommended_packages || null,
          booking_conflict: activeBookingsOnDate > 0,
          active_bookings_on_date: activeBookingsOnDate
        })
      });
      if (item) {
        persistedNew.push(item);
        seenScanIdentity(knownIdentities, raw, true);
      }
    }

    // Reconcile idle obsolete / duplicate-alias pending rows so they never pile up or confuse /queue.
    const byId = new Map([...pending, ...persistedNew].map(item => [item.id, item]));
    const eligible = uniquePendingScans([...byId.values()], govCtx, todayKey);
    const eligibleIds = new Set(eligible.map(item => item.id));
    let reconciledObsolete = 0;
    if (typeof store.skipScanIfIdle === 'function') {
      for (const row of byId.values()) {
        if (eligibleIds.has(row.id)) continue;
        if (row.meta?.scan_delivery_attempt || row.meta?.executing_lock) continue;
        const reason = scanHoldReason(row, govCtx, todayKey) || 'DUPLICATE_SCAN_ALIAS';
        const skipped = await store.skipScanIfIdle(row, 'AUTO_RECONCILED_OBSOLETE_SCAN', reason).catch(() => null);
        if (skipped) reconciledObsolete++;
      }
    }

    if (pauseState.paused) {
      return {
        ok: true,
        task: 'scan_events',
        paused: true,
        received: incoming.length,
        persisted: persistedNew.length,
        skipped_owner_locked: skippedOwnerLocked,
        reconciled_obsolete: reconciledObsolete,
        sent: 0,
        items: []
      };
    }

    // Phase 2: Telegram Delivery (newly persisted + retry previously unsent pending candidates, bounded to 5)
    const toDeliver = eligible
      .filter(item => !item.telegram_message_id && !item.meta?.scan_delivery_attempt)
      .sort((a, b) => text(a.created_at).localeCompare(text(b.created_at)))
      .slice(0, 5);

    let tg;
    try {
      tg = options.tg || makeTelegramClient({ env, fetchImpl });
    } catch (err) {
      err.persisted_count = persistedNew.length;
      err.pending_delivery_count = toDeliver.length;
      throw err;
    }

    const sentItems = [];
    const deliveryErrors = [];
    for (const item of toDeliver) {
      try {
        const receipt = await deliverScanApprovalCard({ item, chatId: ownerChatId, tg, store, env, fetchImpl, loadPosterBufferFn });
        if (!receipt) continue;
        sentItems.push({ id: item.id, event_name: item.event_name, event_date: item.event_date });
      } catch (err) {
        const errMsg = text(err && err.message).slice(0, 200);
        deliveryErrors.push({ id: item.id, error: errMsg });
      }
    }

    return {
      ok: true,
      task: 'scan_events',
      received: incoming.length,
      persisted: persistedNew.length,
      skipped_owner_locked: skippedOwnerLocked,
      reconciled_obsolete: reconciledObsolete,
      sent: sentItems.length,
      delivery_errors: deliveryErrors.length,
      items: sentItems
    };
  }

  if (pauseState.paused) {
    return { ok: true, task, paused: true, processed: 0 };
  }

  if (task === 'promo_radar') {
    const tg = options.tg || makeTelegramClient({ env, fetchImpl });
    return handlePromoPick({
      chatId: ownerChatId,
      index: 0,
      skipRecent: payload.force !== true,
      excludeBookedDates: true,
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
    const tg = options.tg || makeTelegramClient({ env, fetchImpl });
    const due = await store.listDueScheduled(now.toISOString(), 5);
    const results = [];
    for (const item of due) {
      // A legacy edited row can still carry its old scheduled timestamp.
      // Only an owner-approved revision can enter the automatic publisher.
      if (item.status !== 'scheduled' || item.meta?.lifecycle_state !== 'APPROVED') {
        results.push({ id:item.id, ok:false, skipped_conflict:'APPROVAL_REQUIRED' });
        continue;
      }
      if (item.kind !== 'promo_x' || item.meta?.card_type === 'pricing_approval' || item.x_post_id || item.x_post_url ||
          !fitsPromoCaption(item, item.caption_text)) {
        results.push({ id:item.id, ok:false, skipped_conflict:'PROMO_NOT_ELIGIBLE' });
        continue;
      }
      const claimed = await claimItemExecution(store, item, ['scheduled'], 'REVALIDATING');
      if (!claimed) continue;

      let recheck;
      try {
        recheck = await revalidatePromoItemBeforePublish(claimed, {
          env,
          now,
          readValuesBatchFn: options.readValuesBatchFn,
          readValuesFn: options.readValuesFn
        });
      } catch (revalErr) {
        const errMsg = 'LIVE_DATA_UNAVAILABLE';
        await GrowthStore.persist(store, claimed, {
          error_message: `REVALIDATION_READ_ERROR: ${errMsg}`,
          meta: withMetaPatch(claimed.meta, 'SCHEDULED_REVALIDATION_TRANSIENT_ERROR', {
            executing_lock: null,
            lifecycle_state: 'APPROVED'
          })
        }).catch(() => {});
        results.push({ id: item.id, ok: false, retry_deferred: true, error: errMsg });
        continue;
      }

      if (!recheck.ok) {
        const isPriceDrift = recheck.code === 'PRICE_CHANGED';
        await GrowthStore.persist(store, claimed, {
          status: isPriceDrift || recheck.code === 'CALENDAR_REVIEW_REQUIRED' ? 'pending' : 'skipped',
          scheduled_for: null, telegram_message_id: null,
          min_price: isPriceDrift ? recheck.new_price : item.min_price,
          error_message: `REVALIDATION_${recheck.code}`,
          meta: withMetaPatch(claimed.meta, 'SCHEDULED_REVALIDATION_BLOCKED', {
            executing_lock: null,
            lifecycle_state: 'CONFLICT',
            conflict_code: recheck.code,
            conflict_reason: recheck.reason
          })
        });
        await tg.sendMessage(
          ownerChatId,
          `⚠️ ระงับคิวโพสต์เวลาทอง (${item.event_name}): ${recheck.reason}`
        ).catch(() => {});
        results.push({ id: item.id, ok: false, skipped_conflict: recheck.code });
        continue;
      }

      const receiptGuard = createReceiptGuard(store, claimed, env);
      let persisting = false;
      try {
        const isCalendar = Boolean(item.meta && item.meta.card_type === 'weekly_calendar');
        const liveCand = recheck.live || null;
        const freshCalEvents = recheck.calendar_events;
        const captionToPost = item.caption_text;
        const pngBuffer = isCalendar
          ? await renderWeeklyPngFn({
              events: freshCalEvents,
              lang: item.lang || 'th'
            })
          : await renderPngFn({
              eventId: item.event_id,
              posterUrl: item.poster_url || '',
              eventName: item.event_name,
              eventDate: formatDateDisplay(item.event_date),
              venue: item.venue || 'Bangkok',
              minPrice: Number((liveCand && liveCand.min_price) || item.min_price) || 0,
              phones: liveCand ? candidatePhones(liveCand) : candidatePhones(item),
              lenses: liveCand ? candidateLenses(liveCand) : candidateLenses(item),
              daysAway: liveCand ? liveCand.days_away : (item.meta && item.meta.days_away),
              openPackages: Array.isArray((liveCand && liveCand.open_packages) || (item.meta && item.meta.open_packages))
                ? ((liveCand && liveCand.open_packages) || item.meta.open_packages)
                : [],
              templateStyle: text(item.meta && item.meta.template_style) || 'canva',
              lang: item.lang || 'th',
              env,
              fetchImpl
            });
        await GrowthStore.assertClaimCurrent(store, claimed);
        const pub = await publishXFn({ caption: captionToPost, pngBuffer, env, fetchImpl, ...receiptGuard.hooks });
        if (!GrowthStore.validXReceipt(pub) || !receiptGuard.matches(pub)) throw new Error('X_RECEIPT_INVALID');
        persisting = true;
        await GrowthStore.persist(store, claimed, {
          status: 'published',
          caption_text: captionToPost,
          x_post_id: pub.post_id,
          x_post_url: pub.post_url,
          error_message: null,
          meta: withMetaPatch(claimed.meta, 'SCHEDULED_X_PUBLISHED', {
            executing_lock: null,
            lifecycle_state: 'COMPLETED',
            media_attached: Boolean(pub.media_attached),
            ...receiptGuard.successMeta(pub)
          })
        });
        const notified = await notifyOwner(tg,
          ownerChatId,
          `⏰🚀 โพสต์คิวเวลาทองลง X สำเร็จแล้ว!\n🎤 ${item.event_name}\n🔗 ${pub.post_url}`
        );
        results.push({ id: item.id, ok: true, notification_confirmed: notified, post_url: pub.post_url });
      } catch (err) {
        if (!persisting) await GrowthStore.markUnconfirmed(store, claimed, 'SCHEDULED_X_UNCONFIRMED', receiptGuard.failureMeta(err)).catch(() => null);
        await notifyOwner(tg, ownerChatId, '⚠️ ยังยืนยันผลการโพสต์ตามเวลาไม่ได้ กรุณาตรวจหลังบ้าน ห้ามสั่งซ้ำ');
        results.push({ id: item.id, ok: false, reconciliation_required: true });
      }
    }
    return { ok: true, task: 'post_scheduled', processed: results.length, results };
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
  parseOwnerNaturalIntent,
  makeTelegramClient,
  isGoogleDriveUrl,
  mirrorPosterToDriveViaGas,
  createEventViaGas,
  upsertEventOverrideViaGas,
  fetchGovernanceContext,
  fetchLiveEventsIndex,
  revalidatePromoItemBeforePublish,
  checkedCalendar,
  buildScanApprovalCaption,
  deliverScanApprovalCard,
  handleTelegramUpdate,
  handleCronTask
};
