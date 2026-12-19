'use strict';

// Agent 10: booking-onboarding (Deterministic Zero-LLM Post-Booking Guide & Pickup Details Worker)
// Strictly READ-ONLY on 00_Master_Booking.
// Prepares personalized pickup & handover guides for confirmed upcoming bookings (today..+2 days).
// Enforces:
//   - Idempotent per booking (onboarding:<booking_id>) -> never double-notifies a customer
//   - Shadow-first safety guard: live LINE delivery runs ONLY when USE_LIVE_SALES_AGENTS=true
//     AND sendLineMessageFn is injected; otherwise records audited draft jobs safely.

const { createSheetsReader } = require('../../shared/sheets-reader');
const { resolveBookingDateIso } = require('../../shared/booking-date');
const { isLiveSalesAgentsEnabled } = require('./line-cs-agent');

const AGENT_NAME = 'booking-onboarding';
const DEPARTMENT = 'sales';
const EXPECTED_INTERVAL_MINUTES = 1440;
const DEFAULT_LOOKAHEAD_DAYS = 2;

const CANCELLED_OR_DONE_RE = /(cancel|void|reject|expired|no_show|noshow|completed|complete|done|closed)/i;
const CONFIRMED_STATUS_RE = /^(confirmed|booked|ready|prepared|approved|paid)$/i;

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

function buildOnboardingMessage(booking, { env = process.env } = {}) {
  const origin = getSiteOrigin(env);
  const name = text(booking.customer_name) || 'ลูกค้า';
  const eventName = text(booking.event_name || booking.event_id || 'งานคอนเสิร์ตของคุณ');
  const eventDate = booking.event_date_iso || resolveBookingDateIso(booking) || '-';
  const pickupTime = text(booking.pickup_time) || 'ตามเวลานัดหมายกับทางร้าน';
  const pkg = text(booking.package_type) || 'มือถือเช่าสำหรับคอนเสิร์ต';
  const hasLens = /lens|200mm|400mm|เลนส์|bundle|\+/i.test(pkg);

  const lines = [
    `สวัสดีคุณ${name} ครับ ทีมงาน KK Phone Rental ส่งคู่มือเตรียมรับเครื่องก่อนวันงานครับ`,
    `• รหัสจอง: ${text(booking.booking_id)}`,
    `• งาน: ${eventName} (${eventDate})`,
    `• แพ็กเกจ: ${pkg}`,
    `• เวลานัดรับเครื่องหน้างาน: ${pickupTime}`,
    ``,
    `สิ่งที่ต้องเตรียมก่อนรับเครื่อง:`,
    `1. บัตรประชาชนตัวจริงสำหรับยืนยันตัวตน (ไม่ต้องวางมัดจำ · ฟรีประกันเครื่อง)`,
    `2. ทีมงานจะสอนตั้งค่ากล้องและทดลองถ่ายก่อนเข้างานให้พร้อมใช้งานทันที`,
    hasLens ? `3. สำหรับเลนส์เสริม แนะนำมาถึงจุดนัดรับก่อนเวลาเข้างานอย่างน้อย 15 นาทีเพื่อลองโฟกัสและติดตั้งให้มั่นใจครับ` : null,
    `4. หลังจบงานส่งคืนเครื่องที่จุดนัดหมายหน้างาน และรอรับไฟล์ความชัดเต็มผ่าน Google Drive (เก็บให้ฟรี 30 วัน)`,
    ``,
    `เช็กสถานะคิวและรับไฟล์ได้ที่: ${origin}/portal/`
  ].filter((l) => l !== null);

  return lines.join('\n');
}

function selectOnboardingCandidates(bookings = [], { now = new Date(), lookaheadDays = DEFAULT_LOOKAHEAD_DAYS, env = process.env } = {}) {
  const todayKey = bangkokDateKey(now);
  const candidates = [];

  for (const row of Array.isArray(bookings) ? bookings : []) {
    if (!row || typeof row !== 'object') continue;
    const bookingId = text(row.booking_id);
    if (!bookingId) continue;

    const status = text(row.booking_status).toLowerCase();
    if (!status || CANCELLED_OR_DONE_RE.test(status)) continue;
    if (!CONFIRMED_STATUS_RE.test(status)) continue;

    const eventDate = resolveBookingDateIso(row);
    if (!eventDate) continue;

    const diff = daysBetween(todayKey, eventDate);
    if (diff == null || diff < 0 || diff > lookaheadDays) continue;

    candidates.push({
      idempotencyKey: `onboarding:${bookingId}`,
      booking_id: bookingId,
      customer_id: text(row.customer_id),
      customer_name: text(row.customer_name || '-'),
      channel: text(row.channel || 'LINE'),
      event_name: text(row.event_name || row.event_id),
      event_date_iso: eventDate,
      days_away: diff,
      pickup_time: text(row.pickup_time),
      package_type: text(row.package_type),
      messageText: buildOnboardingMessage(Object.assign({}, row, { event_date_iso: eventDate }), { env })
    });
  }

  candidates.sort((a, b) => a.days_away - b.days_away || a.booking_id.localeCompare(b.booking_id));
  return candidates;
}

function createBookingOnboardingWorker({
  supabase,
  sheetsReader = null,
  workerRunner = null,
  sendLineMessageFn = null,
  env = process.env,
  now = () => new Date(),
  lookaheadDays = DEFAULT_LOOKAHEAD_DAYS
} = {}) {
  if (!supabase) throw new Error('createBookingOnboardingWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'ops', env });

  async function run({ dryRun = false } = {}) {
    const execute = async () => {
      const current = now();
      const bookings = await reader.readMasterBookings();
      const candidates = selectOnboardingCandidates(bookings, {
        now: current,
        lookaheadDays,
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
            status: 'DRY_RUN',
            message_preview: c.messageText.slice(0, 140)
          });
          continue;
        }

        const enq = await supabase.enqueueJob({
          idempotencyKey: c.idempotencyKey,
          jobType: 'BOOKING_ONBOARDING',
          ownerAgent: AGENT_NAME,
          status: 'NEW',
          priority: c.days_away === 0 ? 2 : 4,
          payload: {
            booking_id: c.booking_id,
            event_date: c.event_date_iso,
            event_name: c.event_name,
            days_away: c.days_away,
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
        action: dryRun ? 'booking_onboarding_dry_run' : 'booking_onboarding_completed',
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
        action: 'booking_onboarding',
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
  DEFAULT_LOOKAHEAD_DAYS,
  buildOnboardingMessage,
  selectOnboardingCandidates,
  createBookingOnboardingWorker
};
