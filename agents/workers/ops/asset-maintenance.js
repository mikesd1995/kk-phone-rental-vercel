'use strict';

// Agent 13: asset-maintenance (Deterministic Zero-LLM Fleet & Asset Maintenance Worker)
// Strictly READ-ONLY on 02_Assets and 00_Master_Booking (never auto-edits sheets).
// Enforces:
//   1. Automated PHONE-001 (VIVO_X300_PRO) retirement guard for 2027-01-01 using server/kk-fleet-sunset-guard.js
//   2. Duplicate non-empty serial_no detection across 02_Assets
//   3. Upcoming bookings assigned to assets currently in maintenance/repair/retired status
//   4. Post-damage inspection flags (damage_fee > 0 or damage notes on rentable assets)
//   5. High-utilization preventive maintenance alerts (battery / lens glass / sensor check)

const { createSheetsReader } = require('../../shared/sheets-reader');
const { escapeHtml } = require('../../shared/telegram-client');
const { resolveBookingDateIso } = require('../../shared/booking-date');
const FleetSunsetGuard = require('../../../server/kk-fleet-sunset-guard');

const AGENT_NAME = 'asset-maintenance';
const DEPARTMENT = 'ops';
const EXPECTED_INTERVAL_MINUTES = 10080;
const DEFAULT_MAINTENANCE_RENTAL_THRESHOLD = 10;
const DEFAULT_SUNSET_WARNING_DAYS = 14;

const CANCELLED_STATUS_RE = /(cancel|void|reject|expired|no_show|noshow)/i;
const MAINTENANCE_STATUS_RE = /(maint|repair|broken|damage|service|retired|inactive|sunset)/i;
const DAMAGE_NOTE_RE = /\b(damage|damaged|broken|cracked|scratch|scratched)\b|จอแตก|เลนส์แตก|เครื่องพัง|เครื่องตก|ทำตก|ชำรุด|ส่งซ่อม|รอยขีดข่วน|รอยแตก/i;
const NON_DAMAGE_NOTE_RE = /ไม่ชำรุด|ไม่มีความเสียหาย|ไม่พัง|สภาพปกติ|ข้อตกลง/i;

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

function isSunsetAsset(asset) {
  if (!asset || typeof asset !== 'object') return { hasSunset: false, cutoff: null, modelKey: '' };
  const assetId = text(asset.asset_id).toUpperCase();
  const modelKey = FleetSunsetGuard.normalizeModelGroupKey(asset.model_group || '');
  if (modelKey && FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO[modelKey]) {
    return {
      hasSunset: true,
      cutoff: FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO[modelKey],
      modelKey
    };
  }
  // Explicit PHONE-001 retirement guard (VIVO_X300_PRO -> 2027-01-01)
  if (assetId === 'PHONE-001') {
    return {
      hasSunset: true,
      cutoff: FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO.VIVO_X300_PRO,
      modelKey: 'VIVO_X300_PRO'
    };
  }
  return { hasSunset: false, cutoff: null, modelKey };
}

function evaluateAssetMaintenance({
  assets = [],
  bookings = [],
  now = new Date(),
  maintenanceThreshold = DEFAULT_MAINTENANCE_RENTAL_THRESHOLD,
  sunsetWarningDays = DEFAULT_SUNSET_WARNING_DAYS
} = {}) {
  const todayKey = bangkokDateKey(now);
  const assetById = new Map();
  const serialOwners = new Map();
  const alerts = [];
  const sunsetGuards = [];
  const rentalCounts = new Map();

  // 1. Index assets + check serial integrity + sunset status
  for (const raw of Array.isArray(assets) ? assets : []) {
    if (!raw || typeof raw !== 'object') continue;
    const assetId = text(raw.asset_id).toUpperCase();
    if (!assetId) continue;

    const status = text(raw.status || 'active').toLowerCase();
    const rentableNow = isTruthyFlag(raw.rentable_now);
    const serialNo = text(raw.serial_no);
    const modelGroup = text(raw.model_group);
    const assetType = text(raw.asset_type).toLowerCase();
    const sunset = isSunsetAsset(raw);

    const record = {
      asset_id: assetId,
      asset_type: assetType,
      model_group: modelGroup,
      serial_no: serialNo,
      status,
      rentable_now: rentableNow,
      notes: text(raw.notes),
      sunset
    };
    assetById.set(assetId, record);

    if (serialNo && !/^(-|n\/a|none|null)$/i.test(serialNo)) {
      const normalizedSerial = serialNo.toUpperCase();
      if (!serialOwners.has(normalizedSerial)) serialOwners.set(normalizedSerial, []);
      serialOwners.get(normalizedSerial).push(assetId);
    }

    if (sunset.hasSunset) {
      const daysUntilCutoff = daysBetween(todayKey, sunset.cutoff);
      const retiredNow = todayKey >= sunset.cutoff;
      const guardState = {
        asset_id: assetId,
        model_group: modelGroup || sunset.modelKey,
        cutoff_date: sunset.cutoff,
        days_until_retirement: daysUntilCutoff,
        retired_now: retiredNow,
        rentable_now: rentableNow,
        status,
        action_required: false
      };

      if (retiredNow && (rentableNow || !MAINTENANCE_STATUS_RE.test(status))) {
        guardState.action_required = true;
        alerts.push({
          severity: 'CRITICAL',
          code: 'RETIRED_ASSET_STILL_RENTABLE',
          asset_id: assetId,
          cutoff_date: sunset.cutoff,
          message: `${assetId} (${guardState.model_group}) passed retirement cutoff ${sunset.cutoff} but is still active/rentable in 02_Assets.`
        });
      } else if (!retiredNow && (rentableNow || !MAINTENANCE_STATUS_RE.test(status)) && daysUntilCutoff != null && daysUntilCutoff <= sunsetWarningDays) {
        guardState.action_required = true;
        alerts.push({
          severity: 'WARNING',
          code: 'RETIREMENT_APPROACHING',
          asset_id: assetId,
          cutoff_date: sunset.cutoff,
          days_until_retirement: daysUntilCutoff,
          message: `${assetId} (${guardState.model_group}) retires in ${daysUntilCutoff} day(s) on ${sunset.cutoff}.`
        });
      }

      sunsetGuards.push(guardState);
    }
  }

  // 2. Duplicate serial numbers
  const duplicateSerials = [];
  for (const [serial, owners] of serialOwners.entries()) {
    if (owners.length > 1) {
      duplicateSerials.push({ serial_no: serial, asset_ids: owners });
      alerts.push({
        severity: 'HIGH',
        code: 'DUPLICATE_SERIAL_NO',
        asset_ids: owners,
        message: `Duplicate serial_no detected across ${owners.join(', ')}.`
      });
    }
  }

  // 3. Cross-check bookings: retired asset conflicts, maintenance conflicts, utilization, damage flags
  const retiredBookingConflicts = [];
  const maintenanceConflicts = [];
  const damageInspections = [];

  for (const b of Array.isArray(bookings) ? bookings : []) {
    if (!b || typeof b !== 'object') continue;
    const bookingId = text(b.booking_id);
    if (!bookingId) continue;
    if (CANCELLED_STATUS_RE.test(text(b.booking_status))) continue;

    const eventDate = resolveBookingDateIso(b);
    const isUpcoming = Boolean(eventDate && eventDate >= todayKey);
    const daysSinceEvent = eventDate ? daysBetween(eventDate, todayKey) : null;
    const isRecent = daysSinceEvent == null ? false : (daysSinceEvent >= -1 && daysSinceEvent <= 14);
    const assignedIds = [text(b.phone_asset_id).toUpperCase(), text(b.lens_asset_id).toUpperCase()].filter(Boolean);
    const damageFee = num(b.damage_fee, 0);
    const staffNote = text(b.staff_note);
    const hasDamageNote = DAMAGE_NOTE_RE.test(staffNote) && !NON_DAMAGE_NOTE_RE.test(staffNote);
    const hasDamageFlag = (damageFee > 0 || hasDamageNote) && isRecent;

    for (const assetId of assignedIds) {
      rentalCounts.set(assetId, (rentalCounts.get(assetId) || 0) + 1);
      const asset = assetById.get(assetId);

      // Sunset / PHONE-001 retirement booking conflict on or after 2027-01-01
      const sunset = asset
        ? asset.sunset
        : (assetId === 'PHONE-001'
          ? { hasSunset: true, cutoff: FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO.VIVO_X300_PRO, modelKey: 'VIVO_X300_PRO' }
          : { hasSunset: false, cutoff: null, modelKey: '' });

      if (sunset.hasSunset && eventDate && eventDate >= sunset.cutoff) {
        const conflict = {
          booking_id: bookingId,
          asset_id: assetId,
          event_date: eventDate,
          cutoff_date: sunset.cutoff,
          customer_name: text(b.customer_name || '-')
        };
        retiredBookingConflicts.push(conflict);
        alerts.push({
          severity: 'CRITICAL',
          code: 'RETIRED_ASSET_BOOKING_CONFLICT',
          booking_id: bookingId,
          asset_id: assetId,
          event_date: eventDate,
          cutoff_date: sunset.cutoff,
          message: `Booking ${bookingId} on ${eventDate} assigns retired asset ${assetId} (cutoff ${sunset.cutoff}).`
        });
      }

      // Upcoming booking on asset marked in maintenance/broken/retired
      if (isUpcoming && asset && (!asset.rentable_now || MAINTENANCE_STATUS_RE.test(asset.status))) {
        const conflict = {
          booking_id: bookingId,
          asset_id: assetId,
          event_date: eventDate,
          asset_status: asset.status,
          rentable_now: asset.rentable_now
        };
        maintenanceConflicts.push(conflict);
        alerts.push({
          severity: 'HIGH',
          code: 'UPCOMING_BOOKING_ON_UNAVAILABLE_ASSET',
          booking_id: bookingId,
          asset_id: assetId,
          event_date: eventDate,
          message: `Upcoming booking ${bookingId} (${eventDate}) is assigned to non-rentable asset ${assetId} (${asset.status}).`
        });
      }

      // Damage reported on an asset that is still rentable_now=true
      if (hasDamageFlag && asset && asset.rentable_now && !MAINTENANCE_STATUS_RE.test(asset.status)) {
        damageInspections.push({
          booking_id: bookingId,
          asset_id: assetId,
          event_date: eventDate,
          damage_fee: damageFee,
          note: staffNote.slice(0, 120)
        });
        alerts.push({
          severity: 'WARNING',
          code: 'POST_DAMAGE_INSPECTION_NEEDED',
          booking_id: bookingId,
          asset_id: assetId,
          message: `Booking ${bookingId} reported damage (fee ${damageFee} THB) on ${assetId}, still marked rentable.`
        });
      }
    }
  }

  // 4. Preventive maintenance due for heavy-utilization assets
  const preventiveMaintenanceDue = [];
  for (const [assetId, count] of rentalCounts.entries()) {
    if (count >= maintenanceThreshold) {
      const asset = assetById.get(assetId);
      preventiveMaintenanceDue.push({
        asset_id: assetId,
        model_group: asset ? asset.model_group : '',
        rental_count: count,
        threshold: maintenanceThreshold
      });
      alerts.push({
        severity: 'INFO',
        code: 'PREVENTIVE_MAINTENANCE_DUE',
        asset_id: assetId,
        rental_count: count,
        message: `${assetId} reached ${count} rentals (>= ${maintenanceThreshold}); schedule battery/lens cleaning check.`
      });
    }
  }

  const criticalCount = alerts.filter((a) => a.severity === 'CRITICAL').length;
  const highCount = alerts.filter((a) => a.severity === 'HIGH').length;
  const warningCount = alerts.filter((a) => a.severity === 'WARNING').length;

  return {
    bangkok_date: todayKey,
    read_only_verified: true,
    healthy: criticalCount === 0 && highCount === 0,
    summary: {
      total_assets: assetById.size,
      critical_alerts: criticalCount,
      high_alerts: highCount,
      warning_alerts: warningCount,
      sunset_guards_tracked: sunsetGuards.length,
      retired_booking_conflicts: retiredBookingConflicts.length,
      duplicate_serials: duplicateSerials.length,
      maintenance_conflicts: maintenanceConflicts.length,
      damage_inspections: damageInspections.length,
      preventive_maintenance_due: preventiveMaintenanceDue.length
    },
    sunset_guards: sunsetGuards,
    retired_booking_conflicts: retiredBookingConflicts,
    duplicate_serials: duplicateSerials,
    maintenance_conflicts: maintenanceConflicts,
    damage_inspections: damageInspections,
    preventive_maintenance_due: preventiveMaintenanceDue,
    alerts
  };
}

function formatAssetMaintenanceReport(report) {
  const s = report.summary;
  const lines = [
    `<b>KK Asset Maintenance — ตรวจสภาพเครื่อง &amp; เลนส์ (${escapeHtml(report.bangkok_date)})</b>`,
    `• สถานะรวม: <b>${report.healthy ? 'HEALTHY' : 'ACTION REQUIRED'}</b> (อุปกรณ์ ${s.total_assets} รายการ)`,
    `• Sunset Guard (PHONE-001 / 2027-01-01): <b>${s.retired_booking_conflicts ? `🔴 ชนคิว ${s.retired_booking_conflicts}` : 'ปกติ'}</b>`,
    `• Serial ซ้ำ: <b>${s.duplicate_serials}</b> | คิวชนเครื่องซ่อม: <b>${s.maintenance_conflicts}</b>`,
    `• รอตรวจหลังชำรุด: <b>${s.damage_inspections}</b> | ครบเช็กระยะ: <b>${s.preventive_maintenance_due}</b>`
  ];

  if (report.sunset_guards.length) {
    lines.push('', '<b>Fleet Sunset Watch</b>');
    for (const g of report.sunset_guards) {
      const countdown = g.retired_now
        ? `ครบกำหนดแล้ว (${g.cutoff_date})`
        : `เหลือ ${g.days_until_retirement} วัน (${g.cutoff_date})`;
      lines.push(`• <code>${escapeHtml(g.asset_id)}</code> [${escapeHtml(g.model_group)}]: ${escapeHtml(countdown)} · rentable=${g.rentable_now}`);
    }
  }

  const actionable = report.alerts.filter((a) => a.severity !== 'INFO');
  if (actionable.length) {
    lines.push('', '<b>แจ้งเตือนที่ต้องตรวจ</b>');
    for (const a of actionable.slice(0, 8)) {
      const icon = a.severity === 'CRITICAL' ? '🔴' : (a.severity === 'HIGH' ? '🟠' : '🟡');
      lines.push(`• ${icon} [${escapeHtml(a.code)}] ${escapeHtml(a.message)}`);
    }
  }

  return lines.join('\n');
}

function createAssetMaintenanceWorker({
  supabase,
  telegram = null,
  sheetsReader = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date(),
  maintenanceThreshold = DEFAULT_MAINTENANCE_RENTAL_THRESHOLD,
  sunsetWarningDays = DEFAULT_SUNSET_WARNING_DAYS
} = {}) {
  if (!supabase) throw new Error('createAssetMaintenanceWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'ops', env });

  async function run({ dryRun = false, notify = true, forceNotify = false } = {}) {
    const execute = async () => {
      const current = now();
      const [assets, bookings] = await Promise.all([
        reader.readAssets(),
        reader.readMasterBookings()
      ]);

      const report = evaluateAssetMaintenance({
        assets,
        bookings,
        now: current,
        maintenanceThreshold,
        sunsetWarningDays
      });

      const idempotencyKey = `asset_maint:${report.bangkok_date}`;
      let job = null;
      let inserted = false;
      let notifiedOps = false;
      let escalatedAlert = false;

      if (!dryRun) {
        const enq = await supabase.enqueueJob({
          idempotencyKey,
          jobType: 'ASSET_MAINTENANCE',
          ownerAgent: AGENT_NAME,
          status: 'COMPLETED',
          priority: report.summary.critical_alerts > 0 ? 1 : (report.summary.high_alerts > 0 ? 2 : 5),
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
          const msg = formatAssetMaintenanceReport(report);
          await telegram.sendTopicMessage('ops', msg);
          notifiedOps = true;
          if (report.summary.critical_alerts > 0) {
            await telegram.sendTopicMessage('alerts', msg);
            escalatedAlert = true;
          }
        }
      }

      return {
        result: {
          dryRun: Boolean(dryRun),
          inserted,
          notifiedOps,
          escalatedAlert,
          jobId: job ? job.id : null,
          idempotencyKey,
          report,
          reportText: formatAssetMaintenanceReport(report)
        },
        action: report.healthy ? 'asset_maintenance_ok' : 'asset_maintenance_alert',
        metadata: Object.assign({ dry_run: Boolean(dryRun), notified_ops: notifiedOps, escalated_alert: escalatedAlert }, report.summary)
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: EXPECTED_INTERVAL_MINUTES,
        usesLlm: false,
        critical: false,
        action: 'asset_maintenance',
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
  DEFAULT_MAINTENANCE_RENTAL_THRESHOLD,
  DEFAULT_SUNSET_WARNING_DAYS,
  isSunsetAsset,
  evaluateAssetMaintenance,
  formatAssetMaintenanceReport,
  createAssetMaintenanceWorker
};
