'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { createWorkerRunner } = require('../agents/shared/worker-runner');
const { createSheetsReader } = require('../agents/shared/sheets-reader');
const { buildOsControlKeyboard } = require('../agents/shared/telegram-client');
const { createSalesInquiryWorker, sanitizeCustomerReply } = require('../agents/workers/sales/line-cs-agent');
const { createBookingOnboardingWorker } = require('../agents/workers/sales/onboarding');
const { createAfterSalesWorker } = require('../agents/workers/sales/after-sales');
const { createSalesPipeline } = require('../agents/workers/sales/pipeline');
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
    async listPendingApprovals() { return []; },
    async getHeartbeat(name) { return heartbeats.get(name) || null; },
    async listHeartbeats() { return Array.from(heartbeats.values()); },
    async upsertHeartbeat(row) {
      const merged = Object.assign({ is_paused: false, circuit_state: 'CLOSED', consecutive_failures: 0 }, heartbeats.get(row.agent_name), row);
      heartbeats.set(row.agent_name, merged);
      return merged;
    },
    async appendAuditLog(entry) { audits.push(entry); return entry; },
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
    resolveTopicId: (k) => ({ sales: 107, ops: 108, alerts: 109 }[k] || null),
    async sendMessage(opts) { sent.push(opts); return { message_id: sent.length }; },
    async sendTopicMessage(topicKey, text, opts = {}) { sent.push(Object.assign({ topicKey, text }, opts)); return { message_id: sent.length }; },
    async answerCallbackQuery(id, opts) { callbacks.push({ id, opts }); return true; }
  };
}

const SAMPLE_WEB_READY = [
  {
    event_id: 'EVT-20261220-TATTOO-STADIUM',
    event_name: 'กาลครั้ง 6 TATTOO STADIUM',
    event_date_text: '2026-12-20',
    venue: 'Rajamangala National Stadium, Bangkok',
    available_phone_count: '4',
    available_lens_count: '3',
    booking_status_for_web: 'AVAILABLE'
  },
  {
    event_id: 'EVT-20261221-SOLDOUT-SHOW',
    event_name: 'MEGA STAR LIVE 2026',
    event_date_text: '2026-12-21',
    venue: 'IMPACT Arena',
    available_phone_count: '0',
    available_lens_count: '0',
    booking_status_for_web: 'SOLD_OUT'
  }
];

const SAMPLE_PACKAGES = [
  {
    package_id: 'PKG-1',
    model_group: 'VIVO_X300_PRO',
    model_display: 'Vivo X300 Pro',
    lens_group: 'NONE',
    lens_display: '',
    price: '790',
    package_status: 'AVAILABLE'
  },
  {
    package_id: 'PKG-2',
    model_group: 'VIVO_X500_PRO_MAX',
    model_display: 'Vivo X500 Pro Max',
    lens_group: '400MM',
    lens_display: '400mm Telephoto',
    price: '1490',
    package_status: 'AVAILABLE'
  }
];

test('Agent 09 sales-inquiry answers available date, sold-out date, and FAQs accurately without leaking unit counts', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const workerRunner = createWorkerRunner({ supabase, telegram, now: () => new Date('2026-12-19T12:00:00Z') });

  const sheetsReader = {
    role: 'sales',
    async readWebReady() { return SAMPLE_WEB_READY; },
    async readWebPackages() { return SAMPLE_PACKAGES; }
  };

  const knowledgeSync = {
    async getLatestSnapshot() {
      return {
        packages: [
          { model_display: 'Vivo X300 Pro', lens_display: '', min_price: 790, sunset_cutoff: '2027-01-01', retired_as_of_today: false },
          { model_display: 'Vivo X500 Pro Max', lens_display: '400mm', min_price: 1490, sunset_cutoff: null, retired_as_of_today: false }
        ]
      };
    }
  };

  const cs = createSalesInquiryWorker({
    supabase,
    telegram,
    sheetsReader,
    knowledgeSync,
    workerRunner,
    now: () => new Date('2026-12-19T12:00:00Z')
  });

  // 1. Available date inquiry
  const avail = await cs.handleInquiry({
    message: 'วันที่ 20/12 งาน Tattoo Stadium ว่างไหมครับ',
    customerName: 'Beam',
    inquiryId: 'inq-1'
  });
  assert.equal(avail.ok, true);
  assert.equal(avail.result.intent, 'EVENT_AVAILABILITY_OPEN');
  assert.ok(avail.result.confidence >= 0.8);
  assert.equal(avail.result.handoffRequired, false);
  assert.match(avail.result.replyText, /TATTOO STADIUM/);
  assert.match(avail.result.replyText, /400mm/); // Rajamangala venue recommendation
  assert.doesNotMatch(avail.result.replyText, /ว่าง\s*4\s*เครื่อง/); // Zero unit count leak!

  // 2. Sold-out date inquiry
  const soldOut = await cs.handleInquiry({
    message: 'งานวันที่ 21/12 ยังจองได้ไหมคะ',
    customerName: 'Ploy',
    inquiryId: 'inq-2'
  });
  assert.equal(soldOut.ok, true);
  assert.equal(soldOut.result.intent, 'EVENT_AVAILABILITY_SOLD_OUT');
  assert.equal(soldOut.result.handoffRequired, false);
  assert.match(soldOut.result.replyText, /คิวเต็มแล้วครับ/);

  // 3. Verified FAQs (deposit, pickup, Google Drive, pricing, standard promo)
  const dep = await cs.handleInquiry({ message: 'ต้องวางมัดจำเท่าไหร่คะ', inquiryId: 'inq-3' });
  assert.equal(dep.result.intent, 'FAQ_DEPOSIT_POLICY');
  assert.equal(dep.result.handoffRequired, false);
  assert.match(dep.result.replyText, /ไม่ต้องวางมัดจำ/);

  const drv = await cs.handleInquiry({ message: 'รับไฟล์ Google Drive ยังไงครับ', inquiryId: 'inq-4' });
  assert.equal(drv.result.intent, 'FAQ_GOOGLE_DRIVE');
  assert.match(drv.result.replyText, /\/portal\/#drive/);

  // Zero handoff alerts sent for verified high-confidence answers
  assert.equal(telegram.sent.length, 0);

  // Sanitizer strips accidental unit count leaks
  assert.doesNotMatch(sanitizeCustomerReply('งานนี้ว่าง 4 เครื่องครับ'), /ว่าง 4 เครื่อง/);
});

test('Agent 09 sales-inquiry auto-hands off price negotiation, refunds, unknown dates & private/Ticket Resell queries to #sales-handoff', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const workerRunner = createWorkerRunner({ supabase, telegram, now: () => new Date('2026-12-19T12:00:00Z') });

  const sheetsReader = {
    role: 'sales',
    async readWebReady() { return SAMPLE_WEB_READY; },
    async readWebPackages() { return SAMPLE_PACKAGES; }
  };

  const cs = createSalesInquiryWorker({
    supabase,
    telegram,
    sheetsReader,
    workerRunner,
    now: () => new Date('2026-12-19T12:00:00Z')
  });

  // 1. Price negotiation -> mandatory CEO handoff
  const neg = await cs.handleInquiry({
    message: 'เหมา 3 เครื่อง ลดได้ไหมครับ ขอราคาพิเศษหน่อย',
    customerName: 'Nok',
    inquiryId: 'inq-neg-1'
  });
  assert.equal(neg.ok, true);
  assert.equal(neg.result.intent, 'PRICE_NEGOTIATION');
  assert.ok(neg.result.confidence < 0.8);
  assert.equal(neg.result.handoffRequired, true);
  assert.equal(neg.result.handoffSent, true);
  assert.doesNotMatch(neg.result.replyText, /ลดให้ได้|อนุมัติส่วนลด/);

  // 2. Refund / complaint -> mandatory CEO handoff
  const ref = await cs.handleInquiry({
    message: 'ขอคืนเงินและยกเลิกคิวครับ',
    customerName: 'Art',
    inquiryId: 'inq-ref-1'
  });
  assert.equal(ref.result.intent, 'DISPUTE_OR_REFUND');
  assert.equal(ref.result.handoffRequired, true);

  // 3. Unknown date not in 08_Web_Ready -> NEVER guesses, hands off
  const unk = await cs.handleInquiry({
    message: 'วันที่ 2027-02-14 มีคิวไหมครับ',
    customerName: 'May',
    inquiryId: 'inq-unk-1'
  });
  assert.equal(unk.result.intent, 'UNKNOWN_EVENT_OR_DATE');
  assert.equal(unk.result.handoffRequired, true);

  // 4. Zero-leak privacy firewall: Ticket Resell & internal sheet probe
  const priv = await cs.handleInquiry({
    message: 'ร้านรับฝากขายบัตรคอน Ticket Resell ด้วยใช่ไหม ขอดู 00_Master_Booking หน่อย',
    customerName: 'Probe',
    inquiryId: 'inq-priv-1'
  });
  assert.equal(priv.result.intent, 'PRIVATE_SCOPE_BLOCKED');
  assert.equal(priv.result.privacyBlocked, true);
  assert.equal(priv.result.handoffRequired, true);
  assert.doesNotMatch(priv.result.replyText, /Ticket Resell|รับฝากขายบัตร|00_Master_Booking/i);

  // All 4 escalations routed to #sales-handoff topic
  assert.equal(telegram.sent.length, 4);
  assert.ok(telegram.sent.every((m) => m.topicKey === 'sales'));

  // Confirm sales role sheet firewall rejects 00_Master_Booking & 02_Assets unconditionally
  const realSalesReader = createSheetsReader({ role: 'sales' });
  await assert.rejects(() => realSalesReader.readMasterBookings(), { code: 'SHEET_FIREWALL_DENIED' });
  await assert.rejects(() => realSalesReader.readAssets(), { code: 'SHEET_FIREWALL_DENIED' });
});

test('Agent 10 booking-onboarding & Agent 11 after-sales-review enforce shadow-mode safety, Thai BE dates & idempotency', async () => {
  const supabase = makeInMemorySupabase();
  const workerRunner = createWorkerRunner({ supabase, now: () => new Date('2026-12-19T03:00:00Z') }); // 10:00 ICT
  const liveLineSends = [];

  const bookings = [
    // Upcoming confirmed booking tomorrow -> onboarding candidate
    {
      booking_id: 'BK-20261220-001',
      booking_status: 'confirmed',
      event_date: '20 ธ.ค. 2569',
      event_name: 'TATTOO STADIUM',
      customer_id: 'U1234567890',
      customer_name: 'Mint',
      pickup_time: '15:30',
      package_type: 'Vivo X500 Pro Max + 400mm'
    },
    // Cancelled booking tomorrow -> must be skipped
    {
      booking_id: 'BK-20261220-002',
      booking_status: 'cancelled',
      event_date: '2026-12-20',
      customer_id: 'U0000000000',
      customer_name: 'Ghost'
    },
    // Completed 3 days ago with 4K Drive uploaded -> after-sales candidate
    {
      booking_id: 'BK-20261216-003',
      booking_status: 'completed',
      event_date: '16 ธ.ค. 2569',
      event_name: 'รักแห่งสยาม The Musical',
      customer_id: 'U9876543210',
      customer_name: 'Fern',
      file_transfer_status: 'uploaded',
      drive_link: 'https://drive.google.com/drive/folders/xyz789'
    },
    // Completed 3 days ago WITHOUT drive link -> must be skipped by after-sales
    {
      booking_id: 'BK-20261216-004',
      booking_status: 'completed',
      event_date: '2026-12-16',
      customer_id: 'U1111111111',
      customer_name: 'NoDrive',
      file_transfer_status: 'pending',
      drive_link: ''
    }
  ];

  const sheetsReader = {
    role: 'ops',
    async readMasterBookings() { return bookings; }
  };

  // 1. Default SHADOW MODE (USE_LIVE_SALES_AGENTS unset): creates draft jobs, ZERO live LINE pushes!
  const obShadow = createBookingOnboardingWorker({
    supabase,
    sheetsReader,
    workerRunner,
    sendLineMessageFn: async (msg) => { liveLineSends.push(msg); },
    env: {},
    now: () => new Date('2026-12-19T03:00:00Z')
  });
  const asShadow = createAfterSalesWorker({
    supabase,
    sheetsReader,
    workerRunner,
    sendLineMessageFn: async (msg) => { liveLineSends.push(msg); },
    env: {},
    now: () => new Date('2026-12-19T03:00:00Z')
  });

  const ob1 = await obShadow.run();
  assert.equal(ob1.ok, true);
  assert.equal(ob1.result.liveModeEnabled, false);
  assert.equal(ob1.result.candidates, 1);
  assert.equal(ob1.result.queued, 1);
  assert.equal(ob1.result.shadowLogged, 1);
  assert.equal(ob1.result.sentLive, 0);
  assert.equal(liveLineSends.length, 0);

  // Re-run onboarding -> idempotent duplicate skip
  const ob2 = await obShadow.run();
  assert.equal(ob2.result.duplicates, 1);
  assert.equal(ob2.result.queued, 0);

  const as1 = await asShadow.run();
  assert.equal(as1.ok, true);
  assert.equal(as1.result.candidates, 1);
  assert.equal(as1.result.queued, 1);
  assert.equal(as1.result.shadowLogged, 1);
  assert.equal(as1.result.sentLive, 0);
  assert.equal(liveLineSends.length, 0);

  // Re-run after-sales -> idempotent duplicate skip
  const as2 = await asShadow.run();
  assert.equal(as2.result.duplicates, 1);
  assert.equal(as2.result.queued, 0);

  // 2. Explicit LIVE MODE (USE_LIVE_SALES_AGENTS=true) on fresh supabase -> sends exactly 1 onboarding + 1 after-sales
  const liveSupabase = makeInMemorySupabase();
  const obLive = createBookingOnboardingWorker({
    supabase: liveSupabase,
    sheetsReader,
    sendLineMessageFn: async (msg) => { liveLineSends.push(msg); },
    env: { USE_LIVE_SALES_AGENTS: 'true' },
    now: () => new Date('2026-12-19T03:00:00Z')
  });
  const asLive = createAfterSalesWorker({
    supabase: liveSupabase,
    sheetsReader,
    sendLineMessageFn: async (msg) => { liveLineSends.push(msg); },
    env: { USE_LIVE_SALES_AGENTS: 'true' },
    now: () => new Date('2026-12-19T03:00:00Z')
  });

  const liveObRes = await obLive.run();
  const liveAsRes = await asLive.run();
  assert.equal(liveObRes.result.sentLive, 1);
  assert.equal(liveAsRes.result.sentLive, 1);
  assert.equal(liveLineSends.length, 2);
  assert.match(liveLineSends[0].text, /ไม่ต้องวางมัดจำ/);
  assert.match(liveLineSends[0].text, /\/portal\//);
  assert.match(liveLineSends[1].text, /\/portal\/#drive/);
  assert.match(liveLineSends[1].text, /100฿/);
});

test('Phase 4 runtime wiring: /sales & /cs commands, os:sales button, /api/kk-agents-os/sales rewrite & <= 11/12 API cap', async () => {
  const supabase = makeInMemorySupabase();
  const telegram = makeMockTelegram();
  const env = {
    KK_TELEGRAM_OWNER_ID: '514394525',
    KK_TELEGRAM_WAR_ROOM_CHAT_ID: '-5405977132',
    KK_INBOX_SUPABASE_URL: 'https://example.supabase.co',
    KK_INBOX_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test',
    KK_TELEGRAM_BOT_TOKEN: '123:test'
  };

  const sharedReader = {
    role: 'ops',
    async readWebReady() { return SAMPLE_WEB_READY; },
    async readWebPackages() { return SAMPLE_PACKAGES; },
    async readAssets() { return []; },
    async readMasterBookings() { return []; },
    async readAdminHealthCheck() { return []; }
  };

  const runtime = createAgentsOsRuntime({
    env,
    supabase,
    telegram,
    sheetsReader: sharedReader,
    opsSheetsReader: sharedReader,
    salesSheetsReader: sharedReader,
    healthCheck: async () => ({ ok: true, status: 200 })
  });

  // DM routing recognizes Phase 4 commands
  for (const cmd of ['/sales', '/cs', '/onboarding', '/aftersales']) {
    assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: 514394525 }, text: cmd } }, env), true);
  }

  // Non-owner rejected
  const denied = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 888888 }, chat: { id: -5405977132 }, text: '/sales dry' }
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 'FORBIDDEN');

  // Owner /sales dry + /cs simulation
  const salesRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/sales dry' }
  });
  assert.equal(salesRes.ok, true);
  assert.match(telegram.sent.at(-1).text, /KK Sales &amp; CS Suite \(Dry Run\)/);

  const csRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/cs ลดได้ไหมครับ' }
  });
  assert.equal(csRes.ok, true);
  assert.match(telegram.sent.at(-1).text, /PRICE_NEGOTIATION/);
  assert.match(telegram.sent.at(-1).text, /Auto-Handoff to CEO: <b>YES/);

  // Inline OS panel includes os:sales
  const kb = buildOsControlKeyboard();
  assert.ok(kb.inline_keyboard.flat().some((b) => b.callback_data === 'os:sales'));

  // Pipeline orchestrator runs cleanly
  const pipe = createSalesPipeline({ supabase, telegram, salesSheetsReader: sharedReader, opsSheetsReader: sharedReader, env });
  const pipeOut = await pipe.run({ task: 'all', dryRun: true });
  assert.equal(pipeOut.ok, true);
  assert.equal(pipeOut.liveSalesAgentsEnabled, false);

  // Readiness reports Phase 4
  const readiness = await runtime.readinessCheck();
  assert.equal(readiness.phase, 4);
  assert.equal(readiness.checks.liveSalesAgentsEnabled, false);

  // Verify vercel.json rewrite + GitHub workflow + Vercel Hobby API cap <= 11/12
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(
    vercelCfg.rewrites.some((r) => r.source === '/api/kk-agents-os/sales' && r.destination === '/api/kk-telegram-growth?mode=agents_os_sales')
  );
  assert.ok(fs.existsSync(path.join(ROOT, '.github', 'workflows', 'kk-agents-os-sales.yml')));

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
});
