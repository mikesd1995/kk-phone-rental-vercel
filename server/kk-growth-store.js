'use strict';

// Durable Growth Studio queue backed by existing KK Unified Inbox Supabase Postgres (RLS service_role only).
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const TABLE = 'kk_growth_queue';
const CONTROL_PAUSE_KEY = 'control:growth_studio_pause';
const DEFAULT_TIMEOUT_MS = 8000;

function text(v) {
  return String(v == null ? '' : v).trim();
}

function isUuid(v) {
  return typeof v === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
}

function storeError(code, status) {
  return Object.assign(new Error(code), { code, status });
}

function validOrigin(url) {
  return /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.supabase\.co$/.test(url);
}

function isHeld(item) {
  const meta = item && item.meta;
  return Boolean(meta && (meta.executing_lock != null || meta.ambiguous_outcome === true ||
    meta.buffer_reconciliation_required === true || meta.x_reconciliation_required === true ||
    ['UNCONFIRMED', 'NEEDS_REVIEW'].includes(meta.lifecycle_state)));
}

function validXReceipt(pub) {
  return Boolean(pub && pub.ok === true && typeof pub.post_id === 'string' &&
    /^[1-9]\d{0,19}$/.test(pub.post_id) &&
    pub.post_url === 'https://x.com/KK_PhoneRental/status/' + pub.post_id);
}

function sameFields(row, fields) {
  return Object.entries(fields).every(([k, v]) => {
    if (k === 'scheduled_for' && v != null) return Date.parse(row[k]) === Date.parse(v);
    return isDeepStrictEqual(row[k], v);
  });
}

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const jsonCopy = value => JSON.parse(JSON.stringify(value));

// This digest binds the review to a snapshot. It never replaces admin authorization.
function reviewRevision(row) {
  if (!row?.id || !row.updated_at) return null;
  return crypto.createHash('sha256').update(JSON.stringify([
    'KK_GROWTH_REVIEW_V2', row.id, row.queue_revision ?? null, row.updated_at
  ])).digest('hex');
}

async function persist(store, expected, patch) {
  if (!expected?.id) throw storeError('GROWTH_SNAPSHOT_REQUIRED');
  const saved = await store.updateById(expected.id, patch, expected);
  if (!saved || saved.id !== expected.id || (patch.status && patch.status !== saved.status)) {
    throw storeError('GROWTH_READBACK_UNVERIFIED');
  }
  return saved;
}

async function assertClaimCurrent(store, row) {
  // A lock read from PostgREST is public to other workers. Only this store's
  // exact, unmodified claim object can authorize a provider call.
  if (store?.ownsClaim?.(row) !== true) throw storeError('GROWTH_NOT_LOCK_OWNER', 409);
  const live = await store.getById(row.id);
  const lock = row._claim_lock_id;
  if (!isUuid(lock) || live?.meta?.executing_lock !== lock ||
      row.meta?.executing_lock !== lock || row.status !== live.status ||
      row.queue_revision !== live.queue_revision || row.updated_at !== live.updated_at) {
    throw storeError('GROWTH_CLAIM_CHANGED', 409);
  }
  const state = await store.getPauseState();
  if (state?.paused !== false || state.uncertain) throw storeError('GROWTH_EXECUTION_PAUSED', 409);
  if (store.ownsClaim(row) !== true) throw storeError('GROWTH_NOT_LOCK_OWNER', 409);
}

async function markUnconfirmed(store, claim, reason, receipt = {}) {
  const meta = appendAuditEntry(claim.meta, reason);
  return persist(store, claim, {
    status: 'failed', error_message: reason,
    meta: { ...meta, ...receipt, executing_lock: null, lifecycle_state: 'UNCONFIRMED', ambiguous_outcome: true }
  });
}

function resolveConfig(env = process.env) {
  const url = text(env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, '');
  const key = text(env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY);
  return { url, key, configured: Boolean(validOrigin(url) && key) };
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
    if (!validOrigin(cfg.url) || !cfg.key) {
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
    try {
      const res = await fetchImpl(cfg.url + '/rest/v1/' + pathAndQuery, {
        method, headers, redirect: 'error', signal: controller.signal,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      if (!res.ok || res.redirected || ![200, 201].includes(res.status)) {
        throw storeError('GROWTH_STORE_HTTP_ERROR', res.status);
      }
      const rows = JSON.parse(await res.text());
      if (!Array.isArray(rows)) throw storeError('GROWTH_STORE_RESPONSE_INVALID');
      return rows;
    } catch (err) {
      if (err?.code === 'GROWTH_STORE_HTTP_ERROR') throw storeError(err.code, err.status);
      throw storeError(controller.signal.aborted ? 'GROWTH_STORE_TIMEOUT' : 'GROWTH_STORE_RESPONSE_INVALID');
    } finally {
      clearTimeout(timer);
    }
  }

  // Object identity is local capability evidence. A read of somebody else's locked row
  // never becomes a claim, even if it contains a perfectly valid-looking lock UUID.
  const snapshots = new WeakMap();
  const owned = new WeakMap();
  function remember(row) {
    if (!plain(row) || !isUuid(row.id) || !plain(row.meta) || !text(row.dedup_key) ||
        !['promo_x','scan_event'].includes(row.kind) ||
        !['pending','published','scheduled','failed','skipped'].includes(row.status) ||
        !Number.isFinite(Date.parse(row.updated_at)) ||
        !(row.queue_revision === null || isUuid(row.queue_revision))) {
      throw storeError('GROWTH_ROW_INVALID');
    }
    snapshots.set(row, jsonCopy(row));
    return row;
  }

  function one(rows, expected) {
    if (rows.length === 0) return null;
    if (rows.length !== 1 || !plain(rows[0]) || !sameFields(rows[0], expected)) {
      throw storeError('GROWTH_ROW_MISMATCH');
    }
    return remember(rows[0]);
  }

  function requireSnapshot(id, row) {
    if (!isUuid(id) || !row || row.id !== id || !snapshots.has(row) ||
        !isDeepStrictEqual(snapshots.get(row), row)) throw storeError('GROWTH_SNAPSHOT_REQUIRED');
  }

  async function verified(rows, expected, previous) {
    const row = one(rows, expected);
    if (!row) throw storeError('GROWTH_VERSION_CONFLICT', 409);
    if (!isUuid(row.queue_revision) || row.queue_revision === previous?.queue_revision) {
      throw storeError('GROWTH_REVISION_UNVERIFIED');
    }
    const actual = await getById(row.id);
    if (!isDeepStrictEqual(actual, row)) throw storeError('GROWTH_READBACK_UNVERIFIED');
    return actual;
  }

  async function insert(record) {
    const row = jsonCopy(record);
    const rows = await request(TABLE + '?on_conflict=dedup_key', {
      method: 'POST', body: { ...row, queue_revision: null },
      prefer: 'resolution=ignore-duplicates,return=representation'
    });
    return verified(rows, row, null);
  }

  async function upsertItem(record, expected = null) {
    if (!plain(record) || !plain(record.meta) || isHeld(record) || record.status !== 'pending' ||
        !text(record.dedup_key) || record.dedup_key.startsWith('control:') ||
        !['promo_x','scan_event'].includes(record.kind) || record.id || record.telegram_message_id ||
        record.x_post_id || record.x_post_url || record.published_event_id || record.scheduled_for) {
      throw storeError('GROWTH_DRAFT_INVALID');
    }
    if (!expected) return insert(record);
    if (expected.kind !== record.kind || expected.dedup_key !== record.dedup_key ||
        expected.status !== 'pending' || expected.x_post_id || expected.x_post_url || isHeld(expected) || expected.kind === 'scan_event') {
      throw storeError('GROWTH_REDRAFT_BLOCKED', 409);
    }
    const { kind, dedup_key, ...patch } = record;
    return updateById(expected.id, { ...patch, telegram_message_id: null, scheduled_for: null }, expected);
  }

  async function insertScanIfAbsent(record) {
    const rows = await request(`${TABLE}?on_conflict=dedup_key`, {
      method: 'POST',
      body: Object.assign({ updated_at: new Date().toISOString() }, record),
      prefer: 'resolution=ignore-duplicates,return=representation'
    });
    return Array.isArray(rows) && rows[0] ? remember(rows[0]) : null;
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
    return Array.isArray(rows) && rows[0] ? remember(rows[0]) : null;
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
    return Array.isArray(rows) && rows[0] ? remember(rows[0]) : null;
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
    return Array.isArray(rows) && rows[0] ? remember(rows[0]) : null;
  }

  async function getById(id) {
    if (!isUuid(id)) return null;
    return one(await request(TABLE + '?id=eq.' + id + '&limit=2'), { id });
  }

  async function getByDedupKey(dedupKey) {
    const clean = text(dedupKey);
    if (!clean) return null;
    return one(await request(TABLE + '?dedup_key=eq.' + encodeURIComponent(clean) + '&limit=2'), { dedup_key: clean });
  }

  async function findByTelegramMessage(chatId, messageId) {
    const c = text(chatId);
    const m = Number(messageId);
    if (!/^-?[1-9]\d*$/.test(c) || !Number.isSafeInteger(m) || m <= 0) return null;
    const rows = await request(TABLE + '?telegram_chat_id=eq.' + c + '&telegram_message_id=eq.' + m + '&limit=2');
    return one(rows, { telegram_chat_id: c, telegram_message_id: m });
  }

  function ownsClaim(row) {
    const capability = owned.get(row);
    if (!capability || capability.lock !== row._claim_lock_id || capability.lock !== row.meta?.executing_lock) return false;
    requireSnapshot(row.id, row);
    return true;
  }

  async function compareAndSet(row, patch, claim = false, capability = null) {
    requireSnapshot(row.id, row);
    const lock = row.meta.executing_lock;
    const body = jsonCopy(patch);
    const filter = [
      'id=eq.' + row.id,
      'status=eq.' + row.status,
      'kind=eq.' + row.kind,
      'queue_revision=' + (row.queue_revision === null ? 'is.null' : 'eq.' + row.queue_revision),
      'updated_at=eq.' + encodeURIComponent(row.updated_at),
      'meta->>executing_lock=' + (lock == null ? 'is.null' : 'eq.' + encodeURIComponent(lock))
    ].join('&');
    // The trigger strips the execution proof from NEW before persistence and
    // returning. No raw proof is exposed on the row, public lock or audit.
    const wire = capability ? { ...body, meta: { ...body.meta, claim_proof: capability.proof } } : body;
    const rows = await request(TABLE + '?' + filter, { method: 'PATCH', body: wire, prefer: 'return=representation' });
    if (claim && !rows.length) return null;
    const { updated_at, queue_revision, ...unchanged } = row;
    return verified(rows, { ...unchanged, ...body }, row);
  }

  async function checkpointBuffer(expected, postId) {
    if (!ownsClaim(expected) || expected.kind !== 'promo_x' || !expected.dedup_key.startsWith('promo:')) {
      throw storeError('GROWTH_NOT_LOCK_OWNER');
    }
    const previous = expected.meta;
    const first = previous.buffer_reconciliation_required !== true;
    if (previous.buffer_post_id != null || (first ? postId !== null :
        typeof postId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(postId))) {
      throw storeError('GROWTH_CHECKPOINT_INVALID');
    }
    const meta = { ...previous, buffer_reconciliation_required: true, buffer_post_id: postId };
    const saved = await compareAndSet(expected, { meta }, false, owned.get(expected));
    if (!ownsClaim(expected)) throw storeError('GROWTH_NOT_LOCK_OWNER');
    // Advance only after exact SQL RETURNING and independent SELECT agree.
    Object.assign(expected, saved);
    snapshots.set(expected, jsonCopy(saved));
    return expected;
  }

  async function updateById(id, patch, expected) {
    requireSnapshot(id, expected);
    if (expected.dedup_key.startsWith('control:') || expected.status === 'published' ||
        !plain(patch) || ['id','queue_revision','kind','dedup_key','created_at','updated_at'].some(k => Object.hasOwn(patch,k))) {
      throw storeError('GROWTH_TRANSITION_INVALID');
    }
    const capability = owned.get(expected);
    const lock = capability?.lock;
    const change = jsonCopy(patch);
    if (lock) {
      if (!ownsClaim(expected) || !plain(change.meta) || change.meta.executing_lock !== null) {
        throw storeError('GROWTH_NOT_LOCK_OWNER');
      }
      change.meta.completed_lock = lock;
      delete change.meta.claim_proof_hash;
      if (change.status === 'failed') {
        change.meta.ambiguous_outcome = true;
        change.meta.lifecycle_state = 'UNCONFIRMED';
      }
    } else if (isHeld(expected) || change.meta?.executing_lock != null || change.status === 'published' ||
               change.x_post_id || change.x_post_url || change.published_event_id) {
      throw storeError('GROWTH_NOT_LOCK_OWNER');
    }
    if (change.status === 'scheduled' && (expected.kind !== 'promo_x' || !expected.dedup_key.startsWith('promo:') ||
        !['pending','scheduled'].includes(expected.status) || !Number.isFinite(Date.parse(change.scheduled_for)))) {
      throw storeError('GROWTH_SCHEDULE_INVALID');
    }
    const edited = !lock && (['caption_text','min_price','variant_index','lang','event_name','poster_url'].some(k => k in change) ||
      (change.meta && change.meta.template_style !== expected.meta.template_style));
    if (edited) {
      change.status = 'pending';
      change.scheduled_for = null;
      change.telegram_message_id = null;
      change.meta = { ...(change.meta || expected.meta), lifecycle_state: 'PENDING_APPROVAL' };
    }
    if (change.meta && (edited || change.status === 'skipped' || change.status === 'pending')) {
      delete change.meta.approval_binding;
      delete change.meta.schedule_binding;
      delete change.meta.approved_at;
    }
    const result = await compareAndSet(expected, change, false, capability);
    owned.delete(expected);
    return result;
  }

  async function claimForExecution(id, allowedStatuses, metaPatch, expected) {
    requireSnapshot(id, expected);
    if (!Array.isArray(allowedStatuses) || !allowedStatuses.includes(expected.status) ||
        !['pending','scheduled'].includes(expected.status) || isHeld(expected) ||
        (expected.kind === 'scan_event' && expected.meta?.scan_delivery_attempt) ||
        expected.dedup_key.startsWith('control:')) return null;
    const lock = crypto.randomUUID();
    const proof = crypto.randomBytes(32).toString('hex');
    const nextMeta = {
      ...appendAuditEntry(expected.meta, 'EXECUTION_CLAIMED', { lock_id: lock, actor: text(metaPatch?.actor) || 'telegram' }),
      executing_lock: lock, executing_locked_at: new Date().toISOString(),
      claim_proof_hash: crypto.createHash('sha256').update(proof).digest('hex'),
      lifecycle_state: text(metaPatch?.lifecycle_state) || 'EXECUTING'
    };
    const row = await compareAndSet(expected, { meta: nextMeta }, true);
    if (!row) return null;
    owned.set(row, { lock, proof });
    Object.defineProperty(row, '_claim_lock_id', { value: lock });
    return row;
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
    return rows.map(remember);
  }

  async function listUnsentPending({ kind, limit = 5 } = {}) {
    const params = [
      `dedup_key=not.like.control:*`,
      `status=eq.pending`,
      `telegram_message_id=is.null`,
      'meta->>executing_lock=is.null',
      'meta->>ambiguous_outcome=is.null',
      `order=created_at.asc`,
      `limit=${Math.max(1, Math.min(25, Number(limit) || 5))}`
    ];
    if (kind) params.push(`kind=eq.${encodeURIComponent(kind)}`);
    const rows = await request(`${TABLE}?${params.join('&')}`);
    return rows.map(remember).filter(row => !isHeld(row));
  }

  async function listDueScheduled(nowIso = new Date().toISOString(), limit = 5) {
    const rows = await request(
      `${TABLE}?dedup_key=like.promo:*&kind=eq.promo_x&status=eq.scheduled&meta->>executing_lock=is.null&meta->>lifecycle_state=eq.APPROVED&scheduled_for=lte.${encodeURIComponent(nowIso)}&order=scheduled_for.asc,id.asc&limit=${Math.max(1, Math.min(20, Number(limit) || 5))}`
    );
    return rows.map(remember).filter(row => !isHeld(row));
  }

  async function listRecentPublishedEventIds(days = 5) {
    const since = new Date(Date.now() - Math.max(1, Number(days) || 5) * 86400000).toISOString();
    const rows = await request(
      `${TABLE}?dedup_key=like.promo:*&kind=eq.promo_x&status=in.(published,scheduled)&created_at=gte.${encodeURIComponent(since)}&select=event_id,caption_text,status&order=created_at.desc&limit=40`
    );
    return rows;
  }

  function pauseState(row) {
    if (!row || row.kind !== 'promo_x' || row.status !== 'skipped' || row.dedup_key !== CONTROL_PAUSE_KEY ||
        typeof row.meta.paused !== 'boolean' || isHeld(row)) throw storeError('GROWTH_PAUSE_UNVERIFIED');
    return { paused: row.meta.paused, revision: reviewRevision(row), updated_at: row.updated_at, actor: text(row.meta.actor), reason: text(row.meta.reason) };
  }

  async function getPauseState() {
    return pauseState(await getByDedupKey(CONTROL_PAUSE_KEY));
  }

  async function setPauseState({ paused, actor = 'owner', reason = '', expectedRevision } = {}) {
    if (typeof paused !== 'boolean') throw storeError('GROWTH_PAUSE_INVALID');
    const existing = await getByDedupKey(CONTROL_PAUSE_KEY);
    if (existing) pauseState(existing);
    else if (!paused) throw storeError('GROWTH_PAUSE_UNVERIFIED');
    if (expectedRevision !== undefined && (!existing || reviewRevision(existing) !== expectedRevision)) {
      throw storeError('GROWTH_VERSION_CONFLICT', 409);
    }
    const detail = { actor: text(actor).startsWith('telegram:') ? 'telegram_owner' : text(actor), reason: text(reason).slice(0,160) };
    const meta = { ...appendAuditEntry(existing?.meta, paused ? 'EMERGENCY_PAUSE_ON' : 'EMERGENCY_PAUSE_OFF', detail),
      paused, ...detail, updated_at: new Date().toISOString() };
    const saved = existing
      ? await compareAndSet(existing, { meta })
      : await insert({ kind: 'promo_x', status: 'skipped', dedup_key: CONTROL_PAUSE_KEY,
        event_name: 'SYSTEM_CONTROL_GROWTH_PAUSE', lang: 'th', meta });
    return pauseState(saved);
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
    ownsClaim,
    checkpointBuffer,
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
  validXReceipt,
  isHeld,
  reviewRevision,
  persist,
  assertClaimCurrent,
  markUnconfirmed,
  appendAuditEntry,
  createGrowthStore
};
