'use strict';

// Growth Pipeline Orchestrator (Agents OS Phase 2)
// Steps:
//   1. event-radar         -> NEW (EVENT_LEAD)
//   2. marketing-strategist -> BRIEFED
//   3. design-producer      -> ASSET_READY
//   4. x-copywriter         -> DRAFT_READY
//   5. manager-qc           -> PENDING_APPROVAL (or QC_FAILED)
//   6. x-publisher          -> PUBLISHED (ONLY for CEO-APPROVED jobs + USE_MODULAR_X_WORKERS=true)

const { createEventRadarWorker } = require('./event-radar');
const { createMarketingStrategistWorker } = require('./marketing-strategist');
const { createImageCompositorWorker } = require('./image-compositor');
const { createXCopywriterWorker } = require('./x-copywriter');
const { createXPublisherWorker } = require('./x-publisher');
const { createManagerQcAgent } = require('../../control-plane/manager-qc');
const { createSheetsReader } = require('../../shared/sheets-reader');

function createGrowthPipeline({
  supabase,
  telegram = null,
  llmRouter = null,
  workerRunner = null,
  growthSheetsReader = null,
  renderPromoCardPngFn = null,
  publishToXFn = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createGrowthPipeline requires supabase');

  // Strict least privilege: Growth pipeline only reads public storefront sheets (08_Web_Ready + 09_Web_Packages).
  const sheetsReader = growthSheetsReader || createSheetsReader({ role: 'growth', env });

  const eventRadar = createEventRadarWorker({ supabase, sheetsReader, workerRunner, env, now });
  const marketingStrategist = createMarketingStrategistWorker({ supabase, sheetsReader, llmRouter, workerRunner, env, now });
  const imageCompositor = createImageCompositorWorker({ supabase, workerRunner, renderPromoCardPngFn, env, now });
  const xCopywriter = createXCopywriterWorker({ supabase, llmRouter, workerRunner, now });
  const managerQc = createManagerQcAgent({ supabase, telegram, workerRunner, env });
  const xPublisher = createXPublisherWorker({
    supabase,
    telegram,
    workerRunner,
    publishToXFn,
    renderPromoCardPngFn,
    env,
    now
  });

  async function run({ maxJobs = 3, dryRun = false, useLlm = false, includePublish = true } = {}) {
    const limit = Math.max(1, Math.min(10, Number(maxJobs) || 3));
    const radar = await eventRadar.run({ maxLeads: limit });
    const strategist = await marketingStrategist.run({ limit, useLlm });
    const compositor = await imageCompositor.run({ limit, dryRun });
    const copywriter = await xCopywriter.run({ limit, useLlm });
    const qc = await managerQc.run({ limit, dryRun });
    const publisher = includePublish ? await xPublisher.run({ limit, dryRun }) : null;

    return {
      ok: true,
      dryRun: Boolean(dryRun),
      modularPublishEnabled: xPublisher.isModularXWorkersEnabled(),
      stages: {
        eventRadar: radar && radar.result ? radar.result : radar,
        marketingStrategist: strategist && strategist.result ? strategist.result : strategist,
        imageCompositor: compositor && compositor.result ? compositor.result : compositor,
        xCopywriter: copywriter && copywriter.result ? copywriter.result : copywriter,
        managerQc: qc && qc.result ? qc.result : qc,
        xPublisher: publisher && publisher.result ? publisher.result : publisher
      }
    };
  }

  return {
    eventRadar,
    marketingStrategist,
    imageCompositor,
    xCopywriter,
    managerQc,
    xPublisher,
    run
  };
}

module.exports = {
  createGrowthPipeline
};
