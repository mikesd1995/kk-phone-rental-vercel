'use strict';

// Agent 12: ops-logistics (Deterministic Zero-LLM Operations & Packing Logistics Worker)
// Strictly READ-ONLY on 00_Master_Booking (never writes to Google Sheets).
// Generates:
//   1. Daily Packing Checklist (today + tomorrow active bookings)
//   2. Accessory Stock Shortage Check (06_Accessory_Stock if supplied, else canonical 5-set baseline)
//   3. Return Reminders (overdue / same-day unreturned devices)
//   4. 4K Google Drive Delivery Tracking (pending uploads + 30-day retention reminders)
// Posts concise daily ops card to TG_TOPIC_OPS (#ops-finance) using idempotency keys.

const { createSheetsReader } = require('../../shared/sheets-reader');
const { escapeHtml } = require('../../shared/telegram-client');
const FleetSunsetGuard = require('../../../server/kk-fleet-sunset-guard');

const AGENT_NAME = 'ops-logistics';
const DEPARTMENT = 'ops';
const EXPECTED_INTERVAL_MINUTES = 720;

const DEFAULT_ACCESSORY_STOCK = Object.freeze({
  powerbank: 5,
  phone_bag: 5
});

const CANCELLED_STATUS_RE = /(cancel|void|reject|expired|no_show|noshow)/i;
const COMPLETED_STATUS_RE = /^(completed|complete|done|closed)$/i;
const RETURNED_STATUS_RE = /^(complete|completed|returned|done|checked_in|yes|true)$/i;
const UPLOADED_STATUS_RE = /^(uploaded|sent|delivered|complete|completed|done|yes|true)$/i;
const PAID_STATUS_RE = /^(paid|settled|verified|completed|complete)$/i;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function num(value, fallback = 0) {
  const cleaned = text(value).replace(/[,฿\s]/g, '');
  if (!cleaned) return fallback;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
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

function parseAccessoryStock(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    return { source: 'baseline_default', stock: Object.assign({}, DEFAULT_ACCESSORY_STOCK) };
  }
  const stock = {};
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rawKey = text(row.item_key || row.item_id || row.accessory || row.item_name || row.name).toLowerCase();
    if (!rawKey) continue;
    let key = rawKey.replace(/\s+/g, '_');
    if (/power\s*bank|แบตสำรอง/i.test(rawKey)) key = 'powerbank';
    else if (/bag|กระเป๋า/i.test(rawKey)) key = 'phone_bag';
    const qty = num(
      row.available_qty ?? row.available ?? row.stock_qty ?? row.qty ?? row.quantity ?? row.total_qty ?? row.count,
      0
    );
    stock[key] = Math.max(0, Math.round(qty));
  }
  if (!Object.keys(stock).length) {
    return { source: 'baseline_default', stock: Object.assign({}, DEFAULT_ACCESSORY_STOCK) };
  }
  return { source: 'sheet', stock };
}

function isBookingCancelled(row) {
  const st = text(row.booking_status).toLowerCase();
  return CANCELLED_STATUS_RE.test(st);
}

function isBookingCompleted(row) {
  const st = text(row.booking_status).toLowerCase();
  const ret = text(row.return_status).toLowerCase();
  const xfer = text(row.file_transfer_status).toLowerCase();
  return COMPLETED_STATUS_RE.test(st) || (RETURNED_STATUS_RE.test(ret) && UPLOADED_STATUS_RE.test(xfer));
}

function evaluateBookingOps({
  bookings = [],
  accessoryStockRows = null,
  now = new Date(),
  packingLookaheadDays = 1
} = {}) {
  const todayKey = bangkokDateKey(now);
  const { source: stockSource, stock: accessoryStock } = parseAccessoryStock(accessoryStockRows);

  const packingChecklist = [];
  const pendingReturns = [];
  const pendingDriveUploads = [];
  const driveExpiringSoon = [];
  const bookingsPerDate = new Map();

  for (const row of Array.isArray(bookings) ? bookings : []) {
    if (!row || typeof row !== 'object') continue;
    const bookingId = text(row.booking_id);
    if (!bookingId) continue;
    if (isBookingCancelled(row)) continue;

    const eventDate = FleetSunsetGuard.normalizeDateIso(row.event_date || row.event_id);
    if (!eventDate) continue;

    const diff = daysBetween(todayKey, eventDate); // 0 = today, 1 = tomorrow, -1 = yesterday
    if (diff == null) continue;

    const status = text(row.booking_status || 'confirmed').toLowerCase();
    const returnStatus = text(row.return_status).toLowerCase();
    const transferStatus = text(row.file_transfer_status).toLowerCase();
    const paymentStatus = text(row.payment_status).toLowerCase();
    const driveLink = text(row.drive_link);
    const phoneAssetId = text(row.phone_asset_id);
    const lensAssetId = text(row.lens_asset_id);
    const packageType = text(row.package_type);

    const isReturned = RETURNED_STATUS_RE.test(returnStatus);
    const isUploaded = UPLOADED_STATUS_RE.test(transferStatus) && Boolean(driveLink);
    const isPaid = PAID_STATUS_RE.test(paymentStatus);
    const needsLens = /lens|200mm|400mm|เลนส์|\+/i.test(packageType);

    // 1. Daily Packing Checklist (today .. today + packingLookaheadDays)
    if (diff >= 0 && diff <= packingLookaheadDays && !isBookingCompleted(row)) {
      const flags = [];
      if (!phoneAssetId) flags.push('MISSING_PHONE_ASSET');
      if (needsLens && !lensAssetId) flags.push('MISSING_LENS_ASSET');
      if (!isPaid) flags.push('UNPAID_BEFORE_PICKUP');

      packingChecklist.push({
        booking_id: bookingId,
        day_offset: diff,
        event_date: eventDate,
        event_name: text(row.event_name || row.event_id),
        customer_name: text(row.customer_name || '-'),
        pickup_time: text(row.pickup_time || '-'),
        package_type: packageType || '-',
        phone_asset_id: phoneAssetId || null,
        lens_asset_id: lensAssetId || null,
        payment_status: paymentStatus || 'pending',
        accessories_required: ['powerbank', 'phone_bag'],
        flags
      });

      bookingsPerDate.set(eventDate, (bookingsPerDate.get(eventDate) || 0) + 1);
    }

    // 2. Return Reminders (event_date <= today and not yet returned, within last 14 days)
    if (diff <= 0 && diff >= -14 && !isReturned && !COMPLETED_STATUS_RE.test(status)) {
      pendingReturns.push({
        booking_id: bookingId,
        event_date: eventDate,
        days_overdue: Math.abs(diff),
        event_name: text(row.event_name || row.event_id),
        customer_name: text(row.customer_name || '-'),
        return_time: text(row.return_time || '-'),
        phone_asset_id: phoneAssetId || null,
        lens_asset_id: lensAssetId || null,
        severity: diff < 0 ? 'OVERDUE' : 'DUE_TODAY'
      });
    }

    // 3. 4K Google Drive Delivery Tracking
    // Pending upload if device returned (or past event within 14 days) and not uploaded with Drive link
    if (diff <= 0 && diff >= -14 && (isReturned || diff < 0) && !isUploaded) {
      pendingDriveUploads.push({
        booking_id: bookingId,
        event_date: eventDate,
        days_since_event: Math.abs(diff),
        event_name: text(row.event_name || row.event_id),
        customer_name: text(row.customer_name || '-'),
        return_status: returnStatus || 'unknown',
        file_transfer_status: transferStatus || 'pending',
        has_drive_link: Boolean(driveLink)
      });
    }

    // Expiring soon: uploaded with Drive link, 25..30 days after event_date
    const daysSinceEvent = -diff;
    if (isUploaded && daysSinceEvent >= 25 && daysSinceEvent <= 30) {
      driveExpiringSoon.push({
        booking_id: bookingId,
        event_date: eventDate,
        days_since_event: daysSinceEvent,
        days_remaining: Math.max(0, 30 - daysSinceEvent),
        customer_name: text(row.customer_name || '-'),
        event_name: text(row.event_name || row.event_id)
      });
    }
  }

  // 4. Accessory Stock Shortages per upcoming packing date
  const stockShortages = [];
  for (const [dateKey, requiredSets] of bookingsPerDate.entries()) {
    for (const [itemKey, availableQty] of Object.entries(accessoryStock)) {
      if (requiredSets > availableQty) {
        stockShortages.push({
          event_date: dateKey,
          item_key: itemKey,
          required: requiredSets,
          available: availableQty,
          shortfall: requiredSets - availableQty
        });
      }
    }
  }

  packingChecklist.sort((a, b) => a.day_offset - b.day_offset || a.pickup_time.localeCompare(b.pickup_time) || a.booking_id.localeCompare(b.booking_id));
  pendingReturns.sort((a, b) => b.days_overdue - a.days_overdue || a.booking_id.localeCompare(b.booking_id));
  pendingDriveUploads.sort((a, b) => b.days_since_event - a.days_since_event || a.booking_id.localeCompare(b.booking_id));
  stockShortages.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.item_key.localeCompare(b.item_key));

  return {
    bangkok_date: todayKey,
    read_only_verified: true,
    stock_source: stockSource,
    accessory_stock: accessoryStock,
    summary: {
      packing_today: packingChecklist.filter((i) => i.day_offset === 0).length,
      packing_tomorrow: packingChecklist.filter((i) => i.day_offset === 1).length,
      packing_with_flags: packingChecklist.filter((i) => i.flags.length > 0).length,
      stock_shortages: stockShortages.length,
      pending_returns: pendingReturns.length,
      overdue_returns: pendingReturns.filter((r) => r.severity === 'OVERDUE').length,
      pending_drive_uploads: pendingDriveUploads.length,
      drive_expiring_soon: driveExpiringSoon.length
    },
    packing_checklist: packingChecklist,
    stock_shortages: stockShortages,
    pending_returns: pendingReturns,
    pending_drive_uploads: pendingDriveUploads,
    drive_expiring_soon: driveExpiringSoon
  };
}

function formatOpsDigest(report) {
  const s = report.summary;
  const lines = [
    `<b>KK Ops Logistics — เช็กลิสต์ประจำวัน (${escapeHtml(report.bangkok_date)})</b>`,
    `• เตรียมเครื่องวันนี้: <b>${s.packing_today}</b> คิว | พรุ่งนี้: <b>${s.packing_tomorrow}</b> คิว` +
      (s.packing_with_flags ? ` (⚠️ ต้องตรวจ ${s.packing_with_flags})` : ''),
    `• อุปกรณ์เสริม (powerbank/กระเป๋า): <b>${s.stock_shortages ? `ขาด ${s.stock_shortages} รายการ` : 'เพียงพอ'}</b>`,
    `• รอคืนเครื่อง: <b>${s.pending_returns}</b>` + (s.overdue_returns ? ` (🔴 เกินกำหนด ${s.overdue_returns})` : ''),
    `• รออัปโหลดไฟล์ 4K Drive: <b>${s.pending_drive_uploads}</b>` +
      (s.drive_expiring_soon ? ` | ใกล้ครบ 30 วัน: <b>${s.drive_expiring_soon}</b>` : '')
  ];

  if (report.packing_checklist.length) {
    lines.push('', '<b>รายการเตรียมเครื่อง</b>');
    for (const item of report.packing_checklist.slice(0, 8)) {
      const dayLabel = item.day_offset === 0 ? 'วันนี้' : 'พรุ่งนี้';
      const gear = [item.phone_asset_id || 'ยังไม่ระบุเครื่อง', item.lens_asset_id].filter(Boolean).join(' + ');
      const warn = item.flags.length ? ` ⚠️ ${item.flags.join(',')}` : '';
      lines.push(
        `• [${dayLabel} ${escapeHtml(item.pickup_time)}] <code>${escapeHtml(item.booking_id)}</code> ` +
        `${escapeHtml(item.customer_name)} — ${escapeHtml(gear)}${escapeHtml(warn)}`
      );
    }
  }

  if (report.stock_shortages.length) {
    lines.push('', '<b>⚠️ อุปกรณ์เสริมไม่พอ</b>');
    for (const sh of report.stock_shortages.slice(0, 5)) {
      lines.push(`• ${escapeHtml(sh.event_date)} <code>${escapeHtml(sh.item_key)}</code>: ต้องการ ${sh.required} / มี ${sh.available}`);
    }
  }

  if (report.pending_returns.length) {
    lines.push('', '<b>ติดตามคืนเครื่อง</b>');
    for (const r of report.pending_returns.slice(0, 5)) {
      const tag = r.severity === 'OVERDUE' ? `🔴 เกิน ${r.days_overdue} วัน` : '🟡 คืนวันนี้';
      lines.push(`• ${tag} <code>${escapeHtml(r.booking_id)}</code> ${escapeHtml(r.customer_name)} (${escapeHtml(r.phone_asset_id || '-')})`);
    }
  }

  if (report.pending_drive_uploads.length) {
    lines.push('', '<b>คิวอัปโหลดไฟล์ Google Drive</b>');
    for (const d of report.pending_drive_uploads.slice(0, 5)) {
      lines.push(`• <code>${escapeHtml(d.booking_id)}</code> ${escapeHtml(d.customer_name)} (ผ่านงานมา ${d.days_since_event} วัน)`);
    }
  }

  return lines.join('\n');
}

function createBookingOpsWorker({
  supabase,
  telegram = null,
  sheetsReader = null,
  accessoryStockReader = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createBookingOpsWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'ops', env });

  async function run({ dryRun = false, notify = true, forceNotify = false, packingLookaheadDays = 1 } = {}) {
    const execute = async () => {
      const current = now();
      const bookings = await reader.readMasterBookings();
      let accessoryStockRows = null;
      if (typeof accessoryStockReader === 'function') {
        try {
          accessoryStockRows = await accessoryStockReader();
        } catch (_) {
          accessoryStockRows = null;
        }
      } else if (reader && typeof reader.readAccessoryStock === 'function') {
        try {
          accessoryStockRows = await reader.readAccessoryStock();
        } catch (_) {
          accessoryStockRows = null;
        }
      }

      const report = evaluateBookingOps({
        bookings,
        accessoryStockRows,
        now: current,
        packingLookaheadDays
      });

      const idempotencyKey = `ops_checklist:${report.bangkok_date}`;
      let job = null;
      let inserted = false;
      let notified = false;

      if (!dryRun) {
        const enq = await supabase.enqueueJob({
          idempotencyKey,
          jobType: 'OPS_CHECKLIST',
          ownerAgent: AGENT_NAME,
          status: 'COMPLETED',
          priority: report.summary.overdue_returns > 0 || report.summary.stock_shortages > 0 ? 2 : 5,
          payload: {
            bangkok_date: report.bangkok_date,
            read_only_verified: true
          }
        });
        inserted = Boolean(enq && enq.inserted);
        job = enq && enq.job ? enq.job : null;
        if (job && job.id) {
          job = await supabase.updateJob(job.id, {
            status: 'COMPLETED',
            result: report,
            error_message: null
          });
        }

        const shouldSend = notify && (inserted || forceNotify);
        if (shouldSend && telegram && typeof telegram.sendTopicMessage === 'function') {
          await telegram.sendTopicMessage('ops', formatOpsDigest(report));
          notified = true;
        }
      }

      return {
        result: {
          dryRun: Boolean(dryRun),
          inserted,
          notified,
          jobId: job ? job.id : null,
          idempotencyKey,
          report,
          digestText: formatOpsDigest(report)
        },
        action: dryRun ? 'booking_ops_dry_run' : 'booking_ops_completed',
        metadata: Object.assign({ dry_run: Boolean(dryRun), notified }, report.summary)
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: EXPECTED_INTERVAL_MINUTES,
        usesLlm: false,
        critical: false,
        action: 'booking_ops',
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
  DEFAULT_ACCESSORY_STOCK,
  parseAccessoryStock,
  evaluateBookingOps,
  formatOpsDigest,
  createBookingOpsWorker
};
