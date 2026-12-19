'use strict';

// Agent 15: watchdog-sre (Deterministic Zero-LLM SRE Monitor)
// Monitors:
//   1. /api/health endpoint readiness & status
//   2. agent_heartbeats for stale workers and OPEN circuit breakers
//   3. Optional 10_Admin_Health_Check read-only sheet rows
// Sends structured alerts to TG_TOPIC_ALERTS (#alerts-dev).

const { escapeHtml, buildCircuitBreakerKeyboard } = require('../../shared/telegram-client');

const AGENT_NAME = 'watchdog-sre';
const DEPARTMENT = 'sre';
const DEFAULT_GRACE_MULTIPLIER = 2;
const DEFAULT_HEALTH_TIMEOUT_MS = 8000;
const NON_ALERT_SHEET_STATUSES = Object.freeze(new Set(['OK', 'PASS', 'INFO', 'HEALTHY', 'SKIPPED']));

function text(value) {
  return String(value == null ? '' : value).trim();
}

function evaluateHeartbeats(heartbeats = [], { now = new Date(), graceMultiplier = DEFAULT_GRACE_MULTIPLIER } = {}) {
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  const staleAgents = [];
  const openCircuits = [];
  const pausedAgents = [];

  for (const hb of heartbeats) {
    if (!hb || !hb.agent_name) continue;
    if (hb.agent_name === AGENT_NAME) continue;

    if (hb.circuit_state === 'OPEN') {
      openCircuits.push({
        agent_name: hb.agent_name,
        department: hb.department,
        consecutive_failures: Number(hb.consecutive_failures) || 0,
        last_error: text(hb.last_error)
      });
      continue;
    }

    if (hb.is_paused) {
      pausedAgents.push(hb.agent_name);
      continue;
    }

    // Agents that have never run yet (e.g. Phase 2-4 workers pre-launch) are IDLE, not stale.
    if (!hb.last_run_at) continue;

    const lastRunMs = Date.parse(hb.last_run_at);
    if (!Number.isFinite(lastRunMs)) continue;

    const expectedMin = Math.max(1, Number(hb.expected_interval_minutes) || 60);
    const maxAgeMin = Math.max(expectedMin * graceMultiplier, expectedMin + 10);
    const ageMin = (nowMs - lastRunMs) / 60000;

    if (ageMin > maxAgeMin) {
      staleAgents.push({
        agent_name: hb.agent_name,
        department: hb.department,
        last_run_at: hb.last_run_at,
        age_minutes: Math.round(ageMin),
        threshold_minutes: Math.round(maxAgeMin)
      });
    }
  }

  return { staleAgents, openCircuits, pausedAgents };
}

async function defaultHttpHealthCheck({ env = process.env, fetchImpl = global.fetch, timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS } = {}) {
  const origin = text(env.KK_SITE_ORIGIN || 'https://kk-phone-rental.vercel.app').replace(/\/+$/, '');
  const url = `${origin}/api/health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    const raw = await res.text();
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
    const ok = res.ok && Boolean(body && body.ok === true);
    return {
      ok,
      status: res.status,
      url,
      checks: body && body.checks ? body.checks : null,
      error: ok ? null : `HTTP ${res.status}`
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url,
      checks: null,
      error: text(err && err.message) || 'HEALTH_FETCH_FAILED'
    };
  } finally {
    clearTimeout(timer);
  }
}

function formatWatchdogAlert({ health, staleAgents, openCircuits, sheetIssues }) {
  const lines = ['<b>Watchdog SRE Alert</b>'];
  if (!health.ok) {
    lines.push(`• <b>/api/health DEGRADED</b>: <code>${escapeHtml(health.error || `HTTP ${health.status}`)}</code>`);
  }
  for (const c of openCircuits) {
    lines.push(
      `• <b>Circuit OPEN</b>: <code>${escapeHtml(c.agent_name)}</code> (fails: ${c.consecutive_failures})` +
      (c.last_error ? ` — <code>${escapeHtml(c.last_error.slice(0, 140))}</code>` : '')
    );
  }
  for (const s of staleAgents) {
    lines.push(
      `• <b>Stale Heartbeat</b>: <code>${escapeHtml(s.agent_name)}</code> last ran <b>${s.age_minutes}m</b> ago (limit ${s.threshold_minutes}m)`
    );
  }
  for (const issue of sheetIssues) {
    lines.push(
      `• <b>10_Admin_Health_Check</b>: <code>${escapeHtml(issue.check)}</code> = <b>${escapeHtml(issue.status)}</b> (count: ${escapeHtml(issue.count)})`
    );
  }
  return lines.join('\n');
}

function createWatchdogWorker({
  supabase,
  telegram = null,
  workerRunner = null,
  sheetsReader = null,
  healthCheck = null,
  fetchImpl = global.fetch,
  env = process.env,
  now = () => new Date(),
  graceMultiplier = DEFAULT_GRACE_MULTIPLIER
} = {}) {
  if (!supabase) throw new Error('createWatchdogWorker requires a supabase client');

  async function runChecks() {
    const current = now();
    const [health, heartbeats] = await Promise.all([
      typeof healthCheck === 'function'
        ? healthCheck()
        : defaultHttpHealthCheck({ env, fetchImpl }),
      supabase.listHeartbeats()
    ]);

    const { staleAgents, openCircuits, pausedAgents } = evaluateHeartbeats(heartbeats, {
      now: current,
      graceMultiplier
    });

    const sheetIssues = [];
    if (sheetsReader && typeof sheetsReader.readAdminHealthCheck === 'function') {
      try {
        const rows = await sheetsReader.readAdminHealthCheck();
        for (const r of rows) {
          const st = text(r.Status).toUpperCase();
          if (st && !NON_ALERT_SHEET_STATUSES.has(st)) {
            sheetIssues.push({
              check: text(r.Check),
              count: text(r.Count),
              status: st
            });
          }
        }
      } catch (err) {
        sheetIssues.push({
          check: '10_Admin_Health_Check_Read',
          count: '1',
          status: text(err && (err.code || err.message)) || 'READ_ERROR'
        });
      }
    }

    const healthy = Boolean(health && health.ok) &&
      staleAgents.length === 0 &&
      openCircuits.length === 0 &&
      sheetIssues.length === 0;

    let alertSent = false;
    if (!healthy && telegram && typeof telegram.sendTopicMessage === 'function') {
      const alertText = formatWatchdogAlert({ health, staleAgents, openCircuits, sheetIssues });
      const replyMarkup = openCircuits.length === 1
        ? buildCircuitBreakerKeyboard({ agentName: openCircuits[0].agent_name })
        : undefined;
      await telegram.sendTopicMessage('alerts', alertText, { replyMarkup });
      alertSent = true;
    }

    return {
      result: {
        healthy,
        health,
        staleAgents,
        openCircuits,
        pausedAgents,
        sheetIssues,
        alertSent
      },
      action: healthy ? 'watchdog_ok' : 'watchdog_alert',
      metadata: {
        health_ok: Boolean(health && health.ok),
        stale_count: staleAgents.length,
        open_circuit_count: openCircuits.length,
        sheet_issue_count: sheetIssues.length,
        alert_sent: alertSent
      }
    };
  }

  async function run() {
    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 15,
        usesLlm: false,
        critical: true,
        action: 'watchdog_check',
        execute: () => runChecks()
      });
    }
    const outcome = await runChecks();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: outcome.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    run
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  DEFAULT_GRACE_MULTIPLIER,
  evaluateHeartbeats,
  defaultHttpHealthCheck,
  formatWatchdogAlert,
  createWatchdogWorker
};
