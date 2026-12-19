'use strict';

// Agent 14: finance-recon (Deterministic Finance Reconciliation & 22:00 ICT Daily Brief Worker)
// HARD SAFETY INVARIANT:
//   - Strictly READ-ONLY on 00_Master_Booking and 02_Assets (NEVER writes to Google Sheets!).
//   - Any payment slip mismatch, sheet discrepancy, unmatched slip, or refund request MUST route
//     through Tier 1 Approval Gate (agent_jobs + agent_approvals + TG_TOPIC_APPROVALS inline buttons).
//   - Posts the 22:00 ICT daily revenue & fleet utilization summary to TG_TOPIC_BRIEF (#daily-brief).

const { createSheetsReader } = require('../../shared/sheets-reader');
const { escapeHtml, buildApprovalKeyboard } = require('../../shared/telegram-client');
const { resolveBookingDateIso } = require('../../shared/booking-date');

const AGENT_NAME = 'finance-recon';
const DEPARTMENT = 'ops';
const EXPECTED_INTERVAL_MINUTES = 1440;

const AMOUNT_TOLERANCE_THB = 1;
const MAX_STANDARD_DISCOUNT_THB = 100; // Returning customer review discount max 100 THB
const HISTORICAL_COMPLETED_LOOKBACK_DAYS = 7;

const CANCELLED_STATUS_RE = /(cancel|void|reject|expired|no_show|noshow)/i;
const COMPLETED_STATUS_RE = /^(completed|complete|done|closed)$/i;
const PAID_STATUS_RE = /^(paid|settled|verified|completed|complete)$/i;
const REFUND_STATUS_RE = /(refund|คืนเงิน)/i;
const DISCOUNT_NOTE_RE = /(discount|ส่วนลด|รีวิว|review|ลูกค้าใหม่|new\s*customer|ลด\s*\d+|-\s*40|-\s*100)/i;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function num(value, fallback = 0) {
  const cleaned = text(value).replace(/[,฿\s]/g, '');
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function isTruthyFlag(value) {
  return ['1', 'true', 'yes', 'y', 'on', 'active', 'ready', 'available'].includes(text(value).toLowerCase());
}

function bangkokDateKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const y = bkk.getUTCFullYear();
  const m = String(bkk.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bkk.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysBetween(fromKey, toKey) {
  if (!fromKey || !toKey) return null;
  const a = Date.parse(`${fromKey}T00:00:00Z`);
  const b = Date.parse(`${toKey}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

function formatThb(amount) {
  const n = Number(amount) || 0;
  return `${Math.round(n).toLocaleString('en-US')}฿`;
}

function reconcileBookingsAndSlips({
  bookings = [],
  assets = [],
  slips = [],
  now = new Date()
} = {}) {
  const todayKey = bangkokDateKey(now);
  const monthPrefix = todayKey.slice(0, 7); // YYYY-MM

  const bookingById = new Map();
  const approvalFindings = [];
  const unpaidImminent = [];

  let todayBookings = 0;
  let todayRevenueThb = 0;
  let todayExpectedThb = 0;
  let mtdBookings = 0;
  let mtdRevenueThb = 0;
  let mtdExpectedThb = 0;
  let mtdDamageFeeThb = 0;
  let outstandingReceivablesThb = 0;
  let pendingRefundTotalThb = 0;

  const todayBookedPhones = new Set();
  const todayBookedLenses = new Set();

  // 1. Reconcile bookings in 00_Master_Booking (read-only)
  for (const row of Array.isArray(bookings) ? bookings : []) {
    if (!row || typeof row !== 'object') continue;
    const bookingId = text(row.booking_id);
    if (!bookingId) continue;

    bookingById.set(bookingId.toUpperCase(), row);

    const bookingStatus = text(row.booking_status).toLowerCase();
    const paymentStatus = text(row.payment_status).toLowerCase();
    const eventDate = resolveBookingDateIso(row);
    const daysFromToday = daysBetween(todayKey, eventDate); // negative = past, 0 = today, positive = future
    const isCompleted = COMPLETED_STATUS_RE.test(bookingStatus);
    const isHistoricalCompleted = Boolean(
      isCompleted && daysFromToday != null && daysFromToday < -HISTORICAL_COMPLETED_LOOKBACK_DAYS
    );
    const packagePrice = Math.max(0, num(row.package_price, 0));
    const damageFee = Math.max(0, num(row.damage_fee, 0));
    const expectedTotal = packagePrice + damageFee;
    const amountReceived = Math.max(0, num(row.amount_received, 0));
    const staffNote = text(row.staff_note);
    const customerName = text(row.customer_name || '-');
    const eventName = text(row.event_name || row.event_id || '-');

    const isCancelled = CANCELLED_STATUS_RE.test(bookingStatus);
    const isPaid = PAID_STATUS_RE.test(paymentStatus);
    const isRefundMarked = REFUND_STATUS_RE.test(paymentStatus) || REFUND_STATUS_RE.test(bookingStatus);

    // Refund case A: Cancelled booking still holding customer payment, or explicit refund status
    if ((isCancelled && amountReceived > 0) || isRefundMarked) {
      const refundAmount = amountReceived > 0 ? amountReceived : packagePrice;
      pendingRefundTotalThb += refundAmount;
      approvalFindings.push({
        code: 'REFUND_REQUIRED',
        approval_tier: 'TIER_1',
        ref_id: bookingId,
        booking_id: bookingId,
        customer_name: customerName,
        event_name: eventName,
        event_date: eventDate,
        expected_amount: 0,
        actual_amount: amountReceived,
        delta_thb: refundAmount,
        reason: isCancelled
          ? `Booking ${bookingId} is cancelled but amount_received=${amountReceived} THB requires refund approval.`
          : `Booking ${bookingId} is flagged for refund (${paymentStatus || bookingStatus}, ${refundAmount} THB).`
      });
      continue;
    }

    if (isCancelled) continue;

    // Revenue & utilization metrics
    if (eventDate && eventDate.startsWith(monthPrefix)) {
      mtdBookings += 1;
      mtdRevenueThb += amountReceived;
      mtdExpectedThb += expectedTotal;
      mtdDamageFeeThb += damageFee;
    }
    if (eventDate === todayKey) {
      todayBookings += 1;
      todayRevenueThb += amountReceived;
      todayExpectedThb += expectedTotal;
      const phoneId = text(row.phone_asset_id).toUpperCase();
      const lensId = text(row.lens_asset_id).toUpperCase();
      if (phoneId) todayBookedPhones.add(phoneId);
      if (lensId) todayBookedLenses.add(lensId);
    }

    if (expectedTotal > amountReceived) {
      outstandingReceivablesThb += (expectedTotal - amountReceived);
    }

    // Sheet discrepancy A: Overpayment (skip historical completed legacy +40 THB promo-price rows)
    if (!isHistoricalCompleted && expectedTotal > 0 && amountReceived > expectedTotal + AMOUNT_TOLERANCE_THB) {
      const overpayment = amountReceived - expectedTotal;
      if (!(isCompleted && overpayment <= 40)) {
        pendingRefundTotalThb += overpayment;
        approvalFindings.push({
          code: 'REFUND_REQUIRED',
          approval_tier: 'TIER_1',
          ref_id: `${bookingId}:overpay`,
          booking_id: bookingId,
          customer_name: customerName,
          event_name: eventName,
          event_date: eventDate,
          expected_amount: expectedTotal,
          actual_amount: amountReceived,
          delta_thb: overpayment,
          reason: `Booking ${bookingId} overpaid by ${overpayment} THB (received ${amountReceived} vs expected ${expectedTotal}).`
        });
      }
    }

    // Sheet discrepancy B: Marked PAID but shortfall exceeds tolerance (or standard 40-100 THB promo discount)
    if (!isHistoricalCompleted && isPaid && expectedTotal > 0) {
      const shortfall = expectedTotal - amountReceived;
      const allowedDiscount = DISCOUNT_NOTE_RE.test(staffNote) ? MAX_STANDARD_DISCOUNT_THB : 0;
      if (shortfall > Math.max(AMOUNT_TOLERANCE_THB, allowedDiscount)) {
        approvalFindings.push({
          code: 'SHEET_AMOUNT_MISMATCH',
          approval_tier: 'TIER_1',
          ref_id: `${bookingId}:shortfall`,
          booking_id: bookingId,
          customer_name: customerName,
          event_name: eventName,
          event_date: eventDate,
          expected_amount: expectedTotal,
          actual_amount: amountReceived,
          delta_thb: -shortfall,
          reason: `Booking ${bookingId} marked paid but received ${amountReceived} THB vs expected ${expectedTotal} THB (shortfall ${shortfall} THB).`
        });
      }
    }

    // Sheet discrepancy C: Cash received > 0 while payment_status is still unpaid/pending
    if (!isHistoricalCompleted && !isPaid && amountReceived > 0) {
      approvalFindings.push({
        code: 'SHEET_STATUS_MISMATCH',
        approval_tier: 'TIER_1',
        ref_id: `${bookingId}:status`,
        booking_id: bookingId,
        customer_name: customerName,
        event_name: eventName,
        event_date: eventDate,
        expected_amount: expectedTotal,
        actual_amount: amountReceived,
        delta_thb: amountReceived - expectedTotal,
        reason: `Booking ${bookingId} has amount_received=${amountReceived} THB while payment_status="${paymentStatus || 'empty'}".`
      });
    }

    // Unpaid imminent booking (within 48h)
    if (!isPaid && amountReceived <= 0 && daysFromToday != null && daysFromToday >= 0 && daysFromToday <= 2) {
      unpaidImminent.push({
        booking_id: bookingId,
        event_date: eventDate,
        days_away: daysFromToday,
        customer_name: customerName,
        expected_amount: expectedTotal
      });
    }
  }

  // 2. Verify external payment/refund slips against 00_Master_Booking
  let matchedSlips = 0;
  for (let i = 0; i < (Array.isArray(slips) ? slips.length : 0); i += 1) {
    const slip = slips[i];
    if (!slip || typeof slip !== 'object') continue;
    const slipId = text(slip.slip_id || slip.bank_ref || `SLIP-${i + 1}`);
    const bookingId = text(slip.booking_id);
    const slipAmount = Math.max(0, num(slip.amount, 0));
    const slipType = text(slip.type || 'payment').toLowerCase();

    if (!bookingId || !bookingById.has(bookingId.toUpperCase())) {
      approvalFindings.push({
        code: 'UNMATCHED_SLIP',
        approval_tier: 'TIER_1',
        ref_id: slipId,
        slip_id: slipId,
        booking_id: bookingId || null,
        customer_name: text(slip.sender_name || '-'),
        expected_amount: null,
        actual_amount: slipAmount,
        delta_thb: slipAmount,
        reason: `Slip ${slipId} (${slipAmount} THB) could not be matched to booking "${bookingId || 'missing'}".`
      });
      continue;
    }

    const booking = bookingById.get(bookingId.toUpperCase());
    const expectedTotal = Math.max(0, num(booking.package_price, 0)) + Math.max(0, num(booking.damage_fee, 0));

    if (slipType === 'refund') {
      pendingRefundTotalThb += slipAmount;
      approvalFindings.push({
        code: 'REFUND_REQUIRED',
        approval_tier: 'TIER_1',
        ref_id: slipId,
        slip_id: slipId,
        booking_id: bookingId,
        customer_name: text(booking.customer_name || slip.sender_name || '-'),
        expected_amount: expectedTotal,
        actual_amount: slipAmount,
        delta_thb: slipAmount,
        reason: `Refund request ${slipId} for booking ${bookingId} (${slipAmount} THB) requires CEO Tier 1 approval.`
      });
      continue;
    }

    const diffAmount = slipAmount - expectedTotal;
    const staffNote = text(booking.staff_note);
    const allowedDiscount = DISCOUNT_NOTE_RE.test(staffNote) ? MAX_STANDARD_DISCOUNT_THB : 0;
    const isShortfallWithinDiscount = diffAmount < 0 && Math.abs(diffAmount) <= allowedDiscount;

    if (expectedTotal > 0 && Math.abs(diffAmount) > AMOUNT_TOLERANCE_THB && !isShortfallWithinDiscount) {
      approvalFindings.push({
        code: 'SLIP_AMOUNT_MISMATCH',
        approval_tier: 'TIER_1',
        ref_id: slipId,
        slip_id: slipId,
        booking_id: bookingId,
        customer_name: text(booking.customer_name || slip.sender_name || '-'),
        expected_amount: expectedTotal,
        actual_amount: slipAmount,
        delta_thb: diffAmount,
        reason: `Slip ${slipId} for ${bookingId} paid ${slipAmount} THB vs expected ${expectedTotal} THB (diff ${diffAmount > 0 ? '+' : ''}${diffAmount} THB).`
      });
    } else {
      matchedSlips += 1;
    }
  }

  // 3. Fleet utilization from 02_Assets
  let rentablePhones = 0;
  let rentableLenses = 0;
  for (const asset of Array.isArray(assets) ? assets : []) {
    if (!asset || typeof asset !== 'object') continue;
    const id = text(asset.asset_id).toUpperCase();
    const type = text(asset.asset_type).toLowerCase();
    const status = text(asset.status || 'active').toLowerCase();
    const rentable = isTruthyFlag(asset.rentable_now) && !/(maint|repair|broken|damage|retired|inactive)/.test(status);
    if (!rentable) continue;
    if (/phone|mobile|vivo|samsung|iphone/.test(type) || /^PHONE-/i.test(id)) rentablePhones += 1;
    else if (/lens|tele|zoom/.test(type) || /^LENS-/i.test(id)) rentableLenses += 1;
  }

  const phoneUtilizationPct = rentablePhones > 0
    ? Number(((todayBookedPhones.size / rentablePhones) * 100).toFixed(1))
    : 0;
  const lensUtilizationPct = rentableLenses > 0
    ? Number(((todayBookedLenses.size / rentableLenses) * 100).toFixed(1))
    : 0;

  return {
    bangkok_date: todayKey,
    month_key: monthPrefix,
    read_only_verified: true,
    master_booking_writes: 0,
    summary: {
      slips_checked: Array.isArray(slips) ? slips.length : 0,
      slips_matched: matchedSlips,
      approval_findings: approvalFindings.length,
      unpaid_imminent: unpaidImminent.length,
      today_bookings: todayBookings,
      today_revenue_thb: todayRevenueThb,
      today_expected_thb: todayExpectedThb,
      mtd_bookings: mtdBookings,
      mtd_revenue_thb: mtdRevenueThb,
      mtd_expected_thb: mtdExpectedThb,
      mtd_damage_fee_thb: mtdDamageFeeThb,
      outstanding_receivables_thb: outstandingReceivablesThb,
      pending_refund_total_thb: pendingRefundTotalThb,
      rentable_phones: rentablePhones,
      today_booked_phones: todayBookedPhones.size,
      phone_utilization_pct: phoneUtilizationPct,
      rentable_lenses: rentableLenses,
      today_booked_lenses: todayBookedLenses.size,
      lens_utilization_pct: lensUtilizationPct
    },
    approval_findings: approvalFindings,
    unpaid_imminent: unpaidImminent
  };
}

function formatFinanceApprovalCard(finding, approvalId) {
  const title = finding.code === 'REFUND_REQUIRED'
    ? 'ขออนุมัติคืนเงิน / Refund (Tier 1)'
    : 'พบยอดสลิป/การชำระเงินไม่ตรง (Tier 1)';
  const lines = [
    `<b>KK Finance Recon — ${escapeHtml(title)}</b>`,
    `• รหัส: <code>${escapeHtml(finding.code)}</code>`,
    finding.booking_id ? `• Booking: <code>${escapeHtml(finding.booking_id)}</code> (${escapeHtml(finding.customer_name || '-')})` : null,
    finding.slip_id ? `• Slip: <code>${escapeHtml(finding.slip_id)}</code>` : null,
    finding.expected_amount != null ? `• ยอดที่คาดไว้: <b>${escapeHtml(formatThb(finding.expected_amount))}</b>` : null,
    `• ยอดจริง: <b>${escapeHtml(formatThb(finding.actual_amount))}</b>`,
    `• รายละเอียด: ${escapeHtml(finding.reason)}`,
    `• Approval ID: <code>${escapeHtml(approvalId)}</code>`,
    `<i>หมายเหตุ: ระบบไม่แก้ 00_Master_Booking อัตโนมัติ จนกว่า CEO จะอนุมัติ</i>`
  ].filter(Boolean);
  return lines.join('\n');
}

function formatDailyFinanceBrief(report) {
  const s = report.summary;
  const lines = [
    `<b>KK Daily Finance &amp; Utilization Brief — 22:00 ICT (${escapeHtml(report.bangkok_date)})</b>`,
    `• คิวงานวันนี้: <b>${s.today_bookings}</b> คิว | รับเงินแล้ว: <b>${escapeHtml(formatThb(s.today_revenue_thb))}</b> / เป้า ${escapeHtml(formatThb(s.today_expected_thb))}`,
    `• สะสมเดือน ${escapeHtml(report.month_key)}: <b>${s.mtd_bookings}</b> คิว | รายรับ: <b>${escapeHtml(formatThb(s.mtd_revenue_thb))}</b>` +
      (s.mtd_damage_fee_thb > 0 ? ` (ค่าเสียหาย ${escapeHtml(formatThb(s.mtd_damage_fee_thb))})` : ''),
    `• อัตราใช้งานวันนี้: มือถือ <b>${s.today_booked_phones}/${s.rentable_phones} (${s.phone_utilization_pct}%)</b> · เลนส์ <b>${s.today_booked_lenses}/${s.rentable_lenses} (${s.lens_utilization_pct}%)</b>`,
    `• ยอดค้างรับรวม: <b>${escapeHtml(formatThb(s.outstanding_receivables_thb))}</b> | ค้างชำระใกล้ถึงวันงาน (≤48ชม.): <b>${s.unpaid_imminent}</b> คิว`,
    `• สลิป/ยอดผิดปกติรออนุมัติ (Tier 1): <b>${s.approval_findings}</b> รายการ` +
      (s.pending_refund_total_thb > 0 ? ` (ยอดคืนเงินรวม ${escapeHtml(formatThb(s.pending_refund_total_thb))})` : '')
  ];
  return lines.join('\n');
}

function createFinanceReconWorker({
  supabase,
  telegram = null,
  sheetsReader = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createFinanceReconWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'ops', env });

  async function run({
    slips = [],
    dryRun = false,
    sendDailyBrief = false,
    forceBrief = false
  } = {}) {
    const execute = async () => {
      const current = now();
      const [bookings, assets] = await Promise.all([
        reader.readMasterBookings(),
        reader.readAssets()
      ]);

      const report = reconcileBookingsAndSlips({
        bookings,
        assets,
        slips,
        now: current
      });

      const queuedApprovals = [];
      let briefSent = false;
      let briefJobId = null;

      if (!dryRun) {
        // 1. Route every mismatch/refund finding to Tier 1 Approval Gate (deduplicated via idempotency_key)
        for (const finding of report.approval_findings) {
          const idempotencyKey = `slip_recon:${report.bangkok_date}:${finding.code}:${finding.ref_id}`;
          const enq = await supabase.enqueueJob({
            idempotencyKey,
            jobType: 'SLIP_RECON',
            ownerAgent: AGENT_NAME,
            status: 'PENDING_APPROVAL',
            priority: 2,
            payload: Object.assign({}, finding, {
              bangkok_date: report.bangkok_date,
              write_blocked: true
            })
          });

          const job = enq && enq.job ? enq.job : null;
          let approval = null;

          if (enq && enq.inserted && job && job.id) {
            approval = await supabase.createApproval({
              jobId: job.id,
              requestedBy: AGENT_NAME,
              approvalTier: 'TIER_1',
              summary: `[${finding.code}] ${finding.booking_id || finding.slip_id || finding.ref_id}: ${finding.reason}`.slice(0, 280),
              telegramTopicId: telegram && typeof telegram.resolveTopicId === 'function'
                ? telegram.resolveTopicId('approvals')
                : null
            });

            if (approval && approval.id && telegram && typeof telegram.sendTopicMessage === 'function') {
              await telegram.sendTopicMessage(
                'approvals',
                formatFinanceApprovalCard(finding, approval.id),
                { replyMarkup: buildApprovalKeyboard(approval.id) }
              );
            }
          }

          queuedApprovals.push({
            inserted: Boolean(enq && enq.inserted),
            jobId: job ? job.id : null,
            approvalId: approval ? approval.id : null,
            code: finding.code,
            refId: finding.ref_id
          });
        }

        // 2. 22:00 ICT Daily Revenue & Utilization Brief -> TG_TOPIC_BRIEF (#daily-brief)
        if (sendDailyBrief) {
          const briefKey = `finance_brief:${report.bangkok_date}`;
          const enqBrief = await supabase.enqueueJob({
            idempotencyKey: briefKey,
            jobType: 'DAILY_FINANCE_BRIEF',
            ownerAgent: AGENT_NAME,
            status: 'COMPLETED',
            priority: 4,
            payload: {
              bangkok_date: report.bangkok_date,
              master_booking_writes: 0
            }
          });
          const briefJob = enqBrief && enqBrief.job ? enqBrief.job : null;
          briefJobId = briefJob ? briefJob.id : null;
          if (briefJob && briefJob.id) {
            await supabase.updateJob(briefJob.id, {
              status: 'COMPLETED',
              result: report.summary,
              error_message: null
            });
          }
          if ((enqBrief.inserted || forceBrief) && telegram && typeof telegram.sendTopicMessage === 'function') {
            await telegram.sendTopicMessage('brief', formatDailyFinanceBrief(report));
            briefSent = true;
          }
        }
      }

      return {
        result: {
          dryRun: Boolean(dryRun),
          masterBookingWrites: 0,
          approvalsCreated: queuedApprovals.filter((a) => a.inserted).length,
          queuedApprovals,
          briefSent,
          briefJobId,
          report,
          briefText: formatDailyFinanceBrief(report)
        },
        action: report.approval_findings.length > 0 ? 'finance_recon_flagged' : 'finance_recon_ok',
        metadata: Object.assign(
          {
            dry_run: Boolean(dryRun),
            approvals_created: queuedApprovals.filter((a) => a.inserted).length,
            brief_sent: briefSent,
            master_booking_writes: 0
          },
          report.summary
        )
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: EXPECTED_INTERVAL_MINUTES,
        usesLlm: false,
        critical: false,
        action: 'finance_recon',
        execute
      });
    }
    const outcome = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: outcome.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    run
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  EXPECTED_INTERVAL_MINUTES,
  AMOUNT_TOLERANCE_THB,
  MAX_STANDARD_DISCOUNT_THB,
  reconcileBookingsAndSlips,
  formatFinanceApprovalCard,
  formatDailyFinanceBrief,
  createFinanceReconWorker
};
