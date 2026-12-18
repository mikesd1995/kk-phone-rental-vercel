'use strict';

// Durable Growth Studio queue backed by existing KK Unified Inbox Supabase Postgres (RLS service_role only).
const crypto = require('node:crypto');

const TABLE = 'kk_growth_queue';
const CONTROL_PAUSE_KEY = 'control:growth_studio_pause';
const DEFAULT_TIMEOUT_MS = 8000;

function text(v) {
  return String(v == null ? '' : v).trim();
}

function isUuid(v) {
  return /^[0-9a-f-]{36}$/i.test(text(v));
}

function resolveConfig(env = process.env) {
  const url = text(env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, '');
  const key = text(env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY);
  return { url, key, configured: Boolean(url && key) };
}

function appendAuditEntry(existingMeta, event, detail = {}) {
  const base = (existingMeta && typeof existingMeta === 'object' && !Array.isArray(existingMeta))
    ? Object.assign({}, existingMeta)
    : {};
  const trail = Array.isArray(base.audit_trail) ? base.audit_trail.slice(-19) : [];
  trail.push(Object.assign({ at: new Date().toISOString(), event: text(event) }, detail));
  base.audit_trail = trail;
  return base;
}

function createGrowthStore(options = {}) {
  const env = options.env || process.env;
  const cfg = {
    url: text(options.url || env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, ''),
    key: text(options.serviceKey || env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY)
  };
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);

  function ensureConfigured() {
    if (!cfg.url || !cfg.key) {
      throw Object.assign(new Error('KK_INBOX_SUPABASE_URL and KK_INBOX_SUPABASE_SERVICE_ROLE_KEY are required'), {
        code: 'GROWTH_STORE_CONFIG_REQUIRED'
      });
    }
  }

  async function request(pathAndQuery, { method = 'GET', body, prefer } = {}) {
    ensureConfigured();
    const headers = {
      apikey: cfg.key,
      Accept: 'application/json'
    };
    // Opaque sb_secret_ keys authenticate via apikey only; JWT service_role keys also send Bearer.
    if (!/^sb_secret_/.test(cfg.key)) {
      headers.Authorization = `Bearer ${cfg.key}`;
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${cfg.url}/rest/v1/${pathAndQuery}`, {
        method,
        headers,
        signal: controller.signal,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw Object.assign(new Error(`Growth store ${method} timed out after ${timeoutMs}ms`), {
          code: 'GROWTH_STORE_TIMEOUT'
        });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const raw = await res.text();
    if (!res.ok) {
      throw Object.assign(new Error(`Growth store ${method} failed (${res.status})`), {
        code: 'GROWTH_STORE_HTTP_ERROR',
        status: res.status,
        detail: raw.slice(0, 240)
      });
    }
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  async function upsertItem(record) {
    const nowIso = new Date().toISOString();
    const row = Object.assign({ updated_at: nowIso }, record);
    const rows = await request(`${TABLE}?on_conflict=dedup_key`, {
      method: 'POST',
      body: row,
      prefer: 'resolution=merge-duplicates,return=representation'
    });
    return Array.isArray(rows) ? (rows[0] || null) : rows;
  }

  async function insertScanIfAbsent(record) {
    const rows = await request(`${TABLE}?on_conflict=dedup_key`, {
      method: 'POST',
      body: Object.assign({ updated_at: new Date().toISOString() }, record),
      prefer: 'resolution=ignore-duplicates,return=representation'
    });
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function claimScanDelivery(item) {
    if (!item || !isUuid(item.id)) return null;
    const current = await getById(item.id);
    if (!current || current.telegram_message_id || current.status !== 'pending' ||
        current.meta?.scan_delivery_attempt || current.meta?.executing_lock) return null;
    const meta = Object.assign({}, current.meta, {
      scan_delivery_attempt: crypto.randomUUID(),
      delivery_status: 'SENDING'
    });
    const rows = await request(
      `${TABLE}?id=eq.${encodeURIComponent(item.id)}&kind=eq.scan_event&status=eq.pending&telegram_message_id=is.null&meta->>scan_delivery_attempt=is.null&meta->>executing_lock=is.null&updated_at=eq.${encodeURIComponent(current.updated_at)}`,
      { method: 'PATCH', body: { meta, updated_at: new Date().toISOString() }, prefer: 'return=representation' }
    );
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function settleScanDelivery(item, { chatId, messageId, media, error, definiteReject = false }) {
    const attempt = text(item?.meta?.scan_delivery_attempt);
    if (!isUuid(item?.id) || !attempt) return null;
    const current = await getById(item.id);
    if (!current || current.kind !== 'scan_event' || current.status !== 'pending' ||
        current.meta?.scan_delivery_attempt !== attempt || current.meta?.executing_lock ||
        current.telegram_message_id) return null;
    const meta = Object.assign(
      appendAuditEntry(current.meta, messageId ? 'SCAN_CARD_DELIVERED' : 'TELEGRAM_DELIVERY_FAILED'),
      messageId ? {
        scan_delivery_attempt: null, delivery_status: 'SENT', delivery_media: media,
        lifecycle_state: 'PENDING_APPROVAL', last_delivery_error: null
      } : {
        ...(definiteReject ? { scan_delivery_attempt: null } : {}),
        delivery_status: definiteReject ? 'RETRY_PENDING' : 'RECONCILIATION_REQUIRED',
        last_delivery_error: error
      }
    );
    const rows = await request(
      `${TABLE}?id=eq.${encodeURIComponent(item.id)}&kind=eq.scan_event&status=eq.pending&telegram_message_id=is.null&meta->>scan_delivery_attempt=eq.${encodeURIComponent(attempt)}&meta->>executing_lock=is.null&updated_at=eq.${encodeURIComponent(current.updated_at)}`,
      { method: 'PATCH', body: {
        meta, updated_at: new Date().toISOString(), error_message: error || null,
        ...(messageId ? { telegram_chat_id: String(chatId), telegram_message_id: Number(messageId) } : {})
      }, prefer: 'return=representation' }
    );
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function skipScanIfIdle(item, event, error = null) {
    if (!isUuid(item?.id) || item.kind !== 'scan_event' || item.status !== 'pending' ||
        item.meta?.scan_delivery_attempt || item.meta?.executing_lock) return null;
    const meta = Object.assign(appendAuditEntry(item.meta, event), { lifecycle_state: 'REJECTED' });
    const rows = await request(
      `${TABLE}?id=eq.${encodeURIComponent(item.id)}&kind=eq.scan_event&status=eq.pending&meta->>scan_delivery_attempt=is.null&meta->>executing_lock=is.null&updated_at=eq.${encodeURIComponent(item.updated_at)}`,
      { method: 'PATCH', body: { status: 'skipped', meta, error_message: error, updated_at: new Date().toISOString() },
        prefer: 'return=representation' }
    );
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function getById(id) {
    const clean = text(id);
    if (!isUuid(clean)) return null;
    const rows = await request(`${TABLE}?id=eq.${encodeURIComponent(clean)}&limit=1`);
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function getByDedupKey(dedupKey) {
    const clean = text(dedupKey);
    if (!clean) return null;
    const rows = await request(`${TABLE}?dedup_key=eq.${encodeURIComponent(clean)}&limit=1`);
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function findByTelegramMessage(chatId, messageId) {
    const c = text(chatId);
    const m = Number(messageId);
    if (!c || !Number.isFinite(m)) return null;
    const rows = await request(
      `${TABLE}?telegram_chat_id=eq.${encodeURIComponent(c)}&telegram_message_id=eq.${Math.trunc(m)}&limit=1`
    );
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function updateById(id, patch) {
    const clean = text(id);
    if (!isUuid(clean)) return null;
    const body = Object.assign({}, patch, { updated_at: new Date().toISOString() });
    const rows = await request(`${TABLE}?id=eq.${encodeURIComponent(clean)}`, {
      method: 'PATCH',
      body,
      prefer: 'return=representation'
    });
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  // Atomic Postgres row-lock claim to prevent duplicate Telegram callback / cron execution races.
  // Stale locks older than 5 minutes (e.g. from lambda hard timeout) are safely reclaimable.
  async function claimForExecution(id, allowedStatuses = ['pending', 'scheduled'], metaPatch = {}) {
    const clean = text(id);
    if (!isUuid(clean)) return null;
    const current = await getById(clean);
    if (!current || (current.meta && current.meta.buffer_reconciliation_required === true) ||
        (current.kind === 'scan_event' && current.meta?.scan_delivery_attempt)) return null;
    const statuses = (Array.isArray(allowedStatuses) ? allowedStatuses : ['pending'])
      .map(s => text(s))
      .filter(Boolean);
    if (!statuses.includes(text(current.status))) return null;

    const existingLock = text(current.meta && current.meta.executing_lock);
    const lockedAtMs = Date.parse(text(current.meta && current.meta.executing_locked_at));
    const lockIsStale = Boolean(existingLock && Number.isFinite(lockedAtMs) && (Date.now() - lockedAtMs) > 5 * 60 * 1000);
    if (existingLock && !lockIsStale) return null;

    const lockId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const nextMeta = Object.assign(
      appendAuditEntry(current.meta, lockIsStale ? 'STALE_EXECUTION_LOCK_RECLAIMED' : 'EXECUTION_CLAIMED', { lock_id: lockId }),
      metaPatch,
      {
        executing_lock: lockId,
        executing_locked_at: nowIso,
        lifecycle_state: text(metaPatch.lifecycle_state) || 'EXECUTING'
      }
    );
    const statusFilter = `status=in.(${statuses.map(encodeURIComponent).join(',')})`;
    const lockFilter = lockIsStale
      ? `meta->>executing_lock=eq.${encodeURIComponent(existingLock)}`
      : `meta->>executing_lock=is.null`;
    const scanFence = current.kind === 'scan_event'
      ? `&kind=eq.scan_event&meta->>scan_delivery_attempt=is.null&updated_at=eq.${encodeURIComponent(current.updated_at)}`
      : '';
    const rows = await request(
      `${TABLE}?id=eq.${encodeURIComponent(clean)}&${statusFilter}&${lockFilter}${scanFence}`,
      {
        method: 'PATCH',
        body: { meta: nextMeta, updated_at: nowIso },
        prefer: 'return=representation'
      }
    );
    const claimed = Array.isArray(rows) ? (rows[0] || null) : null;
    return claimed ? Object.assign({}, claimed, { _claim_lock_id: lockId }) : null;
  }

  async function listQueue({ kind, status, dedupPrefix, eventDate, limit = 20 } = {}) {
    const cleanPrefix = text(dedupPrefix);
    const dedupFilter = cleanPrefix
      ? `dedup_key=like.${encodeURIComponent(cleanPrefix)}*`
      : (kind === 'promo_x' ? `dedup_key=like.promo:*` : `dedup_key=not.like.control:*`);
    const params = [
      dedupFilter,
      `order=created_at.desc`,
      `limit=${Math.max(1, Math.min(100, Number(limit) || 20))}`
    ];
    if (kind) params.push(`kind=eq.${encodeURIComponent(kind)}`);
    if (status) params.push(`status=eq.${encodeURIComponent(status)}`);
    if (eventDate) params.push(`event_date=eq.${encodeURIComponent(eventDate)}`);
    const rows = await request(`${TABLE}?${params.join('&')}`);
    return Array.isArray(rows) ? rows : [];
  }

  async function listUnsentPending({ kind, limit = 5 } = {}) {
    const params = [
      `dedup_key=not.like.control:*`,
      `status=eq.pending`,
      `telegram_message_id=is.null`,
      `order=created_at.asc`,
      `limit=${Math.max(1, Math.min(25, Number(limit) || 5))}`
    ];
    if (kind) params.push(`kind=eq.${encodeURIComponent(kind)}`);
    const rows = await request(`${TABLE}?${params.join('&')}`);
    return Array.isArray(rows) ? rows : [];
  }

  async function listDueScheduled(nowIso = new Date().toISOString(), limit = 5) {
    const rows = await request(
      `${TABLE}?dedup_key=like.promo:*&kind=eq.promo_x&status=eq.scheduled&scheduled_for=lte.${encodeURIComponent(nowIso)}&order=scheduled_for.asc&limit=${Math.max(1, Math.min(20, Number(limit) || 5))}`
    );
    return Array.isArray(rows) ? rows : [];
  }

  async function listRecentPublishedEventIds(days = 5) {
    const since = new Date(Date.now() - Math.max(1, Number(days) || 5) * 86400000).toISOString();
    const rows = await request(
      `${TABLE}?dedup_key=like.promo:*&kind=eq.promo_x&status=in.(published,scheduled)&created_at=gte.${encodeURIComponent(since)}&select=event_id,caption_text,status&order=created_at.desc&limit=40`
    );
    return Array.isArray(rows) ? rows : [];
  }

  async function getPauseState() {
    const row = await getByDedupKey(CONTROL_PAUSE_KEY);
    const meta = (row && row.meta && typeof row.meta === 'object') ? row.meta : {};
    return {
      paused: meta.paused === true,
      updated_at: text(meta.updated_at || (row && row.updated_at)),
      actor: text(meta.actor),
      reason: text(meta.reason)
    };
  }

  async function setPauseState({ paused, actor = 'owner', reason = '' } = {}) {
    const existing = await getByDedupKey(CONTROL_PAUSE_KEY);
    const nowIso = new Date().toISOString();
    const nextMeta = Object.assign(
      appendAuditEntry(existing && existing.meta, paused ? 'EMERGENCY_PAUSE_ON' : 'EMERGENCY_PAUSE_OFF', {
        actor: text(actor || 'owner'),
        reason: text(reason).slice(0, 160)
      }),
      {
        paused: Boolean(paused),
        actor: text(actor || 'owner'),
        reason: text(reason).slice(0, 160),
        updated_at: nowIso
      }
    );
    await upsertItem({
      kind: 'promo_x',
      status: 'skipped',
      dedup_key: CONTROL_PAUSE_KEY,
      event_name: 'SYSTEM_CONTROL_GROWTH_PAUSE',
      lang: 'th',
      meta: nextMeta
    });
    return { paused: Boolean(paused), updated_at: nowIso, actor: text(actor || 'owner'), reason: text(reason).slice(0, 160) };
  }

  return {
    upsertItem,
    insertScanIfAbsent,
    claimScanDelivery,
    settleScanDelivery,
    skipScanIfIdle,
    getById,
    getByDedupKey,
    findByTelegramMessage,
    updateById,
    claimForExecution,
    listQueue,
    listUnsentPending,
    listDueScheduled,
    listRecentPublishedEventIds,
    getPauseState,
    setPauseState
  };
}

module.exports = {
  TABLE,
  CONTROL_PAUSE_KEY,
  resolveConfig,
  appendAuditEntry,
  createGrowthStore
};
