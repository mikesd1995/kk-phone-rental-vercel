'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createWorkerRunner } = require('../agents/shared/worker-runner');
const { createTelegramClient, resolveTopicId, resolveTopicKeyByThreadId } = require('../agents/shared/telegram-client');
const { createLlmRouter, estimateCostUsd } = require('../agents/shared/llm-router');
const { createSheetsReader, assertTabAllowed } = require('../agents/shared/sheets-reader');
const { createKillSwitch, isOwnerUser } = require('../agents/control-plane/kill-switch');
const { createCopilotAgent, sanitizeBookingsForContext } = require('../agents/control-plane/copilot-agent');
const { createTelegramRouter } = require('../agents/control-plane/telegram-router');
const { createWatchdogWorker, evaluateHeartbeats } = require('../agents/workers/sre/watchdog');
const { shouldRouteUpdateToAgentsOs, createAgentsOsRuntime } = require('../agents/control-plane/runtime');

const ROOT = path.resolve(__dirname, '..');

function createInMemorySupabase() {
  const jobs = new Map();
  const approvals = new Map();
  const heartbeats = new Map();
  const auditLogs = [];

  return {
    _state: { jobs, approvals, heartbeats, auditLogs },

    async enqueueJob({ idempotencyKey, jobType, ownerAgent, status = 'NEW', priority = 5, payload = {}, maxRetries = 3 }) {
      for (const existing of jobs.values()) {
        if (existing.idempotency_key === idempotencyKey) {
          return { inserted: false, job: existing };
        }
      }
      const id = `11111111-1111-4111-8111-${String(jobs.size + 1).padStart(12, '0')}`;
      const row = {
        id,
        idempotency_key: idempotencyKey,
        job_type: jobType,
        owner_agent: ownerAgent,
        status,
        priority,
        payload,
        result: {},
        error_message: null,
        retry_count: 0,
        max_retries: maxRetries,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      jobs.set(id, row);
      return { inserted: true, job: row };
    },

    async getJobById(id) {
      return jobs.get(id) || null;
    },

    async listJobs({ limit = 25 } = {}) {
      return Array.from(jobs.values()).slice(0, limit);
    },

    async updateJob(id, patch) {
      const cur = jobs.get(id);
      if (!cur) return null;
      const next = Object.assign({}, cur, patch, { updated_at: new Date().toISOString() });
      jobs.set(id, next);
      return next;
    },

    async retryJob(id) {
      const cur = jobs.get(id);
      if (!cur) throw Object.assign(new Error('not found'), { code: 'JOB_NOT_FOUND' });
      if (cur.status !== 'FAILED' && cur.status !== 'DEAD_LETTER') {
        throw Object.assign(new Error('not retryable'), { code: 'JOB_NOT_RETRYABLE' });
      }
      const prev = cur.payload && cur.payload.previous_status ? cur.payload.previous_status : 'NEW';
      return this.updateJob(id, { status: prev, retry_count: 0, error_message: null });
    },

    async createApproval({ jobId, requestedBy, approvalTier = 'TIER_1', summary }) {
      const id = `22222222-2222-4222-8222-${String(approvals.size + 1).padStart(12, '0')}`;
      const row = {
        id,
        job_id: jobId,
        requested_by: requestedBy,
        approval_tier: approvalTier,
        summary,
        decision: 'PENDING',
        decided_by: null,
        decision_note: null,
        decided_at: null,
        created_at: new Date().toISOString()
      };
      approvals.set(id, row);
      return row;
    },

    async listPendingApprovals() {
      return Array.from(approvals.values()).filter(a => a.decision === 'PENDING');
    },

    async decideApproval(id, { decision, decidedBy, decisionNote = null }) {
      const cur = approvals.get(id);
      if (!cur) throw Object.assign(new Error('approval not found'), { code: 'APPROVAL_NOT_FOUND' });
      const next = Object.assign({}, cur, {
        decision,
        decided_by: decidedBy,
        decision_note: decisionNote,
        decided_at: new Date().toISOString()
      });
      approvals.set(id, next);
      let updatedJob = null;
      if (cur.job_id && jobs.has(cur.job_id)) {
        const nextStatus = decision === 'APPROVED' ? 'APPROVED' : decision === 'REJECTED' ? 'REJECTED' : 'DRAFT_READY';
        updatedJob = await this.updateJob(cur.job_id, { status: nextStatus });
      }
      return { approval: next, job: updatedJob };
    },

    async getHeartbeat(name) {
      return heartbeats.get(name) || null;
    },

    async listHeartbeats() {
      return Array.from(heartbeats.values());
    },

    async upsertHeartbeat(row) {
      const prev = heartbeats.get(row.agent_name) || {};
      const next = Object.assign({}, prev, row);
      heartbeats.set(row.agent_name, next);
      return next;
    },

    async setAgentPaused(target, paused, { resetCircuit = false } = {}) {
      const matched = [];
      for (const [name, hb] of heartbeats.entries()) {
        if (target === 'all' || name === target) {
          const next = Object.assign({}, hb, { is_paused: Boolean(paused) });
          if (resetCircuit) {
            next.circuit_state = 'CLOSED';
            next.consecutive_failures = 0;
            next.last_error = null;
          }
          heartbeats.set(name, next);
          matched.push(next);
        }
      }
      return matched;
    },

    async appendAuditLog(entry) {
      const row = Object.assign({ id: auditLogs.length + 1, created_at: new Date().toISOString() }, entry);
      auditLogs.push(row);
      return row;
    },

    async getSpendSummary({ period = 'today' } = {}) {
      const byAgent = {};
      let totalCostUsd = 0;
      let totalTokensIn = 0;
      let totalTokensOut = 0;
      for (const entry of auditLogs) {
        const name = entry.agentName || 'unknown';
        const cost = Number(entry.estimatedCostUsd) || 0;
        const tIn = Number(entry.tokensIn) || 0;
        const tOut = Number(entry.tokensOut) || 0;
        totalCostUsd += cost;
        totalTokensIn += tIn;
        totalTokensOut += tOut;
        if (!byAgent[name]) byAgent[name] = { agent_name: name, calls: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0 };
        byAgent[name].calls += 1;
        byAgent[name].tokens_in += tIn;
        byAgent[name].tokens_out += tOut;
        byAgent[name].cost_usd = Number((byAgent[name].cost_usd + cost).toFixed(6));
      }
      return {
        period,
        total_calls: auditLogs.length,
        total_tokens_in: totalTokensIn,
        total_tokens_out: totalTokensOut,
        total_cost_usd: Number(totalCostUsd.toFixed(6)),
        by_agent: Object.values(byAgent)
      };
    }
  };
}

function createMockTelegram() {
  const sentMessages = [];
  const callbackAnswers = [];
  return {
    sentMessages,
    callbackAnswers,
    async sendMessage(opts) {
      sentMessages.push(opts);
      return { message_id: sentMessages.length };
    },
    async sendTopicMessage(topicKey, text, opts = {}) {
      sentMessages.push(Object.assign({ topicKey, text }, opts));
      return { message_id: sentMessages.length };
    },
    async answerCallbackQuery(id, opts = {}) {
      callbackAnswers.push(Object.assign({ id }, opts));
      return true;
    }
  };
}

test('Supabase Phase 1 migration defines all 4 State Bus tables with strict service_role RLS', () => {
  const sql = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/20261219_agents_os_core.sql'),
    'utf8'
  );
  for (const table of ['agent_jobs', 'agent_approvals', 'agent_heartbeats', 'agent_audit_log']) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`));
    assert.match(sql, new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`));
    assert.match(sql, new RegExp(`REVOKE ALL ON TABLE public\\.${table} FROM PUBLIC, anon, authenticated;`));
    assert.match(sql, new RegExp(`GRANT ALL ON TABLE public\\.${table} TO service_role;`));
  }
  assert.match(sql, /'DEAD_LETTER'/);
  assert.match(sql, /'HALF_OPEN'/);
  assert.match(sql, /INSERT INTO public\.agent_heartbeats/);
  assert.ok(fs.existsSync(path.join(ROOT, 'AGENTS_OS_BLUEPRINT.md')));
});

test('Worker Runner trips circuit breaker on 3rd consecutive failure, dead-letters job, and alerts #alerts-dev', async () => {
  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  const runner = createWorkerRunner({
    supabase,
    telegram,
    now: () => new Date('2026-12-19T10:00:00.000Z')
  });

  const { job } = await supabase.enqueueJob({
    idempotencyKey: 'xpost:2026-12-20:slot-0900:test',
    jobType: 'X_POST',
    ownerAgent: 'x-publisher',
    status: 'BRIEFED'
  });

  // Failure 1 -> CLOSED, FAILED
  const r1 = await runner.run({
    agentName: 'x-publisher',
    department: 'growth',
    job: await supabase.getJobById(job.id),
    execute: async () => { throw new Error('upstream 503 #1'); }
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.consecutiveFailures, 1);
  assert.equal(r1.circuitOpen, false);
  assert.equal((await supabase.getHeartbeat('x-publisher')).circuit_state, 'CLOSED');
  assert.equal((await supabase.getJobById(job.id)).status, 'FAILED');
  assert.equal(telegram.sentMessages.length, 0);

  // Failure 2 -> CLOSED, FAILED
  const r2 = await runner.run({
    agentName: 'x-publisher',
    department: 'growth',
    job: await supabase.getJobById(job.id),
    execute: async () => { throw new Error('upstream 503 #2'); }
  });
  assert.equal(r2.consecutiveFailures, 2);
  assert.equal(r2.circuitOpen, false);
  assert.equal((await supabase.getJobById(job.id)).status, 'FAILED');
  assert.equal(telegram.sentMessages.length, 0);

  // Failure 3 -> OPEN, is_paused = true, DEAD_LETTER, alert card with Retry + Resume buttons
  const r3 = await runner.run({
    agentName: 'x-publisher',
    department: 'growth',
    job: await supabase.getJobById(job.id),
    execute: async () => { throw new Error('upstream 503 #3'); }
  });
  assert.equal(r3.consecutiveFailures, 3);
  assert.equal(r3.circuitOpen, true);
  const hb = await supabase.getHeartbeat('x-publisher');
  assert.equal(hb.circuit_state, 'OPEN');
  assert.equal(hb.is_paused, true);
  const deadJob = await supabase.getJobById(job.id);
  assert.equal(deadJob.status, 'DEAD_LETTER');
  assert.equal(deadJob.payload.previous_status, 'BRIEFED');
  assert.equal(telegram.sentMessages.length, 1);
  assert.equal(telegram.sentMessages[0].topicKey, 'alerts');
  const buttons = telegram.sentMessages[0].replyMarkup.inline_keyboard[0];
  assert.equal(buttons[0].callback_data, `cb:retry:${job.id}`);
  assert.equal(buttons[1].callback_data, 'cb:resume:x-publisher');

  // Subsequent run while OPEN must skip without invoking execute()
  let invokedWhileOpen = false;
  const r4 = await runner.run({
    agentName: 'x-publisher',
    department: 'growth',
    execute: async () => { invokedWhileOpen = true; }
  });
  assert.equal(r4.skipped, true);
  assert.equal(r4.reason, 'CIRCUIT_OPEN');
  assert.equal(invokedWhileOpen, false);

  // After resume -> success resets failures and marks job COMPLETED
  await supabase.setAgentPaused('x-publisher', false, { resetCircuit: true });
  const retriedJob = await supabase.retryJob(job.id);
  assert.equal(retriedJob.status, 'BRIEFED');
  assert.equal(retriedJob.retry_count, 0);

  const r5 = await runner.run({
    agentName: 'x-publisher',
    department: 'growth',
    job: retriedJob,
    execute: async () => ({ result: { published: true } })
  });
  assert.equal(r5.ok, true);
  assert.equal((await supabase.getHeartbeat('x-publisher')).consecutive_failures, 0);
  assert.equal((await supabase.getJobById(job.id)).status, 'COMPLETED');
});

test('Worker Runner enforces daily budget cap for non-critical LLM workers while keeping critical Copilot active', async () => {
  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  await supabase.appendAuditLog({
    agentName: 'marketing-strategist',
    action: 'llm_call',
    estimatedCostUsd: 5.25,
    tokensIn: 10000,
    tokensOut: 5000
  });

  const runner = createWorkerRunner({
    supabase,
    telegram,
    env: { AGENT_DAILY_BUDGET_USD: '5.00' }
  });

  const blocked = await runner.run({
    agentName: 'marketing-strategist',
    department: 'growth',
    usesLlm: true,
    critical: false,
    execute: async () => ({ result: { shouldNotRun: true } })
  });
  assert.equal(blocked.skipped, true);
  assert.equal(blocked.reason, 'DAILY_BUDGET_EXCEEDED');
  assert.equal((await supabase.getHeartbeat('marketing-strategist')).is_paused, true);
  assert.equal(telegram.sentMessages.length, 1);

  const allowed = await runner.run({
    agentName: 'chief-of-staff',
    department: 'command',
    usesLlm: true,
    critical: true,
    execute: async () => ({ result: { ok: true } })
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.skipped, false);
});

test('Kill-Switch strictly gates all CEO commands by KK_TELEGRAM_OWNER_ID (fail-closed)', async () => {
  const supabase = createInMemorySupabase();
  await supabase.upsertHeartbeat({
    agent_name: 'x-publisher',
    department: 'growth',
    is_paused: false,
    circuit_state: 'OPEN',
    consecutive_failures: 3
  });
  const { job } = await supabase.enqueueJob({
    idempotencyKey: 'job-retry-test',
    jobType: 'X_POST',
    ownerAgent: 'x-publisher',
    status: 'DEAD_LETTER',
    payload: { previous_status: 'ASSET_READY' }
  });

  // Fail closed when KK_TELEGRAM_OWNER_ID is unset
  assert.equal(isOwnerUser('12345', {}), false);

  const env = { KK_TELEGRAM_OWNER_ID: '999000111' };
  const ks = createKillSwitch({
    supabase,
    env,
    healthCheck: async () => ({ ok: true })
  });

  // Non-owner blocked on every command with zero mutations
  for (const cmd of ['/status', '/pause x-publisher', '/resume x-publisher', `/retry ${job.id}`, '/cost today']) {
    const res = await ks.handleCommand({ userId: '111222333', rawText: cmd });
    assert.equal(res.handled, true);
    assert.equal(res.authorized, false);
    assert.equal(res.status, 'FORBIDDEN');
  }
  assert.equal((await supabase.getHeartbeat('x-publisher')).circuit_state, 'OPEN');
  assert.equal((await supabase.getJobById(job.id)).status, 'DEAD_LETTER');

  // Owner succeeds on all commands
  const st = await ks.handleCommand({ userId: '999000111', rawText: '/status' });
  assert.equal(st.authorized, true);
  assert.equal(st.status, 'OK');
  assert.match(st.replyText, /CIRCUIT_OPEN/);

  const resu = await ks.handleCommand({ userId: '999000111', rawText: '/resume x-publisher' });
  assert.equal(resu.status, 'OK');
  assert.equal((await supabase.getHeartbeat('x-publisher')).circuit_state, 'CLOSED');
  assert.equal((await supabase.getHeartbeat('x-publisher')).is_paused, false);

  const paus = await ks.handleCommand({ userId: '999000111', rawText: '/pause x-publisher' });
  assert.equal(paus.status, 'OK');
  assert.equal((await supabase.getHeartbeat('x-publisher')).is_paused, true);

  const ret = await ks.handleCommand({ userId: '999000111', rawText: `/retry ${job.id}` });
  assert.equal(ret.status, 'OK');
  assert.equal((await supabase.getJobById(job.id)).status, 'ASSET_READY');

  const cost = await ks.handleCommand({ userId: '999000111', rawText: '/cost month' });
  assert.equal(cost.status, 'OK');
  assert.match(cost.replyText, /Token Spend \(month\)/);
});

test('Telegram Router enforces webhook secret, routes approvals, circuit callbacks, and #ceo-copilot', async () => {
  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  const env = {
    KK_TELEGRAM_OWNER_ID: '999000111',
    KK_TELEGRAM_WAR_ROOM_CHAT_ID: '-1001234567890',
    KK_TELEGRAM_WEBHOOK_SECRET: 'super-secret-token',
    TG_TOPIC_COPILOT: '42',
    TG_TOPIC_APPROVALS: '43'
  };

  assert.equal(resolveTopicId('copilot', env), 42);
  assert.equal(resolveTopicKeyByThreadId(42, env), 'copilot');

  const ks = createKillSwitch({ supabase, env });
  let copilotQuestions = [];
  const router = createTelegramRouter({
    supabase,
    telegram,
    killSwitch: ks,
    copilotAgent: {
      async answer({ question }) {
        copilotQuestions.push(question);
        return { ok: true, replyText: `Copilot reply to: ${question}` };
      }
    },
    env
  });

  // HTTP webhook secret verification
  const makeRes = () => {
    const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    return res;
  };
  const badSecretRes = makeRes();
  await router.handleWebhookRequest({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' } }, badSecretRes);
  assert.equal(badSecretRes.statusCode, 401);

  const badMethodRes = makeRes();
  await router.handleWebhookRequest({ method: 'GET', headers: {} }, badMethodRes);
  assert.equal(badMethodRes.statusCode, 405);

  // Approval inline callback: non-owner denied, owner approves job
  const { job } = await supabase.enqueueJob({
    idempotencyKey: 'appr-test',
    jobType: 'X_POST',
    ownerAgent: 'x-copywriter',
    status: 'PENDING_APPROVAL'
  });
  const appr = await supabase.createApproval({
    jobId: job.id,
    requestedBy: 'manager-qc',
    summary: 'Draft X post for Concert A'
  });

  const deniedCb = await router.handleUpdate({
    callback_query: {
      id: 'cb-1',
      from: { id: 777 },
      data: `appr:ok:${appr.id}`,
      message: { chat: { id: -1001234567890 }, message_thread_id: 43 }
    }
  });
  assert.equal(deniedCb.status, 'FORBIDDEN');
  assert.equal((await supabase.getJobById(job.id)).status, 'PENDING_APPROVAL');

  const okCb = await router.handleUpdate({
    callback_query: {
      id: 'cb-2',
      from: { id: 999000111 },
      data: `appr:ok:${appr.id}`,
      message: { chat: { id: -1001234567890 }, message_thread_id: 43 }
    }
  });
  assert.equal(okCb.ok, true);
  assert.equal(okCb.status, 'APPROVED');
  assert.equal((await supabase.getJobById(job.id)).status, 'APPROVED');

  // #ceo-copilot topic routing: owner gets reply, non-owner denied
  const nonOwnerCopilot = await router.handleUpdate({
    message: {
      from: { id: 777 },
      chat: { id: -1001234567890 },
      message_thread_id: 42,
      text: 'How many bookings today?'
    }
  });
  assert.equal(nonOwnerCopilot.status, 'FORBIDDEN');
  assert.equal(copilotQuestions.length, 0);

  const ownerCopilot = await router.handleUpdate({
    message: {
      from: { id: 999000111 },
      chat: { id: -1001234567890 },
      message_thread_id: 42,
      text: 'How many bookings today?'
    }
  });
  assert.equal(ownerCopilot.ok, true);
  assert.deepEqual(copilotQuestions, ['How many bookings today?']);
});

test('Sheets Reader enforces strict privacy firewall and Copilot sanitizes PII before LLM calls', async () => {
  assert.equal(assertTabAllowed('08_Web_Ready', 'public'), 'A4:K');
  assert.equal(assertTabAllowed('09_Web_Packages', 'growth'), 'A4:N');
  assert.throws(() => assertTabAllowed('00_Master_Booking', 'public'), { code: 'SHEET_FIREWALL_DENIED' });
  assert.throws(() => assertTabAllowed('Personal_Notes', 'copilot'), { code: 'SHEET_FIREWALL_DENIED' });
  assert.equal(assertTabAllowed('00_Master_Booking', 'copilot'), 'A4:X');

  const sanitized = sanitizeBookingsForContext([{
    booking_id: 'BK-001',
    booking_status: 'confirmed',
    customer_name: 'Alice',
    customer_phone: '081-999-8888',
    customer_contact: '@alice_private',
    event_name: 'Concert X',
    payment_status: 'paid',
    amount_received: '1090'
  }]);
  assert.equal(sanitized[0].booking_id, 'BK-001');
  assert.equal('customer_phone' in sanitized[0], false);
  assert.equal('customer_contact' in sanitized[0], false);
  assert.equal('customer_name' in sanitized[0], false);

  // Copilot reads live snapshot and calls LLM router cleanly
  const supabase = createInMemorySupabase();
  let capturedPrompt = '';
  const mockLlm = {
    availableProviders: () => ['gemini'],
    async generate({ userPrompt }) {
      capturedPrompt = userPrompt;
      return {
        provider: 'gemini',
        modelUsed: 'gemini-2.5-pro',
        text: 'Store health is OK with 1 live event.',
        tokensIn: 120,
        tokensOut: 40,
        estimatedCostUsd: estimateCostUsd('gemini-2.5-pro', 120, 40)
      };
    }
  };
  const mockSheets = createSheetsReader({
    role: 'copilot',
    coreReader: {
      async readValues({ sheet }) {
        if (sheet === '08_Web_Ready') {
          return [
            ['event_id', 'event_name', 'event_date_text', 'venue', 'poster_image_url', 'event_note', 'available_phone_count', 'available_lens_count', 'booking_status_for_web', 'action_for_web', 'line_message_template'],
            ['EVT-1', 'Bangkok Live', '2026-12-25', 'Impact', '', '', '2', '2', 'AVAILABLE', 'BOOK', '']
          ];
        }
        return [
          ['booking_id', 'booking_status', 'customer_phone', 'event_name', 'payment_status'],
          ['BK-1', 'confirmed', '089-123-4567', 'Bangkok Live', 'paid']
        ];
      }
    }
  });
  const runner = createWorkerRunner({ supabase });
  const copilot = createCopilotAgent({
    supabase,
    llmRouter: mockLlm,
    sheetsReader: mockSheets,
    workerRunner: runner,
    healthCheck: async () => ({ ok: true })
  });

  const res = await copilot.answer({ question: 'Status check?' });
  assert.equal(res.ok, true);
  assert.equal(res.usedLlm, true);
  assert.match(res.replyText, /Store health is OK/);
  assert.doesNotMatch(capturedPrompt, /089-123-4567/);
  assert.equal(supabase._state.auditLogs.length, 1);
  assert.equal(supabase._state.auditLogs[0].modelUsed, 'gemini-2.5-pro');
});

test('Watchdog SRE detects degraded health, stale active heartbeats, and OPEN circuits without alerting on IDLE agents', async () => {
  const now = new Date('2026-12-19T12:00:00.000Z');
  const evaluated = evaluateHeartbeats([
    { agent_name: 'x-publisher', department: 'growth', is_paused: false, circuit_state: 'CLOSED', last_run_at: '2026-12-19T11:00:00.000Z', expected_interval_minutes: 15 },
    { agent_name: 'event-radar', department: 'growth', is_paused: false, circuit_state: 'CLOSED', last_run_at: null, expected_interval_minutes: 720 },
    { agent_name: 'finance-recon', department: 'ops', is_paused: true, circuit_state: 'OPEN', consecutive_failures: 3, last_error: 'OCR timeout', last_run_at: '2026-12-19T11:50:00.000Z', expected_interval_minutes: 1440 }
  ], { now });

  assert.equal(evaluated.staleAgents.length, 1);
  assert.equal(evaluated.staleAgents[0].agent_name, 'x-publisher');
  assert.equal(evaluated.openCircuits.length, 1);
  assert.equal(evaluated.openCircuits[0].agent_name, 'finance-recon');

  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  await supabase.upsertHeartbeat({
    agent_name: 'x-publisher',
    department: 'growth',
    is_paused: false,
    circuit_state: 'CLOSED',
    last_run_at: '2026-12-19T11:00:00.000Z',
    expected_interval_minutes: 15
  });

  const runner = createWorkerRunner({ supabase, telegram, now: () => now });
  const watchdog = createWatchdogWorker({
    supabase,
    telegram,
    workerRunner: runner,
    healthCheck: async () => ({ ok: false, status: 503, error: 'HTTP 503' }),
    now: () => now
  });

  const runRes = await watchdog.run();
  assert.equal(runRes.ok, true);
  assert.equal(runRes.result.healthy, false);
  assert.equal(runRes.result.alertSent, true);
  assert.equal(telegram.sentMessages.length, 1);
  assert.equal(telegram.sentMessages[0].topicKey, 'alerts');
  assert.match(telegram.sentMessages[0].text, /\/api\/health DEGRADED/);
  assert.match(telegram.sentMessages[0].text, /Stale Heartbeat/);
});

test('LLM Router and Telegram Client instantiate cleanly and fail closed without keys', async () => {
  const llm = createLlmRouter({ env: {} });
  assert.deepEqual(llm.availableProviders(), []);
  await assert.rejects(() => llm.generate({ userPrompt: 'hi' }), { code: 'LLM_PROVIDER_UNCONFIGURED' });

  const tg = createTelegramClient({ env: {} });
  assert.equal(tg.isConfigured(), false);
  await assert.rejects(() => tg.sendTopicMessage('alerts', 'test'), (err) => {
    assert.ok(err && (err.code === 'TELEGRAM_CHAT_ID_REQUIRED' || err.code === 'TELEGRAM_BOT_TOKEN_REQUIRED'));
    return true;
  });
});

test('Live runtime bridge routes War Room, appr:/cb: callbacks, and /os /ask /watchdog without intercepting Growth Bot commands', async () => {
  const env = {
    KK_OWNER_TELEGRAM_CHAT_ID: '888777666',
    KK_TELEGRAM_WAR_ROOM_CHAT_ID: '-100999888777',
    KK_TELEGRAM_BOT_TOKEN: 'bot-token'
  };

  // Growth Bot commands stay untouched in DM
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 888777666 }, text: '/promo' } }, env), false);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 888777666 }, text: '/status' } }, env), false);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 888777666 }, text: '/queue' } }, env), false);

  // Agents OS commands route cleanly in DM
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 888777666 }, text: '/os' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 888777666 }, text: '/ask วันนี้มีคิวกี่งาน' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 888777666 }, text: '/watchdog' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ callback_query: { data: 'appr:ok:11111111-1111-4111-8111-000000000001' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: -100999888777 }, text: '/status' } }, env), true);

  // Live runtime handles /os, /ask, and /watchdog using KK_OWNER_TELEGRAM_CHAT_ID fallback
  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  const runtime = createAgentsOsRuntime({
    env,
    supabase,
    telegram,
    llmRouter: { availableProviders: () => [] },
    sheetsReader: {
      readWebReady: async () => [],
      readMasterBookings: async () => [],
      readAdminHealthCheck: async () => []
    },
    healthCheck: async () => ({ ok: true })
  });

  const osRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 888777666 }, chat: { id: 888777666 }, text: '/os' }
  });
  assert.equal(osRes.ok, true);
  assert.match(telegram.sentMessages[0].text, /KK Agents OS — Live Status/);

  const askRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 888777666 }, chat: { id: 888777666 }, text: '/ask สรุปสถานะร้านตอนนี้' }
  });
  assert.equal(askRes.ok, true);
  assert.match(telegram.sentMessages[1].text, /Chief of Staff/);

  const wdRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 888777666 }, chat: { id: 888777666 }, text: '/watchdog' }
  });
  assert.equal(wdRes.ok, true);
  assert.match(telegram.sentMessages[2].text, /Watchdog SRE On-Demand Check/);

  // Vercel rewrites preserve <= 12 Hobby API limit (currently 11 with api/portal/media.js)
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const rewrites = vercel.rewrites || [];
  assert.ok(rewrites.some(r => r.source === '/api/kk-agents-os' && r.destination === '/api/kk-telegram-growth?mode=agents_os'));
  assert.ok(rewrites.some(r => r.source === '/api/kk-agents-os/health' && r.destination === '/api/kk-telegram-growth?mode=agents_os_health'));
  assert.ok(rewrites.some(r => r.source === '/api/kk-agents-os/watchdog' && r.destination === '/api/kk-telegram-growth?mode=agents_os_watchdog'));
  const apiJs = fs.readdirSync(path.join(ROOT, 'api')).filter(f => f.endsWith('.js'));
  assert.ok(apiJs.length <= 10, `Expected <= 10 root API functions, got ${apiJs.length}`);
});

test('Owner operations group chat (-5405977132) supports /os, /agent, /ask for verified owner only and Watchdog ignores INFO sheet rows', async () => {
  const env = {
    KK_OWNER_TELEGRAM_CHAT_ID: '-5405977132',
    KK_TELEGRAM_OWNER_ID: '514394525',
    KK_TELEGRAM_BOT_TOKEN: 'bot-token'
  };

  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: -5405977132 }, text: '/agent' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: -5405977132 }, text: '/os' } }, env), true);

  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  const runtime = createAgentsOsRuntime({
    env,
    supabase,
    telegram,
    llmRouter: { availableProviders: () => [] },
    sheetsReader: {
      readWebReady: async () => [],
      readMasterBookings: async () => [],
      readAdminHealthCheck: async () => [
        { Check: 'Source count — Events', Count: '396', Status: 'INFO' },
        { Check: 'Spreadsheet timezone', Count: 'Asia/Bangkok', Status: 'INFO' },
        { Check: 'Booking integrity', Count: '0', Status: 'OK' }
      ]
    },
    healthCheck: async () => ({ ok: true })
  });

  // Non-owner in the owner group is ignored (fail-closed)
  const denied = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 123456 }, chat: { id: -5405977132 }, text: '/os' }
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 'IGNORED_CHAT');

  // Verified owner in the owner group gets full /os and /agent responses
  const okOs = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/os' }
  });
  assert.equal(okOs.ok, true);
  assert.equal(telegram.sentMessages[0].chatId, -5405977132);
  assert.match(telegram.sentMessages[0].text, /KK Agents OS — Live Status/);

  const okAgent = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/agent' }
  });
  assert.equal(okAgent.ok, true);
  assert.match(telegram.sentMessages[1].text, /KK Agents OS — Live Status/);

  // Watchdog ignores INFO / OK rows and does NOT fire false alerts
  const wd = await runtime.watchdog.run();
  assert.equal(wd.ok, true);
  assert.equal(wd.result.healthy, true);
  assert.equal(wd.result.sheetIssues.length, 0);
  assert.equal(wd.result.alertSent, false);
});
