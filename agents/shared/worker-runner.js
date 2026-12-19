'use strict';

// Isolated Worker Runner for KK Phone Rental Agents OS.
// Enforces AGENTS_OS_BLUEPRINT.md §6:
//   - Heartbeat tracking & kill-switch / pause checks
//   - Daily hard spend cap (AGENT_DAILY_BUDGET_USD, default $5.00; Copilot & Watchdog exempt)
//   - Auto Circuit Breaker: >= 3 consecutive failures -> circuit_state = 'OPEN', is_paused = true,
//     job -> DEAD_LETTER, alert card to #alerts-dev with [Retry Job] and [Resume Agent] buttons.

const { escapeHtml, buildCircuitBreakerKeyboard } = require('./telegram-client');

const DEFAULT_CIRCUIT_THRESHOLD = 3;
const DEFAULT_DAILY_BUDGET_USD = 5.0;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function resolveDailyBudgetUsd(env = process.env) {
  const n = Number(env.AGENT_DAILY_BUDGET_USD);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_BUDGET_USD;
}

function createWorkerRunner({
  supabase,
  telegram = null,
  env = process.env,
  now = () => new Date(),
  circuitThreshold = DEFAULT_CIRCUIT_THRESHOLD
} = {}) {
  if (!supabase) {
    throw new Error('createWorkerRunner requires a supabase client');
  }

  async function safeAlert(messageText, replyMarkup) {
    if (!telegram || typeof telegram.sendTopicMessage !== 'function') return null;
    try {
      return await telegram.sendTopicMessage('alerts', messageText, { replyMarkup });
    } catch (_) {
      return null;
    }
  }

  async function run({
    agentName,
    department,
    expectedIntervalMinutes = 60,
    job = null,
    usesLlm = false,
    critical = false,
    action = 'worker_run',
    execute
  } = {}) {
    const name = text(agentName);
    const dept = text(department) || 'general';
    if (!name) throw new Error('workerRunner.run requires agentName');
    if (typeof execute !== 'function') throw new Error('workerRunner.run requires an execute function');

    const startedAt = now();
    const startedIso = startedAt.toISOString();

    // 1. Check heartbeat / kill-switch / circuit state
    let heartbeat = await supabase.getHeartbeat(name);
    if (heartbeat) {
      if (heartbeat.circuit_state === 'OPEN') {
        return { ok: false, skipped: true, reason: 'CIRCUIT_OPEN', agentName: name };
      }
      if (heartbeat.is_paused === true) {
        return { ok: false, skipped: true, reason: 'AGENT_PAUSED', agentName: name };
      }
    } else {
      heartbeat = await supabase.upsertHeartbeat({
        agent_name: name,
        department: dept,
        is_paused: false,
        circuit_state: 'CLOSED',
        consecutive_failures: 0,
        expected_interval_minutes: expectedIntervalMinutes
      });
    }

    // 2. Daily hard spend cap for non-critical LLM workers (Copilot & Watchdog stay active)
    if (usesLlm && !critical) {
      const budgetUsd = resolveDailyBudgetUsd(env);
      const spend = await supabase.getSpendSummary({ period: 'today', now: startedAt });
      if (spend.total_cost_usd >= budgetUsd) {
        await supabase.upsertHeartbeat({
          agent_name: name,
          department: dept,
          is_paused: true,
          circuit_state: heartbeat.circuit_state || 'CLOSED',
          consecutive_failures: heartbeat.consecutive_failures || 0,
          expected_interval_minutes: heartbeat.expected_interval_minutes || expectedIntervalMinutes,
          last_error: `DAILY_BUDGET_CAP_EXCEEDED (${spend.total_cost_usd.toFixed(4)} >= ${budgetUsd.toFixed(2)})`
        });
        await supabase.appendAuditLog({
          agentName: name,
          jobId: job ? job.id : null,
          action: 'budget_cap_pause',
          metadata: { spend_usd: spend.total_cost_usd, budget_usd: budgetUsd }
        });
        await safeAlert(
          `<b>Budget Cap Reached — Worker Paused</b>\n` +
          `Agent: <code>${escapeHtml(name)}</code>\n` +
          `Today spend: <b>$${spend.total_cost_usd.toFixed(4)}</b> / $${budgetUsd.toFixed(2)}\n` +
          `Non-critical LLM worker paused automatically.`,
          buildCircuitBreakerKeyboard({ jobId: job ? job.id : null, agentName: name })
        );
        return { ok: false, skipped: true, reason: 'DAILY_BUDGET_EXCEEDED', agentName: name, spendUsd: spend.total_cost_usd };
      }
    }

    // 3. Execute isolated worker function
    try {
      const outcome = (await execute({ job, startedAt })) || {};
      const finishedIso = now().toISOString();

      await supabase.upsertHeartbeat({
        agent_name: name,
        department: dept,
        is_paused: false,
        circuit_state: 'CLOSED',
        consecutive_failures: 0,
        last_run_at: startedIso,
        last_success_at: finishedIso,
        expected_interval_minutes: heartbeat.expected_interval_minutes || expectedIntervalMinutes,
        last_error: null
      });

      if (job && job.id) {
        const nextStatus = text(outcome.nextStatus) || 'COMPLETED';
        await supabase.updateJob(job.id, {
          status: nextStatus,
          result: outcome.result && typeof outcome.result === 'object' ? outcome.result : {},
          error_message: null
        });
      }

      await supabase.appendAuditLog({
        agentName: name,
        jobId: job ? job.id : null,
        action: text(outcome.action) || action,
        modelUsed: outcome.modelUsed || null,
        tokensIn: outcome.tokensIn || 0,
        tokensOut: outcome.tokensOut || 0,
        estimatedCostUsd: outcome.estimatedCostUsd || 0,
        metadata: outcome.metadata && typeof outcome.metadata === 'object' ? outcome.metadata : {}
      });

      return {
        ok: true,
        skipped: false,
        agentName: name,
        result: outcome.result !== undefined ? outcome.result : outcome
      };
    } catch (err) {
      const errorMsg = text(err && err.message) || String(err || 'Unknown worker error');
      const prevFailures = Number(heartbeat.consecutive_failures) || 0;
      const nextFailures = prevFailures + 1;
      const tripCircuit = nextFailures >= circuitThreshold;

      const updatedHeartbeat = await supabase.upsertHeartbeat({
        agent_name: name,
        department: dept,
        is_paused: tripCircuit ? true : Boolean(heartbeat.is_paused),
        circuit_state: tripCircuit ? 'OPEN' : 'CLOSED',
        consecutive_failures: nextFailures,
        last_run_at: startedIso,
        last_success_at: heartbeat.last_success_at || null,
        expected_interval_minutes: heartbeat.expected_interval_minutes || expectedIntervalMinutes,
        last_error: errorMsg.slice(0, 500)
      });

      let updatedJob = null;
      if (job && job.id) {
        const nextRetryCount = (Number(job.retry_count) || 0) + 1;
        const maxRetries = Number.isFinite(Number(job.max_retries)) ? Number(job.max_retries) : circuitThreshold;
        const deadLetter = tripCircuit || nextRetryCount >= maxRetries;
        const preservedPayload = Object.assign(
          {},
          job.payload && typeof job.payload === 'object' ? job.payload : {},
          job.status && job.status !== 'FAILED' && job.status !== 'DEAD_LETTER'
            ? { previous_status: job.status }
            : {}
        );
        updatedJob = await supabase.updateJob(job.id, {
          status: deadLetter ? 'DEAD_LETTER' : 'FAILED',
          retry_count: nextRetryCount,
          error_message: errorMsg.slice(0, 500),
          payload: preservedPayload
        });
      }

      await supabase.appendAuditLog({
        agentName: name,
        jobId: job ? job.id : null,
        action: tripCircuit ? 'circuit_breaker_open' : 'worker_failure',
        metadata: {
          error: errorMsg.slice(0, 300),
          consecutive_failures: nextFailures,
          circuit_state: tripCircuit ? 'OPEN' : 'CLOSED'
        }
      });

      if (tripCircuit) {
        await safeAlert(
          `<b>Circuit Breaker OPEN — Worker Auto-Paused</b>\n` +
          `Agent: <code>${escapeHtml(name)}</code> (${escapeHtml(dept)})\n` +
          `Consecutive failures: <b>${nextFailures}</b>\n` +
          (job && job.id ? `Job: <code>${escapeHtml(job.id)}</code> → <b>DEAD_LETTER</b>\n` : '') +
          `Last error: <code>${escapeHtml(errorMsg.slice(0, 260))}</code>`,
          buildCircuitBreakerKeyboard({ jobId: job ? job.id : null, agentName: name })
        );
      }

      return {
        ok: false,
        skipped: false,
        agentName: name,
        error: errorMsg,
        consecutiveFailures: nextFailures,
        circuitOpen: tripCircuit,
        heartbeat: updatedHeartbeat,
        job: updatedJob
      };
    }
  }

  return { run };
}

module.exports = {
  DEFAULT_CIRCUIT_THRESHOLD,
  DEFAULT_DAILY_BUDGET_USD,
  resolveDailyBudgetUsd,
  createWorkerRunner
};
