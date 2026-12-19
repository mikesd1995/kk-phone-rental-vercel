'use strict';

// Unified production runtime assembly for KK Phone Rental Agents OS (Phase 1).
// Bridges existing Vercel serverless infrastructure (0 extra Hobby API slots) to:
//   - Agent 01: chief-of-staff (Telegram Real-Time Copilot)
//   - Agent 15: watchdog-sre (Deterministic SRE Monitor)
//   - Control Plane: kill-switch + telegram-router

const { createSupabaseClient, resolveConfig: resolveSupabaseConfig } = require('../shared/supabase-client');
const { createTelegramClient, TOPIC_ENV_MAP, resolveTopicId } = require('../shared/telegram-client');
const { createLlmRouter } = require('../shared/llm-router');
const { createSheetsReader } = require('../shared/sheets-reader');
const { createWorkerRunner } = require('../shared/worker-runner');
const { createKillSwitch, resolveOwnerId } = require('./kill-switch');
const { createCopilotAgent } = require('./copilot-agent');
const { createTelegramRouter } = require('./telegram-router');
const { createWatchdogWorker } = require('../workers/sre/watchdog');
const { createGrowthPipeline } = require('../workers/growth/pipeline');
const { isModularXWorkersEnabled } = require('../workers/growth/x-publisher');

const DM_AGENTS_OS_COMMANDS = Object.freeze(new Set([
  '/os', '/osmenu', '/agent', '/agents', '/pause', '/resume', '/retry', '/cost', '/watchdog', '/watch',
  '/ask', '/growth', '/groth', '/growht', '/grow', '/approvals', '/approval'
]));

function text(value) {
  return String(value == null ? '' : value).trim();
}

async function runInProcessHealthCheck({ env = process.env } = {}) {
  const healthHandler = require('../../api/kk-intelligence-health');
  let body = '';
  const mockRes = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    end(chunk) { body = String(chunk || ''); }
  };
  await healthHandler(
    { method: 'GET', url: '/api/kk-intelligence-health?probe=health', query: { probe: 'health' }, headers: {} },
    mockRes
  );
  let parsed = null;
  try { parsed = body ? JSON.parse(body) : null; } catch (_) { parsed = null; }
  return {
    ok: mockRes.statusCode === 200 && Boolean(parsed && parsed.ok === true),
    status: mockRes.statusCode,
    checks: parsed && parsed.checks ? parsed.checks : null,
    error: mockRes.statusCode === 200 ? null : `HTTP ${mockRes.statusCode}`
  };
}

function shouldRouteUpdateToAgentsOs(update, env = process.env) {
  if (!update || typeof update !== 'object') return false;

  // 1. Callbacks belonging to Agents OS approvals, circuit-breaker, or quick-action controls
  const cbData = text(update.callback_query && update.callback_query.data);
  if (/^(appr|cb|os):/i.test(cbData)) return true;

  // 2. Any message/callback originating inside the dedicated KK War Room supergroup
  const warRoomChatId = text(env.KK_TELEGRAM_WAR_ROOM_CHAT_ID);
  const msgChatId = text(
    (update.message && update.message.chat && update.message.chat.id) ||
    (update.callback_query && update.callback_query.message && update.callback_query.message.chat && update.callback_query.message.chat.id)
  );
  if (warRoomChatId && msgChatId && msgChatId === warRoomChatId) return true;

  // 3. Explicit Agents OS commands in existing owner DM (preserves Growth Bot /status, /promo, /queue, /scan)
  const msgText = text(update.message && update.message.text);
  if (msgText.startsWith('/')) {
    const head = msgText.split(/\s+/)[0].split('@')[0].toLowerCase();
    if (DM_AGENTS_OS_COMMANDS.has(head)) return true;
  }

  return false;
}

function createAgentsOsRuntime(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || global.fetch;

  const supabase = options.supabase || createSupabaseClient({ env, fetchImpl });
  const telegram = options.telegram || createTelegramClient({ env, fetchImpl });
  const llmRouter = options.llmRouter || createLlmRouter({ env, fetchImpl });
  const sheetsReader = options.sheetsReader || createSheetsReader({ role: 'copilot', env });
  const workerRunner = options.workerRunner || createWorkerRunner({ supabase, telegram, env });
  const healthCheck = options.healthCheck || (() => runInProcessHealthCheck({ env }));

  const watchdog = createWatchdogWorker({
    supabase,
    telegram,
    workerRunner,
    sheetsReader,
    healthCheck,
    fetchImpl,
    env
  });

  const growthSheetsReader = options.growthSheetsReader || createSheetsReader({ role: 'growth', env });
  const growthPipeline = options.growthPipeline || createGrowthPipeline({
    supabase,
    telegram,
    llmRouter,
    workerRunner,
    growthSheetsReader,
    renderPromoCardPngFn: options.renderPromoCardPngFn,
    publishToXFn: options.publishToXFn,
    env
  });

  const killSwitch = createKillSwitch({
    supabase,
    healthCheck,
    runWatchdog: () => watchdog.run(),
    runGrowthPipeline: (opts) => growthPipeline.run(opts),
    env
  });

  const copilotAgent = createCopilotAgent({
    supabase,
    llmRouter,
    sheetsReader,
    workerRunner,
    healthCheck,
    env
  });

  const telegramRouter = createTelegramRouter({
    supabase,
    telegram,
    killSwitch,
    copilotAgent,
    env
  });

  async function readinessCheck() {
    const supaCfg = resolveSupabaseConfig(env);
    const topicsConfigured = {};
    for (const key of Object.keys(TOPIC_ENV_MAP)) {
      topicsConfigured[key] = resolveTopicId(key, env) != null;
    }

    let stateBusReady = false;
    let agentCount = 0;
    let stateBusError = null;
    if (supaCfg.configured) {
      try {
        const hbs = await supabase.listHeartbeats();
        stateBusReady = true;
        agentCount = hbs.length;
      } catch (err) {
        stateBusReady = false;
        stateBusError = text(err && (err.code || err.message)).slice(0, 120);
      }
    }

    return {
      ok: Boolean(supaCfg.configured && telegram.isConfigured() && resolveOwnerId(env) && stateBusReady),
      service: 'kk-agents-os',
      phase: 2,
      checks: {
        supabaseConfigured: supaCfg.configured,
        stateBusMigrationApplied: stateBusReady,
        registeredAgents: agentCount,
        stateBusError,
        telegramConfigured: telegram.isConfigured(),
        ownerIdConfigured: Boolean(resolveOwnerId(env)),
        warRoomChatConfigured: Boolean(text(env.KK_TELEGRAM_WAR_ROOM_CHAT_ID)),
        webhookSecretConfigured: Boolean(text(env.KK_TELEGRAM_WEBHOOK_SECRET)),
        modularXWorkersEnabled: isModularXWorkersEnabled(env),
        llmProviders: llmRouter.availableProviders(),
        topicsConfigured
      }
    };
  }

  return {
    supabase,
    telegram,
    llmRouter,
    sheetsReader,
    growthSheetsReader,
    workerRunner,
    watchdog,
    growthPipeline,
    killSwitch,
    copilotAgent,
    telegramRouter,
    readinessCheck
  };
}

module.exports = {
  DM_AGENTS_OS_COMMANDS,
  runInProcessHealthCheck,
  shouldRouteUpdateToAgentsOs,
  createAgentsOsRuntime
};
