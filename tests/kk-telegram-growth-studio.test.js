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
  let seq = 1;
  const toUuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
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
    async sendPhoto(chatId, pngBuffer, caption, replyMarkup) {
      const message_id = ++msgSeq;
      log.push({ method: 'sendPhoto', chatId, bytes: pngBuffer.length, caption, replyMarkup, message_id });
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
  assert.match(c0, /https:\/\/kk-phone-rental\.vercel\.app\/event\/EVT-20261215-OPEN/);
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
});
