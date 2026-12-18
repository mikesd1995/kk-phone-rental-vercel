'use strict';

// KK Phone Rental — Phase 7 Admin AI Content Studio & Approval API Controller (AG-06)
// Exposes an authenticated, fail-closed Admin contract over Supabase public.kk_growth_queue
// reusing GrowthStore atomic row locks, GrowthBot live pre-publish revalidation,
// PromoCard 1254x1254 PNG rendering, and XPublisher 1024-weighted-char governance (X Premium / Buffer / Telegram caption cap).
// Zero auto-publish bypass: drafts start pending; publishing requires explicit confirm_publish=true.

const GrowthStore = require('./kk-growth-store');
const GrowthBot = require('./kk-telegram-growth-bot');
const XPublisher = require('./kk-x-publisher');
const { createReceiptGuard, isBufferConfigured } = require('./kk-buffer-publisher');
const XOAuth = require('./kk-x-oauth');
const XTokenStore = require('./kk-x-token-store');
const PromoCard = require('./kk-promo-card-renderer');
const AlertHub = require('./kk-agent-alert-hub');
const { bangkokDateKey, formatDateDisplay } = require('./kk-bangkok-date-utils');

const CONTRACT_VERSION = 'KK_ADMIN_GROWTH_STUDIO_V1';
const X_WEIGHTED_CHAR_LIMIT = 1024;
const X_WEEKLY_CALENDAR_CHAR_LIMIT = 280;

function captionLimitForItem(item) {
  const cardType = text((item && item.meta && item.meta.card_type) || (item && item.card_type));
  return cardType === 'weekly_calendar' ? X_WEEKLY_CALENDAR_CHAR_LIMIT : X_WEIGHTED_CHAR_LIMIT;
}
const ALLOWED_KINDS = new Set(['promo_x', 'scan_event']);
const ALLOWED_STATUSES = new Set(['pending', 'scheduled', 'published', 'skipped', 'failed']);
const ALLOWED_TEMPLATES = new Set(['canva', 'editorial']);
const STALE_LOCK_MS = 5 * 60 * 1000;
const MIN_SCHEDULE_LEAD_MS = 60 * 1000;
const MAX_SCHEDULE_HORIZON_MS = 30 * 24 * 60 * 60 * 1000;

function text(v) {
  return String(v == null ? '' : v).trim();
}

function isUuid(v) {
  return /^[0-9a-f-]{36}$/i.test(text(v));
}

function safeLang(v) {
  return text(v).toLowerCase() === 'en' ? 'en' : 'th';
}

function safeTemplate(v) {
  const clean = text(v).toLowerCase();
  return ALLOWED_TEMPLATES.has(clean) ? clean : 'canva';
}

function safeVariant(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return ((Math.trunc(n) % 4) + 4) % 4;
}

function isItemActivelyLocked(item, nowMs = Date.now()) {
  if (item && item.meta && item.meta.buffer_reconciliation_required === true) return true;
  if (!item || !item.meta || !text(item.meta.executing_lock)) return false;
  const lockedAtMs = Date.parse(text(item.meta.executing_locked_at));
  if (!Number.isFinite(lockedAtMs)) return true;
  return (nowMs - lockedAtMs) <= STALE_LOCK_MS;
}

function withMetaPatch(existingMeta, auditEvent, patch = {}, auditDetail = {}) {
  const base = GrowthStore.appendAuditEntry(existingMeta, auditEvent, auditDetail);
  return Object.assign(base, patch);
}

function buildCardPreviewUrl(item) {
  const eventId = text(item && item.event_id);
  if (!/^EVT-[A-Z0-9-]{3,180}$/i.test(eventId)) return '';
  const lang = safeLang(item && item.lang);
  const tpl = safeTemplate(item && item.meta && item.meta.template_style);
  return `/api/kk-telegram-growth?mode=card&event_id=${encodeURIComponent(eventId)}&lang=${lang}&template=${tpl}`;
}

function safeXPostUrl(value) {
  const raw = text(value);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'x.com' && host !== 'www.x.com' && host !== 'twitter.com' && host !== 'www.twitter.com') {
      return null;
    }
    return parsed.toString();
  } catch (_) {
    return null;
  }
}

function sanitizeQueueItem(row, nowMs = Date.now()) {
  if (!row || typeof row !== 'object') return null;
  const meta = (row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta)) ? row.meta : {};
  const kind = text(row.kind);
  const status = text(row.status);
  const isPricing = meta.card_type === 'pricing_approval';
  const isWeekly = meta.card_type === 'weekly_calendar';
  const locked = isItemActivelyLocked(row, nowMs);
  const caption = String(row.caption_text || '');
  const weightedLength = XPublisher.estimateXWeightedLength(caption);
  const auditTrail = Array.isArray(meta.audit_trail)
    ? meta.audit_trail.slice(-15).map(entry => ({
        at: text(entry && entry.at),
        event: text(entry && entry.event),
        actor: text(entry && entry.actor) || undefined,
        reason: text(entry && entry.reason) || undefined,
        code: text(entry && entry.code) || undefined
      }))
    : [];

  return {
    id: text(row.id),
    kind,
    status,
    dedup_key: text(row.dedup_key),
    event_id: text(row.event_id),
    event_name: text(row.event_name),
    event_date: text(row.event_date),
    event_date_display: row.event_date ? formatDateDisplay(row.event_date) : '',
    venue: text(row.venue),
    poster_url: text(row.poster_url),
    min_price: Number(row.min_price) || 0,
    lang: safeLang(row.lang),
    variant_index: safeVariant(row.variant_index),
    caption_text: caption,
    weighted_length: weightedLength,
    x_char_limit: captionLimitForItem(row),
    scheduled_for: text(row.scheduled_for) || null,
    x_post_id: text(row.x_post_id) || null,
    x_post_url: safeXPostUrl(row.x_post_url),
    published_event_id: text(row.published_event_id) || null,
    error_message: text(row.error_message) || null,
    created_at: text(row.created_at) || null,
    updated_at: text(row.updated_at) || null,
    card_type: text(meta.card_type) || (kind === 'promo_x' ? 'promo_event' : 'scan_candidate'),
    template_style: safeTemplate(meta.template_style),
    lifecycle_state: text(meta.lifecycle_state) || status.toUpperCase(),
    conflict_code: text(meta.conflict_code) || null,
    conflict_reason: text(meta.conflict_reason) || null,
    owner_custom_caption: meta.owner_custom_caption === true,
    media_attached: meta.media_attached === true,
    available_phones: Number(meta.available_phones ?? meta.phones ?? 0) || 0,
    available_lenses: Number(meta.available_lenses ?? meta.lenses ?? 0) || 0,
    days_away: Number.isFinite(Number(meta.days_away)) ? Number(meta.days_away) : null,
    card_preview_url: isWeekly ? '' : buildCardPreviewUrl(row),
    is_locked: locked,
    can_edit: !locked && kind === 'promo_x' && !isPricing && status !== 'published',
    can_schedule: !locked && kind === 'promo_x' && !isPricing && ['pending', 'scheduled', 'failed'].includes(status),
    can_approve_publish: !locked && kind === 'promo_x' && !isPricing && ['pending', 'scheduled'].includes(status),
    can_reject: !locked && status !== 'published' && status !== 'skipped',
    can_retry: !locked && ['failed', 'skipped'].includes(status),
    audit_trail: auditTrail
  };
}

function summarizeCounts(rows = []) {
  const counts = {
    total: 0,
    pending: 0,
    scheduled: 0,
    published: 0,
    failed: 0,
    skipped: 0,
    promo_x: 0,
    scan_event: 0
  };
  for (const r of rows) {
    if (!r) continue;
    counts.total += 1;
    const st = text(r.status);
    if (Object.prototype.hasOwnProperty.call(counts, st)) counts[st] += 1;
    const kd = text(r.kind);
    if (Object.prototype.hasOwnProperty.call(counts, kd)) counts[kd] += 1;
  }
  return counts;
}

function sanitizeEventCandidate(c) {
  if (!c || typeof c !== 'object') return null;
  const eventId = text(c.event_id);
  if (!eventId) return null;
  return {
    event_id: eventId,
    event_name: text(c.event_name),
    event_date: text(c.event_date),
    event_date_display: c.event_date ? formatDateDisplay(c.event_date) : '',
    venue: text(c.venue) || 'Bangkok',
    poster_url: text(c.poster_url),
    min_price: Number(c.min_price) || 0,
    available_phones: Number(c.available_phones ?? c.phones ?? 0) || 0,
    available_lenses: Number(c.available_lenses ?? c.lenses ?? 0) || 0,
    days_away: Number.isFinite(Number(c.days_away)) ? Number(c.days_away) : null,
    has_active_booking_on_date: Boolean(c.has_active_booking_on_date),
    active_bookings_on_date: Number(c.active_bookings_on_date) || 0,
    packages: Array.isArray(c.packages) ? c.packages : undefined,
    open_packages: Array.isArray(c.open_packages) ? c.open_packages : undefined
  };
}

function okResult(body, httpStatus = 200) {
  return {
    httpStatus,
    body: Object.assign({ ok: true, contract_version: CONTRACT_VERSION }, body)
  };
}

function errResult(httpStatus, errorCode, error, extra = {}) {
  return {
    httpStatus,
    body: Object.assign({
      ok: false,
      contract_version: CONTRACT_VERSION,
      error_code: text(errorCode) || 'GROWTH_STUDIO_ERROR',
      error: text(error) || 'Growth Studio request failed'
    }, extra)
  };
}

async function readPauseStateFailClosed(store) {
  try {
    const state = await store.getPauseState();
    return {
      paused: Boolean(state && state.paused === true),
      updated_at: text(state && state.updated_at) || null,
      actor: text(state && state.actor) || null,
      reason: text(state && state.reason) || null,
      uncertain: false
    };
  } catch (err) {
    return {
      paused: true,
      updated_at: null,
      actor: 'system',
      reason: 'PAUSE_STATE_UNREADABLE',
      uncertain: true,
      error: text(err && err.message).slice(0, 160)
    };
  }
}

async function claimExecution(store, item, allowedStatuses, lifecycleState) {
  if (item && item.meta && item.meta.buffer_reconciliation_required === true) return null;
  if (store && typeof store.claimForExecution === 'function') {
    return store.claimForExecution(item.id, allowedStatuses, {
      lifecycle_state: lifecycleState,
      actor: 'admin_web_studio'
    });
  }
  const allowed = Array.isArray(allowedStatuses) ? allowedStatuses : ['pending'];
  if (!allowed.includes(text(item && item.status))) return null;
  if (isItemActivelyLocked(item)) return null;
  return Object.assign({}, item, {
    meta: withMetaPatch(item.meta, 'EXECUTION_CLAIMED', {
      executing_lock: 'fallback-lock',
      executing_locked_at: new Date().toISOString(),
      lifecycle_state: lifecycleState,
      actor: 'admin_web_studio'
    }, { actor: 'admin_web_studio' })
  });
}

async function handleAdminAction(payload = {}, options = {}) {
  const env = options.env || process.env;
  const now = options.now instanceof Date ? options.now : new Date();
  const nowMs = now.getTime();
  const fetchImpl = options.fetchImpl || fetch;
  const action = text(payload && payload.action);

  const storeConfigured = Boolean(options.store) || GrowthStore.resolveConfig(env).configured;
  const store = options.store || (storeConfigured ? GrowthStore.createGrowthStore({ env, fetchImpl }) : null);
  const fetchDatasetFn = options.fetchDatasetFn || (({ env: e }) => AlertHub.fetchPublicPromoDataset({ env: e }));
  const revalidateFn = options.revalidateFn || GrowthBot.revalidatePromoItemBeforePublish;
  const renderPngFn = options.renderPngFn || PromoCard.renderPromoCardPng;
  const renderWeeklyPngFn = options.renderWeeklyPngFn || PromoCard.renderWeeklyCalendarPng;
  const publishXFn = options.publishXFn || XPublisher.publishToX;
  const loadXTokensFn = options.loadXTokensFn || (({ env: e }) => XTokenStore.loadTokens({ env: e }));

  if (!action) {
    return errResult(400, 'ACTION_REQUIRED', 'กรุณาระบุ action ของ Growth Studio');
  }

  // 1) Bootstrap / List Queue + Live Events + Health Status
  if (action === 'studioBootstrap') {
    const reqKind = text(payload.kind);
    const reqStatus = text(payload.status);
    const limit = Math.max(1, Math.min(100, Number(payload.limit) || 60));
    const includeEvents = payload.include_events !== false;

    const statusObj = {
      supabase_configured: storeConfigured,
      supabase_reachable: false,
      x_buffer_configured: isBufferConfigured(env),
      x_oauth_configured: Boolean(XOAuth.config(env)),
      x_durable_tokens_stored: false,
      x_username: '',
      telegram_configured: Boolean(GrowthBot.resolveBotToken(env) && GrowthBot.resolveOwnerChatId(env)),
      paused: false,
      pause_reason: null,
      pause_updated_at: null,
      pause_uncertain: false
    };

    let allRows = [];
    let queueError = null;
    if (store) {
      try {
        const [rows, pauseState] = await Promise.all([
          store.listQueue({ limit }),
          readPauseStateFailClosed(store)
        ]);
        allRows = Array.isArray(rows) ? rows : [];
        statusObj.supabase_reachable = true;
        statusObj.paused = pauseState.paused;
        statusObj.pause_reason = pauseState.reason;
        statusObj.pause_updated_at = pauseState.updated_at;
        statusObj.pause_uncertain = Boolean(pauseState.uncertain);
      } catch (err) {
        statusObj.paused = true;
        statusObj.pause_uncertain = true;
        statusObj.pause_reason = 'QUEUE_READ_FAILED';
        queueError = {
          code: text(err && err.code) || 'QUEUE_READ_FAILED',
          message: text(err && err.message).slice(0, 180)
        };
      }
      try {
        const stored = await loadXTokensFn({ env });
        statusObj.x_durable_tokens_stored = Boolean(stored && stored.refreshToken);
        if (stored && stored.xUsername) statusObj.x_username = text(stored.xUsername);
      } catch (_) {
        statusObj.x_durable_tokens_stored = false;
      }
    }

    let events = [];
    let eventsError = null;
    if (includeEvents) {
      try {
        const ds = await fetchDatasetFn({ env, now });
        const list = Array.isArray(ds && ds.social_candidates) ? ds.social_candidates : [];
        events = list.map(sanitizeEventCandidate).filter(Boolean).slice(0, 80);
      } catch (err) {
        eventsError = {
          code: text(err && err.code) || 'EVENTS_READ_FAILED',
          message: text(err && err.message).slice(0, 180)
        };
      }
    }

    const sanitizedAll = allRows.map(r => sanitizeQueueItem(r, nowMs)).filter(Boolean);
    const filtered = sanitizedAll.filter(item => {
      if (reqKind && ALLOWED_KINDS.has(reqKind) && item.kind !== reqKind) return false;
      if (reqStatus && ALLOWED_STATUSES.has(reqStatus) && item.status !== reqStatus) return false;
      return true;
    });

    const nextSlot = XPublisher.nextBangkokPrimeSlot(now);
    return okResult({
      action,
      status: statusObj,
      counts: summarizeCounts(sanitizedAll),
      queue: filtered,
      events,
      next_prime_slot: nextSlot,
      warnings: [queueError, eventsError].filter(Boolean)
    });
  }

  // All mutating / queue-specific actions require a configured GrowthStore
  if (!store) {
    return errResult(503, 'GROWTH_STORE_UNAVAILABLE', 'Supabase kk_growth_queue ยังไม่ได้ตั้งค่าในระบบ');
  }

  // 2) Emergency Pause toggle (shared control row with Telegram /pause & /resume)
  if (action === 'studioSetPause') {
    if (typeof payload.paused !== 'boolean') {
      return errResult(400, 'PAUSED_BOOLEAN_REQUIRED', 'กรุณาระบุค่า paused เป็น true หรือ false');
    }
    const reason = text(payload.reason).slice(0, 160);
    try {
      const updated = await store.setPauseState({
        paused: payload.paused,
        actor: 'admin_web_studio',
        reason: reason || (payload.paused ? 'Paused from Admin AI Content Studio' : 'Resumed from Admin AI Content Studio')
      });
      return okResult({ action, pause_state: updated });
    } catch (err) {
      return errResult(503, text(err && err.code) || 'PAUSE_UPDATE_FAILED', text(err && err.message).slice(0, 200));
    }
  }

  // 3) Create New Promo Draft (status='pending' ONLY — zero auto-publish)
  if (action === 'studioCreateDraft') {
    const eventId = text(payload.event_id);
    if (!/^EVT-[A-Z0-9-]{3,180}$/i.test(eventId)) {
      return errResult(400, 'INVALID_EVENT_ID', 'รหัสงาน (event_id) ไม่ถูกต้อง');
    }
    const lang = safeLang(payload.lang);
    const variantIndex = safeVariant(payload.variant_index);
    const templateStyle = safeTemplate(payload.template_style);

    let ds;
    try {
      ds = await fetchDatasetFn({ env, now });
    } catch (err) {
      return errResult(503, 'EVENTS_READ_FAILED', `ไม่สามารถดึงข้อมูลงานหน้าร้านล่าสุดได้: ${text(err && err.message).slice(0, 160)}`);
    }
    const candidates = Array.isArray(ds && ds.social_candidates) ? ds.social_candidates : [];
    const candidate = candidates.find(c => text(c.event_id) === eventId);
    if (!candidate) {
      return errResult(404, 'EVENT_NOT_AVAILABLE', 'ไม่พบงานนี้บนหน้าเว็บ หรือคิวเต็ม/ถูกซ่อนแล้ว');
    }

    const todayKey = bangkokDateKey(now, 0);
    const dedupKey = `promo:${candidate.event_id}:${todayKey}`;
    const existing = typeof store.getByDedupKey === 'function' ? await store.getByDedupKey(dedupKey) : null;
    if (existing && (existing.status === 'published' || existing.status === 'scheduled')) {
      return errResult(
        409,
        'ITEM_ALREADY_COMMITTED',
        existing.status === 'published'
          ? 'งานนี้ถูกโพสต์ลง X วันนี้ไปแล้ว (กันโพสต์ซ้ำ)'
          : 'งานนี้ถูกตั้งเวลาโพสต์วันนี้ไว้แล้วในคิว',
        { item: sanitizeQueueItem(existing, nowMs) }
      );
    }
    if (existing && isItemActivelyLocked(existing, nowMs)) {
      return errResult(409, 'ITEM_LOCKED_IN_FLIGHT', 'รายการนี้กำลังประมวลผลอยู่ กรุณารอสักครู่', {
        item: sanitizeQueueItem(existing, nowMs)
      });
    }

    const captionText = XPublisher.buildPromoCaption(candidate, { lang, variantIndex });
    const phones = Number(candidate.available_phones ?? candidate.phones ?? 0) || 0;
    const lenses = Number(candidate.available_lenses ?? candidate.lenses ?? 0) || 0;
    const saved = await store.upsertItem({
      kind: 'promo_x',
      status: 'pending',
      dedup_key: dedupKey,
      event_id: candidate.event_id,
      event_name: candidate.event_name,
      event_date: candidate.event_date,
      venue: candidate.venue || 'Bangkok',
      poster_url: candidate.poster_url || '',
      min_price: Number(candidate.min_price) || 0,
      lang,
      variant_index: variantIndex,
      caption_text: captionText,
      scheduled_for: null,
      error_message: null,
      meta: withMetaPatch(existing && existing.meta, 'ADMIN_STUDIO_DRAFT_CREATED', {
        source: 'admin_web_studio',
        card_type: 'promo_event',
        template_style: templateStyle,
        lifecycle_state: 'PENDING_APPROVAL',
        owner_custom_caption: false,
        available_phones: phones,
        available_lenses: lenses,
        phones,
        lenses,
        days_away: Number.isFinite(Number(candidate.days_away)) ? Number(candidate.days_away) : null,
        conflict_code: null,
        conflict_reason: null
      }, { actor: 'admin_web_studio', lang, variant_index: variantIndex, template_style: templateStyle })
    });

    return okResult({ action, item: sanitizeQueueItem(saved, nowMs) }, 201);
  }

  // All remaining actions operate on a specific UUID queue row
  const itemId = text(payload.id);
  if (!isUuid(itemId)) {
    return errResult(400, 'INVALID_QUEUE_ID', 'รหัสรายการในคิว (id) ไม่ถูกต้อง');
  }
  const existing = await store.getById(itemId);
  if (!existing) {
    return errResult(404, 'QUEUE_ITEM_NOT_FOUND', 'ไม่พบรายการนี้ใน kk_growth_queue');
  }

  // 4) Edit Caption / Switch Lang / Regenerate Variant / Switch Template
  if (action === 'studioUpdateDraft') {
    if (existing.kind !== 'promo_x' || (existing.meta && existing.meta.card_type === 'pricing_approval')) {
      return errResult(400, 'NOT_EDITABLE_KIND', 'แก้ไขแคปชันได้เฉพาะรายการโพสต์ X (promo_x) เท่านั้น');
    }
    if (existing.status === 'published') {
      return errResult(409, 'ALREADY_PUBLISHED', 'รายการนี้ถูกโพสต์ลง X ไปแล้ว ไม่สามารถแก้ไขได้', {
        item: sanitizeQueueItem(existing, nowMs)
      });
    }
    if (isItemActivelyLocked(existing, nowMs)) {
      return errResult(409, 'ITEM_LOCKED_IN_FLIGHT', 'รายการนี้กำลังประมวลผลอยู่ กรุณารอสักครู่');
    }

    const nextLang = payload.lang !== undefined ? safeLang(payload.lang) : safeLang(existing.lang);
    const nextTemplate = payload.template_style !== undefined
      ? safeTemplate(payload.template_style)
      : safeTemplate(existing.meta && existing.meta.template_style);
    const wantsRegen = payload.regenerate === true;
    const nextVariant = wantsRegen
      ? (payload.variant_index !== undefined ? safeVariant(payload.variant_index) : ((safeVariant(existing.variant_index) + 1) % 4))
      : (payload.variant_index !== undefined ? safeVariant(payload.variant_index) : safeVariant(existing.variant_index));

    let nextCaption = String(existing.caption_text || '');
    let ownerCustom = Boolean(existing.meta && existing.meta.owner_custom_caption);
    let auditEvent = 'ADMIN_STUDIO_DRAFT_EDITED';

    if (wantsRegen) {
      const isWeekly = Boolean(existing.meta && existing.meta.card_type === 'weekly_calendar');
      nextCaption = isWeekly
        ? XPublisher.buildWeeklyCalendarCaption((existing.meta && existing.meta.calendar_events) || [], { lang: nextLang, variantIndex: nextVariant })
        : XPublisher.buildPromoCaption(existing, { lang: nextLang, variantIndex: nextVariant });
      ownerCustom = false;
      auditEvent = 'ADMIN_STUDIO_DRAFT_REGENERATED';
    } else if (payload.caption_text !== undefined) {
      const cleanCaption = String(payload.caption_text == null ? '' : payload.caption_text).trim();
      if (!cleanCaption) {
        return errResult(400, 'CAPTION_REQUIRED', 'แคปชันห้ามว่างเปล่า');
      }
      const weighted = XPublisher.estimateXWeightedLength(cleanCaption);
      const charLimit = captionLimitForItem(existing);
      if (weighted > charLimit) {
        return errResult(
          400,
          'CAPTION_EXCEEDS_X_LIMIT',
          `แคปชันยาวเกินขีดจำกัด X (${weighted} / ${charLimit} weighted chars)`,
          { weighted_length: weighted, x_char_limit: charLimit }
        );
      }
      nextCaption = cleanCaption;
      ownerCustom = true;
    }

    const updated = await store.updateById(existing.id, {
      lang: nextLang,
      variant_index: nextVariant,
      caption_text: nextCaption,
      meta: withMetaPatch(existing.meta, auditEvent, {
        template_style: nextTemplate,
        owner_custom_caption: ownerCustom
      }, { actor: 'admin_web_studio', lang: nextLang, variant_index: nextVariant, template_style: nextTemplate })
    });
    return okResult({ action, item: sanitizeQueueItem(updated || existing, nowMs) });
  }

  // 5) Schedule Item (Prime Time or Custom Future Datetime — still queued, NOT immediate publish)
  if (action === 'studioScheduleItem') {
    const pauseState = await readPauseStateFailClosed(store);
    if (pauseState.paused) {
      return errResult(409, 'GROWTH_STUDIO_PAUSED', 'ระบบอยู่ในโหมด Emergency Pause กรุณากดเปิดระบบ (Resume) ก่อนตั้งเวลาโพสต์');
    }
    if (existing.kind !== 'promo_x' || (existing.meta && existing.meta.card_type === 'pricing_approval')) {
      return errResult(400, 'NOT_SCHEDULABLE_KIND', 'ตั้งเวลาโพสต์ได้เฉพาะรายการโพสต์ X (promo_x) เท่านั้น');
    }
    if (existing.status === 'published') {
      return errResult(409, 'ALREADY_PUBLISHED', 'รายการนี้ถูกโพสต์ลง X ไปแล้ว');
    }
    if (!['pending', 'scheduled', 'failed'].includes(existing.status)) {
      return errResult(409, 'INVALID_STATUS_FOR_SCHEDULE', `ไม่สามารถตั้งเวลารายการที่มีสถานะ ${existing.status} ได้ (กรุณากด Retry กลับเป็น pending ก่อน)`);
    }
    if (isItemActivelyLocked(existing, nowMs)) {
      return errResult(409, 'ITEM_LOCKED_IN_FLIGHT', 'รายการนี้กำลังประมวลผลอยู่ กรุณารอสักครู่');
    }

    const caption = String(existing.caption_text || '').trim();
    if (!caption) {
      return errResult(400, 'CAPTION_REQUIRED', 'กรุณามีแคปชันก่อนตั้งเวลาโพสต์');
    }
    const weighted = XPublisher.estimateXWeightedLength(caption);
    const charLimit = captionLimitForItem(existing);
    if (weighted > charLimit) {
      return errResult(
        400,
        'CAPTION_EXCEEDS_X_LIMIT',
        `แคปชันยาวเกินขีดจำกัด X (${weighted} / ${charLimit} weighted chars)`,
        { weighted_length: weighted, x_char_limit: charLimit }
      );
    }

    let scheduledIso;
    let slotLabel = '';
    if (text(payload.scheduled_for)) {
      const parsedMs = Date.parse(text(payload.scheduled_for));
      if (!Number.isFinite(parsedMs)) {
        return errResult(400, 'INVALID_SCHEDULE_TIME', 'รูปแบบวันเวลาตั้งโพสต์ไม่ถูกต้อง (ต้องเป็น ISO-8601)');
      }
      if (parsedMs < nowMs + MIN_SCHEDULE_LEAD_MS) {
        return errResult(400, 'SCHEDULE_TIME_IN_PAST', 'เวลาตั้งโพสต์ต้องอยู่ข้างหน้าอย่างน้อย 1 นาที');
      }
      if (parsedMs > nowMs + MAX_SCHEDULE_HORIZON_MS) {
        return errResult(400, 'SCHEDULE_TIME_TOO_FAR', 'ตั้งเวลาโพสต์ล่วงหน้าได้สูงสุด 30 วัน');
      }
      scheduledIso = new Date(parsedMs).toISOString();
    } else {
      const slot = XPublisher.nextBangkokPrimeSlot(now);
      scheduledIso = slot.iso;
      slotLabel = slot.label || '';
    }

    const updated = await store.updateById(existing.id, {
      status: 'scheduled',
      scheduled_for: scheduledIso,
      error_message: null,
      meta: withMetaPatch(existing.meta, 'ADMIN_STUDIO_SCHEDULED', {
        lifecycle_state: 'APPROVED',
        scheduled_label: slotLabel || undefined,
        conflict_code: null,
        conflict_reason: null
      }, { actor: 'admin_web_studio', scheduled_for: scheduledIso })
    });
    return okResult({
      action,
      scheduled_for: scheduledIso,
      item: sanitizeQueueItem(updated || existing, nowMs)
    });
  }

  // 6) Explicit Owner Approval & Immediate Publish to X (ZERO auto-publish bypass)
  if (action === 'studioApprovePublish') {
    if (payload.confirm_publish !== true) {
      return errResult(
        400,
        'EXPLICIT_APPROVAL_REQUIRED',
        'ต้องยืนยันการอนุมัติโพสต์โดยเจ้าของร้าน (confirm_publish: true) ทุกครั้ง — ไม่อนุญาตให้โพสต์อัตโนมัติ'
      );
    }
    const pauseState = await readPauseStateFailClosed(store);
    if (pauseState.paused) {
      return errResult(409, 'GROWTH_STUDIO_PAUSED', 'ระบบอยู่ในโหมด Emergency Pause (หรือตรวจสถานะ Pause ไม่ได้) — กดเปิดระบบก่อนโพสต์ลง X');
    }
    if (existing.kind !== 'promo_x') {
      return errResult(400, 'UNSUPPORTED_QUEUE_KIND', 'ปุ่มโพสต์ลง X ใช้ได้เฉพาะรายการประเภท promo_x เท่านั้น');
    }
    if (existing.meta && existing.meta.card_type === 'pricing_approval') {
      return errResult(400, 'NOT_PROMO_CARD', 'รายการนี้เป็นการ์ดอนุมัติราคา ไม่ใช่โพสต์ X');
    }
    if (existing.status === 'published' && existing.x_post_url) {
      return okResult({
        action,
        already_published: true,
        post_id: existing.x_post_id || null,
        post_url: existing.x_post_url,
        item: sanitizeQueueItem(existing, nowMs)
      });
    }

    const captionToCheck = String(existing.caption_text || '').trim();
    if (!captionToCheck) {
      return errResult(400, 'CAPTION_REQUIRED', 'แคปชันว่างเปล่า ไม่สามารถโพสต์ได้');
    }
    const weighted = XPublisher.estimateXWeightedLength(captionToCheck);
    const charLimit = captionLimitForItem(existing);
    if (weighted > charLimit) {
      return errResult(
        400,
        'CAPTION_EXCEEDS_X_LIMIT',
        `แคปชันยาวเกินขีดจำกัด X (${weighted} / ${charLimit} weighted chars)`,
        { weighted_length: weighted, x_char_limit: charLimit }
      );
    }

    const claimed = await claimExecution(store, existing, ['pending', 'scheduled'], 'REVALIDATING');
    if (!claimed) {
      return errResult(
        409,
        'ITEM_LOCKED_OR_INVALID_STATE',
        'รายการนี้กำลังประมวลผลอยู่ หรือสถานะไม่พร้อมโพสต์ (ต้องเป็น pending หรือ scheduled)'
      );
    }

    let recheck;
    try {
      recheck = await revalidateFn(claimed, {
        env,
        now,
        readValuesBatchFn: options.readValuesBatchFn,
        readValuesFn: options.readValuesFn
      });
    } catch (revalErr) {
      const errMsg = text(revalErr && revalErr.message).slice(0, 200);
      await store.updateById(existing.id, {
        error_message: `REVALIDATION_READ_ERROR: ${errMsg}`,
        meta: withMetaPatch(claimed.meta, 'ADMIN_STUDIO_REVALIDATION_ERROR', {
          executing_lock: null,
          lifecycle_state: existing.status === 'scheduled' ? 'APPROVED' : 'PENDING_APPROVAL'
        }, { actor: 'admin_web_studio' })
      });
      return errResult(503, 'REVALIDATION_READ_ERROR', `ไม่สามารถตรวจสต็อกหน้าร้านล่าสุดได้ชั่วคราว: ${errMsg}`);
    }

    if (!recheck || !recheck.ok) {
      const code = text(recheck && recheck.code) || 'REVALIDATION_BLOCKED';
      const reason = text(recheck && recheck.reason) || 'ข้อมูลงานหน้าร้านเปลี่ยนแปลง';
      const isPriceDrift = code === 'PRICE_CHANGED';
      const updated = await store.updateById(existing.id, {
        status: isPriceDrift ? 'pending' : 'skipped',
        min_price: isPriceDrift && Number(recheck.new_price) > 0 ? Number(recheck.new_price) : existing.min_price,
        error_message: `REVALIDATION_${code}`,
        meta: withMetaPatch(claimed.meta, 'ADMIN_STUDIO_REVALIDATION_BLOCKED', {
          executing_lock: null,
          lifecycle_state: 'CONFLICT',
          conflict_code: code,
          conflict_reason: reason
        }, { actor: 'admin_web_studio', code })
      });
      return errResult(409, 'REVALIDATION_CONFLICT', `ระงับการโพสต์ลง X เพื่อป้องกันข้อมูลคลาดเคลื่อน: ${reason}`, {
        conflict_code: code,
        conflict_reason: reason,
        item: sanitizeQueueItem(updated || existing, nowMs)
      });
    }

    const receiptGuard = createReceiptGuard(store, claimed, env);
    let pub;
    let captionToPost = captionToCheck;
    try {
      const isCalendar = Boolean(existing.meta && existing.meta.card_type === 'weekly_calendar');
      const liveCand = recheck.live || null;
      const freshCalEvents = recheck.calendar_events || (existing.meta && existing.meta.calendar_events) || [];
      captionToPost = (isCalendar && Array.isArray(recheck.calendar_events) && recheck.calendar_events.length && !(existing.meta && existing.meta.owner_custom_caption === true))
        ? XPublisher.buildWeeklyCalendarCaption(freshCalEvents, { lang: safeLang(existing.lang), variantIndex: safeVariant(existing.variant_index) })
        : captionToCheck;

      const pngBuffer = isCalendar
        ? await renderWeeklyPngFn({
            events: freshCalEvents,
            lang: safeLang(existing.lang)
          })
        : await renderPngFn({
            eventId: existing.event_id,
            posterUrl: existing.poster_url || '',
            eventName: existing.event_name,
            eventDate: formatDateDisplay(existing.event_date),
            venue: existing.venue || 'Bangkok',
            minPrice: Number((liveCand && liveCand.min_price) || existing.min_price) || 0,
            phones: Number((liveCand && (liveCand.available_phones ?? liveCand.phones)) ?? (existing.meta && (existing.meta.available_phones ?? existing.meta.phones)) ?? 0) || 0,
            lenses: Number((liveCand && (liveCand.available_lenses ?? liveCand.lenses)) ?? (existing.meta && (existing.meta.available_lenses ?? existing.meta.lenses)) ?? 0) || 0,
            daysAway: liveCand ? liveCand.days_away : (existing.meta && existing.meta.days_away),
            templateStyle: safeTemplate(existing.meta && existing.meta.template_style),
            lang: safeLang(existing.lang),
            env,
            fetchImpl
          });

      pub = await publishXFn({ caption: captionToPost, pngBuffer, env, fetchImpl, ...receiptGuard.hooks });
    } catch (err) {
      const errMsg = text(err && err.message).slice(0, 240);
      const isOAuthErr = !isBufferConfigured(env) && /oauth|refresh|401|unauthorized|token/i.test(errMsg);
      let saved = null;
      try {
        saved = await store.updateById(existing.id, {
          status: 'failed',
          error_message: errMsg,
          meta: withMetaPatch(claimed.meta, 'ADMIN_STUDIO_X_PUBLISH_FAILED', {
            executing_lock: null,
            lifecycle_state: 'FAILED',
            ...receiptGuard.failureMeta(err)
          }, { actor: 'admin_web_studio' })
        });
      } catch (_) {
        // Best-effort status update only; fail closed without losing original error.
      }
      return errResult(502, 'X_PUBLISH_FAILED', `โพสต์ลง X ไม่สำเร็จ: ${errMsg}`, {
        x_reauth_needed: isOAuthErr,
        item: sanitizeQueueItem(saved || existing, nowMs)
      });
    }

    // X API already accepted the post. NEVER downgrade to 'failed' or unlock for blind retry if DB write fails.
    const persistPatch = {
      status: 'published',
      caption_text: captionToPost,
      x_post_id: pub.post_id,
      x_post_url: safeXPostUrl(pub.post_url),
      error_message: null,
      meta: withMetaPatch(claimed.meta, 'ADMIN_STUDIO_X_PUBLISHED_VERIFIED', {
        executing_lock: null,
        lifecycle_state: 'COMPLETED',
        media_attached: Boolean(pub.media_attached),
        ...receiptGuard.successMeta(pub),
        conflict_code: null,
        conflict_reason: null
      }, { actor: 'admin_web_studio', post_id: pub.post_id })
    };

    let saved = null;
    let persistErr = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        saved = await store.updateById(existing.id, persistPatch);
        persistErr = null;
        break;
      } catch (e) {
        persistErr = e;
      }
    }
    if (persistErr) {
      return errResult(
        500,
        'PUBLISH_PERSIST_FAILED',
        `โพสต์ลง X สำเร็จแล้ว (${pub.post_id}) แต่บันทึกสถานะลงฐานข้อมูลไม่สำเร็จ กรุณาอย่ากดโพสต์ซ้ำ`,
        {
          published_on_x: true,
          post_id: pub.post_id,
          post_url: safeXPostUrl(pub.post_url),
          media_attached: Boolean(pub.media_attached)
        }
      );
    }

    return okResult({
      action,
      post_id: pub.post_id,
      post_url: safeXPostUrl(pub.post_url),
      media_attached: Boolean(pub.media_attached),
      item: sanitizeQueueItem(saved || existing, nowMs)
    });
  }

  // 7) Reject / Skip Item
  if (action === 'studioRejectItem') {
    if (existing.status === 'published') {
      return errResult(409, 'ALREADY_PUBLISHED', 'รายการนี้ถูกโพสต์ไปแล้ว ไม่สามารถปฏิเสธได้');
    }
    if (isItemActivelyLocked(existing, nowMs)) {
      return errResult(409, 'ITEM_LOCKED_IN_FLIGHT', 'รายการนี้กำลังประมวลผลอยู่ กรุณารอสักครู่');
    }
    const reason = text(payload.reason).slice(0, 160);
    const updated = await store.updateById(existing.id, {
      status: 'skipped',
      scheduled_for: null,
      meta: withMetaPatch(existing.meta, 'ADMIN_STUDIO_REJECTED', {
        lifecycle_state: 'REJECTED',
        rejected_reason: reason || null
      }, { actor: 'admin_web_studio', reason: reason || undefined })
    });
    return okResult({ action, item: sanitizeQueueItem(updated || existing, nowMs) });
  }

  // 8) Retry Failed / Skipped Item -> Moves back to 'pending' for human review (NEVER auto-publishes!)
  if (action === 'studioRetryItem') {
    if (existing.status === 'published') {
      return errResult(409, 'ALREADY_PUBLISHED', 'รายการนี้ถูกโพสต์สำเร็จไปแล้ว ห้ามส่งซ้ำ');
    }
    if (!['failed', 'skipped'].includes(existing.status)) {
      return errResult(409, 'RETRY_ONLY_FOR_FAILED_OR_SKIPPED', 'Retry ใช้ได้เฉพาะรายการที่สถานะ failed หรือ skipped เท่านั้น');
    }
    if (isItemActivelyLocked(existing, nowMs)) {
      return errResult(409, 'ITEM_LOCKED_IN_FLIGHT', 'รายการนี้กำลังประมวลผลอยู่ กรุณารอสักครู่');
    }
    const updated = await store.updateById(existing.id, {
      status: 'pending',
      scheduled_for: null,
      error_message: null,
      meta: withMetaPatch(existing.meta, 'ADMIN_STUDIO_REQUEUED_FOR_REVIEW', {
        executing_lock: null,
        lifecycle_state: 'PENDING_APPROVAL',
        conflict_code: null,
        conflict_reason: null
      }, { actor: 'admin_web_studio' })
    });
    return okResult({ action, item: sanitizeQueueItem(updated || existing, nowMs) });
  }

  return errResult(400, 'UNKNOWN_STUDIO_ACTION', `ไม่รู้จัก action: ${action}`);
}

module.exports = {
  CONTRACT_VERSION,
  X_WEIGHTED_CHAR_LIMIT,
  X_WEEKLY_CALENDAR_CHAR_LIMIT,
  captionLimitForItem,
  handleAdminAction,
  sanitizeQueueItem,
  summarizeCounts,
  buildCardPreviewUrl,
  safeXPostUrl,
  isItemActivelyLocked
};
