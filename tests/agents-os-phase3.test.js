'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { createWorkerRunner } = require('../agents/shared/worker-runner');
const { buildOsControlKeyboard } = require('../agents/shared/telegram-client');
const { createKnowledgeSyncWorker, buildKnowledgeSnapshot } = require('../agents/workers/sre/knowledge-sync');
const { createBookingOpsWorker, evaluateBookingOps } = require('../agents/workers/ops/booking-ops');
const { createAssetMaintenanceWorker, evaluateAssetMaintenance } = require('../agents/workers/ops/asset-maintenance');
const { createFinanceReconWorker, reconcileBookingsAndSlips } = require('../agents/workers/ops/finance-recon');
const { createOpsPipeline } = require('../agents/workers/ops/pipeline');
const { createAgentsOsRuntime, shouldRouteUpdateToAgentsOs } = require('../agents/control-plane/runtime');

const ROOT = path.resolve(__dirname, '..');

function makeInMemorySupabase() {
  const jobs = new Map();
  const jobsByKey = new Map();
  const approvals = new Map();
  const heartbeats = new Map();
  const audits = [];

  return {
    jobs,
    approvals,
    heartbeats,
    audits,
    isConfigured: () => true,
    async enqueueJob({ idempotencyKey, jobType, ownerAgent, status = 'NEW', priority = 5, scheduledAt = null, payload = {}, maxRetries = 3 }) {
      if (jobsByKey.has(idempotencyKey)) {
        return { inserted: false, job: jobsByKey.get(idempotencyKey) };
      }
      const id = crypto.randomUUID();
      const job = {
        id,
        idempotency_key: idempotencyKey,
        job_type: jobType,
        owner_agent: ownerAgent,
        status,
        priority,
        scheduled_at: scheduledAt,
        payload,
        result: {},
        error_message: null,
        retry_count: 0,
        max_retries: maxRetries,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      jobs.set(id, job);
      jobsByKey.set(idempotencyKey, job);
      return { inserted: true, job };
    },
    async getJobById(id) { return jobs.get(id) || null; },
    async getJobByIdempotencyKey(k) { return jobsByKey.get(k) || null; },
    async listJobs({ status, ownerAgent, jobType, limit = 25 } = {}) {
      let arr = Array.from(jobs.values());
      if (status) {
        const set = new Set(Array.isArray(status) ? status : [status]);
        arr = arr.filter((j) => set.has(j.status));
      }
      if (ownerAgent) arr = arr.filter((j) => j.owner_agent === ownerAgent);
      if (jobType) arr = arr.filter((j) => j.job_type === jobType);
      return arr.slice(0, limit);
    },
    async updateJob(id, patch) {
      const existing = jobs.get(id);
      if (!existing) return null;
      const updated = Object.assign({}, existing, patch, { updated_at: new Date().toISOString() });
      jobs.set(id, updated);
      jobsByKey.set(updated.idempotency_key, updated);
      return updated;
    },
    async createApproval({ jobId, requestedBy, approvalTier = 'TIER_1', summary, telegramTopicId = null }) {
      const id = crypto.randomUUID();
      const rec = {
        id,
        job_id: jobId,
        requested_by: requestedBy,
        approval_tier: approvalTier,
        summary,
        telegram_topic_id: telegramTopicId,
        decision: 'PENDING',
        created_at: new Date().toISOString()
      };
      approvals.set(id, rec);
      return rec;
    },
    async listPendingApprovals() {
      return Array.from(approvals.values()).filter((a) => a.decision === 'PENDING');
    },
    async getHeartbeat(name) { return heartbeats.get(name) || null; },
    async listHeartbeats() { return Array.from(heartbeats.values()); },
    async upsertHeartbeat(row) {
      const merged = Object.assign({ is_paused: false, circuit_state: 'CLOSED', consecutive_failures: 0 }, heartbeats.get(row.agent_name), row);
      heartbeats.set(row.agent_name, merged);
      return merged;
    },
    async setAgentPaused(target, paused) {
      const out = [];
      for (const hb of heartbeats.values()) {
        if (target === 'all' || hb.agent_name === target) {
          hb.is_paused = Boolean(paused);
          out.push(hb);
        }
      }
      return out;
    },
    async appendAuditLog(entry) {
      audits.push(entry);
      return entry;
    },
    async getSpendSummary() {
      return { period: 'today', total_calls: 0, total_tokens_in: 0, total_tokens_out: 0, total_cost_usd: 0, by_agent: [] };
    }
  };
}

function makeMockTelegram() {
  const sent = [];
  const callbacks = [];
  return {
    sent,
    callbacks,
    isConfigured: () => true,
    resolveTopicId: (k) => ({ approvals: 102, brief: 103, ops: 108, alerts: 109 }[k] || null),
    async sendMessage(opts) {
      sent.push(opts);
      return { message_id: sent.length };
    },
    async sendTopicMessage(topicKey, text, opts = {}) {
      sent.push(Object.assign({ topicKey, text }, opts));
      return { message_id: sent.length };
    },
    async answerCallbackQuery(id, opts) {
      callbacks.push({ id, opts });
      return true;
    }
  };
}

function makeReadOnlySheetsFixture({ packages = [], assets = [], bookings = [], accessoryStock = null, writeSpy = null } = {}) {
  // Strictly read-only fixture — intentionally exposes NO write methods to prove zero writes.
  const reader = {
    role: 'ops',
    async readWebPackages() { return packages; },
    async readAssets() { return assets; },
    async readMasterBookings() { return bookings; },
    async readWebReady() { return []; },
    async readAdminHealthCheck() { return []; }
  };
  if (accessoryStock !== null) {
    reader.readAccessoryStock = async () => accessoryStock;
  }
  return new Proxy(reader, {
    get(target, prop, receiver) {
      if (/^(write|update|append|delete|mutate|set|insert|upsert|patch)/i.test(String(prop))) {
        if (typeof writeSpy === 'function') writeSpy(String(prop));
        throw new Error(`FORBIDDEN_SHEET_WRITE_ATTEMPT:${String(prop)}`);
      }
      return Reflect.get(target, prop, receiver);
    }
  });
}

test('Agent 03 knowledge-librarian syncs 09_Web_Packages + 02_Assets into read-only snapshot, strips private rows & serials', async () => {
  const supabase = makeInMemorySupabase();
  const workerRunner = createWorkerRunner({ supabase, now: () => new Date('2026-12-20T01:00:00Z') });

  const packages = [
    {
      package_id: 'PKG-1',
      event_id: 'EVT-20261220-CONCERT',
      package_type: 'phone_plus_lens',
      model_group: 'VIVO_X300_PRO',
      model_display: 'Vivo X300 Pro',
      lens_group: '200MM',
      lens_display: '200mm Telephoto',
      price: '990',
      package_status: 'AVAILABLE',
      sort_order: '1',
      use_case: 'Hall / Arena'
    },
    {
      package_id: 'PKG-2',
      event_id: 'EVT-20261220-CONCERT',
      package_type: 'phone_plus_lens',
      model_group: 'VIVO_X500_PRO_MAX',
      model_display: 'Vivo X500 Pro Max',
      lens_group: '400MM',
      lens_display: '400mm Super Tele',
      price: '1490',
      package_status: 'AVAILABLE',
      sort_order: '2'
    },
    {
      package_id: 'PKG-LEAK',
      event_id: 'EVT-PRIVATE',
      package_type: 'Ticket Resell VIP',
      model_group: 'RESELL',
      price: '5000',
      package_status: 'AVAILABLE'
    },
    {
      package_id: 'PKG-HIDDEN',
      model_group: 'SAMSUNG_S25',
      price: '890',
      package_status: 'HIDDEN'
    }
  ];

  const assets = [
    { asset_id: 'PHONE-001', asset_type: 'phone', model_group: 'VIVO_X300_PRO', serial_no: 'SN-SECRET-001', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'PHONE-002', asset_type: 'phone', model_group: 'VIVO_X500_PRO_MAX', serial_no: 'SN-SECRET-002', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'LENS-001', asset_type: 'lens', model_group: '200MM', serial_no: 'SN-LENS-1', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'LENS-002', asset_type: 'lens', model_group: '400MM', serial_no: 'SN-LENS-2', status: 'maintenance', rentable_now: 'FALSE' }
  ];

  const sheetsReader = makeReadOnlySheetsFixture({ packages, assets });
  const worker = createKnowledgeSyncWorker({
    supabase,
    sheetsReader,
    workerRunner,
    now: () => new Date('2026-12-20T01:00:00Z') // 08:00 ICT
  });

  const run1 = await worker.run();
  assert.equal(run1.ok, true);
  assert.equal(run1.result.inserted, true);

  const snap = run1.result.snapshot;
  assert.equal(snap.read_only, true);
  assert.equal(snap.bangkok_date, '2026-12-20');
  assert.equal(snap.package_stats.unique_packages, 2);
  assert.equal(snap.package_stats.skipped_private, 1);
  assert.equal(snap.package_stats.skipped_inactive, 1);
  assert.equal(snap.fleet_summary.phones_rentable, 2);
  assert.equal(snap.fleet_summary.lenses_rentable, 1);
  assert.equal(snap.fleet_summary.in_maintenance, 1);

  // Least privilege: raw serial_no must NEVER be serialized into shared KB snapshot
  const serialized = JSON.stringify(snap);
  assert.doesNotMatch(serialized, /SN-SECRET-001|Ticket Resell/i);
  assert.equal(snap.fleet.find((f) => f.asset_id === 'PHONE-001').sunset_cutoff, '2027-01-01');

  // getLatestSnapshot returns persisted read-only snapshot
  const latest = await worker.getLatestSnapshot();
  assert.equal(latest.schema_version, 'kk_kb_snapshot_v1');
  assert.equal(latest.packages.length, 2);

  // Heartbeat recorded cleanly
  const hb = await supabase.getHeartbeat('knowledge-librarian');
  assert.equal(hb.department, 'command');
  assert.equal(hb.circuit_state, 'CLOSED');

  // Verify post-sunset snapshot marks VIVO_X300_PRO retired on 2027-01-01
  const postSunset = buildKnowledgeSnapshot({
    webPackagesRows: packages,
    assetsRows: assets,
    now: new Date('2027-01-01T02:00:00Z')
  });
  assert.equal(postSunset.fleet.find((f) => f.asset_id === 'PHONE-001').retired_today, true);
  assert.equal(postSunset.fleet_summary.phones_rentable, 1); // Only PHONE-002 rentable after sunset
});

test('Agent 12 ops-logistics generates daily packing checklist, stock shortages, return reminders & 4K Drive tracking (idempotent)', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const workerRunner = createWorkerRunner({ supabase, telegram, now: () => new Date('2026-12-20T01:00:00Z') });

  const bookings = [
    // Today booking #1 — ready
    {
      booking_id: 'BK-20261220-001',
      booking_status: 'confirmed',
      event_date: '2026-12-20',
      event_name: 'Concert A',
      customer_name: 'Mint',
      pickup_time: '15:00',
      package_type: 'phone_plus_lens_200mm',
      phone_asset_id: 'PHONE-001',
      lens_asset_id: 'LENS-001',
      payment_status: 'paid',
      return_status: 'pending',
      file_transfer_status: 'pending'
    },
    // Today booking #2 — missing lens & unpaid (triggers flags + stock shortage when stock=1)
    {
      booking_id: 'BK-20261220-002',
      booking_status: 'confirmed',
      event_date: '2026-12-20',
      event_name: 'Concert A',
      customer_name: 'Beam',
      pickup_time: '16:00',
      package_type: 'phone_plus_lens_400mm',
      phone_asset_id: 'PHONE-002',
      lens_asset_id: '',
      payment_status: 'unpaid',
      return_status: 'pending',
      file_transfer_status: 'pending'
    },
    // Tomorrow booking #3
    {
      booking_id: 'BK-20261221-001',
      booking_status: 'confirmed',
      event_date: '2026-12-21',
      event_name: 'Concert B',
      customer_name: 'Ploy',
      pickup_time: '14:00',
      package_type: 'phone_only',
      phone_asset_id: '',
      payment_status: 'paid'
    },
    // Yesterday booking — overdue return AND pending Drive upload
    {
      booking_id: 'BK-20261219-009',
      booking_status: 'picked_up',
      event_date: '2026-12-19',
      event_name: 'Yesterday Show',
      customer_name: 'June',
      phone_asset_id: 'PHONE-003',
      return_status: 'pending',
      file_transfer_status: 'pending'
    },
    // Returned 2 days ago, awaiting 4K Drive upload
    {
      booking_id: 'BK-20261218-004',
      booking_status: 'returned',
      event_date: '2026-12-18',
      event_name: 'Fanmeet X',
      customer_name: 'May',
      return_status: 'complete',
      file_transfer_status: 'pending',
      drive_link: ''
    },
    // Uploaded 27 days ago -> Drive expiring in 3 days (within 25..30d window)
    {
      booking_id: 'BK-20261123-002',
      booking_status: 'completed',
      event_date: '2026-11-23',
      event_name: 'Old Concert',
      customer_name: 'Fern',
      return_status: 'complete',
      file_transfer_status: 'uploaded',
      drive_link: 'https://drive.google.com/drive/folders/abc123'
    },
    // Cancelled booking — must be ignored everywhere
    {
      booking_id: 'BK-20261220-999',
      booking_status: 'cancelled',
      event_date: '2026-12-20',
      customer_name: 'Ghost'
    }
  ];

  const accessoryStock = [
    { item_key: 'powerbank', available_qty: 1 }, // Shortage on 2026-12-20 (2 bookings > 1 powerbank)
    { item_key: 'phone_bag', available_qty: 5 }
  ];

  const sheetsReader = makeReadOnlySheetsFixture({ bookings, accessoryStock });
  const worker = createBookingOpsWorker({
    supabase,
    telegram,
    sheetsReader,
    workerRunner,
    now: () => new Date('2026-12-20T01:00:00Z') // 08:00 ICT
  });

  const run1 = await worker.run();
  assert.equal(run1.ok, true);
  assert.equal(run1.result.notified, true);
  const rep = run1.result.report;

  assert.equal(rep.read_only_verified, true);
  assert.equal(rep.stock_source, 'sheet');
  assert.equal(rep.summary.packing_today, 2);
  assert.equal(rep.summary.packing_tomorrow, 1);
  assert.equal(rep.summary.packing_with_flags, 2);
  assert.equal(rep.summary.stock_shortages, 1);
  assert.equal(rep.stock_shortages[0].item_key, 'powerbank');
  assert.equal(rep.stock_shortages[0].shortfall, 1);
  assert.equal(rep.summary.overdue_returns, 1);
  assert.equal(rep.summary.pending_drive_uploads, 2);
  assert.equal(rep.summary.drive_expiring_soon, 1);
  assert.equal(rep.drive_expiring_soon[0].days_remaining, 3);

  // Notification sent to #ops-finance topic
  assert.equal(telegram.sent.length, 1);
  assert.equal(telegram.sent[0].topicKey, 'ops');
  assert.match(telegram.sent[0].text, /KK Ops Logistics/);

  // Idempotent second run same day: does NOT double-send Telegram digest
  const run2 = await worker.run();
  assert.equal(run2.ok, true);
  assert.equal(run2.result.inserted, false);
  assert.equal(run2.result.notified, false);
  assert.equal(telegram.sent.length, 1);

  // Graceful fallback to canonical 5-set baseline when 06_Accessory_Stock is unavailable
  const fallbackRep = evaluateBookingOps({
    bookings,
    accessoryStockRows: null,
    now: new Date('2026-12-20T01:00:00Z')
  });
  assert.equal(fallbackRep.stock_source, 'baseline_default');
  assert.equal(fallbackRep.summary.stock_shortages, 0);
});

test('Agent 13 asset-maintenance enforces PHONE-001 (2027-01-01) retirement guard, duplicate serials & maintenance conflicts', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const workerRunner = createWorkerRunner({ supabase, telegram, now: () => new Date('2026-12-20T01:00:00Z') });

  const assets = [
    { asset_id: 'PHONE-001', asset_type: 'phone', model_group: 'VIVO_X300_PRO', serial_no: 'SN-P001', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'PHONE-002', asset_type: 'phone', model_group: 'VIVO_X500_PRO_MAX', serial_no: 'SN-P002', status: 'maintenance', rentable_now: 'FALSE' },
    { asset_id: 'LENS-001', asset_type: 'lens', model_group: '200MM', serial_no: 'SN-DUP-99', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'LENS-004', asset_type: 'lens', model_group: '400MM', serial_no: 'SN-DUP-99', status: 'active', rentable_now: 'TRUE' }
  ];

  const bookings = [
    // Booking assigns PHONE-001 AFTER 2027-01-01 sunset cutoff -> CRITICAL!
    {
      booking_id: 'BK-20270102-001',
      booking_status: 'confirmed',
      event_date: '2027-01-02',
      customer_name: 'Nok',
      phone_asset_id: 'PHONE-001',
      lens_asset_id: 'LENS-001'
    },
    // Upcoming booking assigned to PHONE-002 which is in maintenance -> HIGH!
    {
      booking_id: 'BK-20261222-003',
      booking_status: 'confirmed',
      event_date: '2026-12-22',
      customer_name: 'Art',
      phone_asset_id: 'PHONE-002'
    },
    // Past booking with damage_fee > 0 on LENS-001 (still rentable_now=TRUE) -> WARNING!
    {
      booking_id: 'BK-20261215-002',
      booking_status: 'completed',
      event_date: '2026-12-15',
      customer_name: 'Koi',
      lens_asset_id: 'LENS-001',
      damage_fee: '500',
      staff_note: 'เลนส์มีรอยขีดข่วน'
    }
  ];

  const sheetsReader = makeReadOnlySheetsFixture({ assets, bookings });
  const worker = createAssetMaintenanceWorker({
    supabase,
    telegram,
    sheetsReader,
    workerRunner,
    now: () => new Date('2026-12-20T01:00:00Z') // 12 days before 2027-01-01
  });

  const res = await worker.run();
  assert.equal(res.ok, true);
  const rep = res.result.report;

  assert.equal(rep.healthy, false);
  assert.equal(rep.summary.retired_booking_conflicts, 1);
  assert.equal(rep.summary.duplicate_serials, 1);
  assert.equal(rep.summary.maintenance_conflicts, 1);
  assert.equal(rep.summary.damage_inspections, 1);
  assert.ok(rep.alerts.some((a) => a.code === 'RETIRED_ASSET_BOOKING_CONFLICT' && a.severity === 'CRITICAL'));
  assert.ok(rep.alerts.some((a) => a.code === 'RETIREMENT_APPROACHING' && a.asset_id === 'PHONE-001'));
  assert.ok(rep.alerts.some((a) => a.code === 'DUPLICATE_SERIAL_NO'));
  assert.ok(rep.alerts.some((a) => a.code === 'UPCOMING_BOOKING_ON_UNAVAILABLE_ASSET'));
  assert.ok(rep.alerts.some((a) => a.code === 'POST_DAMAGE_INSPECTION_NEEDED'));

  // CRITICAL alerts escalate to BOTH #ops-finance and #alerts-dev
  assert.equal(res.result.notifiedOps, true);
  assert.equal(res.result.escalatedAlert, true);
  assert.deepEqual(telegram.sent.map((m) => m.topicKey), ['ops', 'alerts']);

  // On 2027-01-01 itself: PHONE-001 still marked rentable triggers RETIRED_ASSET_STILL_RENTABLE
  const sunsetDayReport = evaluateAssetMaintenance({
    assets,
    bookings: [],
    now: new Date('2027-01-01T01:00:00Z')
  });
  assert.equal(sunsetDayReport.healthy, false);
  assert.ok(sunsetDayReport.alerts.some((a) => a.code === 'RETIRED_ASSET_STILL_RENTABLE' && a.asset_id === 'PHONE-001'));
});

test('Agent 14 finance-recon verifies slips, routes mismatches/refunds to Tier 1 approvals, posts 22:00 brief, and performs ZERO writes to 00_Master_Booking', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const workerRunner = createWorkerRunner({ supabase, telegram, now: () => new Date('2026-12-20T15:00:00Z') }); // 22:00 ICT
  const writeAttempts = [];

  const bookings = [
    // 1. Clean paid booking today (exact match)
    {
      booking_id: 'BK-20261220-001',
      booking_status: 'confirmed',
      event_date: '2026-12-20',
      event_name: 'Concert A',
      customer_name: 'Mint',
      phone_asset_id: 'PHONE-001',
      lens_asset_id: 'LENS-001',
      package_price: '990',
      amount_received: '990',
      payment_status: 'paid'
    },
    // 2. Valid review discount (-100 THB noted) -> must NOT flag mismatch
    {
      booking_id: 'BK-20261220-002',
      booking_status: 'confirmed',
      event_date: '2026-12-20',
      event_name: 'Concert A',
      customer_name: 'Pim',
      phone_asset_id: 'PHONE-002',
      package_price: '990',
      amount_received: '890',
      payment_status: 'paid',
      staff_note: 'ลูกค้าเก่ามีรีวิว ลด 100 บาท'
    },
    // 3. Cancelled booking that still has payment received -> REFUND_REQUIRED (Tier 1)
    {
      booking_id: 'BK-20261220-003',
      booking_status: 'cancelled',
      event_date: '2026-12-20',
      event_name: 'Concert A',
      customer_name: 'Ice',
      package_price: '790',
      amount_received: '790',
      payment_status: 'paid'
    },
    // 4. Paid in sheet with 300 THB unexplained shortfall -> SHEET_AMOUNT_MISMATCH (Tier 1)
    {
      booking_id: 'BK-20261219-004',
      booking_status: 'completed',
      event_date: '2026-12-19',
      event_name: 'Concert Z',
      customer_name: 'Fah',
      package_price: '1490',
      amount_received: '1190',
      payment_status: 'paid'
    },
    // 5. Unpaid booking tomorrow -> unpaidImminent
    {
      booking_id: 'BK-20261221-005',
      booking_status: 'confirmed',
      event_date: '2026-12-21',
      event_name: 'Concert B',
      customer_name: 'Ton',
      package_price: '990',
      amount_received: '0',
      payment_status: 'unpaid'
    }
  ];

  const assets = [
    { asset_id: 'PHONE-001', asset_type: 'phone', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'PHONE-002', asset_type: 'phone', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'PHONE-003', asset_type: 'phone', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'PHONE-004', asset_type: 'phone', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'LENS-001', asset_type: 'lens', status: 'active', rentable_now: 'TRUE' },
    { asset_id: 'LENS-002', asset_type: 'lens', status: 'active', rentable_now: 'TRUE' }
  ];

  const slips = [
    { slip_id: 'SLIP-OK-1', booking_id: 'BK-20261220-001', amount: 990, sender_name: 'Mint' },
    { slip_id: 'SLIP-DISC-2', booking_id: 'BK-20261220-002', amount: 890, sender_name: 'Pim' },
    { slip_id: 'SLIP-BAD-3', booking_id: 'BK-20261221-005', amount: 700, sender_name: 'Ton' }, // Mismatch: 700 vs 990
    { slip_id: 'SLIP-GHOST-4', booking_id: 'BK-99999999-999', amount: 500, sender_name: 'Unknown' } // Unmatched slip
  ];

  const sheetsReader = makeReadOnlySheetsFixture({
    bookings,
    assets,
    writeSpy: (prop) => writeAttempts.push(prop)
  });

  const worker = createFinanceReconWorker({
    supabase,
    telegram,
    sheetsReader,
    workerRunner,
    now: () => new Date('2026-12-20T15:00:00Z') // 22:00 ICT
  });

  const run1 = await worker.run({ slips, sendDailyBrief: true });
  assert.equal(run1.ok, true);
  assert.equal(run1.result.masterBookingWrites, 0);
  assert.equal(writeAttempts.length, 0); // Strict zero-write guarantee!

  const rep = run1.result.report;
  assert.equal(rep.summary.slips_checked, 4);
  assert.equal(rep.summary.slips_matched, 2);
  assert.equal(rep.summary.approval_findings, 4); // REFUND_REQUIRED, SHEET_AMOUNT_MISMATCH, SLIP_AMOUNT_MISMATCH, UNMATCHED_SLIP
  assert.equal(rep.summary.today_bookings, 2);
  assert.equal(rep.summary.today_revenue_thb, 1880);
  assert.equal(rep.summary.phone_utilization_pct, 50); // 2/4 phones booked today
  assert.equal(rep.summary.lens_utilization_pct, 50);  // 1/2 lenses booked today
  assert.equal(rep.summary.unpaid_imminent, 1);

  // 4 Tier 1 approvals created with Approve/Edit/Reject keyboards on #approvals + 1 brief on #daily-brief
  assert.equal(run1.result.approvalsCreated, 4);
  assert.equal(run1.result.briefSent, true);
  const approvalMsgs = telegram.sent.filter((m) => m.topicKey === 'approvals');
  const briefMsgs = telegram.sent.filter((m) => m.topicKey === 'brief');
  assert.equal(approvalMsgs.length, 4);
  assert.equal(briefMsgs.length, 1);
  assert.match(briefMsgs[0].text, /22:00 ICT/);
  assert.match(briefMsgs[0].text, /50%/);
  for (const m of approvalMsgs) {
    assert.ok(m.replyMarkup && Array.isArray(m.replyMarkup.inline_keyboard));
    assert.match(m.replyMarkup.inline_keyboard[0][0].callback_data, /^appr:ok:/);
  }

  // Re-running with same slips on same day must NOT duplicate approval cards or daily brief
  const run2 = await worker.run({ slips, sendDailyBrief: true });
  assert.equal(run2.ok, true);
  assert.equal(run2.result.approvalsCreated, 0);
  assert.equal(run2.result.briefSent, false);
  assert.equal(telegram.sent.length, 5);
});

test('Phase 3 runtime wiring: /sync-kb, /ops, /assets, /finance commands + inline OS callbacks + zero extra Vercel API slots', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const env = {
    KK_TELEGRAM_OWNER_ID: '514394525',
    KK_TELEGRAM_WAR_ROOM_CHAT_ID: '-5405977132',
    KK_INBOX_SUPABASE_URL: 'https://example.supabase.co',
    KK_INBOX_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test',
    KK_TELEGRAM_BOT_TOKEN: '123:test'
  };

  const opsSheetsReader = makeReadOnlySheetsFixture({
    packages: [{ package_id: 'P1', model_group: 'VIVO_X500_PRO_MAX', price: '1090', package_status: 'AVAILABLE' }],
    assets: [{ asset_id: 'PHONE-001', asset_type: 'phone', model_group: 'VIVO_X300_PRO', status: 'active', rentable_now: 'TRUE' }],
    bookings: [{ booking_id: 'BK-20261220-010', booking_status: 'confirmed', event_date: '2026-12-20', package_price: '1090', amount_received: '1090', payment_status: 'paid', phone_asset_id: 'PHONE-001' }]
  });

  const runtime = createAgentsOsRuntime({
    env,
    supabase,
    telegram,
    opsSheetsReader,
    sheetsReader: opsSheetsReader,
    healthCheck: async () => ({ ok: true, status: 200 })
  });

  // Verify shouldRouteUpdateToAgentsOs recognizes Phase 3 DM commands
  for (const cmd of ['/sync-kb', '/ops', '/assets', '/finance', '/kb', '/fin']) {
    assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 514394525 }, text: cmd } }, env), true);
  }

  // Non-owner MUST be rejected on Phase 3 commands
  const forbidden = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 999999 }, chat: { id: -5405977132 }, text: '/finance' }
  });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.status, 'FORBIDDEN');

  // Owner commands work end-to-end
  const kbRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/sync-kb' }
  });
  assert.equal(kbRes.ok, true);
  assert.match(telegram.sent.at(-1).text, /KK Knowledge Librarian/);

  const opsRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/ops dry' }
  });
  assert.equal(opsRes.ok, true);
  assert.match(telegram.sent.at(-1).text, /KK Ops Logistics/);

  const assetsRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/assets dry' }
  });
  assert.equal(assetsRes.ok, true);
  assert.match(telegram.sent.at(-1).text, /KK Asset Maintenance/);

  const finRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/finance dry' }
  });
  assert.equal(finRes.ok, true);
  assert.match(telegram.sent.at(-1).text, /KK Daily Finance/);

  // OS inline panel keyboard includes all 4 Phase 3 buttons & callbacks work
  const kb = buildOsControlKeyboard();
  const callbacks = kb.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(callbacks.includes('os:ops'));
  assert.ok(callbacks.includes('os:assets'));
  assert.ok(callbacks.includes('os:finance'));
  assert.ok(callbacks.includes('os:sync_kb'));

  const cbRes = await runtime.telegramRouter.handleUpdate({
    callback_query: {
      id: 'cb-phase3-1',
      from: { id: 514394525 },
      data: 'os:assets',
      message: { chat: { id: -5405977132 } }
    }
  });
  assert.equal(cbRes.ok, true);
  assert.equal(cbRes.type, 'os_assets');

  // Ops pipeline orchestrator runs morning + evening tasks cleanly with zero writes
  const pipeline = createOpsPipeline({ supabase, telegram, opsSheetsReader, env });
  const pipeOut = await pipeline.run({ task: 'all', dryRun: true });
  assert.equal(pipeOut.ok, true);
  assert.equal(pipeOut.masterBookingWrites, 0);
  assert.ok(pipeOut.stages.knowledgeSync);
  assert.ok(pipeOut.stages.bookingOps);
  assert.ok(pipeOut.stages.assetMaintenance);
  assert.ok(pipeOut.stages.financeRecon);

  // Readiness reports Phase >= 3
  const readiness = await runtime.readinessCheck();
  assert.ok(readiness.phase >= 3);

  // Verify vercel.json rewrite + GitHub workflow + Vercel Hobby API cap <= 11/12
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(
    vercelCfg.rewrites.some((r) => r.source === '/api/kk-agents-os/ops' && r.destination === '/api/kk-telegram-growth?mode=agents_os_ops')
  );
  assert.ok(fs.existsSync(path.join(ROOT, '.github', 'workflows', 'kk-agents-os-ops.yml')));

  const countApiFiles = (dir) => {
    let n = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) n += countApiFiles(full);
      else if (entry.name.endsWith('.js')) n += 1;
    }
    return n;
  };
  assert.ok(countApiFiles(path.join(ROOT, 'api')) <= 11, 'Must stay within 11/12 Vercel Hobby API slots');

  // Guard: .vercelignore must anchor /ops/ to root so agents/workers/ops/ is packaged into Vercel functions
  const vercelIgnoreLines = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  assert.ok(!vercelIgnoreLines.includes('ops/'), '.vercelignore must use /ops/ (root-anchored) so agents/workers/ops/ is not stripped');
  assert.ok(vercelIgnoreLines.includes('/ops/'), '.vercelignore must keep root /ops/ excluded');
});

test('Phase 3 live-sheet calibration: parses Thai BE dates + BK IDs, avoids ข้อตกลง false damage & historical completed +40 THB noise', () => {
  const { parseFlexibleDateIso, resolveBookingDateIso } = require('../agents/shared/booking-date');

  assert.equal(parseFlexibleDateIso('16 ธ.ค. 2569'), '2026-12-16');
  assert.equal(parseFlexibleDateIso('20 พฤศจิกายน 2569'), '2026-11-20');
  assert.equal(parseFlexibleDateIso('Dec 19, 2026'), '2026-12-19');
  assert.equal(resolveBookingDateIso({ booking_id: 'BK-20261205-002', event_date: '' }), '2026-12-05');

  // Asset maintenance: Thai agreement note "ยอมรับข้อตกลงแล้ว" must NOT trigger damage inspection,
  // and already-inactive PHONE-002 must NOT trigger RETIREMENT_APPROACHING
  const assetRep = evaluateAssetMaintenance({
    assets: [
      { asset_id: 'PHONE-001', asset_type: 'phone', model_group: 'VIVO_X300_PRO', status: 'available', rentable_now: 'TRUE' },
      { asset_id: 'PHONE-002', asset_type: 'phone', model_group: 'VIVO_X300_PRO', status: 'inactive', rentable_now: 'FALSE' }
    ],
    bookings: [
      { booking_id: 'BK-20261216-003', booking_status: 'completed', event_date: '16 ธ.ค. 2569', phone_asset_id: 'PHONE-001', staff_note: 'ลูกค้ายอมรับข้อตกลงเช่าแล้ว ไม่ชำรุด' }
    ],
    now: new Date('2026-12-19T11:00:00Z')
  });
  assert.equal(assetRep.summary.damage_inspections, 0);
  const approaching = assetRep.alerts.filter((a) => a.code === 'RETIREMENT_APPROACHING');
  assert.equal(approaching.length, 1);
  assert.equal(approaching[0].asset_id, 'PHONE-001');

  // Finance recon: historical completed Nov booking with +40 THB legacy promo delta must NOT spam Tier 1 approvals,
  // while Thai BE event dates count cleanly toward MTD revenue!
  const finRep = reconcileBookingsAndSlips({
    bookings: [
      {
        booking_id: 'BK-20261120-001',
        booking_status: 'completed',
        event_date: '20 พ.ย. 2569',
        package_price: '550',
        amount_received: '590',
        payment_status: 'paid'
      },
      {
        booking_id: 'BK-20261216-003',
        booking_status: 'completed',
        event_date: '16 ธ.ค. 2569',
        package_price: '990',
        amount_received: '990',
        payment_status: 'paid'
      }
    ],
    assets: [
      { asset_id: 'PHONE-001', asset_type: 'phone', status: 'available', rentable_now: 'TRUE' }
    ],
    now: new Date('2026-12-19T15:00:00Z')
  });
  assert.equal(finRep.summary.approval_findings, 0);
  assert.equal(finRep.summary.mtd_bookings, 1);
  assert.equal(finRep.summary.mtd_revenue_thb, 990);
});
