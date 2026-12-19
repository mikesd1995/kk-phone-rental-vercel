'use strict';

// Unified production runtime assembly for KK Phone Rental Agents OS (Phases 1–4).
// Bridges existing Vercel serverless infrastructure (0 extra Hobby API slots) to:
//   - Command & SRE: chief-of-staff, manager-qc, knowledge-librarian, watchdog-sre, kill-switch, telegram-router
//   - Growth (Phase 2): event-radar, marketing-strategist, image-compositor, x-copywriter, x-publisher
//   - Ops & Finance (Phase 3): ops-logistics, asset-maintenance, finance-recon (strictly read-only on sheets)
//   - Sales & CS (Phase 4): sales-inquiry, booking-onboarding, after-sales-review (shadow-first, zero-leak)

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
const { createOpsPipeline } = require('../workers/ops/pipeline');
const { createSalesPipeline } = require('../workers/sales/pipeline');
const { isLiveSalesAgentsEnabled } = require('../workers/sales/line-cs-agent');

const DM_AGENTS_OS_COMMANDS = Object.freeze(new Set([
  '/os', '/osmenu', '/agent', '/agents', '/pause', '/resume', '/retry', '/cost', '/watchdog', '/watch',
  '/ask', '/growth', '/groth', '/growht', '/grow', '/approvals', '/approval',
  '/sync-kb', '/synckb', '/kb', '/ops', '/assets', '/asset', '/finance', '/fin', '/recon',
  '/sales', '/cs', '/onboarding', '/aftersales'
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

  const opsSheetsReader = options.opsSheetsReader || createSheetsReader({ role: 'ops', env });
  const opsPipeline = options.opsPipeline || createOpsPipeline({
    supabase,
    telegram,
    workerRunner,
    opsSheetsReader,
    accessoryStockReader: options.accessoryStockReader,
    env
  });

  const salesSheetsReader = options.salesSheetsReader || createSheetsReader({ role: 'sales', env });
  const salesPipeline = options.salesPipeline || createSalesPipeline({
    supabase,
    telegram,
    workerRunner,
    salesSheetsReader,
    opsSheetsReader,
    knowledgeSync: opsPipeline.knowledgeSync,
    sendLineMessageFn: options.sendLineMessageFn,
    env
  });

  const killSwitch = createKillSwitch({
    supabase,
    healthCheck,
    runWatchdog: () => watchdog.run(),
    runGrowthPipeline: (opts) => growthPipeline.run(opts),
    runKnowledgeSync: (opts) => opsPipeline.knowledgeSync.run(opts),
    runBookingOps: (opts) => opsPipeline.bookingOps.run(opts),
    runAssetMaintenance: (opts) => opsPipeline.assetMaintenance.run(opts),
    runFinanceRecon: (opts) => opsPipeline.financeRecon.run(opts),
    runSalesPipeline: (opts) => salesPipeline.run(opts),
    runSalesInquiry: (opts) => salesPipeline.salesInquiry.run(opts),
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
      phase: 4,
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
        liveSalesAgentsEnabled: isLiveSalesAgentsEnabled(env),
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
    opsSheetsReader,
    salesSheetsReader,
    workerRunner,
    watchdog,
    growthPipeline,
    opsPipeline,
    salesPipeline,
    knowledgeSync: opsPipeline.knowledgeSync,
    bookingOps: opsPipeline.bookingOps,
    assetMaintenance: opsPipeline.assetMaintenance,
    financeRecon: opsPipeline.financeRecon,
    salesInquiry: salesPipeline.salesInquiry,
    bookingOnboarding: salesPipeline.onboarding,
    afterSalesReview: salesPipeline.afterSales,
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
