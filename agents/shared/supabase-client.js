'use strict';

// Shared Supabase REST State Bus client for KK Phone Rental Agents OS.
// Uses Node 24 built-in fetch (zero external SDK dependencies) and matches
// KK's service_role-only RLS contract (supports both sb_secret_ and JWT keys).

const DEFAULT_TIMEOUT_MS = 8000;

const JOB_STATUSES = Object.freeze([
  'NEW', 'BRIEFED', 'ASSET_READY', 'DRAFT_READY',
  'QC_PASSED', 'QC_FAILED', 'PENDING_APPROVAL',
  'APPROVED', 'REJECTED', 'PUBLISHED', 'COMPLETED', 'FAILED', 'DEAD_LETTER'
]);

const APPROVAL_DECISIONS = Object.freeze([
  'PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXPIRED'
]);

const CIRCUIT_STATES = Object.freeze(['CLOSED', 'OPEN', 'HALF_OPEN']);

function text(value) {
  return String(value == null ? '' : value).trim();
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text(value));
}

function resolveConfig(env = process.env) {
  const url = text(env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, '');
  const key = text(env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY);
  return { url, key, configured: Boolean(url && key) };
}

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message || code), { code }, extra);
}

function bangkokPeriodStartIso(period = 'today', now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  // ICT is fixed UTC+7 (no DST).
  const ictMs = date.getTime() + 7 * 60 * 60 * 1000;
  const ict = new Date(ictMs);
  const year = ict.getUTCFullYear();
  const month = ict.getUTCMonth();
  const day = period === 'month' ? 1 : ict.getUTCDate();
  const startUtcMs = Date.UTC(year, month, day, 0, 0, 0, 0) - 7 * 60 * 60 * 1000;
  return new Date(startUtcMs).toISOString();
}

function createSupabaseClient(options = {}) {
  const env = options.env || process.env;
  const cfg = {
    url: text(options.url || env.KK_INBOX_SUPABASE_URL).replace(/\/+$/, ''),
    key: text(options.serviceKey || env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY)
  };
  const fetchImpl = options.fetchImpl || global.fetch;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);

  function isConfigured() {
    return Boolean(cfg.url && cfg.key);
  }

  function ensureConfigured() {
    if (!isConfigured()) {
      throw fail(
        'AGENTS_SUPABASE_CONFIG_REQUIRED',
        'KK_INBOX_SUPABASE_URL and KK_INBOX_SUPABASE_SERVICE_ROLE_KEY are required'
      );
    }
  }

  async function request(pathAndQuery, { method = 'GET', body, prefer } = {}) {
    ensureConfigured();
    const headers = {
      apikey: cfg.key,
      Accept: 'application/json'
    };
    // Opaque sb_secret_ keys authenticate via apikey only; JWT keys also pass Bearer.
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
        throw fail('AGENTS_SUPABASE_TIMEOUT', `Supabase ${method} timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const raw = await res.text();
    if (!res.ok) {
      throw fail(
        'AGENTS_SUPABASE_HTTP_ERROR',
        `Supabase ${method} failed (${res.status})`,
        { status: res.status, detail: raw.slice(0, 240) }
      );
    }
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  // --- 1. agent_jobs ---

  async function enqueueJob({
    idempotencyKey,
    jobType,
    ownerAgent,
    status = 'NEW',
    priority = 5,
    scheduledAt = null,
    payload = {},
    maxRetries = 3
  } = {}) {
    const key = text(idempotencyKey);
    const type = text(jobType);
    const owner = text(ownerAgent);
    if (!key) throw fail('INVALID_JOB_IDEMPOTENCY_KEY', 'idempotencyKey is required');
    if (!type) throw fail('INVALID_JOB_TYPE', 'jobType is required');
    if (!owner) throw fail('INVALID_JOB_OWNER', 'ownerAgent is required');
    if (!JOB_STATUSES.includes(status)) throw fail('INVALID_JOB_STATUS', `Invalid status: ${status}`);

    const rows = await request('agent_jobs?on_conflict=idempotency_key', {
      method: 'POST',
      prefer: 'resolution=ignore-duplicates,return=representation',
      body: {
        idempotency_key: key,
        job_type: type,
        owner_agent: owner,
        status,
        priority: Number.isFinite(Number(priority)) ? Number(priority) : 5,
        scheduled_at: scheduledAt || null,
        payload: payload && typeof payload === 'object' ? payload : {},
        max_retries: Number.isFinite(Number(maxRetries)) ? Number(maxRetries) : 3
      }
    });
    if (Array.isArray(rows) && rows.length > 0) {
      return { inserted: true, job: rows[0] };
    }
    const existing = await getJobByIdempotencyKey(key);
    return { inserted: false, job: existing };
  }

  async function getJobById(jobId) {
    const id = text(jobId);
    if (!isUuid(id)) throw fail('INVALID_JOB_ID', 'jobId must be a valid UUID');
    const rows = await request(`agent_jobs?id=eq.${encodeURIComponent(id)}&limit=1`);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function getJobByIdempotencyKey(idempotencyKey) {
    const key = text(idempotencyKey);
    if (!key) return null;
    const rows = await request(`agent_jobs?idempotency_key=eq.${encodeURIComponent(key)}&limit=1`);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function listJobs({ status, ownerAgent, jobType, limit = 25 } = {}) {
    const params = ['select=*'];
    if (status) {
      const list = Array.isArray(status) ? status : [status];
      for (const s of list) {
        if (!JOB_STATUSES.includes(s)) throw fail('INVALID_JOB_STATUS', `Invalid status: ${s}`);
      }
      params.push(list.length === 1 ? `status=eq.${encodeURIComponent(list[0])}` : `status=in.(${list.map(encodeURIComponent).join(',')})`);
    }
    if (ownerAgent) params.push(`owner_agent=eq.${encodeURIComponent(text(ownerAgent))}`);
    if (jobType) params.push(`job_type=eq.${encodeURIComponent(text(jobType))}`);
    params.push('order=priority.asc,created_at.desc');
    params.push(`limit=${Math.max(1, Math.min(200, Number(limit) || 25))}`);
    const rows = await request(`agent_jobs?${params.join('&')}`);
    return Array.isArray(rows) ? rows : [];
  }

  async function updateJob(jobId, patch = {}) {
    const id = text(jobId);
    if (!isUuid(id)) throw fail('INVALID_JOB_ID', 'jobId must be a valid UUID');
    if (patch.status && !JOB_STATUSES.includes(patch.status)) {
      throw fail('INVALID_JOB_STATUS', `Invalid status: ${patch.status}`);
    }
    const body = Object.assign({}, patch, { updated_at: new Date().toISOString() });
    const rows = await request(`agent_jobs?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function retryJob(jobId) {
    const job = await getJobById(jobId);
    if (!job) throw fail('JOB_NOT_FOUND', `Job ${jobId} not found`);
    if (job.status !== 'FAILED' && job.status !== 'DEAD_LETTER') {
      throw fail('JOB_NOT_RETRYABLE', `Job ${jobId} is in status ${job.status}, expected FAILED or DEAD_LETTER`);
    }
    const prevStatus = text(job.payload && job.payload.previous_status);
    const nextStatus = JOB_STATUSES.includes(prevStatus) && prevStatus !== 'FAILED' && prevStatus !== 'DEAD_LETTER'
      ? prevStatus
      : 'NEW';
    return updateJob(job.id, {
      status: nextStatus,
      retry_count: 0,
      error_message: null
    });
  }

  // --- 2. agent_approvals ---

  async function createApproval({
    jobId,
    requestedBy,
    approvalTier = 'TIER_1',
    summary,
    telegramChatId = null,
    telegramTopicId = null,
    telegramMessageId = null
  } = {}) {
    if (!isUuid(jobId)) throw fail('INVALID_JOB_ID', 'jobId must be a valid UUID');
    const rows = await request('agent_approvals', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        job_id: jobId,
        requested_by: text(requestedBy) || 'unknown',
        approval_tier: approvalTier === 'TIER_2' ? 'TIER_2' : 'TIER_1',
        summary: text(summary) || '(no summary)',
        telegram_chat_id: telegramChatId,
        telegram_topic_id: telegramTopicId,
        telegram_message_id: telegramMessageId,
        decision: 'PENDING'
      }
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function getApprovalById(approvalId) {
    const id = text(approvalId);
    if (!isUuid(id)) throw fail('INVALID_APPROVAL_ID', 'approvalId must be a valid UUID');
    const rows = await request(`agent_approvals?id=eq.${encodeURIComponent(id)}&limit=1`);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function listPendingApprovals({ limit = 50 } = {}) {
    const rows = await request(
      `agent_approvals?decision=eq.PENDING&order=created_at.desc&limit=${Math.max(1, Math.min(200, Number(limit) || 50))}`
    );
    return Array.isArray(rows) ? rows : [];
  }

  async function decideApproval(approvalId, { decision, decidedBy, decisionNote = null } = {}) {
    const id = text(approvalId);
    if (!isUuid(id)) throw fail('INVALID_APPROVAL_ID', 'approvalId must be a valid UUID');
    if (!APPROVAL_DECISIONS.includes(decision) || decision === 'PENDING') {
      throw fail('INVALID_APPROVAL_DECISION', `Invalid decision: ${decision}`);
    }
    const existing = await getApprovalById(id);
    if (!existing) throw fail('APPROVAL_NOT_FOUND', `Approval ${id} not found`);

    const rows = await request(`agent_approvals?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: {
        decision,
        decided_by: text(decidedBy) || 'owner',
        decision_note: decisionNote == null ? null : text(decisionNote),
        decided_at: new Date().toISOString()
      }
    });
    const updatedApproval = Array.isArray(rows) && rows[0] ? rows[0] : null;

    let updatedJob = null;
    if (existing.job_id) {
      if (decision === 'APPROVED') {
        updatedJob = await updateJob(existing.job_id, { status: 'APPROVED' });
      } else if (decision === 'REJECTED') {
        updatedJob = await updateJob(existing.job_id, { status: 'REJECTED' });
      } else if (decision === 'EDITED') {
        updatedJob = await updateJob(existing.job_id, { status: 'DRAFT_READY' });
      }
    }
    return { approval: updatedApproval, job: updatedJob };
  }

  // --- 3. agent_heartbeats ---

  async function getHeartbeat(agentName) {
    const name = text(agentName);
    if (!name) return null;
    const rows = await request(`agent_heartbeats?agent_name=eq.${encodeURIComponent(name)}&limit=1`);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function listHeartbeats() {
    const rows = await request('agent_heartbeats?select=*&order=department.asc,agent_name.asc');
    return Array.isArray(rows) ? rows : [];
  }

  async function upsertHeartbeat(row = {}) {
    const name = text(row.agent_name);
    if (!name) throw fail('INVALID_AGENT_NAME', 'agent_name is required');
    if (row.circuit_state && !CIRCUIT_STATES.includes(row.circuit_state)) {
      throw fail('INVALID_CIRCUIT_STATE', `Invalid circuit_state: ${row.circuit_state}`);
    }
    const payload = Object.assign({ updated_at: new Date().toISOString() }, row, { agent_name: name });
    const rows = await request('agent_heartbeats?on_conflict=agent_name', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: payload
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function setAgentPaused(agentName, paused, { resetCircuit = false } = {}) {
    const name = text(agentName);
    if (!name) throw fail('INVALID_AGENT_NAME', 'agent_name is required');
    const patch = {
      is_paused: Boolean(paused),
      updated_at: new Date().toISOString()
    };
    if (resetCircuit) {
      patch.circuit_state = 'CLOSED';
      patch.consecutive_failures = 0;
      patch.last_error = null;
    }
    const filter = name === 'all' ? 'agent_name=neq.__none__' : `agent_name=eq.${encodeURIComponent(name)}`;
    const rows = await request(`agent_heartbeats?${filter}`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: patch
    });
    return Array.isArray(rows) ? rows : [];
  }

  // --- 4. agent_audit_log ---

  async function appendAuditLog({
    agentName,
    jobId = null,
    action,
    modelUsed = null,
    tokensIn = 0,
    tokensOut = 0,
    estimatedCostUsd = 0,
    metadata = {}
  } = {}) {
    const name = text(agentName);
    const act = text(action);
    if (!name || !act) throw fail('INVALID_AUDIT_LOG', 'agentName and action are required');
    const rows = await request('agent_audit_log', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        agent_name: name,
        job_id: jobId && isUuid(jobId) ? jobId : null,
        action: act,
        model_used: modelUsed ? text(modelUsed) : null,
        tokens_in: Math.max(0, Math.round(Number(tokensIn) || 0)),
        tokens_out: Math.max(0, Math.round(Number(tokensOut) || 0)),
        estimated_cost_usd: Number(Number(estimatedCostUsd || 0).toFixed(6)),
        metadata: metadata && typeof metadata === 'object' ? metadata : {}
      }
    });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  async function getSpendSummary({ period = 'today', now = new Date() } = {}) {
    const sinceIso = bangkokPeriodStartIso(period === 'month' ? 'month' : 'today', now);
    const rows = await request(
      `agent_audit_log?select=agent_name,model_used,tokens_in,tokens_out,estimated_cost_usd,created_at&created_at=gte.${encodeURIComponent(sinceIso)}&order=created_at.desc&limit=5000`
    );
    const list = Array.isArray(rows) ? rows : [];
    const byAgent = {};
    let totalCostUsd = 0;
    let totalTokensIn = 0;
    let totalTokensOut = 0;

    for (const r of list) {
      const name = text(r.agent_name) || 'unknown';
      const cost = Number(r.estimated_cost_usd) || 0;
      const tIn = Number(r.tokens_in) || 0;
      const tOut = Number(r.tokens_out) || 0;
      totalCostUsd += cost;
      totalTokensIn += tIn;
      totalTokensOut += tOut;
      if (!byAgent[name]) {
        byAgent[name] = { agent_name: name, calls: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0 };
      }
      byAgent[name].calls += 1;
      byAgent[name].tokens_in += tIn;
      byAgent[name].tokens_out += tOut;
      byAgent[name].cost_usd = Number((byAgent[name].cost_usd + cost).toFixed(6));
    }

    return {
      period: period === 'month' ? 'month' : 'today',
      since: sinceIso,
      total_calls: list.length,
      total_tokens_in: totalTokensIn,
      total_tokens_out: totalTokensOut,
      total_cost_usd: Number(totalCostUsd.toFixed(6)),
      by_agent: Object.values(byAgent).sort((a, b) => b.cost_usd - a.cost_usd)
    };
  }

  return {
    isConfigured,
    request,
    enqueueJob,
    getJobById,
    getJobByIdempotencyKey,
    listJobs,
    updateJob,
    retryJob,
    createApproval,
    getApprovalById,
    listPendingApprovals,
    decideApproval,
    getHeartbeat,
    listHeartbeats,
    upsertHeartbeat,
    setAgentPaused,
    appendAuditLog,
    getSpendSummary
  };
}

module.exports = {
  JOB_STATUSES,
  APPROVAL_DECISIONS,
  CIRCUIT_STATES,
  isUuid,
  resolveConfig,
  bangkokPeriodStartIso,
  createSupabaseClient
};
