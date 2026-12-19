'use strict';

// Agent 05: marketing-strategist (Campaign Brief & Slot Strategist)
// Reads NEW EVENT_LEAD jobs, enriches with public 09_Web_Packages pricing and Bangkok Prime Time slot,
// and transitions NEW -> BRIEFED (owner_agent='design-producer').
// NEVER publishes directly.

const XPublisher = require('../../../server/kk-x-publisher');
const { createSheetsReader } = require('../../shared/sheets-reader');

const AGENT_NAME = 'marketing-strategist';
const DEPARTMENT = 'growth';

function text(value) {
  return String(value == null ? '' : value).trim();
}

function filterOpenPackagesForEvent(packagesRows = [], eventId = '', eventDate = '') {
  const id = text(eventId);
  const year = Number(String(eventDate || '').slice(0, 4)) || 0;
  return (Array.isArray(packagesRows) ? packagesRows : [])
    .filter(p => p && text(p.event_id) === id)
    .filter(p => {
      const st = text(p.status || p.booking_status || 'AVAILABLE').toUpperCase();
      if (/(CLOSED|SOLD|FULL|HIDDEN|INACTIVE)/.test(st)) return false;
      const avail = p.available_count != null ? Number(p.available_count) : 1;
      if (Number.isFinite(avail) && avail <= 0) return false;
      // PHONE-001 (X300 Pro) retires 2027-01-01 — never offer for 2027+ concerts.
      if (year >= 2027 && /x\s*300/i.test(`${text(p.model_display)} ${text(p.model_group)}`)) {
        return false;
      }
      return true;
    })
    .map(p => ({
      package_id: text(p.package_id),
      model_group: text(p.model_group),
      model_display: text(p.model_display),
      lens_group: text(p.lens_group),
      lens_display: text(p.lens_display),
      package_type: text(p.package_type),
      price: Number(p.price ?? p.price_thb ?? 0) || 0,
      sort_order: Number(p.sort_order) || 99
    }))
    .sort((a, b) => a.sort_order - b.sort_order || a.price - b.price);
}

function selectCampaignAngle({ daysAway = 7 } = {}) {
  if (daysAway <= 1) return { angle: 'LAST_CALL_CONCERT_READY', variantIndex: 2 };
  if (daysAway <= 5) return { angle: 'COUNTDOWN_STAGE_ZOOM', variantIndex: 1 };
  return { angle: 'EARLY_RESERVATION_4K_ZOOM', variantIndex: 0 };
}

function createMarketingStrategistWorker({
  supabase,
  sheetsReader = null,
  llmRouter = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createMarketingStrategistWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'growth', env });

  async function briefJob(job, packagesRows = [], { useLlm = false } = {}) {
    const payload = (job && job.payload) || {};
    const eventId = text(payload.event_id);
    const eventName = text(payload.event_name || eventId);
    const eventDate = text(payload.event_date);
    const venue = text(payload.venue);
    const daysAway = Number.isFinite(Number(payload.days_away)) ? Number(payload.days_away) : 7;

    const openPackages = filterOpenPackagesForEvent(packagesRows, eventId, eventDate);
    const minPrice = openPackages.reduce((min, p) => (p.price > 0 && (min === 0 || p.price < min) ? p.price : min), 0);
    const slot = XPublisher.nextBangkokPrimeSlot(now());
    const { angle, variantIndex } = selectCampaignAngle({ daysAway });

    let strategicNote = `Highlight 4K concert zoom & zero-deposit venue handover for ${eventName}. Never mention unit counts or ticket-buying CTAs.`;
    let llmMeta = null;

    if (useLlm && llmRouter && typeof llmRouter.availableProviders === 'function' && llmRouter.availableProviders().length > 0) {
      try {
        const gen = await llmRouter.generate({
          tier: 'reasoning',
          systemPrompt: 'You are KK Phone Rental Marketing Strategist. Return 1 concise Thai creative angle sentence (<=140 chars) for a concert camera-phone rental X post. NEVER mention unit counts or buying concert tickets.',
          userPrompt: `Event: ${eventName}\nDate: ${eventDate}\nVenue: ${venue}\nMinPriceTHB: ${minPrice || 'TBD'}\nAngle: ${angle}`,
          maxOutputTokens: 120
        });
        if (text(gen && gen.text)) {
          strategicNote = text(gen.text).slice(0, 200);
          llmMeta = {
            modelUsed: gen.modelUsed,
            tokensIn: gen.tokensIn,
            tokensOut: gen.tokensOut,
            estimatedCostUsd: gen.estimatedCostUsd
          };
        }
      } catch (_) {
        // Deterministic fallback note keeps pipeline resilient.
      }
    }

    const brief = {
      event_id: eventId,
      event_name: eventName,
      event_date: eventDate,
      venue,
      poster_url: text(payload.poster_url),
      lang: text(payload.lang || 'th').toLowerCase() === 'en' ? 'en' : 'th',
      angle,
      variant_index: variantIndex,
      min_price: minPrice,
      open_packages: openPackages,
      slot_iso: slot.iso,
      slot_label: slot.label_th,
      strategic_note: strategicNote,
      briefed_at: now().toISOString()
    };

    const updated = await supabase.updateJob(job.id, {
      status: 'BRIEFED',
      owner_agent: 'design-producer',
      scheduled_at: slot.iso,
      payload: Object.assign({}, payload, {
        min_price: minPrice,
        open_packages: openPackages,
        variant_index: variantIndex,
        scheduled_slot_label: slot.label_th,
        brief
      })
    });

    return { job: updated, brief, llmMeta };
  }

  async function run({ limit = 5, useLlm = false } = {}) {
    const execute = async () => {
      const jobs = await supabase.listJobs({ status: 'NEW', jobType: 'EVENT_LEAD', limit });
      let packagesRows = [];
      if (jobs.length > 0 && typeof reader.readWebPackages === 'function') {
        try {
          packagesRows = await reader.readWebPackages();
        } catch (_) {
          packagesRows = [];
        }
      }

      const briefed = [];
      let totalIn = 0;
      let totalOut = 0;
      let totalCost = 0;
      let lastModel = null;

      for (const job of jobs) {
        const res = await briefJob(job, packagesRows, { useLlm });
        briefed.push({ jobId: job.id, event_id: res.brief.event_id, angle: res.brief.angle, slot: res.brief.slot_label });
        if (res.llmMeta) {
          lastModel = res.llmMeta.modelUsed;
          totalIn += Number(res.llmMeta.tokensIn) || 0;
          totalOut += Number(res.llmMeta.tokensOut) || 0;
          totalCost += Number(res.llmMeta.estimatedCostUsd) || 0;
        }
      }

      return {
        result: { processed: briefed.length, items: briefed },
        action: 'marketing_strategist_brief',
        modelUsed: lastModel,
        tokensIn: totalIn,
        tokensOut: totalOut,
        estimatedCostUsd: Number(totalCost.toFixed(6)),
        metadata: { processed: briefed.length, useLlm }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 1440,
        usesLlm: Boolean(useLlm),
        action: 'marketing_strategist_brief',
        execute
      });
    }
    const out = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: out.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    briefJob,
    run
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  filterOpenPackagesForEvent,
  selectCampaignAngle,
  createMarketingStrategistWorker
};
