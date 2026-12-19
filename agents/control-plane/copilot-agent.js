'use strict';

// Agent 01: chief-of-staff (Telegram Real-Time CEO Copilot)
// Strictly READ-ONLY access to 08_Web_Ready, 00_Master_Booking (PII-sanitized), api/health, and agent_jobs.
// Never pushes code, never edits pricing/bookings/inventory, never mutates business truth.

const { createSheetsReader } = require('../shared/sheets-reader');
const { escapeHtml } = require('../shared/telegram-client');

const AGENT_NAME = 'chief-of-staff';
const DEPARTMENT = 'command';

const THAI_WEEKDAYS = Object.freeze(['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์']);

const COPILOT_SYSTEM_PROMPT = [
  'You are Chief of Staff, the real-time read-only executive copilot for Sittichok Detphan (Mike), CEO of KK Phone Rental (kk-phone-rental.vercel.app).',
  'Hard governance rules:',
  '1. You have READ-ONLY access only. Never claim to have deployed code, edited Google Sheets, changed pricing, modified bookings, or issued refunds/payouts.',
  '2. Answer concisely and practically in the same language as the CEO (Thai or English) using ONLY the provided live snapshot and todayBangkok date.',
  '3. Structure answers with clean bullet points (dates, event names, booking counts, payment/return flags, open slots). Avoid raw JSON or markdown code blocks.',
  '4. If data is missing or degraded, say so transparently and point out what check failed.',
  '5. Never invent inventory counts, booking statuses, or customer PII.'
].join('\n');

function text(value) {
  return String(value == null ? '' : value).trim();
}

function bangkokDateParts(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const y = bkk.getUTCFullYear();
  const m = String(bkk.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bkk.getUTCDate()).padStart(2, '0');
  const weekday = THAI_WEEKDAYS[bkk.getUTCDay()] || '';
  const iso = `${y}-${m}-${day}`;
  const addDays = (delta) => {
    const t = new Date(Date.UTC(y, bkk.getUTCMonth(), bkk.getUTCDate() + delta));
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
  };
  return {
    todayBangkok: iso,
    todayThaiWeekday: weekday,
    past2DaysKey: addDays(-2),
    next7DaysEnd: addDays(7),
    next14DaysEnd: addDays(14),
    next30DaysEnd: addDays(30)
  };
}

function parseIsoDateKey(raw) {
  const s = text(raw);
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

function sanitizeBookingsForContext(rows = [], { now = new Date() } = {}) {
  const { past2DaysKey } = bangkokDateParts(now);
  // Strip raw customer phone/contact/name PII before sending context to an external LLM.
  const mapped = (Array.isArray(rows) ? rows : []).map(r => {
    const eventDateKey = parseIsoDateKey(r.event_date || r.rental_date || r.pickup_date);
    return {
      booking_id: text(r.booking_id),
      booking_status: text(r.booking_status),
      event_id: text(r.event_id),
      event_name: text(r.event_name),
      event_date: eventDateKey || text(r.event_date),
      package_type: text(r.package_type || r.model_group),
      payment_status: text(r.payment_status),
      amount_received: text(r.amount_received),
      return_status: text(r.return_status),
      file_transfer_status: text(r.file_transfer_status)
    };
  });

  // Prioritize upcoming & active bookings chronologically instead of slicing oldest rows.
  const relevant = mapped.filter(b => {
    const st = b.booking_status.toLowerCase();
    if (/(cancel|void|test|deleted)/.test(st)) return false;
    const ret = b.return_status.toLowerCase();
    if (b.event_date && b.event_date >= past2DaysKey) return true;
    if (ret && ret !== 'complete' && ret !== 'completed' && ret !== 'returned') return true;
    return !b.event_date;
  });

  const list = relevant.length ? relevant : mapped;
  list.sort((a, b) => (a.event_date || '9999-99-99').localeCompare(b.event_date || '9999-99-99'));
  return list.slice(0, 60);
}

function summarizeWebReady(rows = [], { now = new Date() } = {}) {
  const { todayBangkok, next30DaysEnd } = bangkokDateParts(now);
  const mapped = (Array.isArray(rows) ? rows : []).map(r => ({
    event_id: text(r.event_id),
    event_name: text(r.event_name),
    event_date: parseIsoDateKey(r.event_date || r.event_date_text),
    event_date_text: text(r.event_date_text),
    venue: text(r.venue),
    booking_status_for_web: text(r.booking_status_for_web),
    available_phone_count: text(r.available_phone_count),
    available_lens_count: text(r.available_lens_count)
  }));

  const upcoming = mapped
    .filter(e => e.event_date && e.event_date >= todayBangkok && e.event_date <= next30DaysEnd)
    .sort((a, b) => a.event_date.localeCompare(b.event_date));

  return (upcoming.length ? upcoming : mapped).slice(0, 50);
}

function formatCopilotReplyHtml(rawText) {
  const escaped = escapeHtml(text(rawText));
  // Safely convert simple markdown **bold** to Telegram HTML <b>...</b>.
  return escaped.replace(/\*\*([^*\n]{1,160})\*\*/g, '<b>$1</b>');
}

function buildDeterministicFallback(question, snapshot, { llmErrorNote = '' } = {}) {
  const lines = [
    '<b>Chief of Staff — สรุปข้อมูลสดจากระบบ KK</b>',
    `วันที่อ้างอิง: <b>${escapeHtml(snapshot.todayBangkok)}</b> (วัน${escapeHtml(snapshot.todayThaiWeekday)})`,
    `สถานะระบบ: <b>${snapshot.health && snapshot.health.ok ? 'ปกติ (OK)' : 'ต้องตรวจสอบ'}</b> · คิวรออนุมัติ: <b>${snapshot.pendingApprovalsCount}</b>`,
    `งานใน 08_Web_Ready: <b>${snapshot.webReadyCount}</b> (30 วันข้างหน้า: <b>${snapshot.upcomingWebReadyCount}</b>) · Booking ทั้งหมด: <b>${snapshot.bookingsCount}</b>`
  ];

  const upcomingBookings = (snapshot.bookingsSample || []).filter(
    b => b.event_date && b.event_date >= snapshot.todayBangkok && b.event_date <= snapshot.next14DaysEnd
  );
  lines.push('');
  lines.push(`<b>คิวเช่า 14 วันข้างหน้า (${upcomingBookings.length} คิว):</b>`);
  if (!upcomingBookings.length) {
    lines.push('• ยังไม่มีคิวเช่าในช่วง 14 วันข้างหน้า');
  } else {
    for (const b of upcomingBookings.slice(0, 12)) {
      lines.push(
        `• <code>${escapeHtml(b.event_date)}</code> — ${escapeHtml(b.event_name || b.event_id || b.booking_id)} ` +
        `[${escapeHtml(b.booking_status || 'active')} / จ่าย: ${escapeHtml(b.payment_status || '-')}]`
      );
    }
    if (upcomingBookings.length > 12) {
      lines.push(`• ...และอีก ${upcomingBookings.length - 12} คิว`);
    }
  }

  if (snapshot.errors && snapshot.errors.length) {
    lines.push('');
    lines.push(`Read notes: <code>${escapeHtml(snapshot.errors.join('; '))}</code>`);
  }
  if (llmErrorNote) {
    lines.push('');
    lines.push(`<i>หมายเหตุ: โหมด AI ขัดข้องชั่วคราว (${escapeHtml(llmErrorNote.slice(0, 100))}) — แสดงข้อมูลสดจากระบบแทน</i>`);
  } else if (text(question)) {
    lines.push(`<i>คำถาม:</i> ${escapeHtml(text(question).slice(0, 180))}`);
  }
  return lines.join('\n');
}

function createCopilotAgent({
  supabase,
  llmRouter = null,
  sheetsReader = null,
  workerRunner = null,
  healthCheck = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createCopilotAgent requires a supabase client');
  const reader = sheetsReader || createSheetsReader({ role: 'copilot', env });

  async function gatherReadOnlySnapshot() {
    const errors = [];
    const current = now();
    const dates = bangkokDateParts(current);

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

    const webReadySample = summarizeWebReady(webReady, { now: current });
    const bookingsSample = sanitizeBookingsForContext(bookings, { now: current });
    const upcoming7DaysBookings = bookingsSample.filter(
      b => b.event_date && b.event_date >= dates.todayBangkok && b.event_date <= dates.next7DaysEnd
    ).length;
    const upcoming14DaysBookings = bookingsSample.filter(
      b => b.event_date && b.event_date >= dates.todayBangkok && b.event_date <= dates.next14DaysEnd
    ).length;

    return {
      todayBangkok: dates.todayBangkok,
      todayThaiWeekday: dates.todayThaiWeekday,
      next7DaysEnd: dates.next7DaysEnd,
      next14DaysEnd: dates.next14DaysEnd,
      webReadyCount: webReady.length,
      upcomingWebReadyCount: webReadySample.length,
      webReadySample,
      bookingsCount: bookings.length,
      upcoming7DaysBookings,
      upcoming14DaysBookings,
      bookingsSample,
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
        result: { replyText: 'พิมพ์คำถามหลัง /ask ได้เลยครับ เช่น <code>/ask สรุปคิวเช่าสัปดาห์หน้า</code>' },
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
      `Today (Bangkok ICT): ${snapshot.todayBangkok} (วัน${snapshot.todayThaiWeekday})`,
      `Next 7 days window: ${snapshot.todayBangkok} to ${snapshot.next7DaysEnd}`,
      `Next 14 days window: ${snapshot.todayBangkok} to ${snapshot.next14DaysEnd}`,
      `CEO Question: ${q}`,
      '',
      'Live Read-Only Operational Snapshot (JSON):',
      JSON.stringify(snapshot, null, 2)
    ].join('\n');

    let completion;
    try {
      completion = await llmRouter.generate({
        tier: 'reasoning',
        systemPrompt: COPILOT_SYSTEM_PROMPT,
        userPrompt,
        temperature: 0.2,
        maxOutputTokens: 900
      });
    } catch (err) {
      const errNote = text(err && (err.code || err.message)) || 'LLM_ERROR';
      return {
        result: {
          replyText: buildDeterministicFallback(q, snapshot, { llmErrorNote: errNote }),
          usedLlm: false,
          llmError: errNote,
          snapshot
        },
        action: 'copilot_llm_error_fallback',
        metadata: {
          llm_error: errNote.slice(0, 200),
          read_errors: snapshot.errors
        }
      };
    }

    const rawReply = text(completion && completion.text);
    const replyText = rawReply
      ? formatCopilotReplyHtml(rawReply)
      : buildDeterministicFallback(q, snapshot);

    return {
      result: {
        replyText,
        usedLlm: Boolean(rawReply),
        provider: completion.provider,
        modelUsed: completion.modelUsed,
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
  bangkokDateParts,
  sanitizeBookingsForContext,
  summarizeWebReady,
  formatCopilotReplyHtml,
  buildDeterministicFallback,
  createCopilotAgent
};
