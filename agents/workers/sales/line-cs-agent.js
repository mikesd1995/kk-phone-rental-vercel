'use strict';

// Agent 09: sales-inquiry (Customer-Facing LINE CS & Availability Agent)
// Strict Guarantees (AGENTS_OS_BLUEPRINT.md §1 + Phase 4):
//   1. Reads ONLY public storefront data (knowledge-librarian snapshot + 08_Web_Ready + 09_Web_Packages via role='sales').
//      NEVER reads 00_Master_Booking, 02_Assets, or any private sheet.
//   2. Enforces strict confidence threshold (default >= 0.80):
//      - Price negotiation / special discounts / bulk bargaining -> auto-handoff to TG_TOPIC_SALES (#sales-handoff)
//      - Refunds / cancellations / complaints / damage disputes -> auto-handoff to TG_TOPIC_SALES (#sales-handoff)
//      - Unknown event / out-of-scope / ambiguous question -> auto-handoff to TG_TOPIC_SALES (NEVER guesses!)
//   3. Zero-leak privacy firewall:
//      - Never mentions private/Ticket Resell workflows
//      - Never reveals exact unit counts ("ว่าง 4 เครื่อง")
//      - Never exposes internal sheet names, serial numbers, or customer PII

const { createSheetsReader } = require('../../shared/sheets-reader');
const { escapeHtml } = require('../../shared/telegram-client');
const { parseFlexibleDateIso } = require('../../shared/booking-date');
const { CANONICAL_STORE_POLICIES } = require('../sre/knowledge-sync');
const FleetSunsetGuard = require('../../../server/kk-fleet-sunset-guard');

const AGENT_NAME = 'sales-inquiry';
const DEPARTMENT = 'sales';
const EXPECTED_INTERVAL_MINUTES = 1440;
const DEFAULT_CONFIDENCE_THRESHOLD = 0.8;

const PRIVATE_PROBE_RE = /\b(ticket\s*resell|resell\s*ticket|00_master_booking|02_assets|serial_no|supabase|sb_secret_)\b|รับฝากขายบัตร|ฝากขายบัตร|ขายบัตรต่อ|ซื้อบัตรคอน/i;
const NEGOTIATION_RE = /ลดได้ไหม|ลดหน่อย|ลดเพิ่ม|ขอราคาพิเศษ|ต่อราคา|เหมา\s*\d+|เช่าหลายเครื่อง|ราคาส่ง|discount\s*extra|special\s*price|negotiate|bargain|cheaper|bulk\s*order/i;
const DISPUTE_REFUND_RE = /คืนเงิน|ขอเงินคืน|ยกเลิกการจอง|ยกเลิกคิว|เครื่องพัง|เครื่องมีปัญหา|เลนส์แตก|ร้องเรียน|เคลม|refund|cancel\s*booking|complaint|damaged|broken/i;

const FAQ_DEPOSIT_RE = /มัดจำ|ประกันเครื่อง|ค่าประกัน|deposit|insurance/i;
const FAQ_HANDOVER_RE = /รับเครื่อง|คืนเครื่อง|รับยังไง|คืนยังไง|รับที่ไหน|หน้างาน|สอนใช้|pickup|handover|return\s*(device|phone)/i;
const FAQ_DRIVE_RE = /google\s*drive|ไดรฟ์|ส่งไฟล์|รับไฟล์|โหลดไฟล์|เก็บไฟล์|4k|portal/i;
const FAQ_PRICE_LENS_RE = /ราคา|เท่าไหร่|เท่าไร|แพ็กเกจ|แพคเกจ|เลนส์|200mm|400mm|รุ่นไหน|มือถือรุ่น|vivo|price|package|lens/i;
const FAQ_PROMO_RE = /โปรโมชั่น|โปรโมชัน|ส่วนลดลูกค้าใหม่|รีวิวลด|promo|ลูกค้าใหม่ลด/i;
const AVAILABILITY_CUE_RE = /ว่างไหม|ว่างมั้ย|มีคิวไหม|มีคิวมั้ย|เต็มยัง|เต็มไหม|จองได้ไหม|เปิดจอง|คอนเสิร์ต|งานวันที่|วันที่|available|sold\s*out|slot|concert/i;

const UNIT_COUNT_LEAK_RE = /(?:ว่าง|เหลือ)\s*\d+\s*(?:เครื่อง|ตัว|ชุด|เลนส์)/gi;
const FORBIDDEN_OUTPUT_RE = /\b(ticket\s*resell|00_master_booking|02_assets|serial_no|sb_secret_)\b|รับฝากขายบัตร|ฝากขายบัตร/i;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function isLiveSalesAgentsEnabled(env = process.env) {
  return ['1', 'true', 'yes', 'on'].includes(text(env.USE_LIVE_SALES_AGENTS).toLowerCase());
}

function getSiteOrigin(env = process.env) {
  return text(env.KK_SITE_ORIGIN || 'https://kk-phone-rental.vercel.app').replace(/\/+$/, '');
}

function recommendLensNote(venue) {
  const v = text(venue);
  if (/rajamangala|ราชมัง|impact|อิมแพ็ค|อิมแพค|stadium|ธันเดอร์โดม/i.test(v)) {
    return 'สนามใหญ่/อารีน่าแนะนำเลนส์ 400mm เพื่อซูมหน้าศิลปินได้ชัดจากโซนไกลครับ';
  }
  if (/qsncc|uob\s*live|ศูนย์ประชุม|siampic|ballroom|hall|ฮอลล์|พารากอน/i.test(v)) {
    return 'ฮอลล์/เธียเตอร์แนะนำเลนส์ 200mm ภาพคมชัดกำลังดีครับ';
  }
  return 'มีให้เลือกทั้งเฉพาะเครื่อง และแพ็กเกจพร้อมเลนส์เสริม 200mm / 400mm ครับ';
}

function sanitizeCustomerReply(rawReply) {
  let cleaned = text(rawReply).replace(UNIT_COUNT_LEAK_RE, 'ยังเปิดรับจองครับ');
  if (FORBIDDEN_OUTPUT_RE.test(cleaned)) {
    return 'ทางร้าน KK Phone Rental ให้บริการเช่ามือถือและเลนส์ซูมสำหรับคอนเสิร์ตและแฟนมีตเท่านั้นครับ ขออนุญาตส่งต่อให้แอดมินดูแลเพิ่มเติมนะครับ';
  }
  return cleaned;
}

function extractQueryDateIso(message, now = new Date()) {
  const s = text(message);
  if (!s) return '';

  const isoInText = s.match(/(\d{4}[\/-]\d{1,2}[\/-]\d{1,2})/);
  if (isoInText) {
    const parsed = parseFlexibleDateIso(isoInText[1]);
    if (parsed) return parsed;
  }
  const dmyInText = s.match(/(\d{1,2}[\/-]\d{1,2}[\/-]\d{4})/);
  if (dmyInText) {
    const parsed = parseFlexibleDateIso(dmyInText[1]);
    if (parsed) return parsed;
  }
  const parsedDirect = parseFlexibleDateIso(s);
  if (parsedDirect) return parsedDirect;

  const shortDmy = s.match(/(?:^|\s|วันที่\s*)(\d{1,2})\/(\d{1,2})(?:\s|$)/);
  if (shortDmy) {
    const bkkYear = new Date(now.getTime() + 7 * 60 * 60 * 1000).getUTCFullYear();
    const day = Number(shortDmy[1]);
    const mon = Number(shortDmy[2]);
    if (day >= 1 && day <= 31 && mon >= 1 && mon <= 12) {
      return `${bkkYear}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return '';
}

function isEventOpen(row) {
  const status = text(row.booking_status_for_web || row.status).toUpperCase();
  if (/(SOLD|FULL|WAITLIST|CLOSED|HIDDEN|CANCEL|INACTIVE)/.test(status)) return false;
  const phones = Number(row.available_phone_count ?? 0);
  const lenses = Number(row.available_lens_count ?? 0);
  return phones > 0 || lenses > 0 || status === 'AVAILABLE' || status === 'OPEN';
}

function findMatchingEvents(message, webReadyRows = [], { now = new Date() } = {}) {
  const q = text(message);
  const qLower = q.toLowerCase();
  const targetDate = extractQueryDateIso(q, now);
  const rows = Array.isArray(webReadyRows) ? webReadyRows : [];

  if (targetDate) {
    const byDate = rows.filter((r) => {
      const d = parseFlexibleDateIso(r.event_date || r.event_date_text || r.event_id);
      return d === targetDate;
    });
    if (byDate.length) return { matchedBy: 'date', targetDate, events: byDate };
  }

  const tokens = qLower
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !/^(the|and|for|with|live|tour|concert|bangkok|in|at|วัน|งาน|คอน|คอนเสิร์ต|เช่า|มือถือ|ว่างไหม|ว่างมั้ย|มีคิวไหม|ราคา|เท่าไหร่)$/i.test(t));

  if (tokens.length) {
    const scored = [];
    for (const r of rows) {
      const hay = `${text(r.event_name)} ${text(r.venue)} ${text(r.event_id)}`.toLowerCase();
      const hits = tokens.filter((t) => hay.includes(t));
      if (hits.length > 0) scored.push({ row: r, score: hits.length });
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored.length) {
      return { matchedBy: 'name', targetDate, events: scored.slice(0, 3).map((s) => s.row) };
    }
  }

  return { matchedBy: null, targetDate, events: [] };
}

function summarizeActivePackages(kbSnapshot = null, webPackagesRows = [], eventDate = '') {
  if (kbSnapshot && Array.isArray(kbSnapshot.packages) && kbSnapshot.packages.length) {
    return kbSnapshot.packages.filter((p) => {
      if (eventDate && p.sunset_cutoff && eventDate >= p.sunset_cutoff) return false;
      return !p.retired_as_of_today;
    });
  }
  const active = FleetSunsetGuard.filterActiveFleetPackages(webPackagesRows, eventDate);
  const byModel = new Map();
  for (const p of active) {
    const st = text(p.package_status || 'AVAILABLE').toUpperCase();
    if (/(HIDDEN|INACTIVE|DISABLED)/.test(st)) continue;
    const price = Number(String(p.price || '0').replace(/[,฿\s]/g, '')) || 0;
    if (price <= 0) continue;
    const key = `${text(p.model_display || p.model_group)}|${text(p.lens_display || p.lens_group || 'NONE')}`;
    const existing = byModel.get(key);
    if (!existing) {
      byModel.set(key, {
        model_display: text(p.model_display || p.model_group),
        lens_display: text(p.lens_display || (text(p.lens_group) === 'NONE' ? '' : p.lens_group)),
        min_price: price,
        max_price: price
      });
    } else {
      existing.min_price = Math.min(existing.min_price, price);
      existing.max_price = Math.max(existing.max_price, price);
    }
  }
  return Array.from(byModel.values()).sort((a, b) => a.min_price - b.min_price);
}

function evaluateSalesInquiry({
  message,
  customerName = '',
  webReadyRows = [],
  webPackagesRows = [],
  kbSnapshot = null,
  now = new Date(),
  confidenceThreshold = DEFAULT_CONFIDENCE_THRESHOLD,
  env = process.env
} = {}) {
  const q = text(message);
  const origin = getSiteOrigin(env);
  const policies = (kbSnapshot && kbSnapshot.policies) || CANONICAL_STORE_POLICIES;

  if (!q) {
    return {
      intent: 'EMPTY_MESSAGE',
      confidence: 0,
      handoffRequired: true,
      handoffReason: 'EMPTY_MESSAGE',
      privacyBlocked: false,
      replyText: 'สวัสดีครับ มีอะไรให้ทีมงาน KK Phone Rental ช่วยดูแลแจ้งได้เลยนะครับ'
    };
  }

  if (PRIVATE_PROBE_RE.test(q)) {
    return {
      intent: 'PRIVATE_SCOPE_BLOCKED',
      confidence: 0,
      handoffRequired: true,
      handoffReason: 'PRIVATE_SCOPE_OR_TICKET_RESELL_QUERY',
      privacyBlocked: true,
      replyText: sanitizeCustomerReply(
        `ทางร้าน KK Phone Rental ให้บริการเช่ามือถือและเลนส์ซูมสำหรับคอนเสิร์ตและแฟนมีตเท่านั้นครับ ` +
        `หากต้องการเช็กคิวเช่ามือถือสามารถดูตารางงานได้ที่ ${origin} ครับ`
      )
    };
  }

  if (NEGOTIATION_RE.test(q)) {
    return {
      intent: 'PRICE_NEGOTIATION',
      confidence: 0.35,
      handoffRequired: true,
      handoffReason: 'PRICE_NEGOTIATION_OR_SPECIAL_DISCOUNT',
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(
        `ขอบคุณที่สนใจเช่ากับ KK Phone Rental ครับ เรื่องราคาพิเศษหรือเงื่อนไขส่วนลดเพิ่มเติม ` +
        `ขออนุญาตส่งต่อให้แอดมินเจ้าของร้านตรวจสอบและตอบกลับโดยตรงสักครู่นะครับ`
      )
    };
  }

  if (DISPUTE_REFUND_RE.test(q)) {
    return {
      intent: 'DISPUTE_OR_REFUND',
      confidence: 0.25,
      handoffRequired: true,
      handoffReason: 'REFUND_CANCELLATION_OR_COMPLAINT',
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(
        `รับทราบเรื่องแล้วครับ เพื่อความถูกต้องและรวดเร็ว ขออนุญาตส่งต่อเคสนี้ให้แอดมินเจ้าของร้านดูแลและติดต่อกลับโดยด่วนนะครับ`
      )
    };
  }

  const match = findMatchingEvents(q, webReadyRows, { now });
  if (match.events.length > 0) {
    const primary = match.events[0];
    const eventDate = parseFlexibleDateIso(primary.event_date || primary.event_date_text || primary.event_id);
    const eventName = text(primary.event_name || primary.event_id);
    const venue = text(primary.venue);
    const open = isEventOpen(primary);
    const activePkgs = summarizeActivePackages(kbSnapshot, webPackagesRows, eventDate);
    const minPrice = activePkgs.length ? Math.min(...activePkgs.map((p) => p.min_price)) : null;

    if (open) {
      const lines = [
        `งาน ${eventName}${eventDate ? ` (${eventDate})` : ''} ยังเปิดรับจองครับ`,
        venue ? `สถานที่: ${venue}` : null,
        minPrice ? `ราคาเริ่มต้น ${minPrice.toLocaleString('en-US')} บาท/วัน (${policies.depositPolicy})` : policies.depositPolicy,
        recommendLensNote(venue),
        `ดูแพ็กเกจและกดจองคิวได้ที่: ${origin}`
      ].filter(Boolean);

      return {
        intent: 'EVENT_AVAILABILITY_OPEN',
        confidence: 0.93,
        handoffRequired: 0.93 < confidenceThreshold,
        handoffReason: null,
        privacyBlocked: false,
        matchedEventId: text(primary.event_id),
        matchedEventDate: eventDate,
        replyText: sanitizeCustomerReply(lines.join('\n'))
      };
    }

    const soldOutLines = [
      `ขออภัยครับ งาน ${eventName}${eventDate ? ` (${eventDate})` : ''} ตอนนี้คิวเต็มแล้วครับ`,
      `หากต้องการลงชื่อรอคิวหลุด (Waitlist) สามารถแจ้งชื่อเล่นและรุ่นที่สนใจทิ้งไว้ หรือเช็กงานอื่นได้ที่ ${origin} ครับ`
    ];

    return {
      intent: 'EVENT_AVAILABILITY_SOLD_OUT',
      confidence: 0.92,
      handoffRequired: 0.92 < confidenceThreshold,
      handoffReason: null,
      privacyBlocked: false,
      matchedEventId: text(primary.event_id),
      matchedEventDate: eventDate,
      replyText: sanitizeCustomerReply(soldOutLines.join('\n'))
    };
  }

  if (match.targetDate || AVAILABILITY_CUE_RE.test(q)) {
    return {
      intent: 'UNKNOWN_EVENT_OR_DATE',
      confidence: 0.45,
      handoffRequired: true,
      handoffReason: match.targetDate
        ? `EVENT_DATE_NOT_IN_WEB_READY (${match.targetDate})`
        : 'EVENT_NOT_FOUND_IN_WEB_READY',
      privacyBlocked: false,
      matchedEventDate: match.targetDate || null,
      replyText: sanitizeCustomerReply(
        `ยังไม่พบตารางงานดังกล่าวในระบบหน้าเว็บตอนนี้ครับ ขออนุญาตส่งต่อให้แอดมินเช็กคิวและเปิดรอบงานให้เพิ่มเติมสักครู่นะครับ ` +
        `(ดูตารางงานที่เปิดจองแล้วได้ที่ ${origin})`
      )
    };
  }

  if (FAQ_DEPOSIT_RE.test(q)) {
    return {
      intent: 'FAQ_DEPOSIT_POLICY',
      confidence: 0.95,
      handoffRequired: 0.95 < confidenceThreshold,
      handoffReason: null,
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(
        `${policies.depositPolicy}ครับ ${policies.pickupReturnMode} ดูรายละเอียดและจองคิวได้ที่ ${origin}`
      )
    };
  }

  if (FAQ_HANDOVER_RE.test(q)) {
    return {
      intent: 'FAQ_PICKUP_RETURN',
      confidence: 0.94,
      handoffRequired: 0.94 < confidenceThreshold,
      handoffReason: null,
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(
        `${policies.pickupReturnMode}ครับ หลังยืนยันคิวแล้วสามารถเช็กเวลานัดและสถานะคิวได้ที่ ${origin}/portal/`
      )
    };
  }

  if (FAQ_DRIVE_RE.test(q)) {
    return {
      intent: 'FAQ_GOOGLE_DRIVE',
      confidence: 0.94,
      handoffRequired: 0.94 < confidenceThreshold,
      handoffReason: null,
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(
        `${policies.drivePolicy}ครับ สามารถดูสถานะอัปโหลดและกดรับไฟล์ความชัดเต็ม 4K ได้ที่ ${origin}/portal/#drive`
      )
    };
  }

  if (FAQ_PRICE_LENS_RE.test(q)) {
    const activePkgs = summarizeActivePackages(kbSnapshot, webPackagesRows);
    const pkgSummary = activePkgs.slice(0, 4).map((p) => {
      const label = p.lens_display ? `${p.model_display} + ${p.lens_display}` : p.model_display;
      return `• ${label}: เริ่มต้น ${p.min_price.toLocaleString('en-US')}฿/วัน`;
    });
    const lines = [
      `แพ็กเกจเช่ามือถือ KK Phone Rental (${policies.depositPolicy}):`,
      ...(pkgSummary.length ? pkgSummary : ['• มีแพ็กเกจเฉพาะเครื่อง และพร้อมเลนส์ซูม 200mm / 400mm']),
      `• ฮอลล์/แฟนมีตแนะนำ 200mm · สนามใหญ่/อารีน่าแนะนำ 400mm`,
      `เช็กราคาตามวันงานจริงได้ที่ ${origin}`
    ];
    return {
      intent: 'FAQ_PACKAGES_PRICING',
      confidence: 0.91,
      handoffRequired: 0.91 < confidenceThreshold,
      handoffReason: null,
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(lines.join('\n'))
    };
  }

  if (FAQ_PROMO_RE.test(q)) {
    return {
      intent: 'FAQ_STANDARD_PROMO',
      confidence: 0.88,
      handoffRequired: 0.88 < confidenceThreshold,
      handoffReason: null,
      privacyBlocked: false,
      replyText: sanitizeCustomerReply(
        `โปรโมชั่นปัจจุบัน: ลูกค้าใหม่ลด ${policies.newCustomerDiscountThb}฿ และลูกค้าเก่าที่มีรีวิวลด ${policies.returningReviewDiscountThb}฿ ครับ ` +
        `แจ้งสิทธิ์ตอนยืนยันคิวกับทางร้านได้เลยครับ`
      )
    };
  }

  return {
    intent: 'OUT_OF_SCOPE_LOW_CONFIDENCE',
    confidence: 0.3,
    handoffRequired: true,
    handoffReason: 'OUTSIDE_VERIFIED_FAQ_AND_AVAILABILITY',
    privacyBlocked: false,
    replyText: sanitizeCustomerReply(
      `ขอบคุณที่ทักเข้ามาครับ คำถามนี้ขออนุญาตส่งต่อให้แอดมินตรวจสอบข้อมูลและตอบกลับให้โดยตรงสักครู่นะครับ`
    )
  };
}

function formatSalesHandoffCard({ customerName, channel, message, evaluation, jobId }) {
  const lines = [
    `<b>KK Sales Handoff — ต้องการแอดมินตอบกลับ (#sales-handoff)</b>`,
    `• ช่องทาง: <b>${escapeHtml(channel || 'LINE')}</b>` + (customerName ? ` | ลูกค้า: <b>${escapeHtml(customerName)}</b>` : ''),
    `• สาเหตุ: <code>${escapeHtml(evaluation.handoffReason || evaluation.intent)}</code> (confidence: ${(evaluation.confidence * 100).toFixed(0)}%)`,
    `• ข้อความลูกค้า: <i>${escapeHtml(text(message).slice(0, 320))}</i>`,
    jobId ? `• Job ID: <code>${escapeHtml(jobId)}</code>` : null,
    `<i>หมายเหตุ: ระบบไม่เดาคำตอบและส่งข้อความพักรอให้ลูกค้าแล้ว</i>`
  ].filter(Boolean);
  return lines.join('\n');
}

function createSalesInquiryWorker({
  supabase,
  telegram = null,
  sheetsReader = null,
  knowledgeSync = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date(),
  confidenceThreshold = DEFAULT_CONFIDENCE_THRESHOLD
} = {}) {
  if (!supabase) throw new Error('createSalesInquiryWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'sales', env });

  async function handleInquiry({
    message,
    customerId = '',
    customerName = '',
    channel = 'LINE',
    inquiryId = '',
    dryRun = false,
    notifyHandoff = true
  } = {}) {
    const execute = async () => {
      const current = now();
      const [kbSnapshot, webReadyRows, webPackagesRows] = await Promise.all([
        knowledgeSync && typeof knowledgeSync.getLatestSnapshot === 'function'
          ? knowledgeSync.getLatestSnapshot().catch(() => null)
          : Promise.resolve(null),
        reader.readWebReady(),
        reader.readWebPackages()
      ]);

      const evaluation = evaluateSalesInquiry({
        message,
        customerName,
        webReadyRows,
        webPackagesRows,
        kbSnapshot,
        now: current,
        confidenceThreshold,
        env
      });

      let job = null;
      let handoffSent = false;

      if (!dryRun && evaluation.handoffRequired) {
        const keyRef = text(inquiryId) || `${text(customerId) || 'anon'}:${Math.floor(current.getTime() / 60000)}`;
        const idempotencyKey = `sales_handoff:${keyRef}`;
        const enq = await supabase.enqueueJob({
          idempotencyKey,
          jobType: 'SALES_HANDOFF',
          ownerAgent: AGENT_NAME,
          status: 'PENDING_APPROVAL',
          priority: evaluation.intent === 'DISPUTE_OR_REFUND' ? 1 : 3,
          payload: {
            channel: text(channel) || 'LINE',
            customer_name: text(customerName),
            intent: evaluation.intent,
            confidence: evaluation.confidence,
            handoff_reason: evaluation.handoffReason,
            privacy_blocked: evaluation.privacyBlocked,
            message_preview: text(message).slice(0, 280)
          }
        });
        job = enq && enq.job ? enq.job : null;

        if (enq && enq.inserted && notifyHandoff && telegram && typeof telegram.sendTopicMessage === 'function') {
          await telegram.sendTopicMessage(
            'sales',
            formatSalesHandoffCard({
              customerName,
              channel,
              message,
              evaluation,
              jobId: job ? job.id : null
            })
          );
          handoffSent = true;
        }
      }

      return {
        result: {
          dryRun: Boolean(dryRun),
          liveModeEnabled: isLiveSalesAgentsEnabled(env),
          intent: evaluation.intent,
          confidence: evaluation.confidence,
          confidenceThreshold,
          handoffRequired: evaluation.handoffRequired,
          handoffReason: evaluation.handoffReason,
          privacyBlocked: evaluation.privacyBlocked,
          handoffSent,
          jobId: job ? job.id : null,
          replyText: evaluation.replyText,
          matchedEventId: evaluation.matchedEventId || null,
          matchedEventDate: evaluation.matchedEventDate || null
        },
        action: evaluation.handoffRequired ? 'sales_inquiry_handoff' : 'sales_inquiry_answered',
        metadata: {
          intent: evaluation.intent,
          confidence: evaluation.confidence,
          handoff_required: evaluation.handoffRequired,
          privacy_blocked: evaluation.privacyBlocked,
          dry_run: Boolean(dryRun)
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
        action: 'sales_inquiry',
        execute
      });
    }
    const outcome = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: outcome.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    isLiveSalesAgentsEnabled: () => isLiveSalesAgentsEnabled(env),
    run: handleInquiry,
    handleInquiry
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  EXPECTED_INTERVAL_MINUTES,
  DEFAULT_CONFIDENCE_THRESHOLD,
  isLiveSalesAgentsEnabled,
  sanitizeCustomerReply,
  extractQueryDateIso,
  findMatchingEvents,
  evaluateSalesInquiry,
  formatSalesHandoffCard,
  createSalesInquiryWorker
};
