'use strict';

// Agent 02: manager-qc (Deterministic Brand/Policy Rule Engine + Approval Gatekeeper)
// Validates the owner-locked 4-Block Gold-Standard X Master Post Template:
//   1. Exactly 4 non-empty blocks separated by a blank line (\n\n)
//   2. Block 2 merges Hook + Body directly (at least 2 consecutive lines, zero internal blank line)
//   3. Zero explicit stock/unit counts in copy
//   4. Zero ticket-buying CTAs (we rent concert camera phones, never sell concert tickets)
//   5. Block 4 contains 3-5 closing hashtags (anti-spam bound)
//   6. Zero private data leaks (phone numbers, booking IDs, emails, private sheet tabs, national IDs)
//   7. Within X weighted character limit (default 1024)
// On PASS: creates an agent_approvals row (TIER_1), posts inline Approve/Edit/Reject buttons
// to TG_TOPIC_APPROVALS, and transitions the job DRAFT_READY -> PENDING_APPROVAL.
// On FAIL: transitions DRAFT_READY -> QC_FAILED with structured violations (never publishes).

const XPublisher = require('../../server/kk-x-publisher');
const { escapeHtml, buildApprovalKeyboard } = require('../shared/telegram-client');

const AGENT_NAME = 'manager-qc';
const DEPARTMENT = 'command';
const DEFAULT_MAX_WEIGHTED_CHARS = 1024;

const UNIT_COUNT_PATTERNS = Object.freeze([
  { id: 'unit_count_th_device', re: /(?:ว่าง|เหลือ|มี|พร้อมส่ง|พร้อมเช่า)\s*\d+\s*(?:เครื่อง|ชุด|ตัว|คิว|เลนส์)/iu },
  { id: 'unit_count_th_reverse', re: /\d+\s*(?:เครื่อง|ชุด|คิว)\s*(?:ว่าง|สุดท้าย|เท่านั้น)/iu },
  { id: 'unit_count_en', re: /\b\d+\s*(?:units?|phones?|devices?|sets?|slots?)\s*(?:left|available|remaining|open)\b/i },
  { id: 'unit_count_en_only', re: /\b(?:only|just)\s*\d+\s*(?:units?|phones?|devices?|sets?|slots?)\b/i }
]);

const TICKET_CTA_PATTERNS = Object.freeze([
  { id: 'ticket_cta_th', re: /(?:ซื้อบัตร|กดบัตร|จองบัตร|หาบัตร|ขายบัตร|ปล่อยบัตร|ลิงก์ซื้อบัตร)/iu },
  { id: 'ticket_cta_en', re: /\b(?:buy\s+tickets?|get\s+tickets?|book\s+tickets?|ticket\s+link|grab\s+your\s+tickets?)\b/i },
  { id: 'ticket_vendor_url', re: /(?:thaiticketmajor\.com|allticket\.com|ticketmelon\.com)/i }
]);

const PRIVATE_DATA_PATTERNS = Object.freeze([
  { id: 'leak_phone_th', re: /(?<!\d)0[689]\d[-.\s]?\d{3}[-.\s]?\d{4}(?!\d)/ },
  { id: 'leak_booking_id', re: /\bBK-\d{4,12}(?:-[A-Z0-9]{2,8})?\b/i },
  { id: 'leak_national_id', re: /(?<!\d)\d{13}(?!\d)/ },
  { id: 'leak_email', re: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { id: 'leak_private_sheet', re: /\b(?:00_Master_Booking|06_Accessory_Stock|Personal_Notes|10_Admin_Health_Check)\b/ }
]);

function text(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeCaption(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function extractHashtags(str) {
  const matches = String(str || '').match(/#[\p{L}\p{N}_]+/gu);
  return matches ? matches : [];
}

function validateFourBlockCaption(rawCaption, { maxWeightedChars = DEFAULT_MAX_WEIGHTED_CHARS } = {}) {
  const caption = normalizeCaption(rawCaption);
  const violations = [];

  if (!caption) {
    return {
      passed: false,
      violations: [{ rule: 'NON_EMPTY_CAPTION', message: 'Caption must not be empty.' }],
      metrics: { blockCount: 0, hashtagCount: 0, weightedLength: 0 }
    };
  }

  const blocks = caption.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);

  if (blocks.length !== 4) {
    const isBlankInsideBlock2 = blocks.length === 5;
    violations.push({
      rule: isBlankInsideBlock2 ? 'NO_BLANK_LINE_IN_BLOCK_2' : 'FOUR_BLOCK_STRUCTURE',
      message: isBlankInsideBlock2
        ? 'Caption split into 5 blocks — Block 2 must merge Hook + Body with NO blank line between them.'
        : `Caption must have exactly 4 blocks separated by blank lines (found ${blocks.length}).`
    });
  }

  const block2 = blocks[1] || '';
  const block2Lines = block2.split('\n').map(l => l.trim()).filter(Boolean);
  if (blocks.length >= 2 && block2Lines.length < 2) {
    violations.push({
      rule: 'BLOCK_2_HOOK_AND_BODY',
      message: 'Block 2 must contain both Hook and Body on consecutive lines without a blank line.'
    });
  }

  // Zero explicit stock/unit counts
  for (const p of UNIT_COUNT_PATTERNS) {
    if (p.re.test(caption)) {
      violations.push({
        rule: 'ZERO_UNIT_COUNTS',
        message: `Explicit unit/slot count detected (${p.id}). Never expose stock counts in copy.`
      });
      break;
    }
  }

  // Zero ticket-buying CTAs
  for (const p of TICKET_CTA_PATTERNS) {
    if (p.re.test(caption)) {
      violations.push({
        rule: 'NO_TICKET_BUYING_CTA',
        message: `Ticket-buying CTA detected (${p.id}). KK rents concert camera phones only.`
      });
      break;
    }
  }

  // Closing Block 4 hashtags (3-5 anti-spam bound)
  const closingBlock = blocks.length >= 4 ? blocks[blocks.length - 1] : '';
  const closingHashtags = extractHashtags(closingBlock);
  if (closingHashtags.length < 3 || closingHashtags.length > 5) {
    violations.push({
      rule: 'CLOSING_HASHTAGS_3_TO_5',
      message: `Block 4 must contain 3-5 closing hashtags (found ${closingHashtags.length}).`
    });
  }

  // Zero private data leaks
  for (const p of PRIVATE_DATA_PATTERNS) {
    if (p.re.test(caption)) {
      violations.push({
        rule: 'ZERO_PRIVATE_DATA_LEAKS',
        message: `Potential private/PII data leak detected (${p.id}).`
      });
      break;
    }
  }

  // Weighted length guardrail
  const weightedLength = typeof XPublisher.estimateXWeightedLength === 'function'
    ? XPublisher.estimateXWeightedLength(caption)
    : caption.length;
  if (weightedLength > maxWeightedChars) {
    violations.push({
      rule: 'MAX_WEIGHTED_LENGTH',
      message: `Caption weighted length ${weightedLength} exceeds max ${maxWeightedChars}.`
    });
  }

  return {
    passed: violations.length === 0,
    violations,
    metrics: {
      blockCount: blocks.length,
      block2LineCount: block2Lines.length,
      hashtagCount: closingHashtags.length,
      weightedLength
    }
  };
}

function formatApprovalCard({ job, caption, qc, approvalId }) {
  const payload = (job && job.payload) || {};
  const eventName = text(payload.event_name || (payload.brief && payload.brief.event_name) || job.idempotency_key);
  const eventDate = text(payload.event_date || (payload.brief && payload.brief.event_date) || '-');
  const slotLabel = text(payload.scheduled_slot_label || (payload.brief && payload.brief.slot_label) || '');

  const lines = [
    '<b>Manager QC Passed — Ready for CEO Approval (Tier 1)</b>',
    `Event: <b>${escapeHtml(eventName)}</b> (${escapeHtml(eventDate)})`
  ];
  if (slotLabel) lines.push(`Slot: <code>${escapeHtml(slotLabel)}</code>`);
  lines.push(`QC: 4 blocks · ${qc.metrics.hashtagCount} hashtags · ${qc.metrics.weightedLength} weighted chars`);
  lines.push(`Job: <code>${escapeHtml(job.id)}</code> · Approval: <code>${escapeHtml(approvalId)}</code>`);
  lines.push('');
  lines.push('<b>Draft Caption:</b>');
  lines.push(escapeHtml(caption));
  return lines.join('\n');
}

function createManagerQcAgent({
  supabase,
  telegram = null,
  workerRunner = null,
  env = process.env,
  maxWeightedChars = DEFAULT_MAX_WEIGHTED_CHARS
} = {}) {
  if (!supabase) throw new Error('createManagerQcAgent requires supabase');

  async function reviewJob(job, { dryRun = false } = {}) {
    if (!job || !job.id) {
      throw Object.assign(new Error('reviewJob requires a valid job with id'), { code: 'INVALID_JOB' });
    }
    const draftCaption = text(
      (job.result && job.result.draft && job.result.draft.caption) ||
      (job.payload && job.payload.caption) ||
      ''
    );

    const qc = validateFourBlockCaption(draftCaption, { maxWeightedChars });

    if (!qc.passed) {
      const updated = await supabase.updateJob(job.id, {
        status: 'QC_FAILED',
        owner_agent: 'x-copywriter',
        error_message: qc.violations.map(v => `${v.rule}: ${v.message}`).join(' | ').slice(0, 500),
        result: Object.assign({}, job.result || {}, {
          qc: {
            passed: false,
            checked_at: new Date().toISOString(),
            violations: qc.violations,
            metrics: qc.metrics
          }
        })
      });
      return {
        jobId: job.id,
        passed: false,
        status: 'QC_FAILED',
        violations: qc.violations,
        job: updated,
        approval: null
      };
    }

    // Mark QC_PASSED first, then create Tier 1 approval and post to TG_TOPIC_APPROVALS
    await supabase.updateJob(job.id, {
      status: 'QC_PASSED',
      error_message: null,
      result: Object.assign({}, job.result || {}, {
        qc: {
          passed: true,
          checked_at: new Date().toISOString(),
          violations: [],
          metrics: qc.metrics
        }
      })
    });

    const eventName = text((job.payload && job.payload.event_name) || job.idempotency_key);
    const approval = await supabase.createApproval({
      jobId: job.id,
      requestedBy: AGENT_NAME,
      approvalTier: 'TIER_1',
      summary: `X Promo Draft: ${eventName}`
    });

    let telegramDispatched = false;
    if (!dryRun && telegram && typeof telegram.sendTopicMessage === 'function' && approval && approval.id) {
      const cardText = formatApprovalCard({ job, caption: draftCaption, qc, approvalId: approval.id });
      const replyMarkup = buildApprovalKeyboard(approval.id);
      await telegram.sendTopicMessage('approvals', cardText, { replyMarkup });
      telegramDispatched = true;
    }

    const pendingJob = await supabase.updateJob(job.id, {
      status: 'PENDING_APPROVAL',
      owner_agent: AGENT_NAME,
      result: Object.assign({}, job.result || {}, {
        qc: {
          passed: true,
          checked_at: new Date().toISOString(),
          violations: [],
          metrics: qc.metrics
        },
        approval_id: approval ? approval.id : null,
        telegram_dispatched: telegramDispatched
      })
    });

    return {
      jobId: job.id,
      passed: true,
      status: 'PENDING_APPROVAL',
      violations: [],
      job: pendingJob,
      approval,
      telegramDispatched
    };
  }

  async function processDraftQueue({ limit = 5, dryRun = false } = {}) {
    const execute = async () => {
      const jobs = await supabase.listJobs({ status: 'DRAFT_READY', limit });
      const reviewed = [];
      for (const job of jobs) {
        reviewed.push(await reviewJob(job, { dryRun }));
      }
      const passedCount = reviewed.filter(r => r.passed).length;
      const failedCount = reviewed.length - passedCount;
      return {
        result: {
          processed: reviewed.length,
          passed: passedCount,
          failed: failedCount,
          items: reviewed
        },
        action: 'manager_qc_batch',
        metadata: { processed: reviewed.length, passed: passedCount, failed: failedCount, dryRun }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 1440,
        usesLlm: false,
        action: 'manager_qc_batch',
        execute
      });
    }
    const out = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: out.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    validateFourBlockCaption,
    reviewJob,
    run: processDraftQueue
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  DEFAULT_MAX_WEIGHTED_CHARS,
  validateFourBlockCaption,
  formatApprovalCard,
  createManagerQcAgent
};
