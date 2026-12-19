'use strict';

// Operations, Asset & Finance Suite Orchestrator (Agents OS Phase 3)
// Composes 4 isolated, strictly read-only workers:
//   - Agent 03: knowledge-librarian (agents/workers/sre/knowledge-sync.js)
//   - Agent 12: ops-logistics       (agents/workers/ops/booking-ops.js)
//   - Agent 13: asset-maintenance   (agents/workers/ops/asset-maintenance.js)
//   - Agent 14: finance-recon       (agents/workers/ops/finance-recon.js)
// Hard guarantee: ZERO direct writes to 00_Master_Booking or 02_Assets.

const { createSheetsReader } = require('../../shared/sheets-reader');
const { createKnowledgeSyncWorker } = require('../sre/knowledge-sync');
const { createBookingOpsWorker } = require('./booking-ops');
const { createAssetMaintenanceWorker } = require('./asset-maintenance');
const { createFinanceReconWorker } = require('./finance-recon');

function createOpsPipeline({
  supabase,
  telegram = null,
  workerRunner = null,
  opsSheetsReader = null,
  accessoryStockReader = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createOpsPipeline requires supabase');

  const sheetsReader = opsSheetsReader || createSheetsReader({ role: 'ops', env });

  const knowledgeSync = createKnowledgeSyncWorker({
    supabase,
    sheetsReader,
    workerRunner,
    env,
    now
  });

  const bookingOps = createBookingOpsWorker({
    supabase,
    telegram,
    sheetsReader,
    accessoryStockReader,
    workerRunner,
    env,
    now
  });

  const assetMaintenance = createAssetMaintenanceWorker({
    supabase,
    telegram,
    sheetsReader,
    workerRunner,
    env,
    now
  });

  const financeRecon = createFinanceReconWorker({
    supabase,
    telegram,
    sheetsReader,
    workerRunner,
    env,
    now
  });

  async function run({
    task = 'all',
    dryRun = false,
    notify = true,
    forceNotify = false,
    sendDailyBrief = false,
    slips = []
  } = {}) {
    const normalized = String(task || 'all').trim().toLowerCase();
    const stages = {};

    if (normalized === 'all' || normalized === 'sync_kb' || normalized === 'kb' || normalized === 'morning') {
      const kb = await knowledgeSync.run({ dryRun });
      stages.knowledgeSync = kb && kb.result ? kb.result : kb;
    }
    if (normalized === 'all' || normalized === 'booking_ops' || normalized === 'ops' || normalized === 'morning') {
      const ops = await bookingOps.run({ dryRun, notify, forceNotify });
      stages.bookingOps = ops && ops.result ? ops.result : ops;
    }
    if (normalized === 'all' || normalized === 'asset_maintenance' || normalized === 'assets' || normalized === 'morning') {
      const assets = await assetMaintenance.run({ dryRun, notify, forceNotify });
      stages.assetMaintenance = assets && assets.result ? assets.result : assets;
    }
    if (normalized === 'all' || normalized === 'finance_recon' || normalized === 'finance' || normalized === 'evening') {
      const shouldBrief = sendDailyBrief || normalized === 'evening';
      const fin = await financeRecon.run({
        slips,
        dryRun,
        sendDailyBrief: shouldBrief,
        forceBrief: forceNotify
      });
      stages.financeRecon = fin && fin.result ? fin.result : fin;
    }

    return {
      ok: true,
      task: normalized,
      dryRun: Boolean(dryRun),
      masterBookingWrites: 0,
      stages
    };
  }

  return {
    knowledgeSync,
    bookingOps,
    assetMaintenance,
    financeRecon,
    run
  };
}

module.exports = {
  createOpsPipeline
};
