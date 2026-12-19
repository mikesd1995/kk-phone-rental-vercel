'use strict';

// Agent 03: knowledge-librarian (Deterministic Zero-LLM Knowledge Sync Worker)
// Syncs active packages, pricing, policies, and equipment catalog (09_Web_Packages + 02_Assets)
// into a single read-only JSON snapshot stored in Supabase agent_jobs (job_type='KNOWLEDGE_SNAPSHOT')
// so all downstream agents share one canonical source of truth.
// Strictly read-only toward Google Sheets; enforces privacy firewall (zero private/non-rental rows).

const { createSheetsReader } = require('../../shared/sheets-reader');
const FleetSunsetGuard = require('../../../server/kk-fleet-sunset-guard');

const AGENT_NAME = 'knowledge-librarian';
const DEPARTMENT = 'command';
const EXPECTED_INTERVAL_MINUTES = 360;
const SNAPSHOT_SCHEMA_VERSION = 'kk_kb_snapshot_v1';

const PRIVATE_FORBIDDEN_RE = /\b(ticket\s*resell|resell\s*ticket)\b|รับฝากขายบัตร|ขายบัตรต่อ|private\s*sheet/i;

const CANONICAL_STORE_POLICIES = Object.freeze({
  depositRequired: false,
  depositPolicy: 'ฟรีประกันเครื่องและไม่ต้องวางมัดจำ (No security deposit)',
  pickupReturnMode: 'รับ-คืนที่หน้างานพร้อมสอนใช้งานก่อนเข้าคอนเสิร์ต (On-site venue handover)',
  driveRetentionDays: 30,
  drivePolicy: 'ส่งไฟล์ภาพ/วิดีโอผ่าน Google Drive เก็บไฟล์ให้ฟรี 30 วันหลังจบงาน',
  newCustomerDiscountThb: 40,
  returningReviewDiscountThb: 100,
  accessoryBaselineSets: Object.freeze({
    powerbank: 5,
    phone_bag: 5
  }),
  sunsetCutoffs: FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO
});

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

function bangkokParts(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const y = bkk.getUTCFullYear();
  const m = String(bkk.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bkk.getUTCDate()).padStart(2, '0');
  const hour = String(bkk.getUTCHours()).padStart(2, '0');
  return {
    dateKey: `${y}-${m}-${day}`,
    hourSlot: `${Math.floor(bkk.getUTCHours() / 6) * 6}`.padStart(2, '0'),
    hour
  };
}

function containsPrivateLeak(row) {
  if (!row || typeof row !== 'object') return false;
  const joined = Object.values(row).map((v) => text(v)).join(' ');
  return PRIVATE_FORBIDDEN_RE.test(joined);
}

function normalizePackagesSnapshot(webPackagesRows = [], { bangkokDate } = {}) {
  const catalogMap = new Map();
  let skippedInactive = 0;
  let skippedPrivate = 0;
  let retiredCount = 0;

  for (const row of Array.isArray(webPackagesRows) ? webPackagesRows : []) {
    if (!row || typeof row !== 'object') continue;
    if (containsPrivateLeak(row)) {
      skippedPrivate += 1;
      continue;
    }

    const pkgStatus = text(row.package_status || row.active || 'AVAILABLE').toUpperCase();
    if (/(HIDDEN|INACTIVE|DISABLED|ARCHIVED|DELETED|FALSE)/.test(pkgStatus)) {
      skippedInactive += 1;
      continue;
    }

    const modelGroup = text(row.model_group || row.model_display);
    const packageType = text(row.package_type || 'phone_only');
    const lensGroup = text(row.lens_group || 'NONE');
    const price = num(row.price || row.standard_price, 0);
    if (!modelGroup || price <= 0) continue;

    const retired = FleetSunsetGuard.isPackageRetiredOnDate(row, bangkokDate);
    if (retired) retiredCount += 1;

    const key = `${modelGroup}|${packageType}|${lensGroup}`;
    const existing = catalogMap.get(key);
    const sortOrder = num(row.sort_order, 999);

    if (!existing) {
      catalogMap.set(key, {
        key,
        model_group: modelGroup,
        model_display: text(row.model_display || modelGroup),
        package_type: packageType,
        lens_group: lensGroup,
        lens_display: text(row.lens_display || (lensGroup === 'NONE' ? '' : lensGroup)),
        min_price: price,
        max_price: price,
        event_count: 1,
        sort_order: sortOrder,
        use_case: text(row.use_case),
        web_note: text(row.web_note),
        retired_as_of_today: retired,
        sunset_cutoff: FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO[FleetSunsetGuard.normalizeModelGroupKey(modelGroup)] || null
      });
    } else {
      existing.min_price = Math.min(existing.min_price, price);
      existing.max_price = Math.max(existing.max_price, price);
      existing.event_count += 1;
      existing.sort_order = Math.min(existing.sort_order, sortOrder);
      if (!existing.use_case && text(row.use_case)) existing.use_case = text(row.use_case);
    }
  }

  const packages = Array.from(catalogMap.values()).sort(
    (a, b) => a.sort_order - b.sort_order || a.min_price - b.min_price || a.key.localeCompare(b.key)
  );

  return {
    packages,
    stats: {
      raw_rows: Array.isArray(webPackagesRows) ? webPackagesRows.length : 0,
      unique_packages: packages.length,
      skipped_inactive: skippedInactive,
      skipped_private: skippedPrivate,
      retired_rows: retiredCount
    }
  };
}

function normalizeAssetsSnapshot(assetsRows = [], { bangkokDate } = {}) {
  const items = [];
  let phonesTotal = 0;
  let phonesRentable = 0;
  let lensesTotal = 0;
  let lensesRentable = 0;
  let maintenanceCount = 0;
  let skippedPrivate = 0;

  for (const row of Array.isArray(assetsRows) ? assetsRows : []) {
    if (!row || typeof row !== 'object') continue;
    if (containsPrivateLeak(row)) {
      skippedPrivate += 1;
      continue;
    }

    const assetId = text(row.asset_id);
    if (!assetId) continue;

    const assetType = text(row.asset_type).toLowerCase();
    const modelGroup = text(row.model_group);
    const status = text(row.status || 'active').toLowerCase();
    const rentableNow = isTruthyFlag(row.rentable_now);
    const modelKey = FleetSunsetGuard.normalizeModelGroupKey(modelGroup || assetId);
    const sunsetCutoff = FleetSunsetGuard.MODEL_SUNSET_CUTOFF_ISO[modelKey] || null;
    const isRetiredToday = Boolean(sunsetCutoff && bangkokDate && bangkokDate >= sunsetCutoff);

    const isPhone = /phone|mobile|device|vivo|samsung|iphone/.test(assetType) || /^PHONE-/i.test(assetId);
    const isLens = /lens|tele|zoom|200mm|400mm/.test(assetType) || /^LENS-/i.test(assetId);
    const inMaintenance = /(maint|repair|broken|damage|service|retired|inactive)/.test(status);

    if (isPhone) {
      phonesTotal += 1;
      if (rentableNow && !inMaintenance && !isRetiredToday) phonesRentable += 1;
    } else if (isLens) {
      lensesTotal += 1;
      if (rentableNow && !inMaintenance && !isRetiredToday) lensesRentable += 1;
    }
    if (inMaintenance) maintenanceCount += 1;

    items.push({
      asset_id: assetId,
      asset_type: isPhone ? 'phone' : (isLens ? 'lens' : (assetType || 'other')),
      model_group: modelGroup,
      status,
      rentable_now: rentableNow,
      sunset_cutoff: sunsetCutoff,
      retired_today: isRetiredToday
      // Deliberately omit raw serial_no from shared read-only KB snapshot (least privilege).
    });
  }

  return {
    items,
    summary: {
      total_assets: items.length,
      phones_total: phonesTotal,
      phones_rentable: phonesRentable,
      lenses_total: lensesTotal,
      lenses_rentable: lensesRentable,
      in_maintenance: maintenanceCount,
      skipped_private: skippedPrivate
    }
  };
}

function buildKnowledgeSnapshot({ webPackagesRows = [], assetsRows = [], now = new Date() } = {}) {
  const current = now instanceof Date ? now : new Date(now);
  const bkk = bangkokParts(current);
  const pkgResult = normalizePackagesSnapshot(webPackagesRows, { bangkokDate: bkk.dateKey });
  const assetResult = normalizeAssetsSnapshot(assetsRows, { bangkokDate: bkk.dateKey });

  return {
    schema_version: SNAPSHOT_SCHEMA_VERSION,
    synced_at: current.toISOString(),
    bangkok_date: bkk.dateKey,
    read_only: true,
    policies: CANONICAL_STORE_POLICIES,
    package_stats: pkgResult.stats,
    packages: pkgResult.packages,
    fleet_summary: assetResult.summary,
    fleet: assetResult.items
  };
}

function createKnowledgeSyncWorker({
  supabase,
  sheetsReader = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createKnowledgeSyncWorker requires supabase');
  const reader = sheetsReader || createSheetsReader({ role: 'sre', env });

  async function syncSnapshot({ force = false, dryRun = false } = {}) {
    const execute = async () => {
      const current = now();
      const [webPackagesRows, assetsRows] = await Promise.all([
        reader.readWebPackages(),
        reader.readAssets()
      ]);

      const snapshot = buildKnowledgeSnapshot({
        webPackagesRows,
        assetsRows,
        now: current
      });

      const bkk = bangkokParts(current);
      const idempotencyKey = force
        ? `kb_snapshot:${bkk.dateKey}:manual:${Math.floor(current.getTime() / 1000)}`
        : `kb_snapshot:${bkk.dateKey}:s${bkk.hourSlot}`;

      let persistedJob = null;
      let inserted = false;

      if (!dryRun) {
        const enq = await supabase.enqueueJob({
          idempotencyKey,
          jobType: 'KNOWLEDGE_SNAPSHOT',
          ownerAgent: AGENT_NAME,
          status: 'COMPLETED',
          priority: 5,
          payload: {
            bangkok_date: bkk.dateKey,
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            read_only: true
          }
        });
        inserted = Boolean(enq && enq.inserted);
        persistedJob = enq && enq.job ? enq.job : null;
        if (persistedJob && persistedJob.id) {
          persistedJob = await supabase.updateJob(persistedJob.id, {
            status: 'COMPLETED',
            result: snapshot,
            error_message: null
          });
        }
      }

      return {
        result: {
          dryRun: Boolean(dryRun),
          inserted,
          jobId: persistedJob ? persistedJob.id : null,
          idempotencyKey,
          snapshot
        },
        action: dryRun ? 'knowledge_sync_dry_run' : 'knowledge_sync_completed',
        metadata: {
          bangkok_date: bkk.dateKey,
          unique_packages: snapshot.package_stats.unique_packages,
          phones_rentable: snapshot.fleet_summary.phones_rentable,
          lenses_rentable: snapshot.fleet_summary.lenses_rentable,
          skipped_private: snapshot.package_stats.skipped_private + snapshot.fleet_summary.skipped_private,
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
        action: 'knowledge_sync',
        execute
      });
    }
    const outcome = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: outcome.result };
  }

  async function getLatestSnapshot() {
    const jobs = await supabase.listJobs({
      jobType: 'KNOWLEDGE_SNAPSHOT',
      status: 'COMPLETED',
      limit: 1
    });
    if (!Array.isArray(jobs) || !jobs.length) return null;
    const latest = jobs[0];
    return latest && latest.result && typeof latest.result === 'object' ? latest.result : null;
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    run: syncSnapshot,
    syncSnapshot,
    getLatestSnapshot
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  EXPECTED_INTERVAL_MINUTES,
  SNAPSHOT_SCHEMA_VERSION,
  CANONICAL_STORE_POLICIES,
  normalizePackagesSnapshot,
  normalizeAssetsSnapshot,
  buildKnowledgeSnapshot,
  createKnowledgeSyncWorker
};
