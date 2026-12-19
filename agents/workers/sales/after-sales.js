'use strict';

// Agent 11: after-sales-review (Deterministic Zero-LLM Post-4K-Drive Follow-Up & Review Worker)
// Strictly READ-ONLY on 00_Master_Booking.
// Selects recently finished bookings whose 4K Google Drive link is uploaded (1..7 days post-event),
// prepares polite follow-up + 30-day download reminder + 100 THB review discount invite.
// Enforces:
//   - Idempotent per booking (after_sales:<booking_id>) -> at most 1 follow-up per rental
//   - Shadow-first safety guard: live LINE delivery runs ONLY when USE_LIVE_SALES_AGENTS=true
//     AND sendLineMessageFn is injected.

const { createSheetsReader } = require('../../shared/sheets-reader');
const { resolveBookingDateIso } = require('../../shared/booking-date');
const { isLiveSalesAgentsEnabled } = require('./line-cs-agent');

const AGENT_NAME = 'after-sales-review';
const DEPARTMENT = 'sales';
const EXPECTED_INTERVAL_MINUTES = 1440;
const DEFAULT_MIN_DAYS_AFTER = 1;
const DEFAULT_MAX_DAYS_AFTER = 7;

const CANCELLED_STATUS_RE = /(cancel|void|reject|expired|no_show|noshow)/i;
const UPLOADED_STATUS_RE = /^(uploaded|sent|delivered|complete|completed|done|yes|true)$/i;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function bangkokDateKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  return `${bkk.getUTCFullYear()}-${String(bkk.getUTCMonth() + 1).padStart(2, '0')}-${String(bkk.getUTCDate()).padStart(2, '0')}`;
}

function daysBetween(fromKey, toKey) {
  if (!fromKey || !toKey) return null;
  const a = Date.parse(`${fromKey}T00:00:00Z`);
  const b = Date.parse(`${toKey}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

function getSiteOrigin(env = process.env) {
  return text(env.KK_SITE_ORIGIN || 'https://kk-phone-rental.vercel.app').replace(/\/+$/, '');
}

function buildAfterSalesMessage(booking, { env = process.env } = {}) {
  const origin = getSiteOrigin(env);
  const name = text(booking.customer_name) || 'ลูกค้า';
  const eventName = text(booking.event_name || booking.event_id || 'งานคอนเสิร์ตที่ผ่านมา');

  return [
    `สวัสดีคุณ${name} ครับ ขอบคุณที่ไว้ใจเช่ามือถือกับ KK Phone Rental ในงาน ${eventName} นะครับ`,
    ``,
    `ไฟล์ภาพและวิดีโอความชัดเต็ม 4K พร้อมดาวน์โหลดเรียบร้อยแล้วครับ:`,
    `• ดูและกดดาวน์โหลดไฟล์ต้นฉบับได้ที่: ${origin}/portal/#drive`,
    `• แนะนำกดดาวน์โหลดเก็บลงเครื่องเพื่อความชัดเต็ม 100% (ทางร้านเก็บไฟล์ไว้ให้ฟรี 30 วันหลังจบงาน)`,
    ``,
    `หากประทับใจรูปและวิดีโอจากทริปนี้ สามารถแชร์รีวิวพร้อมแท็ก @KK_PhoneRental ได้เลยนะครับ ` +
      `รับสิทธิ์ส่วนลดลูกค้าเก่า 100฿ สำหรับการเช่ารอบถัดไปทันทีครับ`
  ].join('\n');
}

function selectAfterSalesCandidates(bookings = [], {
  now = new Date(),
  minDaysAfter = DEFAULT_MIN_DAYS_AFTER,
  maxDaysAfter = DEFAULT_MAX_DAYS_AFTER,
  env = process.env
} = {}) {
  const todayKey = bangkokDateKey(now);
  const candidates = [];

  for (const row of Array.isArray(bookings) ? bookings : []) {
    if (!row || typeof row !== 'object') continue;
    const bookingId = text(row.booking_id);
    if (!bookingId) continue;

    const status = text(row.booking_status).toLowerCase();
    if (CANCELLED_STATUS_RE.test(status)) continue;

    const transferStatus = text(row.file_transfer_status).toLowerCase();
    const driveLink = text(row.drive_link);
    if (!UPLOADED_STATUS_RE.test(transferStatus) || !driveLink) continue;

    const eventDate = resolveBookingDateIso(row);
    if (!eventDate) continue;

    const daysSinceEvent = daysBetween(eventDate, todayKey);
    if (daysSinceEvent == null || daysSinceEvent < minDaysAfter || daysSinceEvent > maxDaysAfter) continue;

    candidates.push({
      idempotencyKey: `after_sales:${bookingId}`,
      booking_id: bookingId,
      customer_id: text(row.customer_id),
      customer_name: text(row.customer_name || '-'),
      channel: text(row.channel || 'LINE'),
      event_name: text(row.event_name || row.event_id),
      event_date_iso: eventDate,
      days_since_event: daysSinceEvent,
      has_drive_link: true,
      messageText: buildAfterSalesMessage(row, { env })
    });
  }

  candidates.sort((a, b) => a.days_since_event - b.days_since_event || a.booking_id.localeCompare(b.booking_id));
  return candidates;
}

function createAfterSalesWorker({
  supabase,
  sheetsReader = null,
  workerRunner = null,
  sendLineMessageFn = null,
  env = process.env,
  now = () => new Date(),
  minDaysAfter = DEFAULT_MIN_DAYS_AFTER,
  maxDaysAfter = DEFAULT_MAX_DAYS_AFTER
} = {}) {
  if (!supabase) throw new Error('createAfterSalesWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'ops', env });

  async function run({ dryRun = false } = {}) {
    const execute = async () => {
      const current = now();
      const bookings = await reader.readMasterBookings();
      const candidates = selectAfterSalesCandidates(bookings, {
        now: current,
        minDaysAfter,
        maxDaysAfter,
        env
      });

      const liveEnabled = isLiveSalesAgentsEnabled(env);
      const items = [];
      let queued = 0;
      let duplicates = 0;
      let sentLive = 0;
      let shadowLogged = 0;

      for (const c of candidates) {
        if (dryRun) {
          items.push({
            booking_id: c.booking_id,
            event_date: c.event_date_iso,
            days_since_event: c.days_since_event,
            status: 'DRY_RUN'
          });
          continue;
        }

        const enq = await supabase.enqueueJob({
          idempotencyKey: c.idempotencyKey,
          jobType: 'AFTER_SALES_REVIEW',
          ownerAgent: AGENT_NAME,
          status: 'NEW',
          priority: 5,
          payload: {
            booking_id: c.booking_id,
            event_date: c.event_date_iso,
            event_name: c.event_name,
            days_since_event: c.days_since_event,
            channel: c.channel,
            live_enabled: liveEnabled
          }
        });

        if (!enq.inserted) {
          duplicates += 1;
          items.push({ booking_id: c.booking_id, status: 'ALREADY_PROCESSED', jobId: enq.job ? enq.job.id : null });
          continue;
        }

        queued += 1;
        const jobId = enq.job ? enq.job.id : null;
        let deliveryMode = 'SHADOW_DRAFT';

        if (liveEnabled && typeof sendLineMessageFn === 'function' && c.customer_id) {
          await sendLineMessageFn({
            to: c.customer_id,
            text: c.messageText,
            bookingId: c.booking_id
          });
          deliveryMode = 'SENT_LIVE';
          sentLive += 1;
        } else {
          shadowLogged += 1;
        }

        if (jobId) {
          await supabase.updateJob(jobId, {
            status: 'COMPLETED',
            result: {
              delivery_mode: deliveryMode,
              booking_id: c.booking_id,
              message_text: c.messageText
            }
          });
        }

        items.push({
          booking_id: c.booking_id,
          event_date: c.event_date_iso,
          status: deliveryMode,
          jobId
        });
      }

      return {
        result: {
          dryRun: Boolean(dryRun),
          liveModeEnabled: liveEnabled,
          bangkok_date: bangkokDateKey(current),
          read_only_verified: true,
          candidates: candidates.length,
          queued,
          duplicates,
          sentLive,
          shadowLogged,
          items
        },
        action: dryRun ? 'after_sales_dry_run' : 'after_sales_completed',
        metadata: {
          dry_run: Boolean(dryRun),
          live_enabled: liveEnabled,
          candidates: candidates.length,
          queued,
          duplicates,
          sent_live: sentLive,
          shadow_logged: shadowLogged
        }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: EXPECTED_INTERVAL_MINUTES,
        usesLlm: false,
        critical: false,
        action: 'after_sales_review',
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
  DEFAULT_MIN_DAYS_AFTER,
  DEFAULT_MAX_DAYS_AFTER,
  buildAfterSalesMessage,
  selectAfterSalesCandidates,
  createAfterSalesWorker
};
