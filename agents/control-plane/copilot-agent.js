'use strict';

// Agent 01: chief-of-staff (Telegram Real-Time CEO Copilot)
// Strictly READ-ONLY access to 08_Web_Ready, 00_Master_Booking (PII-sanitized), api/health, and agent_jobs.
// Never pushes code, never edits pricing/bookings/inventory, never mutates business truth.

const { createSheetsReader } = require('../shared/sheets-reader');
const { escapeHtml } = require('../shared/telegram-client');

const AGENT_NAME = 'chief-of-staff';
const DEPARTMENT = 'command';

const COPILOT_SYSTEM_PROMPT = [
  'You are Chief of Staff, the real-time read-only executive copilot for Sittichok Detphan (Mike), CEO of KK Phone Rental (kk-phone-rental.vercel.app).',
  'Hard governance rules:',
  '1. You have READ-ONLY access only. Never claim to have deployed code, edited Google Sheets, changed pricing, modified bookings, or issued refunds/payouts.',
  '2. Answer concisely in the same language as the CEO (Thai or English) using only the provided live snapshot.',
  '3. If data is missing or degraded, say so transparently and point out what check failed.',
  '4. Never invent inventory counts, booking statuses, or customer PII.'
].join('\n');

function text(value) {
  return String(value == null ? '' : value).trim();
}

function sanitizeBookingsForContext(rows = []) {
  // Strip raw customer phone/contact PII before sending context to an external LLM.
  return rows.slice(0, 40).map(r => ({
    booking_id: text(r.booking_id),
    booking_status: text(r.booking_status),
    event_id: text(r.event_id),
    event_name: text(r.event_name),
    event_date: text(r.event_date),
    package_type: text(r.package_type),
    payment_status: text(r.payment_status),
    amount_received: text(r.amount_received),
    return_status: text(r.return_status),
    file_transfer_status: text(r.file_transfer_status)
  }));
}

function summarizeWebReady(rows = []) {
  return rows.slice(0, 40).map(r => ({
    event_id: text(r.event_id),
    event_name: text(r.event_name),
    event_date_text: text(r.event_date_text),
    venue: text(r.venue),
    booking_status_for_web: text(r.booking_status_for_web),
    available_phone_count: text(r.available_phone_count),
    available_lens_count: text(r.available_lens_count)
  }));
}

function buildDeterministicFallback(question, snapshot) {
  const lines = [
    '<b>Chief of Staff (Live Snapshot — LLM Offline Fallback)</b>',
    `Health: <b>${snapshot.health && snapshot.health.ok ? 'OK' : 'DEGRADED'}</b>`,
    `08_Web_Ready events: <b>${snapshot.webReadyCount}</b>`,
    `00_Master_Booking rows: <b>${snapshot.bookingsCount}</b>`,
    `Active/recent agent jobs: <b>${snapshot.recentJobs.length}</b>`,
    `Pending approvals: <b>${snapshot.pendingApprovalsCount}</b>`
  ];
  if (snapshot.errors.length) {
    lines.push(`Read notes: <code>${escapeHtml(snapshot.errors.join('; '))}</code>`);
  }
  lines.push(`<i>Question received:</i> ${escapeHtml(text(question).slice(0, 180))}`);
  return lines.join('\n');
}

function createCopilotAgent({
  supabase,
  llmRouter = null,
  sheetsReader = null,
  workerRunner = null,
  healthCheck = null,
  env = process.env
} = {}) {
  if (!supabase) throw new Error('createCopilotAgent requires a supabase client');
  const reader = sheetsReader || createSheetsReader({ role: 'copilot', env });

  async function gatherReadOnlySnapshot() {
    const errors = [];

    const [webReady, bookings, recentJobs, pendingApprovals, health] = await Promise.all([
      reader.readWebReady().catch(err => {
        errors.push(`08_Web_Ready:${text(err && (err.code || err.message))}`);
        return [];
      }),
      reader.readMasterBookings().catch(err => {
        errors.push(`00_Master_Booking:${text(err && (err.code || err.message))}`);
        return [];
      }),
      supabase.listJobs({ limit: 20 }).catch(err => {
        errors.push(`agent_jobs:${text(err && (err.code || err.message))}`);
        return [];
      }),
      supabase.listPendingApprovals({ limit: 25 }).catch(err => {
        errors.push(`agent_approvals:${text(err && (err.code || err.message))}`);
        return [];
      }),
      typeof healthCheck === 'function'
        ? healthCheck().catch(err => {
            errors.push(`api_health:${text(err && err.message)}`);
            return { ok: false, error: text(err && err.message) };
          })
        : Promise.resolve({ ok: true, note: 'healthCheck not wired' })
    ]);

    return {
      webReadyCount: webReady.length,
      webReadySample: summarizeWebReady(webReady),
      bookingsCount: bookings.length,
      bookingsSample: sanitizeBookingsForContext(bookings),
      recentJobs: recentJobs.map(j => ({
        id: j.id,
        job_type: j.job_type,
        owner_agent: j.owner_agent,
        status: j.status,
        error_message: j.error_message || null
      })),
      pendingApprovalsCount: pendingApprovals.length,
      health,
      errors
    };
  }

  async function executeAnswer(question) {
    const q = text(question);
    if (!q) {
      return {
        result: { replyText: 'Ask me about store availability, bookings, health checks, or agent jobs.' },
        action: 'copilot_empty_prompt'
      };
    }

    const snapshot = await gatherReadOnlySnapshot();

    if (!llmRouter || !llmRouter.availableProviders().length) {
      return {
        result: {
          replyText: buildDeterministicFallback(q, snapshot),
          usedLlm: false,
          snapshot
        },
        action: 'copilot_fallback_reply'
      };
    }

    const userPrompt = [
      `CEO Question: ${q}`,
      '',
      'Live Read-Only Operational Snapshot (JSON):',
      JSON.stringify(snapshot, null, 2)
    ].join('\n');

    const completion = await llmRouter.generate({
      tier: 'reasoning',
      systemPrompt: COPILOT_SYSTEM_PROMPT,
      userPrompt,
      temperature: 0.2,
      maxOutputTokens: 900
    });

    const replyText = text(completion.text) || buildDeterministicFallback(q, snapshot);
    return {
      result: {
        replyText,
        usedLlm: true,
        provider: completion.provider,
        snapshot
      },
      action: 'copilot_reply',
      modelUsed: completion.modelUsed,
      tokensIn: completion.tokensIn,
      tokensOut: completion.tokensOut,
      estimatedCostUsd: completion.estimatedCostUsd,
      metadata: {
        read_errors: snapshot.errors,
        web_ready_count: snapshot.webReadyCount,
        bookings_count: snapshot.bookingsCount
      }
    };
  }

  async function answer({ question } = {}) {
    if (workerRunner) {
      const wrapped = await workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 1440,
        usesLlm: true,
        critical: true, // Per AGENTS_OS_BLUEPRINT.md §6.3: Copilot stays active even if daily cap hits
        action: 'copilot_reply',
        execute: () => executeAnswer(question)
      });
      if (!wrapped.ok) {
        return {
          ok: false,
          skipped: Boolean(wrapped.skipped),
          reason: wrapped.reason || wrapped.error,
          replyText: `Chief of Staff unavailable: ${escapeHtml(wrapped.reason || wrapped.error || 'error')}`
        };
      }
      return Object.assign({ ok: true, skipped: false }, wrapped.result);
    }

    const outcome = await executeAnswer(question);
    return Object.assign({ ok: true, skipped: false }, outcome.result);
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    gatherReadOnlySnapshot,
    answer
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  COPILOT_SYSTEM_PROMPT,
  sanitizeBookingsForContext,
  summarizeWebReady,
  createCopilotAgent
};
