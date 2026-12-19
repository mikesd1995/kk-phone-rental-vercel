'use strict';

// Sales & Customer Success Suite Orchestrator (Agents OS Phase 4)
// Composes 3 isolated workers:
//   - Agent 09: sales-inquiry      (agents/workers/sales/line-cs-agent.js — public 'sales' firewall role ONLY)
//   - Agent 10: booking-onboarding (agents/workers/sales/onboarding.js — read-only, shadow-first)
//   - Agent 11: after-sales-review (agents/workers/sales/after-sales.js — read-only, shadow-first)

const { createSheetsReader } = require('../../shared/sheets-reader');
const { createSalesInquiryWorker, isLiveSalesAgentsEnabled } = require('./line-cs-agent');
const { createBookingOnboardingWorker } = require('./onboarding');
const { createAfterSalesWorker } = require('./after-sales');

function createSalesPipeline({
  supabase,
  telegram = null,
  workerRunner = null,
  salesSheetsReader = null,
  opsSheetsReader = null,
  knowledgeSync = null,
  sendLineMessageFn = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createSalesPipeline requires supabase');

  const publicReader = salesSheetsReader || createSheetsReader({ role: 'sales', env });
  const bookingReader = opsSheetsReader || createSheetsReader({ role: 'ops', env });

  const salesInquiry = createSalesInquiryWorker({
    supabase,
    telegram,
    sheetsReader: publicReader,
    knowledgeSync,
    workerRunner,
    env,
    now
  });

  const onboarding = createBookingOnboardingWorker({
    supabase,
    sheetsReader: bookingReader,
    workerRunner,
    sendLineMessageFn,
    env,
    now
  });

  const afterSales = createAfterSalesWorker({
    supabase,
    sheetsReader: bookingReader,
    workerRunner,
    sendLineMessageFn,
    env,
    now
  });

  async function run({ task = 'all', dryRun = false } = {}) {
    const normalized = String(task || 'all').trim().toLowerCase();
    const stages = {};

    if (normalized === 'all' || normalized === 'onboarding') {
      const ob = await onboarding.run({ dryRun });
      stages.onboarding = ob && ob.result ? ob.result : ob;
    }
    if (normalized === 'all' || normalized === 'after_sales' || normalized === 'aftersales' || normalized === 'review') {
      const as = await afterSales.run({ dryRun });
      stages.afterSales = as && as.result ? as.result : as;
    }

    return {
      ok: true,
      task: normalized,
      dryRun: Boolean(dryRun),
      liveSalesAgentsEnabled: isLiveSalesAgentsEnabled(env),
      stages
    };
  }

  return {
    salesInquiry,
    onboarding,
    afterSales,
    run
  };
}

module.exports = {
  createSalesPipeline
};
