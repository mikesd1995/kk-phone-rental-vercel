'use strict';

// Durable Growth Studio queue backed by existing KK Unified Inbox Supabase Postgres (RLS service_role only).
const TABLE = 'kk_growth_queue';

function text(v) {
  return String(v == null ? '' : v).trim();
}

function resolveConfig(env = process.env) {
  const url = text(env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, '');
  const key = text(env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY);
  return { url, key, configured: Boolean(url && key) };
}

function createGrowthStore(options = {}) {
  const env = options.env || process.env;
  const cfg = {
    url: text(options.url || env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, ''),
    key: text(options.serviceKey || env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY)
  };
  const fetchImpl = options.fetchImpl || fetch;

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
      Authorization: `Bearer ${cfg.key}`,
      Accept: 'application/json'
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    const res = await fetchImpl(`${cfg.url}/rest/v1/${pathAndQuery}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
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

  async function getById(id) {
    const clean = text(id);
    if (!/^[0-9a-f-]{36}$/i.test(clean)) return null;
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
    if (!/^[0-9a-f-]{36}$/i.test(clean)) return null;
    const body = Object.assign({}, patch, { updated_at: new Date().toISOString() });
    const rows = await request(`${TABLE}?id=eq.${encodeURIComponent(clean)}`, {
      method: 'PATCH',
      body,
      prefer: 'return=representation'
    });
    return Array.isArray(rows) ? (rows[0] || null) : null;
  }

  async function listQueue({ kind, status, limit = 20 } = {}) {
    const params = [`order=created_at.desc`, `limit=${Math.max(1, Math.min(100, Number(limit) || 20))}`];
    if (kind) params.push(`kind=eq.${encodeURIComponent(kind)}`);
    if (status) params.push(`status=eq.${encodeURIComponent(status)}`);
    const rows = await request(`${TABLE}?${params.join('&')}`);
    return Array.isArray(rows) ? rows : [];
  }

  async function listDueScheduled(nowIso = new Date().toISOString(), limit = 5) {
    const rows = await request(
      `${TABLE}?kind=eq.promo_x&status=eq.scheduled&scheduled_for=lte.${encodeURIComponent(nowIso)}&order=scheduled_for.asc&limit=${Math.max(1, Math.min(20, Number(limit) || 5))}`
    );
    return Array.isArray(rows) ? rows : [];
  }

  async function listRecentPublishedEventIds(days = 5) {
    const since = new Date(Date.now() - Math.max(1, Number(days) || 5) * 86400000).toISOString();
    const rows = await request(
      `${TABLE}?kind=eq.promo_x&status=in.(published,scheduled)&created_at=gte.${encodeURIComponent(since)}&select=event_id,caption_text,status&order=created_at.desc&limit=40`
    );
    return Array.isArray(rows) ? rows : [];
  }

  return {
    upsertItem,
    getById,
    getByDedupKey,
    findByTelegramMessage,
    updateById,
    listQueue,
    listDueScheduled,
    listRecentPublishedEventIds
  };
}

module.exports = {
  TABLE,
  resolveConfig,
  createGrowthStore
};
