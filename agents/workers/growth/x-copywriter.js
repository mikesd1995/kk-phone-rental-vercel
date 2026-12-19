'use strict';

// Agent 07: x-copywriter (4-Block Gold-Standard X Copywriter)
// Generates compliant 4-Block X captions for ASSET_READY jobs (reusing server/kk-x-publisher.js
// buildPromoCaption with enforced 3-5 closing hashtags and optional LLM polish pre-checked against
// manager-qc rules). Transitions ASSET_READY -> DRAFT_READY (owner_agent='manager-qc').

const XPublisher = require('../../../server/kk-x-publisher');
const { validateFourBlockCaption } = require('../../control-plane/manager-qc');

const AGENT_NAME = 'x-copywriter';
const DEPARTMENT = 'growth';

const FALLBACK_HASHTAGS_TH = Object.freeze([
  '#เช่ามือถือถ่ายคอน',
  '#KKPhoneRental',
  '#VivoX500ProMax',
  '#คอนเสิร์ตกรุงเทพ'
]);

const FALLBACK_HASHTAGS_EN = Object.freeze([
  '#ConcertBangkok',
  '#KKPhoneRental',
  '#VivoX500ProMax',
  '#ConcertCameraRental'
]);

function text(value) {
  return String(value == null ? '' : value).trim();
}

function ensureClosingHashtags3To5(caption, { lang = 'th' } = {}) {
  const normalized = String(caption || '').replace(/\r\n/g, '\n').trim();
  const blocks = normalized.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
  if (blocks.length !== 4) return normalized;

  const existing = (blocks[3].match(/#[\p{L}\p{N}_]+/gu) || []);
  const deduped = [];
  const seen = new Set();
  for (const tag of existing) {
    const k = tag.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      deduped.push(tag);
    }
  }
  const pool = lang === 'en' ? FALLBACK_HASHTAGS_EN : FALLBACK_HASHTAGS_TH;
  for (const tag of pool) {
    if (deduped.length >= 3) break;
    const k = tag.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      deduped.push(tag);
    }
  }
  blocks[3] = deduped.slice(0, 5).join(' ');
  return blocks.join('\n\n');
}

function buildDeterministicDraft(job) {
  const payload = (job && job.payload) || {};
  const brief = payload.brief || {};
  const lang = text(brief.lang || payload.lang || 'th').toLowerCase() === 'en' ? 'en' : 'th';
  const raw = XPublisher.buildPromoCaption({
    event_id: text(brief.event_id || payload.event_id),
    event_name: text(brief.event_name || payload.event_name || job.idempotency_key),
    event_date: text(brief.event_date || payload.event_date),
    venue: text(brief.venue || payload.venue),
    min_price: Number(brief.min_price ?? payload.min_price ?? 0) || 0,
    open_packages: Array.isArray(brief.open_packages || payload.open_packages)
      ? (brief.open_packages || payload.open_packages)
      : []
  }, {
    lang,
    variantIndex: Number(brief.variant_index ?? payload.variant_index ?? 0) || 0
  });
  return ensureClosingHashtags3To5(raw, { lang });
}

function createXCopywriterWorker({
  supabase,
  llmRouter = null,
  workerRunner = null,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createXCopywriterWorker requires supabase');

  async function draftForJob(job, { useLlm = false } = {}) {
    const payload = (job && job.payload) || {};
    const brief = payload.brief || {};
    const lang = text(brief.lang || payload.lang || 'th').toLowerCase() === 'en' ? 'en' : 'th';

    const deterministicCaption = buildDeterministicDraft(job);
    let finalCaption = deterministicCaption;
    let source = 'gold_standard_template';
    let llmMeta = null;

    if (useLlm && llmRouter && typeof llmRouter.availableProviders === 'function' && llmRouter.availableProviders().length > 0) {
      try {
        const gen = await llmRouter.generate({
          tier: 'reasoning',
          systemPrompt: [
            'You are KK Phone Rental X Copywriter.',
            'Polish ONLY the Hook & Body inside Block 2 while preserving the EXACT 4-block structure separated by blank lines.',
            'STRICT RULES:',
            '1. Exactly 4 blocks separated by \\n\\n.',
            '2. Block 2 has Hook + Body on consecutive lines with ZERO blank line between them.',
            '3. ZERO unit/stock/slot numbers (never write ว่าง X เครื่อง or X units left).',
            '4. ZERO ticket-buying CTAs (never mention buying concert tickets).',
            '5. Block 4 has 3 to 5 hashtags only.',
            '6. Output the final 4-block post text ONLY with no markdown fences or commentary.'
          ].join('\n'),
          userPrompt: `Strategic note: ${text(brief.strategic_note)}\n\nBase 4-block draft:\n${deterministicCaption}`,
          maxOutputTokens: 450
        });
        const candidate = ensureClosingHashtags3To5(text(gen && gen.text), { lang });
        const check = validateFourBlockCaption(candidate);
        if (check.passed) {
          finalCaption = candidate;
          source = `llm_${gen.provider}`;
          llmMeta = {
            modelUsed: gen.modelUsed,
            tokensIn: gen.tokensIn,
            tokensOut: gen.tokensOut,
            estimatedCostUsd: gen.estimatedCostUsd
          };
        }
      } catch (_) {
        // Fall back safely to deterministic Gold-Standard caption.
      }
    }

    const weightedLength = XPublisher.estimateXWeightedLength(finalCaption);
    const draft = {
      caption: finalCaption,
      lang,
      source,
      weighted_length: weightedLength,
      drafted_at: now().toISOString()
    };

    const updated = await supabase.updateJob(job.id, {
      status: 'DRAFT_READY',
      owner_agent: 'manager-qc',
      error_message: null,
      result: Object.assign({}, job.result || {}, { draft })
    });

    return { job: updated, draft, llmMeta };
  }

  async function run({ limit = 5, useLlm = false } = {}) {
    const execute = async () => {
      const jobs = await supabase.listJobs({ status: 'ASSET_READY', limit });
      const items = [];
      let totalIn = 0;
      let totalOut = 0;
      let totalCost = 0;
      let lastModel = null;

      for (const job of jobs) {
        const res = await draftForJob(job, { useLlm });
        items.push({
          jobId: job.id,
          source: res.draft.source,
          weightedLength: res.draft.weighted_length
        });
        if (res.llmMeta) {
          lastModel = res.llmMeta.modelUsed;
          totalIn += Number(res.llmMeta.tokensIn) || 0;
          totalOut += Number(res.llmMeta.tokensOut) || 0;
          totalCost += Number(res.llmMeta.estimatedCostUsd) || 0;
        }
      }

      return {
        result: { processed: items.length, items },
        action: 'x_copywriter_batch',
        modelUsed: lastModel,
        tokensIn: totalIn,
        tokensOut: totalOut,
        estimatedCostUsd: Number(totalCost.toFixed(6)),
        metadata: { processed: items.length, useLlm }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 1440,
        usesLlm: Boolean(useLlm),
        action: 'x_copywriter_batch',
        execute
      });
    }
    const out = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: out.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    buildDeterministicDraft,
    draftForJob,
    run
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  ensureClosingHashtags3To5,
  buildDeterministicDraft,
  createXCopywriterWorker
};
