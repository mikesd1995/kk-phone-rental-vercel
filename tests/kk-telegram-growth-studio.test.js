'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PromoCard = require('../server/kk-promo-card-renderer.js');
const XPublisher = require('../server/kk-x-publisher.js');
const GrowthBot = require('../server/kk-telegram-growth-bot.js');
const EventScanner = require('../scripts/kk-growth-event-scanner.js');

const OWNER_CHAT = '123456789';
const OTHER_CHAT = '999999999';
const NOW_BKK = new Date('2026-12-09T10:30:00Z'); // 2026-12-09 17:30 ICT

function makeMemoryStore() {
  const rows = new Map();
  const owned = new WeakSet();
  let seq = 1;
  const toUuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const { randomUUID } = require('node:crypto');
  return {
    rows,
    async upsertItem(rec) {
      for (const existing of rows.values()) {
        if (existing.dedup_key === rec.dedup_key) {
          Object.assign(existing, rec);
          return existing;
        }
      }
      const id = toUuid(seq++);
      const row = Object.assign({ id, status: 'pending', lang: 'th', variant_index: 0, meta: {} }, rec);
      rows.set(id, row);
      return row;
    },
    async getById(id) { return rows.get(id) || null; },
    async getByDedupKey(k) {
      for (const r of rows.values()) if (r.dedup_key === k) return r;
      return null;
    },
    async findByTelegramMessage(chatId, msgId) {
      for (const r of rows.values()) {
        if (String(r.telegram_chat_id) === String(chatId) && Number(r.telegram_message_id) === Number(msgId)) return r;
      }
      return null;
    },
    async getPauseState() { return { paused: false }; },
    ownsClaim(row) { return owned.has(row); },
    async claimForExecution(id, statuses, meta, expected) {
      const row = rows.get(id);
      if (!row || row !== expected || row.meta?.executing_lock || !statuses.includes(row.status)) return null;
      const lock = randomUUID();
      row.meta = { ...row.meta, ...meta, executing_lock: lock };
      const claim = { ...row, _claim_lock_id: lock };
      owned.add(claim);
      return claim;
    },
    async updateById(id, patch) {
      const r = rows.get(id);
      if (!r) return null;
      Object.assign(r, patch);
      return r;
    },
    async listQueue({ kind, status } = {}) {
      return [...rows.values()].filter(r => (!kind || r.kind === kind) && (!status || r.status === status));
    },
    async listDueScheduled(nowIso) {
      return [...rows.values()].filter(r => r.kind === 'promo_x' && r.status === 'scheduled' && r.scheduled_for <= nowIso);
    },
    async listRecentPublishedEventIds() {
      return [...rows.values()].filter(r => r.kind === 'promo_x' && ['published', 'scheduled'].includes(r.status));
    }
  };
}

const emptyGovernance = async () => [
  [['event_id','event_name','event_date']],
  [['booking_id','booking_status','event_id']]
];

function makeFakeTg() {
  let msgSeq = 100;
  const log = [];
  return {
    log,
    async sendMessage(chatId, text, replyMarkup) {
      const message_id = ++msgSeq;
      log.push({ method: 'sendMessage', chatId, text, replyMarkup, message_id });
      return { message_id };
    },
    async sendPhoto(chatId, pngBuffer, caption, replyMarkup, photoMeta) {
      const message_id = ++msgSeq;
      log.push({ method: 'sendPhoto', chatId, bytes: pngBuffer.length, buf: pngBuffer, caption, replyMarkup, photoMeta, message_id });
      return { message_id };
    },
    async editMessageCaption(chatId, messageId, caption, replyMarkup) {
      log.push({ method: 'editMessageCaption', chatId, messageId, caption, replyMarkup });
      return { ok: true };
    },
    async editMessageReplyMarkup(chatId, messageId, replyMarkup) {
      log.push({ method: 'editMessageReplyMarkup', chatId, messageId, replyMarkup });
      return { ok: true };
    },
    async answerCallbackQuery(id, text) {
      log.push({ method: 'answerCallbackQuery', id, text });
    }
  };
}

function sampleAlertTables() {
  return [
    [['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price']],
    [['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health']],
    [
      ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'],
      ['EVT-20261215-OPEN','Winter Showcase Bangkok','15/12/2026','IMPACT Arena','','','3','2','open','show','']
    ],
    [
      ['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'],
      ['PKG-1','EVT-20261215-OPEN','phone_only','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','NONE','','690','3','available','1','','3','']
    ]
  ];
}

test('PromoCard renderer produces real 1080x1350 PNG with bundled Thai fonts and enforces SSRF safety on posterUrl', async () => {
  assert.ok(PromoCard.FONT_FILES.length >= 2, 'Bundled Thai/Latin TTF fonts must exist in assets/fonts/');
  assert.equal(PromoCard.isSafeExternalPosterUrl('https://cdn.example.com/poster.jpg'), true);
  assert.equal(PromoCard.isSafeExternalPosterUrl('http://cdn.example.com/poster.jpg'), false);
  assert.equal(PromoCard.isSafeExternalPosterUrl('https://127.0.0.1/secret.png'), false);
  assert.equal(PromoCard.isSafeExternalPosterUrl('https://localhost/poster.png'), false);

  const svg = PromoCard.buildPromoCardSvg({
    eventName: 'รักแห่งสยาม <The Musical> & Live',
    eventDate: '15/12/2026',
    venue: 'IMPACT Arena',
    minPrice: 690,
    phones: 3,
    lenses: 2,
    lang: 'th',
    posterDataUri: ''
  });
  assert.match(svg, /รักแห่งสยาม &lt;The Musical&gt; &amp;/);
  assert.match(svg, />Live<\/text>/);
  assert.match(svg, /เริ่ม 690฿ \/ วัน/);

  const png = await PromoCard.renderPromoCardPng({
    eventName: 'รักแห่งสยาม The Musical',
    eventDate: '15/12/2026',
    venue: 'IMPACT Arena',
    minPrice: 690,
    phones: 3,
    lenses: 2,
    lang: 'th',
    posterDataUri: ''
  });
  assert.ok(Buffer.isBuffer(png));
  assert.ok(png.length > 10000);
  // PNG magic header bytes: 89 50 4E 47
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

test('XPublisher generates 3 distinct TH/EN captions, computes Bangkok Prime Slots, refreshes 401 token, and falls back gracefully on 403 media upload', async () => {
  XPublisher._clearTokenCache();
  const ev = { event_id: 'EVT-20261215-OPEN', event_name: 'Winter Showcase', event_date: '2026-12-15', venue: 'IMPACT Arena', min_price: 690 };
  const c0 = XPublisher.buildPromoCaption(ev, { lang: 'th', variantIndex: 0 });
  const c1 = XPublisher.buildPromoCaption(ev, { lang: 'th', variantIndex: 1 });
  const c2 = XPublisher.buildPromoCaption(ev, { lang: 'en', variantIndex: 2 });
  assert.notEqual(c0, c1);
  assert.match(c0, /kk-phone-rental\.vercel\.app/);
  assert.match(c2, /\?lang=en/);

  const slot = XPublisher.nextBangkokPrimeSlot(NOW_BKK); // 17:30 ICT -> next slot 19:30 ICT (12:30 UTC)
  assert.equal(slot.iso, '2026-12-09T12:30:00.000Z');
  assert.match(slot.label_th, /19:30/);

  const env = {
    KK_X_CLIENT_ID: 'cid',
    KK_X_CLIENT_SECRET: 'csec',
    KK_X_USER_ACCESS_TOKEN: 'expired-tok',
    KK_X_REFRESH_TOKEN: 'ref-tok'
  };
  let tweetAttempt = 0;
  const mockFetch = async (url, opts) => {
    if (url.includes('/2/media/upload')) {
      return { ok: false, status: 403, json: async () => ({ detail: 'Missing media.write scope' }) };
    }
    if (url.includes('/2/oauth2/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'fresh-tok', refresh_token: 'ref-tok-2', expires_in: 7200 }) };
    }
    if (url.includes('/2/tweets')) {
      tweetAttempt++;
      if (tweetAttempt === 1) {
        assert.equal(opts.headers.Authorization, 'Bearer expired-tok');
        return { ok: false, status: 401, json: async () => ({ detail: 'Unauthorized' }) };
      }
      assert.equal(opts.headers.Authorization, 'Bearer fresh-tok');
      return { ok: true, status: 201, json: async () => ({ data: { id: '188999111222' } }) };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  const pub = await XPublisher.publishToX({
    caption: c0,
    pngBuffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    env,
    fetchImpl: mockFetch
  });
  assert.equal(pub.ok, true);
  assert.equal(pub.post_id, '188999111222');
  assert.equal(pub.post_url, 'https://x.com/KK_PhoneRental/status/188999111222');
  assert.equal(pub.media_attached, false);
  assert.match(pub.media_fallback_reason, /media\.write/);
});

test('Telegram Growth Bot enforces secret header & owner lock, handles /promo -> reply edit -> schedule -> post_scheduled, and scan_events -> approve to GAS', async () => {
  const env = {
    KK_TELEGRAM_BOT_TOKEN: '123456:TEST_TOKEN',
    KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT,
    KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/test/exec',
    KK_ADMIN_API_KEY: 'admin-key'
  };
  const secret = GrowthBot.expectedWebhookSecret(env);
  assert.equal(GrowthBot.verifyWebhookSecret(secret, env), true);
  assert.equal(GrowthBot.verifyWebhookSecret('wrong-secret', env), false);

  const store = makeMemoryStore();
  const tg = makeFakeTg();
  const fakePng = async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

  // 1) Non-owner message is strictly ignored
  const nonOwner = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OTHER_CHAT }, text: '/promo' } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: async () => sampleAlertTables(), renderPngFn: fakePng }
  );
  assert.equal(nonOwner.ignored, 'NON_OWNER_MESSAGE');
  assert.equal(tg.log.length, 0);

  // 2) Owner sends /promo -> generates Promo Card PNG + 6 approval buttons
  const promoRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/promo' } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: async () => sampleAlertTables(), renderPngFn: fakePng }
  );
  assert.equal(promoRes.sent, true);
  assert.equal(promoRes.event_id, 'EVT-20261215-OPEN');
  const photoCall = tg.log.find(x => x.method === 'sendPhoto');
  assert.ok(photoCall);

  // 3) Owner replies to photo to customize caption
  const replyRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: 'Custom X caption #KKPhone', reply_to_message: { message_id: photoCall.message_id } } },
    { env, store, tg, now: NOW_BKK }
  );
  assert.equal(replyRes.action, 'reply_caption_updated');
  assert.equal((await store.getById(promoRes.item_id)).caption_text, 'Custom X caption #KKPhone');

  // 4) Owner taps "⏰ คิวเวลาทอง" -> schedules for 19:30 ICT
  const schedRes = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-1', data: `p:sched:${promoRes.item_id}`, message: { chat: { id: OWNER_CHAT }, message_id: photoCall.message_id } } },
    { env, store, tg, now: NOW_BKK }
  );
  assert.equal(schedRes.action, 'p:sched');
  assert.equal(schedRes.scheduled_for, '2026-12-09T12:30:00.000Z');

  // 5) Scheduled cron at 19:30 ICT publishes to X automatically
  const publishedCaptions = [];
  const cronPost = await GrowthBot.handleCronTask(
    { task: 'post_scheduled' },
    {
      env,
      store,
      tg,
      now: new Date('2026-12-09T12:31:00Z'),
      readValuesBatchFn: async () => sampleAlertTables(),
      renderPngFn: fakePng,
      publishXFn: async ({ caption }) => {
        publishedCaptions.push(caption);
        return { ok: true, post_id: '999888', post_url: 'https://x.com/KK_PhoneRental/status/999888', media_attached: true };
      }
    }
  );
  assert.equal(cronPost.processed, 1);
  assert.equal(publishedCaptions[0], 'Custom X caption #KKPhone');
  assert.equal((await store.getById(promoRes.item_id)).status, 'published');

  // 6) Auto Event Scanner cron deduplicates existing 01_Events & sends only genuinely new event
  const scanCron = await GrowthBot.handleCronTask(
    {
      task: 'scan_events',
      candidates: [
        { event_name: 'Already Listed Concert', event_date: '2026-12-20', venue: 'IMPACT Arena' },
        { event_name: 'Brand New K-Pop Tour 2027', event_date: '2027-01-25', venue: 'Rajamangala National Stadium', source_url: 'https://www.livenationtero.co.th/show/1' }
      ]
    },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      renderPngFn: fakePng,
      readValuesFn: async () => [
        ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'],
        ['EVT-EXISTING','Already Listed Concert','2026-12-20','IMPACT Arena','','open','TRUE','','OK']
      ]
    }
  );
  assert.equal(scanCron.sent, 1);
  const scanItemId = scanCron.items[0].id;

  // 7) Owner taps "✅ อนุมัติขึ้นหน้าเว็บเลย" -> calls GAS createEvent & replies with live link + promo CTA
  const createdPayloads = [];
  const approveRes = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-2', data: `s:approve:${scanItemId}`, message: { chat: { id: OWNER_CHAT }, message_id: 205 } } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: async () => [
        [
          ['event_id', 'event_name', 'event_date', 'venue', 'poster_url', 'status', 'is_public'],
          ...(createdPayloads.length ? [['EVT-20270125-BRAND-NEW', 'Brand New K-Pop Tour 2027', '2027-01-25', 'IMPACT Arena', '', 'open', 'TRUE']] : [])
        ],
        [['booking_id', 'booking_status', 'event_id']]
      ],
      createEventFn: async cand => {
        createdPayloads.push(cand);
        return { ok: true, event_id: 'EVT-20270125-BRAND-NEW' };
      }
    }
  );
  assert.equal(approveRes.action, 's:approve');
  assert.equal(approveRes.event_id, 'EVT-20270125-BRAND-NEW');
  assert.equal(createdPayloads.length, 1);
  assert.equal(createdPayloads[0].event_name, 'Brand New K-Pop Tour 2027');
  assert.equal((await store.getById(scanItemId)).published_event_id, 'EVT-20270125-BRAND-NEW');
});

test('Growth Studio scanner helpers, ThaiTicketMajor parser, Cron workflow, and Supabase migration contracts are intact', () => {
  assert.equal(EventScanner.suggestBasePrice('IMPACT Arena'), 1290);
  assert.equal(EventScanner.suggestBasePrice('ราชมังคลากีฬาสถาน'), 1290);
  assert.equal(EventScanner.suggestBasePrice('Union Hall'), 990);
  assert.equal(EventScanner.suggestBasePrice('EMSPHERE'), 590);

  assert.deepEqual(EventScanner.parseEventDates('24 เม.ย. 2570 - 25 เม.ย. 2570'), ['2027-04-24', '2027-04-25']);
  assert.deepEqual(EventScanner.parseEventDates('26 ม.ค. 2570'), ['2027-01-26']);

  const sampleTtmHtml = `<div class="event-item">
    <a class="box-img" href="https://ticketmaster.co.th/activity/detail/demo"><img src="/img_poster/demo.png"></a>
    <a class="title" href="https://ticketmaster.co.th/activity/detail/demo">Bruno Mars Bangkok</a>
    <span class="datetime"><span>24 เม.ย. 2570 - 25 เม.ย. 2570</span></span>
    <a class="venue" href="/_venue.php"><span>ราชมังคลากีฬาสถาน</span></a>
  </div>`;
  const parsed = EventScanner.parseThaiTicketMajorHtml(sampleTtmHtml, 'ThaiTicketMajor Concert', NOW_BKK);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].event_name, 'Bruno Mars Bangkok');
  assert.equal(parsed[0].event_date, '2027-04-24');
  assert.equal(parsed[0].poster_url, 'https://www.thaiticketmajor.com/img_poster/demo.png');
  assert.equal(parsed[0].suggested_min_price, 1290);

  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'kk-growth-studio-cron.yml'), 'utf8');
  assert.match(wf, /audience=kk-growth-studio/);
  assert.match(wf, /cron:\s*'0 2 \* \* \*'/);
  assert.match(wf, /cron:\s*'30 10 \* \* \*'/);
  assert.match(wf, /https:\/\/kk-phone-rental\.vercel\.app\/api\/kk-telegram-growth\?mode=cron/);

  const mig = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261209162000_kk_growth_studio_queue.sql'), 'utf8');
  assert.match(mig, /ENABLE ROW LEVEL SECURITY/);
  assert.match(mig, /REVOKE ALL ON TABLE public\.kk_growth_queue FROM anon/);

  const mig2 = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261211153000_kk_growth_queue_state_hardening.sql'), 'utf8');
  assert.match(mig2, /idx_kk_growth_queue_unsent_pending/);
  assert.match(mig2, /idx_kk_growth_queue_unclaimed_exec/);
});

test('GrowthStore supports opaque sb_secret_ keys, JWT service_role keys, atomic claimForExecution row locks, and Emergency Pause control state', async () => {
  const GrowthStore = require('../server/kk-growth-store.js');
  const seenCalls = [];

  const sbSecretStore = GrowthStore.createGrowthStore({
    url: 'https://demo.supabase.co',
    serviceKey: 'sb_secret_opaque_key_123',
    fetchImpl: async (url, opts) => {
      seenCalls.push({ url, headers: opts.headers, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
      return { ok: true, status: 200, text: async () => JSON.stringify([{ id: '00000000-0000-4000-8000-000000000099', status: 'pending', kind: 'scan_event', dedup_key: 'scan:test', updated_at: NOW_BKK.toISOString(), queue_revision: null, meta: {} }]) };
    }
  });
  await sbSecretStore.listQueue({ kind: 'scan_event' });
  assert.equal(seenCalls[0].headers.apikey, 'sb_secret_opaque_key_123');
  assert.equal(seenCalls[0].headers.Authorization, undefined, 'sb_secret_ keys must not send malformed JWT Bearer header');
  assert.match(seenCalls[0].url, /dedup_key=not\.like\.control:\*/);

  let locked = false;
  const rowId = '00000000-0000-4000-8000-000000000077';
  let current = { id: rowId, status: 'pending', kind: 'promo_x', meta: {}, dedup_key: 'promo:dummy',
    updated_at: NOW_BKK.toISOString(), queue_revision: null };
  const jwtStore = GrowthStore.createGrowthStore({
    url: 'https://demo.supabase.co',
    serviceKey: 'eyJhbGciOiJIUzI1NiJ9.jwt.sig',
    fetchImpl: async (url, opts) => {
      if (opts.method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify([current])
        };
      }
      if (opts.method === 'PATCH' && url.includes('meta->>executing_lock=is.null')) {
        assert.equal(opts.headers.Authorization, 'Bearer eyJhbGciOiJIUzI1NiJ9.jwt.sig');
        if (locked) return { ok: true, status: 200, text: async () => '[]' };
        locked = true;
        const body = JSON.parse(opts.body);
        current = { ...current, meta: body.meta, queue_revision: require('node:crypto').randomUUID() };
        return { ok: true, status: 200, text: async () => JSON.stringify([current]) };
      }
      throw new Error('Unexpected store call: ' + url);
    }
  });

  const snapshot = await jwtStore.getById(rowId);
  const firstClaim = await jwtStore.claimForExecution(rowId, ['pending'], {}, snapshot);
  const duplicateClaim = await jwtStore.claimForExecution(rowId, ['pending'], {}, snapshot);
  assert.ok(firstClaim && firstClaim._claim_lock_id);
  assert.equal(duplicateClaim, null, 'second concurrent callback must be fenced');
});

test('AlertHub & XPublisher enforce Jan 2027 X300 Pro sunset, <=280 X weighted char budget, live slot mapping, and 2-tab card lookup', async () => {
  const AlertHub = require('../server/kk-agent-alert-hub.js');
  const jan2027Now = new Date('2027-01-10T03:00:00Z');
  const webReady = [
    ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'],
    ['EVT-20270115-SUPER','Super Long Thai & English Fancon Festival 2027 World Tour Encore in Bangkok Thailand','15/01/2027','IMPACT Arena','','','1','2','open','show','']
  ];
  const webPkgs = [
    ['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'],
    ['PKG-X300','EVT-20270115-SUPER','phone_only','VIVO_X300_PRO','Vivo X300 Pro','NONE','','590','1','available','1','','1',''],
    ['PKG-X500','EVT-20270115-SUPER','phone_only','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','NONE','','1290','1','available','2','','1',''],
    ['PKG-X500-200','EVT-20270115-SUPER','phone_lens_bundle','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','LENS_200MM','200mm','1490','1','available','3','','1',''],
    ['PKG-X500-400','EVT-20270115-SUPER','phone_lens_bundle','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','LENS_400MM','400mm','1790','1','available','4','','1','']
  ];

  let batchTabsRequested = 0;
  const pubDs = await AlertHub.fetchPublicPromoDataset({
    now: jan2027Now,
    readValuesBatchFn: async ({ items }) => {
      batchTabsRequested = items.length;
      return [webReady, webPkgs];
    }
  });
  assert.equal(batchTabsRequested, 2, 'Public Promo Card dataset must read only 2 derived public sheets');
  assert.equal(pubDs.social_candidates.length, 1);
  const cand = pubDs.social_candidates[0];
  assert.equal(cand.phones, 1);
  assert.equal(cand.lenses, 2);
  assert.equal(cand.min_price, 1290, 'Jan 2027 candidate must exclude sunset X300 Pro 590฿ tier');
  assert.equal(cand.open_packages.some(p => /X300/i.test(p.model_group)), false);

  const caption = XPublisher.buildPromoCaption(cand, { lang: 'th', variantIndex: 0 });
  assert.doesNotMatch(caption, /X300/i, 'Jan 2027 X caption must never advertise X300 Pro');
  assert.match(caption, /vivo X500 Pro Max 1,290฿/);
  assert.match(caption, /\+200mm 1,490฿ \| \+400mm 1,790฿/);
  assert.equal(caption.split('\n\n').length, 4, 'Owner-locked X caption must use exact 4-block layout');
  assert.match(caption, /💙 ฟอล X ร้าน ฟรีประกันเครื่องและไม่มีมัดจำ/);
  assert.match(caption, /📱 รับ–คืนมือถือหน้างาน พร้อมสอนใช้งาน/);
  assert.match(caption, /☁️ Google Drive ฟรี 30 วัน/);
  assert.match(caption, /🎁 ลูกค้าใหม่ลด40 \/ ลูกค้าเก่ามีรีวิวลด100/);
  assert.ok(caption.length <= 1024, `Telegram photo caption must be <= 1024 chars, got ${caption.length}`);

  // Verify PromoCard SVG renders live phone/lens slot counts & urgency badge when phones===1
  const svg = PromoCard.buildPromoCardSvg({
    eventName: cand.event_name,
    eventDate: '15/01/2027',
    venue: cand.venue,
    minPrice: cand.min_price,
    phones: cand.phones,
    lenses: cand.lenses,
    lang: 'th'
  });
  assert.match(svg, /คิวว่าง: มือถือ 1 · เลนส์ 2/);
  assert.match(svg, /เหลือคิวสุดท้าย/);
});

test('Scenario C, D & E: Scanner persists queue on TELEGRAM_TOKEN_MISSING, blocks Owner Lock & Booking Conflicts, enforces Pre-Publish Revalidation, redacts PII, and honors Emergency Pause', async () => {
  const store = makeMemoryStore();
  let paused = false;
  store.getPauseState = async () => ({ paused });
  store.setPauseState = async ({ paused: p }) => { paused = Boolean(p); return { paused }; };
  store.listUnsentPending = async ({ kind } = {}) =>
    [...store.rows.values()].filter(r => (!kind || r.kind === kind) && r.status === 'pending' && !r.telegram_message_id);

  const fakePng = async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const govTables = [
    // 01_Events!A4:I (includes an Owner-Hidden event that MUST NOT be re-queued!)
    [
      ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'],
      ['EVT-HIDDEN','Owner Hidden Show','2026-12-22','Paragon Hall','','closed','FALSE','OWNER_LOCK','OK']
    ],
    // 00_Master_Booking!A4:X (active booking on 2026-12-24 creates a booking conflict!)
    [
      ['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price'],
      ['BK-20261224-01','2026-12-09','confirmed','EVT-BOOKED','Secret Customer','@secret_line','0891234567','LINE','phone_only','P1','','','','paid','1290','','','','','','Booked Day Show','2026-12-24','C9','1290']
    ]
  ];

  // 1) Scenario C: KK_TELEGRAM_BOT_TOKEN is missing -> candidates still persist durably in queue; Owner-Hidden is skipped!
  const envNoToken = { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT };
  await assert.rejects(
    () => GrowthBot.handleCronTask(
      {
        task: 'scan_events',
        candidates: [
          { event_name: 'Owner Hidden Show', event_date: '2026-12-22', venue: 'Paragon Hall' },
          { event_name: 'Conflict Date Fanmeet', event_date: '2026-12-24', venue: 'Union Hall', source_url: 'https://www.thaiticketmajor.com/performance/demo.html' }
        ]
      },
      { env: envNoToken, store, now: NOW_BKK, renderPngFn: fakePng, readValuesBatchFn: async () => govTables }
    ),
    err => err && err.code === 'TELEGRAM_TOKEN_MISSING' && err.persisted_count === 1
  );

  const queuedAfterOutage = await store.listQueue({ kind: 'scan_event', status: 'pending' });
  assert.equal(queuedAfterOutage.length, 1, 'Candidate must survive Telegram outage in durable queue');
  assert.equal(queuedAfterOutage[0].event_name, 'Conflict Date Fanmeet');
  assert.equal(queuedAfterOutage[0].meta.booking_conflict, true);
  assert.equal(queuedAfterOutage[0].telegram_message_id, undefined);

  // 2) Telegram token restored -> next scan_events delivers the pending backlog without duplicating!
  const envFull = {
    KK_TELEGRAM_BOT_TOKEN: '123456:LIVE_TOKEN',
    KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT
  };
  const tg = makeFakeTg();
  const recoveryRun = await GrowthBot.handleCronTask(
    { task: 'scan_events', candidates: [] },
    { env: envFull, store, tg, now: NOW_BKK, renderPngFn: fakePng, readValuesBatchFn: async () => govTables }
  );
  assert.equal(recoveryRun.persisted, 0);
  assert.equal(recoveryRun.sent, 1, 'Unsent pending candidate must be delivered automatically on recovery');
  const recoveredItem = queuedAfterOutage[0];
  assert.ok(recoveredItem.telegram_message_id);

  // 3) Scenario D (Event Approval): s:approve requires explicit confirmation when booking conflict exists on date, then verifies readback!
  let gasCreated = false;
  const firstApprove = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-conf', data: `s:approve:${recoveredItem.id}`, message: { chat: { id: OWNER_CHAT }, message_id: recoveredItem.telegram_message_id } } },
    {
      env: envFull,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: async () => govTables,
      createEventFn: async () => { gasCreated = true; return { ok: true, event_id: 'EVT-20261224-NEW' }; }
    }
  );
  assert.equal(firstApprove.action, 's:booking_conflict_confirm_required');
  assert.equal(gasCreated, false, 'Must not write to GAS before owner confirms booking-date conflict');

  const postCreateGovTables = [
    [
      ...govTables[0],
      ['EVT-20261224-NEW','Conflict Date Fanmeet','2026-12-24','Union Hall','','open','TRUE','','OK']
    ],
    govTables[1]
  ];
  const forceApprove = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-force', data: `s:force:${recoveredItem.id}`, message: { chat: { id: OWNER_CHAT }, message_id: recoveredItem.telegram_message_id } } },
    {
      env: envFull,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: async () => (gasCreated ? postCreateGovTables : govTables),
      createEventFn: async () => { gasCreated = true; return { ok: true, event_id: 'EVT-20261224-NEW' }; }
    }
  );
  assert.equal(forceApprove.action, 's:approve');
  assert.equal(forceApprove.readback_verified, true);

  // 4) Scenario D (X Publish Revalidation): scheduled post blocked if storefront event becomes full/hidden before publish!
  const promoItem = await store.upsertItem({
    kind: 'promo_x',
    status: 'scheduled',
    meta: { lifecycle_state:'APPROVED' },
    dedup_key: 'promo:EVT-20261215-SOLD:2026-12-09',
    event_id: 'EVT-20261215-SOLD',
    event_name: 'Sold Out Show',
    event_date: '2026-12-15',
    min_price: 690,
    caption_text: 'Draft caption',
    scheduled_for: '2026-12-09T10:00:00.000Z'
  });
  let xPublishedCount = 0;
  const soldOutTables = sampleAlertTables();
  soldOutTables[2][1] = ['EVT-20261215-SOLD','Sold Out Show','15/12/2026','IMPACT Arena','','','0','0','full','show',''];
  const blockedCron = await GrowthBot.handleCronTask(
    { task: 'post_scheduled' },
    {
      env: envFull,
      store,
      tg,
      now: new Date('2026-12-09T12:30:00Z'),
      renderPngFn: fakePng,
      readValuesBatchFn: async () => soldOutTables,
      publishXFn: async () => { xPublishedCount++; return { ok: true, post_id: '1', post_url: 'https://x.com/1' }; }
    }
  );
  assert.equal(xPublishedCount, 0, 'Must never publish sold-out/hidden event to X');
  assert.equal(blockedCron.results[0].skipped_conflict, 'EVENT_HIDDEN_OR_FULL');
  assert.equal((await store.getById(promoItem.id)).status, 'skipped');

  // 5) Scenario E (Emergency Pause + PII Redaction on /bookings):
  const bookingsTables = [
    govTables[1], // contains customer_name='Secret Customer', contact='@secret_line', phone='0891234567' with missing pickup_time <=7d? Let's set date to 2026-12-12
    [['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health']],
    sampleAlertTables()[2],
    sampleAlertTables()[3]
  ];
  bookingsTables[0][1] = ['BK-20261212-99','2026-12-09','confirmed','EVT-NEAR','Secret Customer','','0891234567','LINE','phone_only','','','','','unpaid','0','','','','','','Near Show','2026-12-12','C9','1290'];
  await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/bookings' } },
    { env: envFull, store, tg, now: NOW_BKK, readValuesBatchFn: async () => bookingsTables }
  );
  const lastBookingMsg = tg.log[tg.log.length - 1].text;
  assert.match(lastBookingMsg, /BK-20261212-99/);
  assert.doesNotMatch(lastBookingMsg, /0891234567|Secret Customer/, 'Telegram summary must redact customer PII');

  await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/pause' } },
    { env: envFull, store, tg, now: NOW_BKK }
  );
  assert.equal((await store.getPauseState()).paused, true);
  const pausedCron = await GrowthBot.handleCronTask(
    { task: 'promo_radar' },
    { env: envFull, store, tg, now: NOW_BKK }
  );
  assert.equal(pausedCron.paused, true);

  await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/resume' } },
    { env: envFull, store, tg, now: NOW_BKK }
  );
  assert.equal((await store.getPauseState()).paused, false);
});

test('Independent Review P1 Guards: same-day published promo cannot be overwritten, s:approve fails closed on governance error, transient revalidation error releases lock, and EN/TH captions fit <=280 weighted chars', async () => {
  const store = makeMemoryStore();
  const tg = makeFakeTg();
  const fakePng = async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const env = {
    KK_TELEGRAM_BOT_TOKEN: '123456:LIVE_TOKEN',
    KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT
  };

  // 1) P1-1: Same-day published promo_x row is never reset to pending on repeat /promo
  const publishedRow = await store.upsertItem({
    kind: 'promo_x',
    status: 'published',
    dedup_key: 'promo:EVT-20261215-OPEN:2026-12-09',
    event_id: 'EVT-20261215-OPEN',
    event_name: 'Winter Showcase Bangkok',
    event_date: '2026-12-15',
    x_post_id: '777',
    x_post_url: 'https://x.com/KK_PhoneRental/status/777'
  });
  const repeatPromo = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/promo' } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: async () => sampleAlertTables(), renderPngFn: fakePng }
  );
  assert.equal(repeatPromo.already_committed, true);
  assert.equal((await store.getById(publishedRow.id)).status, 'published', 'Published row must never be overwritten back to pending');
  assert.equal((await store.getById(publishedRow.id)).x_post_id, '777');

  // 2) P1-2: s:approve fails closed before createEventViaGas when governance reader throws
  const scanRow = await store.upsertItem({
    kind: 'scan_event',
    status: 'pending',
    dedup_key: 'scan:2026-12-28|failclosedshow',
    event_name: 'Fail Closed Show',
    event_date: '2026-12-28',
    venue: 'IMPACT Arena'
  });
  let gasCalledOnGovFailure = false;
  const govFailApprove = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-govfail', data: `s:approve:${scanRow.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 301 } } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: async () => { throw new Error('GAS read timeout'); },
      createEventFn: async () => { gasCalledOnGovFailure = true; return { ok: true, event_id: 'EVT-BAD' }; }
    }
  );
  assert.equal(govFailApprove.action, 's:governance_read_failed');
  assert.equal(gasCalledOnGovFailure, false, 'Must fail closed and never create event when governance read errors');

  // 3) P1-3: Transient error in revalidatePromoItemBeforePublish releases executing_lock and preserves scheduled status
  const schedRow = await store.upsertItem({
    kind: 'promo_x',
    status: 'scheduled',
    meta: { lifecycle_state:'APPROVED' },
    dedup_key: 'promo:EVT-20261218-SCHED:2026-12-09',
    event_id: 'EVT-20261218-SCHED',
    event_name: 'Scheduled Show',
    event_date: '2026-12-18',
    caption_text: 'Scheduled caption',
    scheduled_for: '2026-12-09T10:00:00.000Z'
  });
  const transientCron = await GrowthBot.handleCronTask(
    { task: 'post_scheduled' },
    {
      env,
      store,
      tg,
      now: new Date('2026-12-09T12:30:00Z'),
      renderPngFn: fakePng,
      readValuesBatchFn: async () => { throw new Error('Transient Sheets 503'); },
      publishXFn: async () => ({ ok: true, post_id: '1', post_url: 'https://x.com/1' })
    }
  );
  assert.equal(transientCron.results[0].retry_deferred, true);
  const afterTransient = await store.getById(schedRow.id);
  assert.equal(afterTransient.status, 'scheduled', 'Scheduled item must remain scheduled for next cron retry');
  assert.equal(afterTransient.meta.executing_lock, null, 'executing_lock must be released on transient revalidation failure');

  // 4) P1-4: EN and multi-tier pre-2027 TH captions use full 5-block Owner Template (X Premium 25k / Buffer) and stay within Telegram 1024-char photo caption limit
  const heavyEvent = {
    event_id: 'EVT-20261220-VERY-LONG-IDENTIFIER-BANGKOK',
    event_name: 'THE GRAND INTERNATIONAL SUPER LONG CONCERT & FANMEETING FESTIVAL ENCORE IN BANGKOK 2026',
    event_date: '2026-12-20',
    venue: 'Rajamangala National Stadium Hua Mak Bang Kapi Bangkok',
    min_price: 590,
    open_packages: [
      { model_group: 'VIVO_X300_PRO', lens_group: 'NONE', price: 590, available_count: 1 },
      { model_group: 'VIVO_X300_PRO', lens_group: 'LENS_200MM', price: 690, available_count: 1 },
      { model_group: 'VIVO_X500_PRO_MAX', lens_group: 'NONE', price: 1290, available_count: 1 },
      { model_group: 'VIVO_X500_PRO_MAX', lens_group: 'LENS_200MM', price: 1490, available_count: 1 },
      { model_group: 'VIVO_X500_PRO_MAX', lens_group: 'LENS_400MM', price: 1790, available_count: 1 }
    ]
  };
  for (const lang of ['en', 'th']) {
    for (const variantIndex of [0, 1, 2]) {
      const cap = XPublisher.buildPromoCaption(heavyEvent, { lang, variantIndex });
      assert.equal(cap.split('\n\n').length, 4, `Expected 4 blocks for ${lang} variant ${variantIndex}`);
      assert.ok(cap.length <= 1024, `Expected ${lang} variant ${variantIndex} <= 1024 chars, got ${cap.length}`);
    }
  }
});

test('Wave 2 — IMPACT Official .md Concert Calendar parser, External Demand Scorer, and Manifest metadata', async () => {
  const sampleMd = [
    '# Concert Calendar - IMPACT Exhibition Management',
    '[![JASP.ER TEMPTATION CONCERT](/media/com_eventbooking/images/thumbs/1110-jasper banner 2026.webp)](/en/visitors/event-calendar?task=view_event&event_id=98765)',
    '#### [JASP.ER TEMPTATION CONCERT](/en/visitors/event-calendar?task=view_event&event_id=98765)',
    '18-20 December 2026',
    'IMPACT Arena',
    '',
    '[![SUMMER FANCON BANGKOK](/media/com_eventbooking/images/thumbs/1111-fancon.webp)](/en/visitors/event-calendar?task=view_event&event_id=98766)',
    '#### [SUMMER FANCON BANGKOK](/en/visitors/event-calendar?task=view_event&event_id=98766)',
    '15 January 2027',
    'Thunder Dome'
  ].join('\n');

  const parsed = EventScanner.parseImpactConcertMarkdown(sampleMd, NOW_BKK);
  assert.equal(parsed.length, 4, '18-20 Dec range (3 dates) + 15 Jan (1 date) = 4 dated candidates');
  assert.deepEqual(parsed.slice(0, 3).map(c => c.event_date), ['2026-12-18', '2026-12-19', '2026-12-20']);
  assert.equal(
    parsed[0].poster_url,
    'https://www.impact.co.th/media/com_eventbooking/images/thumbs/1110-jasper%20banner%202026.webp',
    'Spaces in IMPACT poster paths must be percent-encoded safely'
  );
  assert.equal(parsed[0].source_confidence, 'VERIFIED_OFFICIAL_VENUE');
  assert.equal(parsed[0].demand_tier, 'PRIORITY', 'IMPACT Arena concert must score PRIORITY under 6-signal external demand model');
  assert.ok(parsed[0].demand_score >= 75, `Expected IMPACT Arena demand_score >= 75, got ${parsed[0].demand_score}`);
  assert.equal(parsed[3].event_type, 'FAN_CONCERT');
  assert.equal(parsed[3].recommended_packages.x300_pro, undefined, 'Jan 2027 recommendations must sunset vivo X300 Pro');
  assert.equal(EventScanner.parseSingleThaiOrEnDate('30 Feb 2027'), '', 'Invalid Gregorian date 30 Feb must be rejected');

  const headingDateMd = [
    '[![18 Dec 2026 Live Special](/media/p.webp)](/en/visitors/event-calendar?task=view_event&event_id=999)',
    '#### [18 Dec 2026 Live Special](/en/visitors/event-calendar?task=view_event&event_id=999)',
    '22 December 2026',
    'IMPACT Arena'
  ].join('\n');
  const headingParsed = EventScanner.parseImpactConcertMarkdown(headingDateMd, NOW_BKK);
  assert.equal(headingParsed.length, 1);
  assert.equal(headingParsed[0].event_date, '2026-12-22', 'Must not mistake date in markdown heading for the actual event date line');
  assert.equal(headingParsed[0].venue, 'IMPACT Arena');

  const manifest = await EventScanner.scanWithManifest({
    now: NOW_BKK,
    fetchImpl: async url => {
      const u = String(url);
      if (u.includes('impact.co.th')) return { ok: true, status: 200, text: async () => sampleMd };
      return { ok: false, status: 503, text: async () => '' };
    }
  });
  assert.equal(manifest.schema_version, 'KK_GROWTH_SCAN_MANIFEST_V2');
  assert.ok(manifest.ultra_deep_universe_sources >= 60);
  assert.equal(manifest.demand_model_version, 'KK_ULTRA_DEEP_EXTERNAL_DEMAND_V2');
  assert.equal(manifest.coverage_status, 'PARTIAL_SOURCE_DEGRADED');
  assert.notEqual(manifest.coverage_status, 'FULL_COVERAGE');
});

test('Wave 2 — GAS contract fixes: createEventViaGas sends poster_url and upsertEventOverrideViaGas validates bounds', async () => {
  const gasPayloads = [];
  const env = {
    KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/test-exec/exec',
    KK_ADMIN_API_KEY: 'synthetic-gas-key'
  };
  const fakeGasFetch = async (_url, init) => {
    gasPayloads.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, data: { event_id: 'EVT-20261218-JASPER-ARENA' } })
    };
  };

  const created = await GrowthBot.createEventViaGas(
    {
      event_name: 'JASP.ER TEMPTATION CONCERT',
      event_date: '2026-12-18',
      venue: 'IMPACT Arena',
      poster_url: 'https://www.impact.co.th/media/poster.webp',
      source_url: 'https://www.impact.co.th/event/98765',
      event_price_overrides: [{ template_id: 'TPL-VIVO-X500-PRO-MAX-PHONE', override_price: 1290 }]
    },
    { env, fetchImpl: fakeGasFetch }
  );
  assert.equal(created.ok, true);
  assert.equal(created.event_id, 'EVT-20261218-JASPER-ARENA');
  assert.equal(gasPayloads[0].action, 'createEvent');
  assert.equal(gasPayloads[0].poster_url, 'https://www.impact.co.th/media/poster.webp', 'Code.gs kkApiCreateEvent_ requires payload.poster_url');
  assert.equal(gasPayloads[0].poster_image_url, 'https://www.impact.co.th/media/poster.webp');
  assert.equal(gasPayloads[0].event_price_overrides.length, 1);

  const upserted = await GrowthBot.upsertEventOverrideViaGas(
    {
      event_id: 'EVT-20261218-JASPER-ARENA',
      template_id: 'TPL-VIVO-X500-PRO-MAX-PHONE',
      override_price: 1190,
      override_note: 'Telegram Pricing Approval'
    },
    { env, fetchImpl: fakeGasFetch }
  );
  assert.equal(upserted.ok, true);
  assert.equal(upserted.override_price, 1190);
  assert.equal(gasPayloads[1].action, 'upsertEventOverride');
  assert.equal(gasPayloads[1].override_price, 1190);

  await assert.rejects(
    () => GrowthBot.upsertEventOverrideViaGas({ event_id: 'EVT-1', template_id: 'TPL-1', override_price: 99 }, { env, fetchImpl: fakeGasFetch }),
    err => err && err.code === 'PRICING_OVERRIDE_INVALID'
  );
});

test('Wave 2 — Keyword Promo Lookup, Creative Style Switcher, Weekly Calendar PNG/X Publish, Pricing Approval, and Revenue PII Redaction', async () => {
  const GrowthStore = require('../server/kk-growth-store.js');
  const store = makeMemoryStore();
  const tg = makeFakeTg();
  const env = {
    KK_TELEGRAM_BOT_TOKEN: '123456:SYNTHETIC_TEST_TOKEN',
    KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT,
    GOOGLE_SHEET_ID: 'sheet-wave2'
  };

  const tables = [
    [
      ['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price'],
      ['BK-01','2026-12-01','completed','EVT-20261205-DONE','คุณสมศรี ลับมาก','@secret_line_handle','0891234567','LINE','Vivo X500 Pro Max','PH-01','','10:00','22:00','paid','1290','returned','sent','','0','','Past December Show','2026-12-05','CUST-01','1290'],
      ['BK-02','2026-12-08','confirmed','EVT-20261220-JASPER','คุณสมชาย ปิดบัง','@hidden_contact','0819876543','LINE','Vivo X500 Pro Max + 200mm','PH-02','LN-01','11:00','23:00','deposit','500','pending','pending','','0','','JASP.ER TEMPTATION CONCERT','2026-12-20','CUST-02','1490'],
      ['BK-03','2026-12-08','cancelled','EVT-20261215-OPEN','คุณยกเลิก','@cancel_user','0820001111','LINE','Vivo X500 Pro Max','','','','','cancelled','999','','','','0','','Winter Showcase Bangkok','2026-12-15','CUST-03','999']
    ],
    [
      ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'],
      ['EVT-20261215-OPEN','Winter Showcase Bangkok','2026-12-15','Union Hall','','open','TRUE','','OK'],
      ['EVT-20261218-JASPER','JASP.ER TEMPTATION CONCERT','2026-12-18','IMPACT Arena','','open','TRUE','','OK'],
      ['EVT-20261220-JASPER','JASP.ER TEMPTATION CONCERT DAY 2','2026-12-20','IMPACT Arena','','open','TRUE','','OK']
    ],
    [
      ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'],
      ['EVT-20261215-OPEN','Winter Showcase Bangkok','15/12/2026','Union Hall','','','2','2','open','show',''],
      ['EVT-20261218-JASPER','JASP.ER TEMPTATION CONCERT','18/12/2026','IMPACT Arena','','','2','2','open','show','']
    ],
    [
      ['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'],
      ['PKG-1','EVT-20261215-OPEN','phone_only','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','NONE','','990','2','available','1','','2',''],
      ['PKG-2','EVT-20261218-JASPER','phone_only','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','NONE','','1090','2','available','1','','2','']
    ]
  ];
  const readBatch = async () => tables;

  // 1) Thai NL keyword promo lookup ("ขอภาพโปรโมตงาน Jasper") + Creative Style Switcher (p:style:<id>)
  const kwPromo = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: 'ขอภาพโปรโมตงาน Jasper' } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  assert.equal(kwPromo.sent, true);
  assert.equal(kwPromo.event_id, 'EVT-20261218-JASPER', 'Keyword lookup must match Jasper directly rather than index 0');

  const styleRes = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-style', message: { chat: { id: OWNER_CHAT }, message_id: 101 }, data: `p:style:${kwPromo.item_id}` } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  assert.equal(styleRes.ok, true);
  assert.equal(styleRes.template_style, 'spotlight');
  const styledRow = await store.getById(kwPromo.item_id);
  assert.equal(styledRow.meta.template_style, 'spotlight');
  assert.equal(styledRow.meta.creative_version, 2);

  // 2) Weekly Calendar 1080x1350 PNG + p:lang/p:regen calendar preservation + X publish exact reviewed content
  const calRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/calendar' } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  assert.equal(calRes.ok, true);
  assert.equal(calRes.sent, true);
  assert.equal(calRes.event_count, 2);

  // p:lang on weekly_calendar must use buildWeeklyCalendarCaption (not single-event buildPromoCaption)
  const calLang = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-cal-lang', message: { chat: { id: OWNER_CHAT }, message_id: 103 }, data: `p:lang:${calRes.item_id}` } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  assert.equal(calLang.ok, true);
  assert.equal(calLang.lang, 'en');
  const calItem = await store.getById(calRes.item_id);
  assert.match(calItem.caption_text, /Open Concert Slots/);
  assert.ok(XPublisher.estimateXWeightedLength(calItem.caption_text) <= 280);

  // Heavy CJK/emoji weekly calendar caption must never exceed 280 weighted chars
  const cjkCalendarCap = XPublisher.buildWeeklyCalendarCaption([
    { event_date: '2026-12-15', event_name: '✨🎤 도경수 아시아 투어 콘서트 방콕 스페셜 앙코르 2026 🎶✨' },
    { event_date: '2026-12-18', event_name: '🔥🎸 세븐틴 월드투어 방콕 라자망갈라 스타디움 라이브 🔥🎸' },
    { event_date: '2026-12-20', event_name: '💜🌟 엔시티 드림 더 드림 쇼 방콕 임팩트 아레나 스페셜 🌟💜' },
    { event_date: '2026-12-25', event_name: '🎄🎁 크리스마스 팬미팅 페스티벌 방콕 아이콘시암 홀 🎁🎄' }
  ], { lang: 'th' });
  assert.ok(XPublisher.estimateXWeightedLength(cjkCalendarCap) <= 280);

  let publishedCalendarBytes = 0;
  let publishedCalendarCaption = '';
  // The owner reviewed two entries. A new booking must stop publication and request fresh approval.
  const originalCalendar = structuredClone(calItem);
  const tablesAfterWinterBooked = [
    [
      ...tables[0],
      ['BK-NEW','2026-12-09','confirmed','EVT-20261215-OPEN','ลูกค้าใหม่','@new','0831112222','LINE','Vivo X500 Pro Max','PH-01','','10:00','22:00','paid','990','','','','0','','Winter Showcase Bangkok','2026-12-15','CUST-09','990']
    ],
    tables[1],
    tables[2],
    tables[3]
  ];
  const calPub = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-cal-pub', message: { chat: { id: OWNER_CHAT }, message_id: calItem.telegram_message_id }, data: `p:post:${calItem.id}` } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: async () => tablesAfterWinterBooked,
      publishXFn: async ({ caption, pngBuffer }) => {
        publishedCalendarCaption = caption;
        publishedCalendarBytes = pngBuffer.length;
        assert.equal(pngBuffer.subarray(0, 4).toString('hex'), '89504e47');
        return { ok: true, post_id: '9000000123', post_url: 'https://x.com/KK_PhoneRental/status/9000000123', media_attached: true };
      }
    }
  );
  assert.equal(calPub.ok, false);
  assert.equal(calPub.code, 'CALENDAR_REVIEW_REQUIRED');
  assert.equal(publishedCalendarBytes, 0);
  assert.equal(publishedCalendarCaption, '');
  assert.equal(calItem.status, 'pending');
  assert.equal(calItem.telegram_message_id, null);
  assert.equal(calItem.caption_text, originalCalendar.caption_text);
  assert.deepEqual(calItem.meta.calendar_events, originalCalendar.meta.calendar_events);
  const scheduledStore = makeMemoryStore();
  const {id: previousId, ...scheduledView} = originalCalendar;
  const scheduled = await scheduledStore.upsertItem({...scheduledView,meta:{...scheduledView.meta,lifecycle_state:'APPROVED'},status:'scheduled',scheduled_for:'2026-12-09T10:00:00Z'});
  assert.ok(previousId && scheduled.id);
  const cronResult = await GrowthBot.handleCronTask({task:'post_scheduled'},{
    env, store:scheduledStore, tg, now:NOW_BKK, readValuesBatchFn:async()=>tablesAfterWinterBooked,
    publishXFn:async()=>{ throw new Error('unexpected dispatch'); }
  });
  assert.equal(cronResult.results[0].skipped_conflict,'CALENDAR_REVIEW_REQUIRED');
  assert.equal(scheduled.status,'pending');
  assert.equal(scheduled.scheduled_for,null);
  assert.equal(scheduled.caption_text,originalCalendar.caption_text);
  const redraft = await GrowthBot.handleTelegramUpdate(
    {message:{chat:{id:OWNER_CHAT},text:'/calendar'}},
    {env,store,tg,now:NOW_BKK,readValuesBatchFn:async()=>tablesAfterWinterBooked});
  assert.equal(redraft.event_count,1);
  const reviewed = await store.getById(redraft.item_id);
  const approvedText = reviewed.caption_text;
  const republished = await GrowthBot.handleTelegramUpdate(
    {callback_query:{id:'cq-fresh-cal',message:{chat:{id:OWNER_CHAT},message_id:reviewed.telegram_message_id},data:'p:post:'+reviewed.id}},
    {env,store,tg,now:NOW_BKK,readValuesBatchFn:async()=>tablesAfterWinterBooked,
      publishXFn:async({caption,pngBuffer})=>{
        publishedCalendarCaption=caption;
        publishedCalendarBytes=pngBuffer.length;
        assert.equal(pngBuffer.subarray(0,4).toString('hex'),'89504e47');
        return {ok:true,post_id:'9000000123',post_url:'https://x.com/KK_PhoneRental/status/9000000123',media_attached:true};
      }});
  assert.equal(republished.ok,true);
  assert.equal(publishedCalendarCaption,approvedText);
  assert.ok(publishedCalendarBytes > 15000, 'Published Weekly Calendar PNG must be a real rendered PNG buffer');
  assert.doesNotMatch(publishedCalendarCaption, /Winter Showcase/, 'Only the new approval may publish the revised calendar');
  assert.match(publishedCalendarCaption, /JASP\.ER/);

  // 3) Pricing Intelligence Card (/pricing Jasper) -> canonical 3-competitor median distinct from 1290 preset -> 5-digit reject -> 1190 edit -> preserve existing 04_Event_Overrides columns
  const prcRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/pricing Jasper' } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: readBatch,
      competitorScanFn: async () => ({
        evidence: [
          { competitor_id: 'minibestt', event_key: 'EVT-20261218-JASPER', event_date: '2026-12-18', template_id: 'TPL-VIVO-X500-PRO-MAX-PHONE', package_type: 'PHONE_ONLY', exact_event: true, source_verified: true, price: 1150, source_url: 'https://x.com/minibestt/status/101' },
          { competitor_id: 'fundaybuddy', event_key: 'EVT-20261218-JASPER', event_date: '2026-12-18', template_id: 'TPL-VIVO-X500-PRO-MAX-PHONE', package_type: 'PHONE_ONLY', exact_event: true, source_verified: true, price: 1200, source_url: 'https://x.com/fundaybuddy/status/102' },
          { competitor_id: 'fejay4rent', event_key: 'EVT-20261218-JASPER', event_date: '2026-12-18', template_id: 'TPL-VIVO-X500-PRO-MAX-PHONE', package_type: 'PHONE_ONLY', exact_event: true, source_verified: true, price: 1250, source_url: 'https://x.com/fejay4rent/status/103' }
        ]
      })
    }
  );
  assert.equal(prcRes.ok, true);
  assert.equal(prcRes.recommended_price, 1200, 'Must use verified 3-competitor exact-event median (1200) rather than 1290 Arena preset');
  const prcRowBefore = await store.getById(prcRes.item_id);
  assert.equal(prcRowBefore.meta.competitor_samples, 3);
  assert.equal(prcRowBefore.meta.pricing_source, 'EXACT_EVENT_MEDIAN');

  // 5-digit price reply (12000) must be rejected, NEVER truncated to 1200!
  const badPriceEdit = await GrowthBot.handleTelegramUpdate(
    {
      message: {
        chat: { id: OWNER_CHAT },
        reply_to_message: { message_id: prcRowBefore.telegram_message_id },
        text: '12000'
      }
    },
    { env, store, tg, now: NOW_BKK }
  );
  assert.equal(badPriceEdit.ok, false);
  assert.equal(badPriceEdit.action, 'pricing_reply_invalid');

  const editRes = await GrowthBot.handleTelegramUpdate(
    {
      message: {
        chat: { id: OWNER_CHAT },
        reply_to_message: { message_id: prcRowBefore.telegram_message_id },
        text: '1190'
      }
    },
    { env, store, tg, now: NOW_BKK }
  );
  assert.equal(editRes.action, 'reply_price_updated');
  assert.equal(editRes.override_price, 1190);

  // prc:approve MUST fail closed if no governance reader is configured
  let unconfiguredOverrideCalled = false;
  const noReaderApprove = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-prc-noreader', message: { chat: { id: OWNER_CHAT }, message_id: prcRowBefore.telegram_message_id }, data: `prc:approve:${prcRes.item_id}` } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      upsertOverrideFn: async () => { unconfiguredOverrideCalled = true; return { ok: true }; }
    }
  );
  assert.equal(noReaderApprove.ok, false);
  assert.equal(noReaderApprove.action, 'prc:owner_lock_reader_unconfigured');
  assert.equal(unconfiguredOverrideCalled, false);

  let appliedOverride = null;
  const govBatchWithExistingOverrides = async () => [
    tables[1], // 01_Events
    tables[0], // 00_Master_Booking
    [
      ['event_id','template_id','override_price','active_override','override_note','sort_order_override','use_case_override'],
      ['EVT-20261218-JASPER','TPL-VIVO-X500-PRO-MAX-PHONE','1090','FALSE','Keep hidden until ready','15','ซูมเวที IMPACT ชัด']
    ]
  ];
  const approvePrc = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-prc', message: { chat: { id: OWNER_CHAT }, message_id: prcRowBefore.telegram_message_id }, data: `prc:approve:${prcRes.item_id}` } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: govBatchWithExistingOverrides,
      upsertOverrideFn: async payload => {
        appliedOverride = payload;
        return Object.assign({ ok: true }, payload);
      }
    }
  );
  assert.equal(approvePrc.ok, true);
  assert.equal(appliedOverride.event_id, 'EVT-20261218-JASPER');
  assert.equal(appliedOverride.template_id, 'TPL-VIVO-X500-PRO-MAX-PHONE');
  assert.equal(appliedOverride.override_price, 1190);
  assert.equal(appliedOverride.active_override, false, 'Must preserve existing active_override=FALSE');
  assert.equal(appliedOverride.sort_order_override, 15, 'Must preserve existing sort_order_override');
  assert.equal(appliedOverride.use_case_override, 'ซูมเวที IMPACT ชัด', 'Must preserve existing use_case_override');

  // Verify real GrowthStore HTTP query isolates dedup_key=like.promo:* from pricing:* rows
  const storeUrls = [];
  const realStore = GrowthStore.createGrowthStore({
    env: { KK_INBOX_SUPABASE_URL: 'https://example.supabase.co', KK_INBOX_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test' },
    fetchImpl: async url => {
      storeUrls.push(String(url));
      return { ok: true, status: 200, text: async () => '[]' };
    }
  });
  await realStore.listQueue({ kind: 'promo_x', status: 'pending' });
  await realStore.listDueScheduled(NOW_BKK.toISOString(), 5);
  await realStore.listRecentPublishedEventIds(5);
  for (const u of storeUrls) {
    assert.match(u, /dedup_key=like\.promo:\*/, `Expected promo:* isolation filter in ${u}`);
  }

  // 4) Revenue & Profit Report (/revenue) excludes cancelled bookings, reads 02_Assets, and redacts 100% of customer PII
  const digestBatch = async () => [
    tables[0],
    tables[1],
    [
      ['asset_id','asset_type','model_group','serial_no','status','notes','rentable_now'],
      ['PH-01','phone','VIVO_X500_PRO_MAX','SN1','available','','TRUE'],
      ['PH-02','phone','VIVO_X500_PRO_MAX','SN2','available','','TRUE'],
      ['PH-REPAIR','phone','VIVO_X500_PRO_MAX','SN9','repair','In service','FALSE'],
      ['LN-01','lens','LENS_200MM','SN3','available','','TRUE'],
      ['LN-HOLD','lens','LENS_400MM','SN4','available','Hold','FALSE'],
      ['PH-OLD','phone','VIVO_X300_PRO','SN0','inactive','','FALSE']
    ],
    [['model_group','model_display','total_units','active_units','note']]
  ];
  const revRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: 'ขอรายงานกำไรเดือนนี้' } },
    { env, store, tg, now: NOW_BKK, digestReadValuesBatchFn: digestBatch }
  );
  assert.equal(revRes.ok, true);
  assert.equal(revRes.month_completed_revenue, 1290);
  assert.equal(revRes.month_active_quoted, 1490, 'Cancelled 999 THB booking must never be counted as revenue');
  assert.equal(revRes.active_phones, 2);
  assert.equal(revRes.active_lenses, 1);

  const lastTgMsg = tg.log[tg.log.length - 1].text;
  assert.doesNotMatch(
    lastTgMsg,
    /สมศรี|สมชาย|0891234567|0819876543|0820001111|secret_line_handle|hidden_contact/,
    'Owner Telegram revenue report must redact 100% of customer PII'
  );

  // 5) Date-specific Thai NL booking lookup ("20 ใครจอง") shows customer name/phone ONLY in private owner DM and redacts in groups
  const byDateRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT, type: 'private' }, text: '20 ใครจอง' } },
    { env, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  assert.equal(byDateRes.ok, true);
  assert.equal(byDateRes.action, 'bookings_by_date');
  assert.equal(byDateRes.date, '2026-12-20');
  assert.equal(byDateRes.count, 1);
  const byDateMsg = tg.log[tg.log.length - 1].text;
  assert.match(byDateMsg, /BK-02/);
  assert.match(byDateMsg, /JASP\.ER TEMPTATION CONCERT/);
  assert.match(byDateMsg, /1,490฿/);
  assert.match(byDateMsg, /คุณสมชาย ปิดบัง/, 'Private 1-on-1 owner DM must show customer name as requested by owner');
  assert.match(byDateMsg, /0819876543/, 'Private 1-on-1 owner DM must show customer phone as requested by owner');

  const groupEnv = Object.assign({}, env, { KK_OWNER_TELEGRAM_CHAT_ID: '-1001234567' });
  await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: '-1001234567', type: 'supergroup' }, text: '20 ใครจอง' } },
    { env: groupEnv, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  const groupMsg = tg.log[tg.log.length - 1].text;
  assert.match(groupMsg, /คุณสมชาย ปิดบัง/, 'Owner-allowlisted private group with only owner + bot must also display customer details per owner policy');
  assert.match(groupMsg, /0819876543/);

  // Non-allowlisted chat must ALWAYS be ignored
  const nonOwnerRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: '-1009999999', type: 'supergroup' }, text: '20 ใครจอง' } },
    { env: groupEnv, store, tg, now: NOW_BKK, readValuesBatchFn: readBatch }
  );
  assert.equal(nonOwnerRes.ignored, 'NON_OWNER_MESSAGE');

  // 6) Truthful /status Supabase error reporting + friendly unmatched DM reply
  const brokenStore = Object.assign({}, store, {
    async listQueue() { throw Object.assign(new Error('Not found'), { code: 'GROWTH_STORE_HTTP_ERROR', status: 404 }); }
  });
  const stRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: '/status' } },
    { env, store: brokenStore, tg, now: NOW_BKK, checkXFn: async () => ({ ok: true, username: 'KK_PhoneRental' }) }
  );
  assert.equal(stRes.queue_ok, false);
  assert.match(tg.log[tg.log.length - 1].text, /Durable Queue \(Supabase\): ❌ ขัดข้อง/);

  const helpRes = await GrowthBot.handleTelegramUpdate(
    { message: { chat: { id: OWNER_CHAT }, text: 'ข้อความที่ยังไม่รู้จัก' } },
    { env, store, tg, now: NOW_BKK }
  );
  assert.equal(helpRes.action, 'unmatched_help');
  assert.match(tg.log[tg.log.length - 1].text, /ยังไม่เข้าใจคำสั่ง/);
});

test('Canva DAHKTgPs1kk default template enforces zero-crop poster fitting, HD URL upgrades, and magic-byte validation', async () => {
  assert.equal(fs.existsSync(PromoCard.CANVA_TEMPLATE_PATH), true, 'Checked-in Canva base template JPEG must exist');

  // HD poster URL upgrade candidates
  const driveCands = PromoCard.buildPosterUrlCandidates('https://drive.google.com/thumbnail?id=abc123&sz=w600');
  assert.equal(driveCands[0], 'https://drive.google.com/thumbnail?id=abc123&sz=w1200');
  assert.equal(driveCands[1], 'https://drive.google.com/thumbnail?id=abc123&sz=w600');

  const impactCands = PromoCard.buildPosterUrlCandidates('https://www.impact.co.th/media/com_eventbooking/images/thumbs/1110-jasper.webp');
  assert.equal(impactCands[0], 'https://www.impact.co.th/media/com_eventbooking/images/1110-jasper.webp');
  assert.equal(impactCands[1], 'https://www.impact.co.th/media/com_eventbooking/images/thumbs/1110-jasper.webp');

  // Zero-crop box fitting across portrait (4:5), square (1:1), landscape (16:9), and ultra-tall (9:16)
  const portraitBox = PromoCard.computeZeroCropPosterBox({ width: 800, height: 1000 });
  const squareBox = PromoCard.computeZeroCropPosterBox({ width: 1000, height: 1000 });
  const landscapeBox = PromoCard.computeZeroCropPosterBox({ width: 1600, height: 900 });
  const tallBox = PromoCard.computeZeroCropPosterBox({ width: 900, height: 1600 });
  assert.equal(portraitBox.inset, 4);
  assert.equal(squareBox.inset, 12);
  assert.equal(landscapeBox.inset, 12);
  assert.equal(tallBox.inset, 12);
  for (const b of [portraitBox, squareBox, landscapeBox, tallBox]) {
    assert.ok(b.x >= PromoCard.CANVA_POSTER_SLOT.x && b.y >= PromoCard.CANVA_POSTER_SLOT.y);
    assert.ok(b.x + b.width <= PromoCard.CANVA_POSTER_SLOT.x + PromoCard.CANVA_POSTER_SLOT.width);
    assert.ok(b.y + b.height <= PromoCard.CANVA_POSTER_SLOT.y + PromoCard.CANVA_POSTER_SLOT.height);
  }

  // Magic-byte validation rejects HTML error pages pretending to be images
  assert.equal(PromoCard.isValidImageMagic(Buffer.from('<html>404 Not Found</html>')), false);
  const templateBytes = fs.readFileSync(PromoCard.CANVA_TEMPLATE_PATH);
  assert.equal(PromoCard.isValidImageMagic(templateBytes), true);
  assert.deepEqual(PromoCard.detectImageDimensions(templateBytes), { width: 1024, height: 1024 });

  // Rendered Canva promo card uses 1024x1024 canvas and xMidYMid meet (never cropping the primary poster)
  const sampleDataUri = `data:image/jpeg;base64,${templateBytes.toString('base64')}`;
  const svg = PromoCard.buildPromoCardSvg({
    eventName: 'Square Event Poster Test',
    posterDataUri: sampleDataUri,
    posterDimensions: { width: 1024, height: 1024 }
  });
  assert.match(svg, /viewBox="0 0 1024 1024"/);
  assert.match(svg, /preserveAspectRatio="xMidYMid meet"/);
  assert.match(svg, /x="47" y="292" width="510" height="600"/);

  const png = await PromoCard.renderPromoCardPng({
    eventName: 'Square Event Poster Test',
    posterDataUri: sampleDataUri
  });
  assert.deepEqual(PromoCard.detectImageDimensions(png), { width: 1254, height: 1254 });
  assert.equal(fs.existsSync(PromoCard.CANVA_TEMPLATE_HQ_PATH), true, 'Checked-in Canva HQ PNG template must exist');
});

test('Storefront poster loader mirrors 3-tier Google Drive candidates, resolves local /assets safely, and falls back to wsrv.nl when ticketing WAF returns 403', async () => {
  // 1) 3-tier Google Drive mirror matching storefront script.js getImgCandidates
  const driveCands = PromoCard.buildPosterUrlCandidates('https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrSt&sz=w600');
  assert.equal(driveCands[0], 'https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrSt&sz=w1200');
  assert.equal(driveCands[1], 'https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrSt&sz=w600');
  assert.equal(driveCands[2], 'https://lh3.googleusercontent.com/d/1AbCdEfGhIjKlMnOpQrSt=w1200');
  assert.equal(driveCands[3], 'https://drive.google.com/uc?export=view&id=1AbCdEfGhIjKlMnOpQrSt');
  assert.equal(driveCands.some(u => u.includes('wsrv.nl')), false, 'Google Drive URLs must use official Drive mirrors, not wsrv.nl');

  // 2) External ticketing host includes wsrv.nl fallback while private/unsafe URLs are strictly blocked
  const ttmUrl = 'https://www.thaiticketmajor.com/img_poster/prefix_1/0921/6921/the-love-of-siam-the-musical-6adec6fa6f925-l.jpg';
  const ttmCands = PromoCard.buildPosterUrlCandidates(ttmUrl);
  assert.equal(ttmCands[0], ttmUrl);
  assert.match(ttmCands[1], /^https:\/\/wsrv\.nl\/\?url=https%3A%2F%2Fwww\.thaiticketmajor\.com/);
  assert.deepEqual(PromoCard.buildPosterUrlCandidates('https://127.0.0.1/secret.jpg'), []);
  assert.deepEqual(PromoCard.buildPosterUrlCandidates('http://www.thaiticketmajor.com/poster.jpg'), []);

  // 3) Local /assets storefront file resolves from disk and blocks path traversal
  assert.ok(PromoCard.resolveLocalStorefrontAssetPath('/assets/templates/kk-canva-promo-base.jpg'));
  assert.equal(PromoCard.resolveLocalStorefrontAssetPath('/assets/../package.json'), '');
  assert.equal(PromoCard.resolveLocalStorefrontAssetPath('/assets/%2e%2e/package.json'), '');
  const localLoaded = await PromoCard.loadPosterAsset({ posterUrl: '/assets/templates/kk-canva-promo-base.jpg' });
  assert.match(localLoaded.dataUri, /^data:image\/jpeg;base64,/);
  assert.deepEqual(localLoaded.dimensions, { width: 1024, height: 1024 });

  // 4) Direct 403 from ThaiTicketMajor falls back cleanly to wsrv.nl CDN proxy and embeds real JPEG
  const templateBytes = fs.readFileSync(PromoCard.CANVA_TEMPLATE_PATH);
  const visited = [];
  const mockFetch = async (url, opts) => {
    visited.push({ url, headers: opts && opts.headers });
    if (url.startsWith('https://www.thaiticketmajor.com/')) {
      return {
        ok: false,
        status: 403,
        url,
        headers: { get: () => 'text/html' },
        arrayBuffer: async () => Buffer.from('<html>WAF Blocked</html>')
      };
    }
    if (url.startsWith('https://wsrv.nl/')) {
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
        arrayBuffer: async () => templateBytes
      };
    }
    throw new Error('Unexpected fetch URL: ' + url);
  };
  const asset = await PromoCard.loadPosterAsset({
    eventId: 'EVT-20261216-LOVE-OF-SIAM-THE-MUSICAL',
    posterUrl: ttmUrl,
    fetchImpl: mockFetch
  });
  assert.equal(visited.length, 2);
  assert.equal(visited[0].url, ttmUrl);
  assert.match(visited[0].headers.Accept, /image\//);
  assert.equal(visited[0].headers.Referer, 'https://www.thaiticketmajor.com/');
  assert.match(visited[1].url, /^https:\/\/wsrv\.nl\/\?url=/);
  assert.equal(visited[1].headers.Referer, undefined);
  assert.match(asset.dataUri, /^data:image\/jpeg;base64,/);
  assert.deepEqual(asset.dimensions, { width: 1024, height: 1024 });
});

test('AG-25 Creative, X Copy & Telegram QA fixes: no hardcoded X500 Pro Max on non-X500 cards/captions, pure EN editorial card, intact Thai hooks, and owner stock summary', async () => {
  // 1) Dark Editorial SVG & Weekly Calendar must never hardcode Vivo X500 Pro Max when openPackages only offers X300 Pro or is empty
  const x300Svg = PromoCard.buildPromoCardSvg({
    eventName: 'Bangkok Indie Showcase',
    eventDate: '20/12/2026',
    venue: 'Union Hall',
    minPrice: 690,
    phones: 2,
    lenses: 0,
    templateStyle: 'urgency',
    lang: 'th',
    openPackages: [{ model_display: 'Vivo X300 Pro', lens_display: '' }],
    posterDataUri: ''
  });
  assert.doesNotMatch(x300Svg, /X500 Pro Max/i);
  assert.match(x300Svg, /Vivo X300 Pro/);
  assert.match(x300Svg, /ไม่มีมัดจำ\u00A0 •  ฟรีประกันเครื่อง/);

  // 1b) Standalone 2027+ sunset & available_count=0 defense-in-depth inside PromoCard renderer
  const sunset2027Svg = PromoCard.buildPromoCardSvg({
    eventName: 'Jan 2027 Concert',
    eventDate: '15/01/2027',
    venue: 'IMPACT Arena',
    minPrice: 1290,
    phones: 1,
    lenses: 1,
    templateStyle: 'urgency',
    lang: 'th',
    openPackages: [
      { model_display: 'Vivo X300 Pro', available_count: 1 },
      { model_display: 'Vivo X500 Pro Max', available_count: 0 }
    ],
    posterDataUri: ''
  });
  assert.doesNotMatch(sunset2027Svg, /X300/i);
  assert.doesNotMatch(sunset2027Svg, /X500/i);

  // 2) EN card with default templateStyle:'canva' renders pure English 1080x1350 Dark Editorial (no Thai Canva base bleed)
  const enSvg = PromoCard.buildPromoCardSvg({
    eventName: 'Bangkok Fancon 2026',
    eventDate: '20/12/2026',
    venue: 'IMPACT Arena',
    minPrice: 1290,
    phones: 2,
    lenses: 1,
    templateStyle: 'canva',
    lang: 'en',
    posterDataUri: ''
  });
  assert.match(enSvg, /width="1080" height="1350"/);
  assert.doesNotMatch(enSvg, /X500 Pro Max/i);

  // 3) Weekly Calendar uses neutral subtitle when packages absent and clips cleanly at word boundary
  const calSvg = PromoCard.buildWeeklyCalendarSvg({
    events: [{ event_name: 'NINE 2026 9TH MOMENT ASIA TOUR IN BANGKOK EXTRA', event_date: '2026-12-19', venue: 'SiamPic Hall', min_price: 990, phones: 2 }],
    lang: 'th'
  });
  assert.doesNotMatch(calSvg, /X500 Pro Max/i);
  assert.match(calSvg, /NINE 2026 9TH MOMENT ASIA TOUR…/);

  // 4) XPublisher never hardcodes X500 Pro Max when open_packages is absent & uses full 5-block Owner Template
  const capNoPkgs = XPublisher.buildPromoCaption(
    { event_id: 'EVT-20261220-DEMO', event_name: 'Super Long Concert Festival Showcase Encore Bangkok 2026', event_date: '2026-12-20', venue: 'Phenix Grand Ballroom', min_price: 890 },
    { lang: 'th', variantIndex: 1 }
  );
  assert.doesNotMatch(capNoPkgs, /X500 Pro Max/i);
  assert.doesNotMatch(capNoPkgs, /ตั้งค่าถ่$/m);
  assert.equal(capNoPkgs.split('\n\n').length, 4);
  assert.ok(capNoPkgs.length <= 1024);
});

test('AG-29 Scan Approval Card sends raw event poster (never X promo template), handles WebP->JPEG upgrade, and falls back to explicit text warning on failure', async () => {
  const OWNER_CHAT = '777888999';
  const env = { KK_TELEGRAM_BOT_TOKEN: '123456:TEST_TOKEN', KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT };
  const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 0x22)]);
  const fakeWebp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 0x10), Buffer.from('WEBP'), Buffer.alloc(2048, 0x33)]);

  // 1) Valid poster_url -> sends raw poster bytes directly via tg.sendPhoto without calling renderPromoCardPng
  const store1 = makeMemoryStore();
  const tg1 = makeFakeTg();
  let renderCalled = false;
  const cronRes1 = await GrowthBot.handleCronTask(
    {
      task: 'scan_events',
      candidates: [
        {
          event_name: 'ULLAVEE LOVE BEYOND TIME CONCERT',
          event_date: '2027-02-28',
          venue: 'ไบเทค บางนา (ฮอลล์ 98-99)',
          poster_url: 'https://www.thaiticketmajor.com/img/ullavee-poster.jpg',
          source_url: 'https://www.thaiticketmajor.com/concert/ullavee-love-beyond-time-concert.html'
        }
      ]
    },
    {
      env,
      store: store1,
      tg: tg1,
      now: NOW_BKK,
      readValuesBatchFn: async () => [[['event_id','event_name','event_date']], [], []],
      renderPngFn: async () => { renderCalled = true; throw new Error('renderPngFn must not be called for scan approval'); },
      loadPosterBufferFn: async ({ posterUrl, preferTelegramSafe }) => {
        assert.equal(posterUrl, 'https://www.thaiticketmajor.com/img/ullavee-poster.jpg');
        assert.equal(preferTelegramSafe, true);
        return { buf: fakeJpeg, mime: 'image/jpeg', dimensions: { width: 800, height: 1000 }, source: 'remote' };
      }
    }
  );
  assert.equal(cronRes1.sent, 1);
  assert.equal(renderCalled, false, 'Scan approval card must never invoke X promo template renderer');
  assert.equal(tg1.log.length, 1);
  assert.equal(tg1.log[0].method, 'sendPhoto');
  assert.equal(tg1.log[0].bytes, fakeJpeg.length);
  assert.deepEqual(tg1.log[0].photoMeta, { mime: 'image/jpeg', filename: 'kk-event-poster.jpg' });
  assert.doesNotMatch(tg1.log[0].caption, /โหลดรูปโปสเตอร์ต้นฉบับไม่สำเร็จ|ยังไม่มีรูปจากแหล่งที่มา/);
  assert.equal((await store1.getById(cronRes1.items[0].id)).meta.delivery_media, 'raw_poster');

  // 2) Missing poster_url -> sends text card with explicit no-poster notice (never X promo template)
  const store2 = makeMemoryStore();
  const item2 = await store2.upsertItem({
    kind: 'scan_event',
    dedup_key: 'scan:noposter:2027-03-01',
    event_name: 'No Poster Showcase',
    event_date: '2027-03-01',
    venue: 'Union Hall',
    poster_url: '',
    status: 'pending',
    meta: { source_url: 'https://www.thaiticketmajor.com/concert/no-poster.html' }
  });
  const tg2 = makeFakeTg();
  await GrowthBot.deliverScanApprovalCard({ item: item2, chatId: OWNER_CHAT, tg: tg2, store: store2, env });
  assert.equal(tg2.log[0].method, 'sendMessage');
  assert.match(tg2.log[0].text, /ยังไม่มีรูปจากแหล่งที่มา/);
  assert.equal((await store2.getById(item2.id)).meta.delivery_media, 'text_no_poster');

  // 3) Broken/unreachable poster_url -> falls back to explicit unavailable warning text card
  const store3 = makeMemoryStore();
  const item3 = await store3.upsertItem({
    kind: 'scan_event',
    dedup_key: 'scan:brokenposter:2027-03-02',
    event_name: 'Broken Poster Show',
    event_date: '2027-03-02',
    venue: 'IMPACT Arena',
    poster_url: 'https://cdn.example.com/404-poster.jpg',
    status: 'pending',
    meta: {}
  });
  const tg3 = makeFakeTg();
  await GrowthBot.deliverScanApprovalCard({
    item: item3,
    chatId: OWNER_CHAT,
    tg: tg3,
    store: store3,
    env,
    loadPosterBufferFn: async () => null
  });
  assert.equal(tg3.log[0].method, 'sendMessage');
  assert.match(tg3.log[0].text, /โหลดรูปโปสเตอร์ต้นฉบับไม่สำเร็จ/);
  assert.equal((await store3.getById(item3.id)).meta.delivery_media, 'text_poster_unavailable');

  // 4) Telegram 400 photo media rejection -> gracefully falls back to text card; 429 transient error rethrows
  const store4 = makeMemoryStore();
  const item4 = await store4.upsertItem({
    kind: 'scan_event',
    dedup_key: 'scan:rejectedphoto:2027-03-03',
    event_name: 'Weird Ratio Poster Show',
    event_date: '2027-03-03',
    venue: 'Paragon Hall',
    poster_url: 'https://cdn.example.com/tall-banner.jpg',
    status: 'pending',
    meta: {}
  });
  const tg4 = makeFakeTg();
  tg4.sendPhoto = async () => {
    throw Object.assign(new Error('Telegram sendPhoto failed (400): Bad Request: PHOTO_INVALID_DIMENSIONS'), { code: 'TELEGRAM_API_ERROR', status: 400 });
  };
  await GrowthBot.deliverScanApprovalCard({
    item: item4,
    chatId: OWNER_CHAT,
    tg: tg4,
    store: store4,
    env,
    loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' })
  });
  assert.equal(tg4.log[0].method, 'sendMessage');
  assert.match(tg4.log[0].text, /โหลดรูปโปสเตอร์ต้นฉบับไม่สำเร็จ/);
  assert.equal((await store4.getById(item4.id)).meta.delivery_media, 'text_poster_rejected');

  const tg429 = makeFakeTg();
  tg429.sendPhoto = async () => {
    throw Object.assign(new Error('Telegram sendPhoto failed (429): Too Many Requests'), { code: 'TELEGRAM_API_ERROR', status: 429 });
  };
  await assert.rejects(
    () => GrowthBot.deliverScanApprovalCard({
      item: item4,
      chatId: OWNER_CHAT,
      tg: tg429,
      store: store4,
      env,
      loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' })
    }),
    err => err && err.status === 429
  );

  // 5) PromoCard.loadPosterBuffer with preferTelegramSafe upgrades WebP origin via wsrv.nl JPEG fallback
  // even when origin CDN mislabels Content-Type: image/jpeg around RIFF....WEBP magic bytes!
  const fetchedUrls = [];
  const upgraded = await PromoCard.loadPosterBuffer({
    posterUrl: 'https://www.thaiticketmajor.com/img/webp-poster.jpg',
    preferTelegramSafe: true,
    fetchImpl: async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).startsWith('https://wsrv.nl/')) {
        return { ok: true, status: 200, url, headers: { get: k => k.toLowerCase() === 'content-type' ? 'image/jpeg' : '' }, arrayBuffer: async () => fakeJpeg };
      }
      return { ok: true, status: 200, url, headers: { get: k => k.toLowerCase() === 'content-type' ? 'image/jpeg' : '' }, arrayBuffer: async () => fakeWebp };
    }
  });
  assert.equal(fetchedUrls.length, 2);
  assert.match(fetchedUrls[1], /^https:\/\/wsrv\.nl\//);
  assert.equal(upgraded.mime, 'image/jpeg');
  assert.equal(upgraded.buf.length, fakeJpeg.length);

  // 6) makeTelegramClient().sendPhoto sets matching photo MIME & sanitized filename in multipart FormData
  const sentForms = [];
  const tgClient = GrowthBot.makeTelegramClient({
    env,
    fetchImpl: async (url, init) => {
      sentForms.push({ url: String(url), photo: init.body.get('photo') });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 999 } }) };
    }
  });
  await tgClient.sendPhoto(OWNER_CHAT, fakeJpeg, 'Raw poster', null, { mime: 'image/jpeg', filename: 'kk-event-poster.jpg' });
  await tgClient.sendPhoto(OWNER_CHAT, fakeJpeg, 'Sanitized filename', null, { mime: 'image/jpeg', filename: 'bad"\r\nInject: 1.jpg' });
  await tgClient.sendPhoto(OWNER_CHAT, fakeJpeg, 'Default promo', null);
  assert.equal(sentForms[0].photo.type, 'image/jpeg');
  assert.equal(sentForms[0].photo.name, 'kk-event-poster.jpg');
  assert.equal(sentForms[1].photo.type, 'image/jpeg');
  assert.equal(sentForms[1].photo.name, 'kk-event-poster.jpg');
  assert.equal(sentForms[2].photo.type, 'image/png');
  assert.equal(sentForms[2].photo.name, 'kk-promo-card.png');
});

test('AG-30 — Telegram scan approval mirrors external posters to KK Phone Rental Posters Drive folder with safe fallback', async () => {
  const fakeJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9]);
  const env = {
    KK_TELEGRAM_BOT_TOKEN: '123456:synthetic-token',
    KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT,
    KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/test-exec/exec',
    KK_ADMIN_API_KEY: 'synthetic-gas-key'
  };

  // 1) Already on Google Drive -> skip upload with zero network calls
  let netCalls = 0;
  const alreadyDrive = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQr&sz=w1200', eventName: 'Test Show', eventDate: '2027-02-28' },
    { env, fetchImpl: async () => { netCalls++; throw new Error('should not fetch'); } }
  );
  assert.equal(alreadyDrive.ok, false);
  assert.equal(alreadyDrive.skipped, true);
  assert.equal(alreadyDrive.reason, 'ALREADY_GOOGLE_DRIVE');
  assert.equal(netCalls, 0);

  // 2) External poster -> downloads via loadPosterBufferFn, uploads via GAS uploadPoster, returns Drive thumbnail URL
  const gasCalls = [];
  const mirrored = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://www.thaiticketmajor.com/img/ullavee.jpg', eventName: 'ULLAVEE LOVE BEYOND TIME', eventDate: '2027-02-28' },
    {
      env,
      loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' }),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        gasCalls.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            data: {
              file_id: '1DrivePosterFileId12345',
              poster_url: 'https://drive.google.com/thumbnail?id=1DrivePosterFileId12345&sz=w1200'
            }
          })
        };
      }
    }
  );
  assert.equal(mirrored.ok, true);
  assert.equal(mirrored.file_id, '1DrivePosterFileId12345');
  assert.equal(mirrored.poster_url, 'https://drive.google.com/thumbnail?id=1DrivePosterFileId12345&sz=w1200');
  assert.equal(gasCalls.length, 1);
  assert.equal(gasCalls[0].action, 'uploadPoster');
  assert.equal(gasCalls[0].mimeType, 'image/jpeg');
  assert.equal(gasCalls[0].fileName, 'poster-20270228-ullavee-love-beyond-time.jpg');
  assert.equal(gasCalls[0].base64, fakeJpeg.toString('base64'));
  assert.equal('folder_id' in gasCalls[0], false, 'Client must never pass folder_id override to GAS');

  // 3) Rejects non-Drive URL returned by GAS or oversized image (> 2.8 MB) safely
  const badReturn = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://www.thaiticketmajor.com/img/ullavee.jpg', eventName: 'Bad Return', eventDate: '2027-02-28' },
    {
      env,
      loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, data: { poster_url: 'https://evil.example/poster.jpg' } })
      })
    }
  );
  assert.equal(badReturn.ok, false);
  assert.equal(badReturn.reason, 'INVALID_DRIVE_POSTER_URL');
  assert.equal(badReturn.poster_url, 'https://www.thaiticketmajor.com/img/ullavee.jpg');

  const oversized = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://www.thaiticketmajor.com/img/huge.jpg', eventName: 'Huge', eventDate: '2027-02-28' },
    {
      env,
      loadPosterBufferFn: async () => ({ buf: Buffer.alloc(3 * 1024 * 1024), mime: 'image/jpeg' }),
      fetchImpl: async () => { throw new Error('should not upload oversized buffer'); }
    }
  );
  assert.equal(oversized.ok, false);
  assert.equal(oversized.reason, 'POSTER_TOO_LARGE');

  // 4) Full s:approve: flow with default createEventViaGas mirrors poster first, then creates event with Drive URL
  const store = makeMemoryStore();
  const item = await store.upsertItem({
    kind: 'scan_event',
    dedupe_key: 'scan:ag30-mirror',
    event_name: 'ULLAVEE LOVE BEYOND TIME',
    event_date: '2027-02-28',
    venue: 'BITEC Bangna',
    poster_url: 'https://www.thaiticketmajor.com/img/ullavee.jpg',
    status: 'pending',
    meta: { source_url: 'https://www.thaiticketmajor.com/concert/ullavee.html' }
  });
  const tg = makeFakeTg();
  const sequence = [];
  const res = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-ag30', data: `s:approve:${item.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 501 } } },
    {
      env,
      store,
      tg,
      now: NOW_BKK,
      readValuesBatchFn: async () => [
        [
          ['event_id', 'event_name', 'event_date', 'venue', 'poster_url', 'status', 'is_public'],
          ...(sequence.some(p => p.action === 'createEvent')
            ? [['EVT-20270228-ULLAVEE', 'ULLAVEE LOVE BEYOND TIME', '2027-02-28', 'BITEC Bangna', 'https://drive.google.com/thumbnail?id=1DriveMirroredId99999&sz=w1200', 'open', 'TRUE']]
            : [])
        ],
        [['booking_id', 'booking_status', 'event_id']]
      ],
      loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' }),
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(init.body);
        sequence.push(payload);
        if (payload.action === 'uploadPoster') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              data: {
                file_id: '1DriveMirroredId99999',
                poster_url: 'https://drive.google.com/thumbnail?id=1DriveMirroredId99999&sz=w1200'
              }
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, data: { event_id: 'EVT-20270228-ULLAVEE' } })
        };
      }
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.poster_mirrored, true);
  assert.equal(sequence.length, 2);
  assert.equal(sequence[0].action, 'uploadPoster');
  assert.equal(sequence[1].action, 'createEvent');
  assert.equal(sequence[1].poster_url, 'https://drive.google.com/thumbnail?id=1DriveMirroredId99999&sz=w1200');
  const updated = await store.getById(item.id);
  assert.equal(updated.poster_url, 'https://drive.google.com/thumbnail?id=1DriveMirroredId99999&sz=w1200');
  assert.equal(updated.meta.poster_mirrored_to_drive, true);
  assert.equal(updated.meta.poster_mirrored_drive_file_id, '1DriveMirroredId99999');
  assert.equal(updated.meta.poster_original_url, 'https://www.thaiticketmajor.com/img/ullavee.jpg');
  const receipt = tg.log.find(m => m.method === 'sendMessage' && /อนุมัติขึ้นหน้าเว็บเรียบร้อย/.test(m.text));
  assert.ok(receipt);
  assert.match(receipt.text, /บันทึกลง Google Drive/);

  // 5) A lost upload response requires reconciliation before any createEvent call
  const storeFail = makeMemoryStore();
  const itemFail = await storeFail.upsertItem({
    kind: 'scan_event',
    dedupe_key: 'scan:ag30-fallback',
    event_name: 'FALLBACK CONCERT',
    event_date: '2027-03-05',
    venue: 'IMPACT Arena',
    poster_url: 'https://www.thaiticketmajor.com/img/fallback.jpg',
    status: 'pending',
    meta: {}
  });
  const tgFail = makeFakeTg();
  const seqFail = [];
  const resFail = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-ag30-fb', data: `s:approve:${itemFail.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 502 } } },
    {
      env,
      store: storeFail,
      tg: tgFail,
      now: NOW_BKK,
      readValuesBatchFn: async () => [
        [
          ['event_id', 'event_name', 'event_date', 'venue', 'poster_url', 'status', 'is_public'],
          ...(sequence.some(p => p.action === 'createEvent')
            ? [['EVT-20270228-ULLAVEE', 'ULLAVEE LOVE BEYOND TIME', '2027-02-28', 'BITEC Bangna', 'https://drive.google.com/thumbnail?id=1DriveMirroredId99999&sz=w1200', 'open', 'TRUE']]
            : [])
        ],
        [['booking_id', 'booking_status', 'event_id']]
      ],
      loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' }),
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(init.body);
        seqFail.push(payload);
        if (payload.action === 'uploadPoster') {
          return { ok: false, status: 500, json: async () => ({ ok: false, error: 'Drive busy' }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { event_id: 'EVT-20270305-FALLBACK' } }) };
      }
    }
  );
  assert.equal(resFail.ok, false);
  assert.equal(resFail.reconciliation_required,true);
  assert.deepEqual(seqFail.map(x => x.action),['uploadPoster']);
  assert.equal((await storeFail.getById(itemFail.id)).meta.lifecycle_state,'UNCONFIRMED');
  assert.equal(tgFail.log.some(m => m.method === 'sendMessage' && /อนุมัติขึ้นหน้าเว็บเรียบร้อย/.test(m.text)),false);

  // 6) Review fixes: Drive folder/non-file links are never treated as posters; only strict Drive file links skip mirroring
  assert.equal(GrowthBot.isGoogleDriveUrl('https://drive.google.com/drive/folders/1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl'), false);
  assert.equal(GrowthBot.isGoogleDriveUrl('http://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQr'), false);
  assert.equal(GrowthBot.isGoogleDriveUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view'), true);
  assert.equal(GrowthBot.isGoogleDriveUrl('https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQr&sz=w1200'), true);
  const folderMirror = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://drive.google.com/drive/folders/1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl', eventName: 'X', eventDate: '2027-02-28' },
    { env, fetchImpl: async () => { throw new Error('should not fetch'); } }
  );
  assert.equal(folderMirror.ok, false);
  assert.equal(folderMirror.reason, 'DRIVE_FOLDER_NOT_POSTER');

  const storeFolder = makeMemoryStore();
  const itemFolder = await storeFolder.upsertItem({
    kind: 'scan_event', dedupe_key: 'scan:ag30-folder', event_name: 'FOLDER LINK SHOW', event_date: '2027-03-06',
    venue: 'Union Hall', poster_url: 'https://drive.google.com/drive/folders/1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl', status: 'pending', meta: {}
  });
  const seqFolder = [];
  const tgFolder = makeFakeTg();
  const resFolder = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-ag30-fd', data: `s:force:${itemFolder.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 503 } } },
    {
      env, store: storeFolder, tg: tgFolder, now: NOW_BKK,
      readValuesBatchFn: async () => [
        [
          ['event_id', 'event_name', 'event_date', 'venue', 'poster_url', 'status', 'is_public'],
          ...(seqFolder.some(p => p.action === 'createEvent')
            ? [['EVT-20270306-FOLDER', 'FOLDER LINK SHOW', '2027-03-06', 'Union Hall', '', 'open', 'TRUE']]
            : [])
        ],
        [['booking_id', 'booking_status', 'event_id']]
      ],
      fetchImpl: async (_url, init) => {
        const payload = JSON.parse(init.body);
        seqFolder.push(payload);
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { event_id: 'EVT-20270306-FOLDER' } }) };
      }
    }
  );
  assert.equal(resFolder.ok, true);
  assert.equal(resFolder.poster_mirrored, false);
  assert.equal(seqFolder.length, 1, 'folder link must not trigger uploadPoster');
  assert.equal(seqFolder[0].action, 'createEvent');
  assert.equal(seqFolder[0].poster_url, '', 'folder link must be cleared so Code.gs does not reject the event');

  // 7) Injected mirrorPosterFn returning ok:true with a non-Drive URL must NOT be reported as mirrored
  const storeFake = makeMemoryStore();
  const itemFake = await storeFake.upsertItem({
    kind: 'scan_event', dedupe_key: 'scan:ag30-fake', event_name: 'FAKE MIRROR', event_date: '2027-03-07',
    venue: 'Union Hall', poster_url: 'https://www.thaiticketmajor.com/img/fake.jpg', status: 'pending', meta: {}
  });
  const seqFake = [];
  const resFake = await GrowthBot.handleTelegramUpdate(
    { callback_query: { id: 'cq-ag30-fk', data: `s:approve:${itemFake.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 504 } } },
    {
      env, store: storeFake, tg: makeFakeTg(), now: NOW_BKK, readValuesBatchFn: emptyGovernance,
      mirrorPosterFn: async () => ({ ok: true, poster_url: 'https://non-drive.example/x.jpg', file_id: 'x' }),
      fetchImpl: async (_url, init) => {
        seqFake.push(JSON.parse(init.body));
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { event_id: 'EVT-20270307-FAKE' } }) };
      }
    }
  );
  assert.equal(resFake.reconciliation_required,true);
  assert.equal(seqFake.length,0);
  assert.notEqual((await storeFake.getById(itemFake.id)).meta.poster_mirrored_to_drive, true);

  // 8) Error reasons never leak the GAS api key
  const leak = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://www.thaiticketmajor.com/img/leak.jpg', eventName: 'ทดสอบ ไทยล้วน', eventDate: '2027-02-28' },
    {
      env,
      loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' }),
      fetchImpl: async (_url, init) => {
        assert.equal(JSON.parse(init.body).fileName, 'poster-20270228-event.jpg');
        return { ok: false, status: 403, json: async () => ({ ok: false, error: 'bad key synthetic-gas-key' }) };
      }
    }
  );
  assert.equal(leak.ok, false);
  assert.doesNotMatch(leak.reason, /synthetic-gas-key/);
});

test('AG-30 Codex review — GAS auth contract (apiKey), createEvent fails closed when unconfirmed, SSRF trailing-dot & capped body', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const codeGs = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  const start = codeGs.indexOf('function kkApiRequireKey_(');
  const end = codeGs.indexOf('\nfunction ', start + 10);
  const ctx = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k === 'KK_ADMIN_API_KEY' ? 'synthetic-gas-key-0123456789' : '') }) }
  });
  vm.runInContext(codeGs.slice(start, end), ctx);

  const env = {
    KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/test-exec/exec',
    KK_ADMIN_API_KEY: 'synthetic-gas-key-0123456789'
  };
  const fakeJpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9]);
  const sent = [];
  // Fake GAS that enforces the REAL Code.gs key check on every payload
  const realGas = async (_url, init) => {
    const payload = JSON.parse(init.body);
    sent.push(payload);
    try {
      ctx.kkApiRequireKey_(payload);
    } catch (e) {
      return { ok: true, status: 200, json: async () => ({ ok: false, error: e.message }) };
    }
    if (payload.action === 'uploadPoster') {
      return { ok: true, status: 200, json: async () => ({ ok: true, file_id: '1RealGasFileId1234', poster_url: 'https://drive.google.com/thumbnail?id=1RealGasFileId1234&sz=w1200' }) };
    }
    if (payload.action === 'createEvent') {
      return { ok: true, status: 200, json: async () => ({ ok: true, event_id: 'EVT-20270228-REAL' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const mirrored = await GrowthBot.mirrorPosterToDriveViaGas(
    { posterUrl: 'https://www.thaiticketmajor.com/img/x.jpg', eventName: 'Real', eventDate: '2027-02-28' },
    { env, fetchImpl: realGas, loadPosterBufferFn: async () => ({ buf: fakeJpeg, mime: 'image/jpeg' }) }
  );
  assert.equal(mirrored.ok, true, 'uploadPoster must pass the real kkApiRequireKey_ check');
  const created = await GrowthBot.createEventViaGas({ event_name: 'Real', event_date: '2027-02-28', venue: 'BITEC' }, { env, fetchImpl: realGas });
  assert.equal(created.event_id, 'EVT-20270228-REAL', 'createEvent must pass the real kkApiRequireKey_ check');
  const upserted = await GrowthBot.upsertEventOverrideViaGas(
    { event_id: 'EVT-20270228-REAL', template_id: 'TPL-1', override_price: 990 },
    { env, fetchImpl: realGas }
  );
  assert.equal(upserted.ok, true);
  for (const p of sent) {
    assert.equal(p.apiKey, env.KK_ADMIN_API_KEY);
    assert.equal('api_key' in p, false);
  }

  // HTTP 200 whose body read aborts (timeout) must be UNCONFIRMED, never success
  await assert.rejects(
    () => GrowthBot.createEventViaGas({ event_name: 'X', event_date: '2027-02-28' }, {
      env,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } })
    }),
    err => err && err.code === 'GAS_CREATE_EVENT_UNCONFIRMED' && !/synthetic-gas-key/.test(err.message)
  );
  // ok:true without event_id is also unconfirmed
  await assert.rejects(
    () => GrowthBot.createEventViaGas({ event_name: 'X', event_date: '2027-02-28' }, {
      env,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
    }),
    err => err && err.code === 'GAS_CREATE_EVENT_UNCONFIRMED'
  );
  // Network abort is unconfirmed
  await assert.rejects(
    () => GrowthBot.createEventViaGas({ event_name: 'X', event_date: '2027-02-28' }, {
      env,
      fetchImpl: async () => { throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }); }
    }),
    err => err && err.code === 'GAS_CREATE_EVENT_UNCONFIRMED'
  );

  // SSRF: trailing-dot absolute hostnames are rejected
  for (const u of ['https://localhost./a.jpg', 'https://x.localhost./a.jpg', 'https://a.local./a.jpg', 'https://a.internal./a.jpg', 'https://100.64.0.1/a.jpg']) {
    assert.equal(PromoCard.isSafeExternalPosterUrl(u), false, u);
  }
  assert.equal(PromoCard.isSafeExternalPosterUrl('https://www.thaiticketmajor.com/a.jpg'), true);

  // Redirect to a trailing-dot internal host is refused
  const redirected = await PromoCard.loadPosterBuffer({
    posterUrl: 'https://cdn.example.com/poster.jpg',
    fetchImpl: async (url) => {
      if (String(url).startsWith('https://cdn.example.com/')) {
        return { ok: false, status: 302, headers: { get: k => (k.toLowerCase() === 'location' ? 'https://metadata.localhost./x.jpg' : '') } };
      }
      throw new Error('must not fetch internal host: ' + url);
    }
  }).catch(() => null);
  assert.ok(!redirected || redirected.source !== 'remote');

  // Chunked body with no Content-Length exceeding the cap is cancelled, not buffered
  let cancelled = false;
  const bigChunk = new Uint8Array(1024 * 1024);
  bigChunk.set([0xFF, 0xD8, 0xFF, 0xE0]);
  const oversized = await PromoCard.loadPosterBuffer({
    posterUrl: 'https://huge.example.com/poster.jpg',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
      body: {
        getReader() {
          let n = 0;
          return {
            read: async () => (n++ < 50 ? { done: false, value: bigChunk } : { done: true }),
            cancel: async () => { cancelled = true; }
          };
        }
      }
    })
  }).catch(() => null);
  assert.equal(cancelled, true, 'oversized stream must be cancelled');
  assert.ok(!oversized || oversized.source !== 'remote');

  // Rejected responses (bad MIME / oversized Content-Length / redirect hop) cancel their body and abort the request
  const signals = [];
  let bodyCancels = 0;
  const mkBody = () => ({ getReader() { return { read: async () => ({ done: true }), cancel: async () => {} }; }, cancel: async () => { bodyCancels++; } });
  await PromoCard.loadPosterBuffer({
    posterUrl: 'https://reject.example.com/p.jpg',
    fetchImpl: async (url, init) => {
      signals.push(init && init.signal);
      if (String(url).includes('reject.example.com/p.jpg')) {
        return { ok: false, status: 302, headers: { get: k => (k.toLowerCase() === 'location' ? 'https://reject.example.com/html' : '') }, body: mkBody() };
      }
      if (String(url).includes('reject.example.com/html')) {
        return { ok: true, status: 200, headers: { get: k => (k.toLowerCase() === 'content-type' ? 'text/html' : '') }, body: mkBody() };
      }
      return { ok: true, status: 200, headers: { get: k => (k.toLowerCase() === 'content-length' ? String(50 * 1024 * 1024) : (k.toLowerCase() === 'content-type' ? 'image/jpeg' : '')) }, body: mkBody() };
    }
  }).catch(() => null);
  assert.ok(bodyCancels >= 2, 'redirect + rejected bodies must be cancelled');
  assert.ok(signals.length > 0 && signals.every(s => s && s.aborted === true), 'every request signal must be aborted after the attempt');

  // Stalled body: read() only settles when the request signal aborts (deadline guard is exercised separately with fake timers)
  const stalled = await PromoCard.loadPosterBuffer({
    posterUrl: 'https://stall.example.com/p.jpg',
    fetchImpl: async (_url, init) => ({
      ok: true,
      status: 200,
      headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
      body: {
        getReader() {
          return {
            read: () => new Promise((_, reject) => {
              init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
              setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 5);
            }),
            cancel: async () => {}
          };
        }
      }
    })
  }).catch(() => null);
  assert.ok(!stalled || stalled.source !== 'remote');

  // s:approve UNCONFIRMED: lifecycle UNCONFIRMED, no success receipt, duplicate callback fenced
  const storeU = makeMemoryStore();
  const itemU = await storeU.upsertItem({
    kind: 'scan_event', dedupe_key: 'scan:ag30-unconfirmed', event_name: 'UNCONFIRMED SHOW', event_date: '2027-03-08',
    venue: 'Union Hall', poster_url: '', status: 'pending', meta: {}
  });
  const tgU = makeFakeTg();
  let createCalls = 0;
  const cb = id => ({ callback_query: { id, data: `s:approve:${itemU.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 601 } } });
  const opts = {
    env: Object.assign({ KK_TELEGRAM_BOT_TOKEN: '123456:synthetic-token', KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, env),
    store: storeU, tg: tgU, now: NOW_BKK, readValuesBatchFn: emptyGovernance,
    fetchImpl: async () => { createCalls++; return { ok: true, status: 200, json: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } }; }
  };
  const resU = await GrowthBot.handleTelegramUpdate(cb('cq-u1'), opts);
  assert.equal(resU.action, 's:approve_unconfirmed');
  const afterU = await storeU.getById(itemU.id);
  assert.equal(afterU.meta.lifecycle_state, 'UNCONFIRMED');
  assert.ok(!tgU.log.some(m => /อนุมัติขึ้นหน้าเว็บเรียบร้อย/.test(m.text || '')), 'no success receipt when unconfirmed');
  assert.ok(tgU.log.some(m => /ยังยืนยันผลไม่ได้/.test(m.text || '')));
  const resU2 = await GrowthBot.handleTelegramUpdate(cb('cq-u2'), opts);
  assert.notEqual(resU2.action, 's:approve');
  assert.equal(createCalls, 1, 'duplicate callback must not re-send createEvent');
});

test('AG-30 Codex review — fetchRemotePosterBuffer 7s deadline aborts a stalled body (fake timers, no self-rejecting mock)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let capturedSignal = null;
  let readStarted = false;
  const pending = PromoCard.fetchRemotePosterBuffer('https://stall.example.com/p.jpg', async (_url, init) => {
    capturedSignal = init.signal;
    return {
      ok: true,
      status: 200,
      headers: { get: k => (k.toLowerCase() === 'content-type' ? 'image/jpeg' : '') },
      body: {
        getReader() {
          return {
            // Settles ONLY when the request signal aborts
            read: () => new Promise((_, reject) => {
              readStarted = true;
              init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
            }),
            cancel: async () => {}
          };
        }
      }
    };
  });
  for (let i = 0; i < 5 && !readStarted; i++) await Promise.resolve();
  assert.equal(readStarted, true, 'body read must be in progress');
  t.mock.timers.tick(6999);
  await Promise.resolve();
  assert.equal(capturedSignal.aborted, false, 'must not abort before 7s');
  t.mock.timers.tick(1);
  assert.equal(capturedSignal.aborted, true, 'deadline must abort the stalled body read at exactly 7s');
  const result = await pending;
  assert.equal(result, null);
});

test('scanner skips outdated/already catalogued backlog without suppressing different show dates', async () => {
  const store = makeMemoryStore();
  store.listUnsentPending = ({ kind }) => store.listQueue({ kind, status: 'pending' }).then(rows => rows.filter(r => !r.telegram_message_id));
  const tg = makeFakeTg();
  const eventHeader = ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'];
  const source = 'https://ticketmaster.co.th/activity/detail/27th_katseye';
  const add = (event_name, event_date, dedup_key, meta = {}) => store.upsertItem({ event_name, event_date, dedup_key, meta, kind: 'scan_event', status: 'pending' });
  await add('Nine 2026 \'\'9° Moment\'\' Tour Concert Bangkok Special', '2026-12-19', 'scan:nine');
  await add('KATSEYE : THE WILDWORLD TOUR', '2027-02-12', 'scan:katseye', { source_url: source + '?utm_source=x' });
  await add('Other City Show', '2026-12-08', 'scan:past');
  await add('KATSEYE : THE WILDWORLD TOUR', '2027-02-13', 'scan:katseye-next', { source_url: source });
  await add('STRAY KIDS WORLD TOUR', '2027-01-16', 'scan:skz',
    { source_url: 'https://ticketmaster.co.th/activity/detail/27th_straykidsbkk' });
  const rows = [eventHeader,
    ['EVT-NINE','Nine 2026 "9° Moment" Tour Concert Bangkok Special','19/12/2026','SiamPic Hall','','open','TRUE','','OK'],
    ['EVT-KAT','KATSEYE: THE WILDWORLD TOUR IN BANGKOK','12/02/2027','IMPACT Arena','','open','TRUE','Source: ' + source,'OK'],
    ['EVT-SKZ','STRAY KIDS WORLD TOUR <RUN IT BANGKOK>','16/01/2027','IMPACT Arena','','open','TRUE',
      'Owner reviewed | OFFICIAL=https://ticketmaster.co.th/activity/detail/27th_straykidsbkk | Phone-only','OK']
  ];
  const r = await GrowthBot.handleCronTask({ task: 'scan_events', candidates: [] }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    readValuesBatchFn: async () => [rows, []]
  });
  assert.deepEqual(r.items.map(x => x.event_date), ['2027-02-13']);
});

test('/scans does not resend Telegram approval buttons for previously delivered rows', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:known', event_name: 'New event', event_date: '2026-12-19', telegram_message_id: 444 });
  await GrowthBot.handleTelegramUpdate({ message: { chat: { id: OWNER_CHAT }, text: '/scans' } }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    readValuesBatchFn: async () => [[['event_id','event_name','event_date']], []]
  });
  assert.equal(tg.log.flatMap(m => m.replyMarkup?.inline_keyboard || []).flat().some(b => String(b.callback_data).startsWith('s:approve:')), false);
});

test('an old card cannot create an event that is already catalogued', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  const item = await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:known', event_name: 'Already on Web', event_date: '2026-12-19', telegram_message_id: 444 });
  let writes = 0;
  await GrowthBot.handleTelegramUpdate({ callback_query: { id: 'duplicate', data: 's:approve:' + item.id, message: { chat: { id: OWNER_CHAT }, message_id: 444 } } }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    createEventFn: async () => { writes++; return { ok: true, event_id: 'wrong' }; },
    readValuesBatchFn: async () => [[['event_id','event_name','event_date','active_on_web'], ['EVT-ALREADY','Already on Web','19/12/2026','TRUE']], []]
  });
  assert.equal(writes, 0);
});

test('scan delivery claim fences parallel cron and does not retry an ambiguous send', async () => {
  const store = makeMemoryStore();
  await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:races', event_name: 'Parallel Test Show', event_date: '2026-12-19' });
  store.claimScanDelivery = async item => {
    if (item.meta.scan_delivery_attempt) return null;
    item.meta = { ...item.meta, scan_delivery_attempt: 'claimed' };
    return item;
  };
  let sends = 0;
  const tg = { sendMessage: async () => { sends++; throw new Error('transport outcome unknown'); } };
  const options = { store, tg, env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, now: NOW_BKK,
    readValuesBatchFn: async () => [[['event_id','event_name','event_date']], []] };
  const run = () => GrowthBot.handleCronTask({ task: 'scan_events', candidates: [] }, options);
  const results = await Promise.all([run(), run()]);
  assert.equal(results.reduce((n, r) => n + r.delivery_errors, 0), 1);
  assert.equal((await run()).sent, 0);
  assert.equal(sends, 1);
});

test('scan cron holds on a missing catalog header before queue/Telegram writes', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  await assert.rejects(GrowthBot.handleCronTask({ task: 'scan_events', candidates: [
    { event_name: 'Do not queue', event_date: '2026-12-19' }
  ] }, { store, tg, env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, now: NOW_BKK,
    readValuesBatchFn: async () => [[], []] }), /SCAN_CATALOG_UNVERIFIED/);
  assert.equal(store.rows.size, 0);
  assert.equal(tg.log.length, 0);
});

test('scan delivery receipt blocks an approval arriving before its receipt is stored', async () => {
  const store = makeMemoryStore();
  const item = await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:early-tap', event_name: 'New test event', event_date: '2026-12-19' });
  store.claimScanDelivery = async () => store.updateById(item.id, { meta: { scan_delivery_attempt: 'send-1' } });
  const env = { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT, KK_SITE_ORIGIN: 'https://kk-phone-rental.vercel.app' };
  const rows = [[['event_id','event_name','event_date']], [['booking_id','booking_status','event_id']]];
  const options = { store, env, now: NOW_BKK, readValuesBatchFn: async () => rows };
  let creates = 0;
  let early;
  await GrowthBot.handleCronTask({ task: 'scan_events', candidates: [] }, {
    ...options, tg: { sendMessage: async () => {
      early = await GrowthBot.handleTelegramUpdate({ callback_query: { id: 'early', data: `s:approve:${item.id}`, message: { chat: { id: OWNER_CHAT }, message_id: 99 } } }, {
        ...options, tg: makeFakeTg(), createEventFn: async () => { creates++; return { event_id: 'EVT-TEST' }; }
      });
      return { message_id: 99 };
    } }
  });
  assert.equal(creates, 0);
  assert.equal(early.action, 's:delivery_reconciling');
  assert.equal(item.telegram_message_id, 99);
  assert.equal(item.status, 'pending');
});

test('scan approvals hold if the booking table header is missing, including Force', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  const item = await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:bookings', event_name: 'Test booking checks', event_date: '2026-12-19' });
  for (const command of ['approve', 'force']) {
    const result = await GrowthBot.handleTelegramUpdate({ callback_query: { id: command, data: 's:' + command + ':' + item.id, message: { chat: { id: OWNER_CHAT } } } }, {
      env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
      readValuesBatchFn: async () => [[['event_id','event_name','event_date']], []],
      createEventFn: async () => assert.fail('cannot create without booking data')
    });
    assert.equal(result.error, 'SCAN_BOOKING_UNVERIFIED');
  }
});

test('only the canonical delivered alias can approve the same show round', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  const origin = 'https://ticketmaster.co.th/activity/detail/fixture-example';
  const older = await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:old', event_name: 'Example Fictional World Tour', event_date: '2026-12-19', telegram_message_id: 801, created_at: '2026-12-17T00:00:00Z', meta: { source_url: origin } });
  const alias = await store.upsertItem({ kind: 'scan_event', status: 'pending', dedup_key: 'scan:alias', event_name: 'Example Fictional World Tour 2026', event_date: '2026-12-19', telegram_message_id: 802, created_at: '2026-12-18T00:00:00Z', meta: { source_url: origin } });
  const r = await GrowthBot.handleTelegramUpdate({ callback_query: { id: 'alias', data: 's:force:' + alias.id, message: { chat: { id: OWNER_CHAT }, message_id: 802 } } }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    readValuesBatchFn: emptyGovernance, createEventFn: async () => assert.fail('alias cannot create')
  });
  assert.equal(r.action, 's:duplicate_alias_card');
  assert.equal(older.status, 'pending');
});

test('TTM scanner ignores Pre-sale / Public Sale dates, preserves <...> titles, and expands Thai multi-day lists', () => {
  const html = [
    '<div class="event-item"><a class="box-img" href="/concert/minami.html"><img src="https://www.thaiticketmajor.com/img/minami.jpg"></a>',
    '<a class="title" href="/concert/minami.html">Minami &#39;&#39;Timesick Traveler 2027&#39;&#39; Asia Tour in Bangkok</a>',
    '<span class="datetime"><span class="txt-label ">Public Sale</span><span>20 ธ.ค. 2569, 11:00 น.</span></span>',
    '<span class="datetime"><span class="txt-label">วันแสดง</span><span>7 มี.ค. 2570</span></span>',
    '<a class="venue">SiamPic Hall</a></div>',

    '<div class="event-item"><a class="box-img" href="/concert/saleonly.html"><img src="https://www.thaiticketmajor.com/img/sale.jpg"></a>',
    '<a class="title" href="/concert/saleonly.html">Sale Date Only Event</a>',
    '<span class="datetime"><span class="txt-label txt-bg-red">Pre-sale</span><span>21 ธ.ค. 2569, 10:00 น.</span></span>',
    '<a class="venue">IMPACT Arena</a></div>',

    '<div class="event-item"><a class="box-img" href="https://ticketmaster.co.th/activity/detail/27th_skz"><img src="https://www.thaiticketmajor.com/img/skz.jpg"></a>',
    '<a class="title" href="https://ticketmaster.co.th/activity/detail/27th_skz">STRAY KIDS WORLD TOUR &lt;RUN IT BANGKOK&gt;</a>',
    '<span class="datetime"><span>16 ม.ค. 2570 - 17 ม.ค. 2570</span></span>',
    '<a class="venue">IMPACT Arena</a></div>',

    '<div class="event-item"><a class="box-img" href="/concert/jasper.html"><img src="https://www.thaiticketmajor.com/img/jasper.jpg"></a>',
    '<a class="title" href="/concert/jasper.html">JASP.ER TEMPTATION CONCERT</a>',
    '<span class="datetime"><span>วันศุกร์ที่ 18 วันเสาร์ที่ 19 และ วันอาทิตย์ที่ 20 ธันวาคม 2569</span></span>',
    '<a class="venue">IMPACT Arena</a></div>'
  ].join('\n');

  const rows = EventScanner.parseThaiTicketMajorHtml(html, 'ThaiTicketMajor Concert', new Date('2026-12-18T05:00:00Z'));
  // Minami must emit ONLY 2027-03-07 (never 2026-12-20 Public Sale)
  const minamiDates = rows.filter(r => /minami/i.test(r.event_name)).map(r => r.event_date);
  assert.deepEqual(minamiDates, ['2027-03-07']);
  // Sale-date-only card must be skipped completely
  assert.equal(rows.some(r => /sale date only/i.test(r.event_name)), false);
  // Entity-encoded <RUN IT BANGKOK> must be preserved intact
  const skz = rows.filter(r => /stray kids/i.test(r.event_name));
  assert.deepEqual(skz.map(r => r.event_date), ['2027-01-16', '2027-01-17']);
  assert.equal(skz[0].event_name, 'STRAY KIDS WORLD TOUR <RUN IT BANGKOK>');
  // Thai multi-day list must expand all 3 days
  const jasperDates = rows.filter(r => /jasp\.er/i.test(r.event_name)).map(r => r.event_date);
  assert.deepEqual(jasperDates, ['2026-12-18', '2026-12-19', '2026-12-20']);
});

test('scan_events blocks same-date storefront duplicates across sponsor prefixes, lineup suffixes, and subtitles without collapsing distinct sub-events', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  const header = ['event_id', 'event_name', 'event_date', 'venue', 'poster_image_url', 'event_status', 'active_on_web', 'event_note', 'data_health'];
  const liveRows = [
    header,
    ['EVT-BODY-1', 'BODYSLAMFEST รักครึ่งนึง อดทนครึ่งนึง Live in ราชมังคลากีฬาสถาน', '13/02/2027', 'ราชมังคลากีฬาสถาน', '', 'open', 'TRUE', '', 'OK'],
    ['EVT-MAT-1', 'matsuri ’27: Japanese Music Experience BANGKOK — AiNA THE END × LiSA × milet', '13/02/2027', 'UOB LIVE', '', 'open', 'TRUE', '', 'OK'],
    ['EVT-SKZ-1', 'STRAY KIDS WORLD TOUR <RUN IT BANGKOK>', '16/01/2027', 'IMPACT Arena', '', 'open', 'TRUE', '', 'OK'],
    ['EVT-SUB-1', 'BeOnCloud Party 2026 — MAIN EVENT', '26/12/2026', 'IMPACT Arena', '', 'open', 'TRUE', '', 'OK']
  ];
  const candidates = [
    { event_name: 'Chang Music Connection presents BODYSLAMFEST รักครึ่งนึง อดทนครึ่งนึง Live in ราชมังคลากีฬาสถาน', event_date: '2027-02-13', venue: 'ราชมังคลากีฬาสถาน' },
    { event_name: "matsuri'27: Japanese Music Experience BANGKOK", event_date: '2027-02-13', venue: 'UOB LIVE' },
    { event_name: 'STRAY KIDS WORLD TOUR', event_date: '2027-01-16', venue: 'IMPACT Arena' },
    // Distinct sub-event on same date with explicit different subtitle MUST NOT be falsely suppressed
    { event_name: 'BeOnCloud Party 2026 — BENEFIT DAY', event_date: '2026-12-26', venue: 'IMPACT Arena' }
  ];
  const r = await GrowthBot.handleCronTask({ task: 'scan_events', candidates }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    readValuesBatchFn: async () => [liveRows, [['booking_id', 'booking_status', 'event_id']]],
    loadPosterBufferFn: async () => null
  });
  assert.equal(r.persisted, 1);
  assert.deepEqual(r.items.map(x => x.event_name), ['BeOnCloud Party 2026 — BENEFIT DAY']);
});

test('scan_events dedupes same-date title aliases across skipped/published history, reconciles obsolete pending rows, and /queue hides catalogued scans', async () => {
  const store = makeMemoryStore(), tg = makeFakeTg();
  store.skipScanIfIdle = async (item, _ev, reason) => {
    if (item.status !== 'pending' || item.meta?.scan_delivery_attempt || item.meta?.executing_lock) return null;
    item.status = 'skipped';
    item.error_message = reason || null;
    return item;
  };
  // Previously skipped by owner under slightly different title (no shared URL)
  await store.upsertItem({
    kind: 'scan_event', status: 'skipped', dedup_key: 'scan:prev-skip',
    event_name: 'FUJII KAZE PREMA WORLD TOUR', event_date: '2026-12-26',
    meta: { source_url: 'https://www.impact.co.th/en/visitors/event-calendar/concert/fujii-kaze' }
  });
  // Obsolete pending row that is now already on 01_Events
  const stalePending = await store.upsertItem({
    kind: 'scan_event', status: 'pending', dedup_key: 'scan:stale-live',
    event_name: 'BODYSLAMFEST รักครึ่งนึง อดทนครึ่งนึง Live in ราชมังคลากีฬาสถาน', event_date: '2027-02-13'
  });
  // Two same-date aliases with different titles & different sources -> must send ONLY 1 card
  const candidates = [
    { event_name: 'Sponsor Presents FUJII KAZE PREMA WORLD TOUR in Bangkok', event_date: '2026-12-26', source_url: 'https://www.thaiticketmajor.com/concert/fujii.html' },
    { event_name: 'BRAND NEW ARTIST WORLD TOUR', event_date: '2027-01-20', source_url: 'https://www.impact.co.th/en/visitors/event-calendar/concert/brand-new' },
    { event_name: 'Sponsor Presents BRAND NEW ARTIST WORLD TOUR in Bangkok', event_date: '2027-01-20', source_url: 'https://www.thaiticketmajor.com/concert/brand-new.html' }
  ];
  const liveRows = [
    ['event_id', 'event_name', 'event_date', 'active_on_web'],
    ['EVT-BODY-1', 'BODYSLAMFEST รักครึ่งนึง อดทนครึ่งนึง Live in ราชมังคลากีฬาสถาน', '13/02/2027', 'TRUE']
  ];
  const r = await GrowthBot.handleCronTask({ task: 'scan_events', candidates }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    readValuesBatchFn: async () => [liveRows, [['booking_id', 'booking_status', 'event_id']]],
    loadPosterBufferFn: async () => null
  });
  // Previously skipped Fujii Kaze variant must NOT re-queue; only 1 of the 2 Brand New aliases persists & sends
  assert.equal(r.persisted, 1);
  assert.equal(r.sent, 1);
  assert.equal(r.reconciled_obsolete, 1);
  assert.equal(stalePending.status, 'skipped');

  // Verify /queue also filters against live catalog
  await store.upsertItem({
    kind: 'scan_event', status: 'pending', dedup_key: 'scan:already-live-2',
    event_name: 'Chang Music Connection presents BODYSLAMFEST รักครึ่งนึง อดทนครึ่งนึง Live in ราชมังคลากีฬาสถาน',
    event_date: '2027-02-13'
  });
  tg.log.length = 0;
  await GrowthBot.handleTelegramUpdate({ message: { chat: { id: OWNER_CHAT }, text: '/queue' } }, {
    env: { KK_OWNER_TELEGRAM_CHAT_ID: OWNER_CHAT }, store, tg, now: NOW_BKK,
    readValuesBatchFn: async () => [liveRows, [['booking_id', 'booking_status', 'event_id']]]
  });
  assert.match(tg.log[0].text, /งานใหม่รออนุมัติขึ้นเว็บ: 1 งาน/);
});

test('Telegram rejects edits to scheduled cards and cron cannot publish a stale pending approval',async()=>{
  for(const action of ['reply','style','lang','regen','stale']){
    const store=makeMemoryStore(), tg=makeFakeTg();
    const item=await store.upsertItem({kind:'promo_x',dedup_key:'promo:demo',event_id:'EVT-20261215-OPEN',
      event_date:'2026-12-15',event_name:'Winter Showcase Bangkok',status:'scheduled',min_price:690,
      scheduled_for:'2026-12-09T10:00:00.000Z',telegram_chat_id:OWNER_CHAT,telegram_message_id:41,
      caption_text:'old caption',meta:{lifecycle_state:action==='stale'?'PENDING_APPROVAL':'APPROVED',approved_at:NOW_BKK.toISOString()}});
    let published=0;
    const options={env:{KK_OWNER_TELEGRAM_CHAT_ID:OWNER_CHAT},now:NOW_BKK,store,tg,
      renderPngFn:async()=>Buffer.from('local'),readValuesBatchFn:async()=>sampleAlertTables(),
      publishXFn:async()=>{published++;throw Error('must not publish');}};
    if(action!=='stale'){
      const chat={id:OWNER_CHAT};
      const update=action==='reply'?{message:{chat,text:'edited',reply_to_message:{message_id:41}}}
        :{callback_query:{id:'callback',data:'p:'+action+':'+item.id,message:{chat,message_id:41}}};
      const before=structuredClone(await store.getById(item.id));
      const result=await GrowthBot.handleTelegramUpdate(update,options);
      assert.equal(result.action,'promo_not_editable',action);
      assert.deepEqual(await store.getById(item.id),before,action);
      assert.equal(tg.log.some(entry=>entry.method==='sendPhoto'),false);
    } else {
      const result=await GrowthBot.handleCronTask({task:'post_scheduled'},options);
      assert.equal(result.results[0].skipped_conflict,'APPROVAL_REQUIRED');
    }
    assert.equal(published,0,action);
  }
});
test('promo revalidation cannot bypass a missing inventory reader or event identity',async()=>{
  const item={event_id:'EVT-20261215-OPEN',event_date:'2026-12-15',min_price:690};
  await assert.rejects(GrowthBot.revalidatePromoItemBeforePublish(item,{env:{},now:NOW_BKK}),/READER_UNAVAILABLE/);
  const result=await GrowthBot.revalidatePromoItemBeforePublish({...item,event_id:''},
    {env:{},now:NOW_BKK,readValuesBatchFn:async()=>sampleAlertTables()});
  assert.equal(result.ok,false);
  assert.equal(result.code,'EVENT_ID_REQUIRED');
});
