'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { validateFourBlockCaption, createManagerQcAgent } = require('../agents/control-plane/manager-qc');
const { discoverUpcomingEventLeads, createEventRadarWorker } = require('../agents/workers/growth/event-radar');
const { filterOpenPackagesForEvent, createMarketingStrategistWorker } = require('../agents/workers/growth/marketing-strategist');
const { createImageCompositorWorker } = require('../agents/workers/growth/image-compositor');
const { createXCopywriterWorker } = require('../agents/workers/growth/x-copywriter');
const { createXPublisherWorker, isModularXWorkersEnabled } = require('../agents/workers/growth/x-publisher');
const { createGrowthPipeline } = require('../agents/workers/growth/pipeline');
const { createWorkerRunner } = require('../agents/shared/worker-runner');
const { createSheetsReader } = require('../agents/shared/sheets-reader');
const { createAgentsOsRuntime, shouldRouteUpdateToAgentsOs } = require('../agents/control-plane/runtime');

const ROOT = path.join(__dirname, '..');

function makeFakePngBuffer(width = 1254, height = 1254) {
  const buf = Buffer.alloc(32);
  // PNG signature
  buf[0] = 0x89; buf[1] = 0x50; buf[2] = 0x4E; buf[3] = 0x47;
  buf[4] = 0x0D; buf[5] = 0x0A; buf[6] = 0x1A; buf[7] = 0x0A;
  // IHDR length & chunk type
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function createInMemorySupabase() {
  const jobs = new Map();
  const approvals = new Map();
  const heartbeats = new Map();
  const auditLogs = [];

  return {
    _state: { jobs, approvals, heartbeats, auditLogs },
    isConfigured: () => true,
    async enqueueJob({ idempotencyKey, jobType, ownerAgent, status = 'NEW', priority = 5, scheduledAt = null, payload = {}, maxRetries = 3 }) {
      for (const j of jobs.values()) {
        if (j.idempotency_key === idempotencyKey) return { inserted: false, job: j };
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
      return { inserted: true, job };
    },
    async getJobById(id) {
      return jobs.get(id) || null;
    },
    async listJobs({ status, ownerAgent, jobType, limit = 25 } = {}) {
      const list = Array.from(jobs.values()).filter(j => {
        if (status) {
          const allowed = Array.isArray(status) ? status : [status];
          if (!allowed.includes(j.status)) return false;
        }
        if (ownerAgent && j.owner_agent !== ownerAgent) return false;
        if (jobType && j.job_type !== jobType) return false;
        return true;
      });
      return list.slice(0, limit);
    },
    async updateJob(id, patch = {}) {
      const existing = jobs.get(id);
      if (!existing) return null;
      const updated = Object.assign({}, existing, patch, { updated_at: new Date().toISOString() });
      jobs.set(id, updated);
      return updated;
    },
    async createApproval({ jobId, requestedBy, approvalTier = 'TIER_1', summary }) {
      const id = crypto.randomUUID();
      const row = {
        id,
        job_id: jobId,
        requested_by: requestedBy,
        approval_tier: approvalTier,
        summary,
        decision: 'PENDING',
        created_at: new Date().toISOString()
      };
      approvals.set(id, row);
      return row;
    },
    async getApprovalById(id) {
      return approvals.get(id) || null;
    },
    async listPendingApprovals() {
      return Array.from(approvals.values()).filter(a => a.decision === 'PENDING');
    },
    async decideApproval(id, { decision, decidedBy, decisionNote = null }) {
      const row = approvals.get(id);
      if (!row) throw new Error('APPROVAL_NOT_FOUND');
      row.decision = decision;
      row.decided_by = decidedBy;
      row.decision_note = decisionNote;
      row.decided_at = new Date().toISOString();
      const job = jobs.get(row.job_id);
      if (job) {
        if (decision === 'APPROVED') job.status = 'APPROVED';
        if (decision === 'REJECTED') job.status = 'REJECTED';
        if (decision === 'EDITED') job.status = 'DRAFT_READY';
      }
      return { approval: row, job };
    },
    async getHeartbeat(name) {
      return heartbeats.get(name) || null;
    },
    async listHeartbeats() {
      return Array.from(heartbeats.values());
    },
    async upsertHeartbeat(row) {
      const prev = heartbeats.get(row.agent_name) || {};
      const next = Object.assign({}, prev, row);
      heartbeats.set(row.agent_name, next);
      return next;
    },
    async appendAuditLog(entry) {
      auditLogs.push(Object.assign({ id: auditLogs.length + 1, created_at: new Date().toISOString() }, entry));
      return auditLogs[auditLogs.length - 1];
    },
    async getSpendSummary() {
      return { period: 'today', total_calls: auditLogs.length, total_tokens_in: 0, total_tokens_out: 0, total_cost_usd: 0, by_agent: [] };
    }
  };
}

function createMockTelegram() {
  const sent = [];
  return {
    sent,
    isConfigured: () => true,
    async sendMessage(payload) {
      sent.push({ kind: 'message', ...payload });
      return { ok: true, result: { message_id: sent.length } };
    },
    async sendTopicMessage(topicKey, msgText, opts = {}) {
      sent.push({ kind: 'topic', topicKey, text: msgText, ...opts });
      return { ok: true, result: { message_id: sent.length } };
    },
    async answerCallbackQuery() {
      return { ok: true };
    }
  };
}

const VALID_4_BLOCK_CAPTION = [
  [
    '📱 KK Phone Rental | #เช่ามือถือ',
    '✨ งาน #BangkokLive2026',
    '📸 Vivo X500 Pro Max (200mm) 1,290฿',
    '25 ธ.ค. ✅ ว่าง'
  ].join('\n'),
  [
    '🔥 เตรียมไปมันส์กับ Bangkok Live ที่ Impact Arena!',
    'เก็บทุกโมเมนต์บนเวทีและช็อตโปรดแบบคมชัด 4K แม้อยู่แถวหลัง 🎤'
  ].join('\n'),
  [
    '👉 สำรองเครื่องสำหรับคืน 25 ธ.ค.: https://kk-phone-rental.vercel.app/',
    '💙 ฟอล X ร้าน ฟรีประกันเครื่องและไม่มีมัดจำ',
    '📱 รับ–คืนมือถือหน้างาน พร้อมสอนใช้งาน',
    '☁️ Google Drive ฟรี 30 วัน',
    '🎁 ลูกค้าใหม่ลด40 / ลูกค้าเก่ามีรีวิวลด100'
  ].join('\n'),
  '#BangkokLive2026 #เช่ามือถือถ่ายคอน #KKPhoneRental #VivoX500ProMax'
].join('\n\n');

test('manager-qc passes Gold-Standard 4-block caption and catches every policy violation fixture', () => {
  const ok = validateFourBlockCaption(VALID_4_BLOCK_CAPTION);
  assert.equal(ok.passed, true, JSON.stringify(ok.violations));
  assert.equal(ok.metrics.blockCount, 4);
  assert.equal(ok.metrics.hashtagCount, 4);

  // 1. Blank line inside Block 2 (splits into 5 blocks)
  const blankInBlock2 = VALID_4_BLOCK_CAPTION.replace(
    'ที่ Impact Arena!\nเก็บทุกโมเมนต์',
    'ที่ Impact Arena!\n\nเก็บทุกโมเมนต์'
  );
  const failBlank = validateFourBlockCaption(blankInBlock2);
  assert.equal(failBlank.passed, false);
  assert.ok(failBlank.violations.some(v => v.rule === 'NO_BLANK_LINE_IN_BLOCK_2'));

  // 2. Unit count exposure (Thai & English)
  const unitTh = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('25 ธ.ค. ✅ ว่าง', '25 ธ.ค. ว่าง 3 เครื่อง'));
  assert.equal(unitTh.passed, false);
  assert.ok(unitTh.violations.some(v => v.rule === 'ZERO_UNIT_COUNTS'));

  const unitEn = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('แม้อยู่แถวหลัง 🎤', 'only 2 phones left'));
  assert.equal(unitEn.passed, false);
  assert.ok(unitEn.violations.some(v => v.rule === 'ZERO_UNIT_COUNTS'));

  // 3. Ticket-buying CTA (Thai & English)
  const ticketTh = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('สำรองเครื่องสำหรับคืน', 'กดบัตรและซื้อบัตรคืน'));
  assert.equal(ticketTh.passed, false);
  assert.ok(ticketTh.violations.some(v => v.rule === 'NO_TICKET_BUYING_CTA'));

  const ticketEn = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('https://kk-phone-rental.vercel.app/', 'https://www.thaiticketmajor.com/concert/x'));
  assert.equal(ticketEn.passed, false);
  assert.ok(ticketEn.violations.some(v => v.rule === 'NO_TICKET_BUYING_CTA'));

  // 4. Hashtag count bounds (< 3 and > 5)
  const tooFewTags = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace(
    '#BangkokLive2026 #เช่ามือถือถ่ายคอน #KKPhoneRental #VivoX500ProMax',
    '#BangkokLive2026 #KKPhoneRental'
  ));
  assert.equal(tooFewTags.passed, false);
  assert.ok(tooFewTags.violations.some(v => v.rule === 'CLOSING_HASHTAGS_3_TO_5'));

  const tooManyTags = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace(
    '#BangkokLive2026 #เช่ามือถือถ่ายคอน #KKPhoneRental #VivoX500ProMax',
    '#Tag1 #Tag2 #Tag3 #Tag4 #Tag5 #Tag6'
  ));
  assert.equal(tooManyTags.passed, false);
  assert.ok(tooManyTags.violations.some(v => v.rule === 'CLOSING_HASHTAGS_3_TO_5'));

  // 5. Private data leaks (phone, booking ID, private sheet tab)
  const leakPhone = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('แถวหลัง 🎤', 'โทร 081-234-5678'));
  assert.equal(leakPhone.passed, false);
  assert.ok(leakPhone.violations.some(v => v.rule === 'ZERO_PRIVATE_DATA_LEAKS'));

  const leakBk = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('แถวหลัง 🎤', 'อ้างอิง BK-20261225-AB'));
  assert.equal(leakBk.passed, false);
  assert.ok(leakBk.violations.some(v => v.rule === 'ZERO_PRIVATE_DATA_LEAKS'));

  const leakSheet = validateFourBlockCaption(VALID_4_BLOCK_CAPTION.replace('แถวหลัง 🎤', 'จาก 00_Master_Booking'));
  assert.equal(leakSheet.passed, false);
  assert.ok(leakSheet.violations.some(v => v.rule === 'ZERO_PRIVATE_DATA_LEAKS'));
});

test('Phase 2 end-to-end pipeline runs NEW -> BRIEFED -> ASSET_READY -> DRAFT_READY -> PENDING_APPROVAL -> APPROVED -> PUBLISHED with shadow flag guard', async () => {
  const now = new Date('2026-12-19T10:00:00.000Z');
  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  const workerRunner = createWorkerRunner({ supabase, telegram, now: () => now });

  // Growth sheets reader strictly enforces public role (08_Web_Ready + 09_Web_Packages only)
  const growthReader = createSheetsReader({
    role: 'growth',
    coreReader: {
      async readValues({ sheet }) {
        if (sheet === '08_Web_Ready') {
          return [
            ['event_id', 'event_name', 'event_date_text', 'venue', 'poster_image_url', 'event_note', 'available_phone_count', 'available_lens_count', 'booking_status_for_web', 'action_for_web', 'line_message_template'],
            ['EVT-20261225-BKKLIVE', 'Bangkok Live Festival 2026', '2026-12-25', 'Impact Arena', 'https://drive.google.com/uc?id=poster1', '', '3', '2', 'AVAILABLE', 'BOOK', ''],
            ['EVT-20261220-CLOSED', 'Sold Out Show', '2026-12-20', 'Bitec', '', '', '0', '0', 'CLOSED', 'NONE', '']
          ];
        }
        if (sheet === '09_Web_Packages') {
          return [
            ['package_id', 'event_id', 'model_group', 'model_display', 'lens_group', 'lens_display', 'package_type', 'price', 'available_count', 'sort_order', 'status'],
            ['PKG-1', 'EVT-20261225-BKKLIVE', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max', 'ZEISS_2_35X', '200mm', 'phone_lens_bundle', '1290', '2', '10', 'AVAILABLE']
          ];
        }
        throw new Error(`Unexpected sheet: ${sheet}`);
      }
    }
  });

  // Verify sheet firewall blocks private booking sheet from growth role
  await assert.rejects(() => growthReader.readMasterBookings(), { code: 'SHEET_FIREWALL_DENIED' });

  // Verify 2027 X300 Pro retirement filter
  const filtered2027 = filterOpenPackagesForEvent([
    { event_id: 'E27', model_group: 'VIVO_X300_PRO', model_display: 'Vivo X300 Pro', price: 790, status: 'AVAILABLE' },
    { event_id: 'E27', model_group: 'VIVO_X500_PRO_MAX', model_display: 'Vivo X500 Pro Max', price: 1290, status: 'AVAILABLE' }
  ], 'E27', '2027-02-14');
  assert.equal(filtered2027.length, 1);
  assert.equal(filtered2027[0].model_group, 'VIVO_X500_PRO_MAX');

  const publishedCalls = [];
  const pipelineShadow = createGrowthPipeline({
    supabase,
    telegram,
    workerRunner,
    growthSheetsReader: growthReader,
    renderPromoCardPngFn: async () => makeFakePngBuffer(1254, 1254),
    publishToXFn: async (args) => {
      publishedCalls.push(args);
      return { id: '1899999999999', url: 'https://x.com/KK_PhoneRental/status/1899999999999' };
    },
    env: { USE_MODULAR_X_WORKERS: 'false' },
    now: () => now
  });

  // Run pipeline: NEW -> BRIEFED -> ASSET_READY -> DRAFT_READY -> PENDING_APPROVAL
  const run1 = await pipelineShadow.run({ maxJobs: 3, dryRun: false, useLlm: false, includePublish: true });
  assert.equal(run1.ok, true);
  assert.equal(run1.modularPublishEnabled, false);
  assert.equal(run1.stages.eventRadar.inserted, 1);
  assert.equal(run1.stages.marketingStrategist.processed, 1);
  assert.equal(run1.stages.imageCompositor.processed, 1);
  assert.equal(run1.stages.xCopywriter.processed, 1);
  assert.equal(run1.stages.managerQc.passed, 1);
  assert.equal(run1.stages.managerQc.failed, 0);
  assert.equal(publishedCalls.length, 0);

  // Confirm job is PENDING_APPROVAL and inline Approve/Edit/Reject card was dispatched to TG_TOPIC_APPROVALS
  const allJobs = Array.from(supabase._state.jobs.values());
  assert.equal(allJobs.length, 1);
  const job = allJobs[0];
  assert.equal(job.status, 'PENDING_APPROVAL');
  assert.equal(job.result.asset.width, 1254);
  assert.equal(job.result.asset.height, 1254);
  assert.equal(telegram.sent.length, 1);
  assert.equal(telegram.sent[0].topicKey, 'approvals');
  assert.ok(telegram.sent[0].replyMarkup.inline_keyboard[0][0].callback_data.startsWith('appr:ok:'));

  // Fail-closed: x-publisher refuses PENDING_APPROVAL job
  await assert.rejects(() => pipelineShadow.xPublisher.publishJob(job), {
    code: 'APPROVAL_REQUIRED_FOR_PUBLISH'
  });

  // CEO clicks Approve -> job transitions to APPROVED
  const pendingApprovals = await supabase.listPendingApprovals();
  assert.equal(pendingApprovals.length, 1);
  await supabase.decideApproval(pendingApprovals[0].id, { decision: 'APPROVED', decidedBy: '514394525' });
  assert.equal((await supabase.getJobById(job.id)).status, 'APPROVED');

  // With USE_MODULAR_X_WORKERS=false (shadow mode), x-publisher does NOT publish to X
  const shadowPub = await pipelineShadow.xPublisher.run();
  assert.equal(shadowPub.result.shadowSkipped, 1);
  assert.equal(shadowPub.result.published, 0);
  assert.equal(publishedCalls.length, 0);
  assert.equal((await supabase.getJobById(job.id)).status, 'APPROVED');

  // With USE_MODULAR_X_WORKERS=true, x-publisher publishes approved job to X and marks PUBLISHED
  const activePublisher = createXPublisherWorker({
    supabase,
    telegram,
    workerRunner,
    renderPromoCardPngFn: async () => makeFakePngBuffer(1254, 1254),
    publishToXFn: async (args) => {
      publishedCalls.push(args);
      return { id: '1899999999999', url: 'https://x.com/KK_PhoneRental/status/1899999999999' };
    },
    env: { USE_MODULAR_X_WORKERS: 'true' },
    now: () => now
  });

  const livePub = await activePublisher.run();
  assert.equal(livePub.result.published, 1);
  assert.equal(publishedCalls.length, 1);
  const finalJob = await supabase.getJobById(job.id);
  assert.equal(finalJob.status, 'PUBLISHED');
  assert.equal(finalJob.result.publish.x_post_id, '1899999999999');
});

test('Telegram /growth and /approvals commands route cleanly to Phase 2 runtime with zero extra API slots', async () => {
  const env = {
    KK_OWNER_TELEGRAM_CHAT_ID: '-5405977132',
    KK_TELEGRAM_OWNER_ID: '514394525',
    KK_TELEGRAM_BOT_TOKEN: 'bot-token'
  };

  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: -5405977132 }, text: '/growth dry' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: -5405977132 }, text: '/approvals' } }, env), true);

  const supabase = createInMemorySupabase();
  const telegram = createMockTelegram();
  const runtime = createAgentsOsRuntime({
    env,
    supabase,
    telegram,
    llmRouter: { availableProviders: () => [] },
    growthSheetsReader: {
      readWebReady: async () => [],
      readWebPackages: async () => []
    },
    sheetsReader: {
      readWebReady: async () => [],
      readMasterBookings: async () => [],
      readAdminHealthCheck: async () => []
    },
    healthCheck: async () => ({ ok: true })
  });

  const growthRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/growth dry' }
  });
  assert.equal(growthRes.ok, true);
  assert.match(telegram.sent[0].text, /KK Growth Pipeline \(Dry Run\)/);

  const apprRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/approvals' }
  });
  assert.equal(apprRes.ok, true);
  assert.match(telegram.sent[1].text, /Pending Approvals/);

  const readiness = await runtime.readinessCheck();
  assert.equal(readiness.phase, 2);
  assert.equal(readiness.checks.modularXWorkersEnabled, false);
  assert.equal(isModularXWorkersEnabled({ USE_MODULAR_X_WORKERS: 'true' }), true);

  // Confirm Vercel Hobby API budget remains strictly <= 11/12 (zero new API slots added by Phase 2)
  const rootApiJs = fs.readdirSync(path.join(ROOT, 'api')).filter(f => f.endsWith('.js'));
  assert.ok(rootApiJs.length <= 10);
});

test('LLM Router auto-discovers live Gemini model on 404, Copilot falls back cleanly in Thai, and OS inline buttons + /groth alias work', async () => {
  const { createLlmRouter } = require('../agents/shared/llm-router');
  const { createCopilotAgent } = require('../agents/control-plane/copilot-agent');

  // 1. Gemini 404 deprecation triggers automatic /v1beta/models discovery and succeeds
  const calledUrls = [];
  const mockFetch = async (url) => {
    calledUrls.push(String(url));
    if (String(url).includes('/v1beta/models?key=')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            models: [
              { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
              { name: 'models/gemini-4.0-flash', supportedGenerationMethods: ['generateContent'] }
            ]
          };
        }
      };
    }
    if (String(url).includes('models/gemini-4.0-flash:generateContent')) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            candidates: [{ content: { parts: [{ text: '**สรุปคิวเช่าสัปดาห์หน้า**: มี 1 คิว (25 ธ.ค.)' }] } }],
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25 }
          });
        }
      };
    }
    return {
      ok: false,
      status: 404,
      async text() {
        return JSON.stringify({ error: { code: 404, message: 'This model is no longer available to new users.' } });
      }
    };
  };

  const router = createLlmRouter({ env: { GEMINI_API_KEY: 'test-key' }, fetchImpl: mockFetch });
  const gen = await router.generate({ tier: 'reasoning', userPrompt: 'test' });
  assert.equal(gen.provider, 'gemini');
  assert.equal(gen.modelUsed, 'gemini-4.0-flash');
  assert.match(gen.text, /สรุปคิวเช่าสัปดาห์หน้า/);
  assert.ok(calledUrls.some(u => u.includes('/v1beta/models?key=')));

  // 2. Copilot falls back gracefully in Thai with real upcoming bookings if LLM fails (zero raw JSON dump)
  const supabase = createInMemorySupabase();
  const copilotFailingLlm = createCopilotAgent({
    supabase,
    llmRouter: {
      availableProviders: () => ['gemini'],
      async generate() {
        throw Object.assign(new Error('Gemini HTTP 503'), { code: 'LLM_GEMINI_HTTP_ERROR', status: 503 });
      }
    },
    sheetsReader: {
      readWebReady: async () => [
        { event_id: 'EVT-OLD', event_name: 'Old Concert', event_date_text: '2025-01-01', booking_status_for_web: 'CLOSED' },
        { event_id: 'EVT-NEXT', event_name: 'Bangkok Live 2026', event_date_text: '2026-12-25', booking_status_for_web: 'AVAILABLE', available_phone_count: '3' }
      ],
      readMasterBookings: async () => [
        { booking_id: 'BK-OLD', booking_status: 'completed', event_name: 'Old Show', event_date: '2025-01-01', return_status: 'complete', payment_status: 'paid' },
        { booking_id: 'BK-NEXT', booking_status: 'confirmed', event_name: 'Bangkok Live 2026', event_date: '2026-12-25', return_status: '', payment_status: 'paid', customer_phone: '089-999-9999' }
      ]
    },
    healthCheck: async () => ({ ok: true }),
    now: () => new Date('2026-12-19T10:00:00.000Z')
  });

  const fallbackRes = await copilotFailingLlm.answer({ question: 'สรุปคิวเช่าอาทิดหน้า' });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.usedLlm, false);
  assert.match(fallbackRes.replyText, /Bangkok Live 2026/);
  assert.match(fallbackRes.replyText, /โหมด AI ขัดข้องชั่วคราว/);
  assert.doesNotMatch(fallbackRes.replyText, /089-999-9999/);
  assert.doesNotMatch(fallbackRes.replyText, /"error":/);

  // 3. Typo alias /groth dry + os:* inline control buttons work in owner group (-5405977132)
  const env = {
    KK_OWNER_TELEGRAM_CHAT_ID: '-5405977132',
    KK_TELEGRAM_OWNER_ID: '514394525',
    KK_TELEGRAM_BOT_TOKEN: 'bot-token'
  };
  assert.equal(shouldRouteUpdateToAgentsOs({ message: { chat: { id: -5405977132 }, text: '/groth dry' } }, env), true);
  assert.equal(shouldRouteUpdateToAgentsOs({ callback_query: { data: 'os:ask_week' } }, env), true);

  const telegram = createMockTelegram();
  const runtime = createAgentsOsRuntime({
    env,
    supabase,
    telegram,
    llmRouter: router,
    growthSheetsReader: { readWebReady: async () => [], readWebPackages: async () => [] },
    sheetsReader: { readWebReady: async () => [], readMasterBookings: async () => [], readAdminHealthCheck: async () => [] },
    healthCheck: async () => ({ ok: true })
  });

  const grothRes = await runtime.telegramRouter.handleUpdate({
    message: { from: { id: 514394525 }, chat: { id: -5405977132 }, text: '/groth dry' }
  });
  assert.equal(grothRes.ok, true);
  assert.match(telegram.sent[0].text, /KK Growth Pipeline \(Dry Run\)/);

  const osBtnRes = await runtime.telegramRouter.handleUpdate({
    callback_query: {
      id: 'cb-os-1',
      from: { id: 514394525 },
      data: 'os:status',
      message: { chat: { id: -5405977132 } }
    }
  });
  assert.equal(osBtnRes.ok, true);
  assert.ok(telegram.sent[1].replyMarkup && Array.isArray(telegram.sent[1].replyMarkup.inline_keyboard));

  const askBtnRes = await runtime.telegramRouter.handleUpdate({
    callback_query: {
      id: 'cb-os-2',
      from: { id: 514394525 },
      data: 'os:ask_week',
      message: { chat: { id: -5405977132 } }
    }
  });
  assert.equal(askBtnRes.ok, true);
  assert.match(telegram.sent[2].text, /<b>สรุปคิวเช่าสัปดาห์หน้า<\/b>/);
});
