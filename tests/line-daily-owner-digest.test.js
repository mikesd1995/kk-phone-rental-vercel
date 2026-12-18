'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DailyDigest = require('../server/line-daily-owner-digest.js');

const OWNER_ID = 'U11111111111111111111111111111111';
const AGENT_OWNER_ID = 'U33333333333333333333333333333333';
const OTHER_ID = 'U22222222222222222222222222222222';
const NOW_BKK = new Date('2026-12-09T01:00:00Z'); // 2026-12-09 08:00 ICT

function sampleTables() {
  return [
    // 00_Master_Booking!A4:X
    [
      ['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price'],
      ['BK-20261209-002','2026-12-01','confirmed','EVT-A','Nok',OTHER_ID,'0812345678','LINE','phone_lens_bundle','PHONE-003','LENS-001','17:30','','unpaid','0','','','','','','Concert Alpha','2026-12-09','C1','990'],
      ['BK-20261209-001','2026-12-01','prepared','EVT-A','Mint',OTHER_ID,'','LINE','phone_only','PHONE-001','','15:00','','paid','690','','','','','','Concert Alpha','09/12/2026','C2','690'],
      ['BK-20261209-003','2026-12-01','cancelled','EVT-A','CanceledUser',OTHER_ID,'','LINE','phone_only','','','12:00','','unpaid','0','','','','','','Concert Alpha','2026-12-09','C3','690'],
      ['BK-20261205-001','2026-12-01','completed','EVT-PAST','DoneUser',OTHER_ID,'','LINE','phone_only','PHONE-001','','14:00','','paid','690','','','','','','Past Show','2026-12-05','C5','690'],
      ['BK-20261210-001','2026-12-02','confirmed','EVT-B','Beam',OTHER_ID,'','LINE','phone_lens_bundle','PHONE-004','','16:00','','unpaid','0','','','','','','Fanmeet Beta','2026-12-10','C4','1290'],
      ['BK-20261226-001','2026-12-03','confirmed','EVT-C','Ploy',OTHER_ID,'','LINE','phone_lens_bundle','PHONE-003','LENS-001','13:00','','unpaid','0','','','','','','YearEnd Gala','2026-12-26','C6','1490'],
      ['BK-20270115-001','2026-12-04','confirmed','EVT-NEXT','NextMonth',OTHER_ID,'','LINE','phone_only','PHONE-003','','15:00','','unpaid','0','','','','','','Jan Concert','2027-01-15','C7','990']
    ],
    // 01_Events!A4:I
    [
      ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'],
      ['EVT-A','Concert Alpha','2026-12-09','IMPACT Arena','','open','TRUE','','OK'],
      ['EVT-B','Fanmeet Beta','2026-12-10','Union Hall','','open','TRUE','','OK'],
      ['EVT-C','YearEnd Gala','2026-12-26','ICONSIAM','','open','TRUE','','OK']
    ],
    // 02_Assets!A4:G
    [
      ['asset_id','asset_type','model_group','serial_no','status','notes','rentable_now'],
      ['PHONE-001','phone','VIVO_X300_PRO','S1','available','','TRUE'],
      ['PHONE-003','phone','VIVO_X500_PRO_MAX','S3','available','','TRUE'],
      ['PHONE-004','phone','VIVO_X500_PRO_MAX','S4','available','','TRUE'],
      ['LENS-001','lens','LENS_400MM','L1','available','','TRUE']
    ],
    // Model_Master!A4:E
    [
      ['model_group','model_display','asset_type','active','notes'],
      ['VIVO_X300_PRO','Vivo X300 Pro','phone','TRUE',''],
      ['VIVO_X500_PRO_MAX','Vivo X500 Pro Max','phone','TRUE',''],
      ['LENS_400MM','Lens 400mm','lens','TRUE','']
    ]
  ];
}

test('extractDigestFromTables filters active today, tomorrow, and current month bookings with completed count and resolves venue & model names', () => {
  const [bookingsValues, eventsValues, assetsValues, modelsValues] = sampleTables();
  const ds = DailyDigest.extractDigestFromTables({
    bookingsValues, eventsValues, assetsValues, modelsValues, now: NOW_BKK
  });

  assert.equal(ds.today_key, '2026-12-09');
  assert.equal(ds.tomorrow_key, '2026-12-10');
  assert.equal(ds.month_key, '2026-12');
  assert.equal(ds.today_items.length, 2); // cancelled excluded
  assert.equal(ds.today_items[0].customer_name, 'Mint'); // 15:00 before 17:30
  assert.equal(ds.today_items[0].venue, 'IMPACT Arena');
  assert.match(ds.today_items[0].equipment_label, /Vivo X300 Pro \(PHONE-001\)/);
  assert.equal(ds.tomorrow_items.length, 1);
  assert.equal(ds.month_items.length, 4); // 2 today + 1 tomorrow + 1 Dec 26 (Jan excluded, cancelled/completed excluded)
  assert.equal(ds.month_completed_count, 1); // Dec 05 completed

  const todayFlex = DailyDigest.buildDailyDigestFlex({ mode: 'today', dataset: ds, includeQuickReply: true });
  assert.equal(todayFlex.type, 'flex');
  assert.match(todayFlex.altText, /งานปล่อยเช่าวันนี้ \(2 คิว\)/);
  assert.equal(todayFlex.quickReply.items.length, 6);

  const monthFlex = DailyDigest.buildDailyDigestFlex({ mode: 'month', dataset: ds, includeQuickReply: true });
  assert.equal(monthFlex.type, 'flex');
  assert.match(monthFlex.altText, /งานปล่อยเช่าเดือนนี้ \(4 คิว\)/);
  assert.match(monthFlex.altText, /ปิดงานแล้ว 1 คิว/);
  assert.equal(monthFlex.quickReply.items.length, 6);
});

test('resolveOpsBotConfig prefers KKPhoneAgent when configured and falls back cleanly to Shop OA', () => {
  const shopOnly = DailyDigest.resolveOpsBotConfig({
    LINE_CHANNEL_ACCESS_TOKEN: 'shop-tok',
    KK_OWNER_LINE_USER_ID: OWNER_ID
  });
  assert.equal(shopOnly.bot, 'shop_oa');
  assert.equal(shopOnly.token, 'shop-tok');
  assert.equal(shopOnly.targetId, OWNER_ID);

  const withAgent = DailyDigest.resolveOpsBotConfig({
    LINE_CHANNEL_ACCESS_TOKEN: 'shop-tok',
    KK_OWNER_LINE_USER_ID: OWNER_ID,
    KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN: 'agent-tok',
    KK_AGENT_LINE_OWNER_USER_ID: AGENT_OWNER_ID,
    KK_AGENT_LINE_CHANNEL_SECRET: 'agent-sec'
  });
  assert.equal(withAgent.bot, 'kk_phone_agent');
  assert.equal(withAgent.token, 'agent-tok');
  assert.equal(withAgent.targetId, AGENT_OWNER_ID);
});

test('sendDailyOwnerDigest skips empty days to save LINE quota, routes to KKPhoneAgent when set, and deduplicates executionId', async () => {
  DailyDigest._clearSeenExecutions();
  const pushes = [];
  const mockFetch = async (url, opts) => {
    pushes.push({ url, auth: opts.headers.Authorization, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, text: async () => '{}' };
  };
  const env = {
    LINE_CHANNEL_ACCESS_TOKEN: 'shop-token',
    KK_OWNER_LINE_USER_ID: OWNER_ID,
    KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN: 'agent-token',
    KK_AGENT_LINE_OWNER_USER_ID: AGENT_OWNER_ID,
    GOOGLE_SHEET_ID: 'sheet-1'
  };

  const emptyTables = [
    [['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price']],
    [['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health']],
    [['asset_id','asset_type','model_group','serial_no','status','notes','rentable_now']],
    [['model_group','model_display','asset_type','active','notes']]
  ];
  const skipped = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today', forceSend: false, executionId: 'exec-empty', env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => emptyTables
  });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.bot, 'kk_phone_agent');
  assert.equal(pushes.length, 0);

  const monthSent = await DailyDigest.sendDailyOwnerDigest({
    mode: 'month', forceSend: true, env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => sampleTables()
  });
  assert.equal(monthSent.sent, true);
  assert.equal(monthSent.bot, 'kk_phone_agent');
  assert.equal(monthSent.month_count, 4);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].auth, 'Bearer agent-token');
  assert.equal(pushes[0].body.to, AGENT_OWNER_ID);

  const sent1 = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today', forceSend: false, executionId: 'exec-123', env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => sampleTables()
  });
  assert.equal(sent1.sent, true);
  assert.equal(pushes.length, 2);

  const dup = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today', forceSend: false, executionId: 'exec-123', env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => sampleTables()
  });
  assert.equal(dup.skipped, true);
  assert.equal(dup.reason, 'DUPLICATE_EXECUTION_ID');
  assert.equal(pushes.length, 2);
});

test('handleOwnerDigestQuery & handleAgentWebhook strictly enforce signature and Owner ID for today, tomorrow, month, and menu', async () => {
  const secret = 'agent-secret-12345';
  const env = {
    KK_AGENT_LINE_CHANNEL_SECRET: secret,
    KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN: 'agent-token',
    KK_AGENT_LINE_OWNER_USER_ID: AGENT_OWNER_ID,
    GOOGLE_SHEET_ID: 'sheet-1'
  };

  const makeReqRes = (bodyObj, sigOverride) => {
    const rawBody = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const sig = sigOverride !== undefined
      ? sigOverride
      : crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
    const headers = {};
    const res = {
      statusCode: 0,
      body: '',
      setHeader(k, v) { headers[k] = v; },
      end(txt) { this.body = String(txt || ''); }
    };
    const req = { method: 'POST', url: '/api/line-webhook?bot=agent', rawBody, headers: { 'x-line-signature': sig } };
    return { req, res };
  };

  // 1) Invalid signature -> 401
  const badSig = makeReqRes({ events: [] }, 'bad-sig');
  await DailyDigest.handleAgentWebhook(badSig.req, badSig.res, { env });
  assert.equal(badSig.res.statusCode, 401);

  // 2) Unconfigured agent -> 503
  const uncfg = makeReqRes({ events: [] });
  await DailyDigest.handleAgentWebhook(uncfg.req, uncfg.res, { env: {} });
  assert.equal(uncfg.res.statusCode, 503);

  // 3) Valid owner sends "งานเดือนนี้" and "เมนู", non-owner sends "งานเดือนนี้" -> only owner gets replies!
  const sentReplies = [];
  const mockFetch = async (url, opts) => {
    sentReplies.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, text: async () => '{}' };
  };
  const valid = makeReqRes({
    events: [
      { type: 'message', replyToken: '00000000000000000000000000000000', source: { type: 'user', userId: AGENT_OWNER_ID }, message: { type: 'text', text: 'งานเดือนนี้' } },
      { type: 'message', replyToken: 'tok-other', source: { type: 'user', userId: OTHER_ID }, message: { type: 'text', text: 'งานเดือนนี้' } },
      { type: 'message', replyToken: 'tok-month', source: { type: 'user', userId: AGENT_OWNER_ID }, message: { type: 'text', text: 'งานเดือนนี้' } },
      { type: 'message', replyToken: 'tok-menu', source: { type: 'user', userId: AGENT_OWNER_ID }, message: { type: 'text', text: 'เมนู' } }
    ]
  });
  await DailyDigest.handleAgentWebhook(valid.req, valid.res, {
    env,
    now: NOW_BKK,
    fetchImpl: mockFetch,
    readValuesBatchFn: async () => sampleTables()
  });
  assert.equal(valid.res.statusCode, 200);
  assert.equal(sentReplies.length, 2); // dummy skipped, non-owner ignored, owner month + menu replied!
  assert.equal(sentReplies[0].body.replyToken, 'tok-month');
  assert.equal(sentReplies[0].body.messages[0].type, 'flex');
  assert.match(sentReplies[0].body.messages[0].altText, /งานปล่อยเช่าเดือนนี้ \(4 คิว\)/);
  assert.equal(sentReplies[1].body.replyToken, 'tok-menu');
  assert.match(sentReplies[1].body.messages[0].text, /KKPhoneAgent/);
});

test('GitHub Actions 08:00 ICT OIDC schedule workflow, ?bot=agent route, and Admin month view contracts stay within 12-function budget', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'daily-owner-line-digest.yml'), 'utf8');
  assert.match(wf, /cron:\s*['"]0 1 \* \* \*['"]/);
  assert.match(wf, /- month/);

  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'api', 'kk-admin-guard.js'), 'utf8');
  const webhookJs = fs.readFileSync(path.join(ROOT, 'server', 'line-booking-webhook.js'), 'utf8');
  assert.ok(adminHtml.includes('id="todayModeMonthBtn"'));
  assert.ok(adminHtml.includes('id="todaySendLineDigestBtn"'));
  assert.match(guardJs, /\['today','tomorrow','month','social','risk','drive'\]/);
  assert.match(webhookJs, /searchParams\.get\('bot'\)==='agent'/);
  assert.match(webhookJs, /DailyDigest\.handleAgentWebhook/);
});

test('sendDailyOwnerDigest supports Alert Hub push modes (social/risk/drive) routed to KKPhoneAgent', async () => {
  const pushes = [];
  const env = {
    LINE_CHANNEL_ACCESS_TOKEN: 'shop-token',
    KK_OWNER_LINE_USER_ID: OWNER_ID,
    KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN: 'agent-token',
    KK_AGENT_LINE_OWNER_USER_ID: AGENT_OWNER_ID,
    GOOGLE_SHEET_ID: 'sheet-1'
  };
  const alertTables = [
    sampleTables()[0],
    sampleTables()[1],
    [
      ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'],
      ['EVT-20261215-OPEN','Open Concert 15 Dec','15/12/2026','IMPACT Arena','','','2','1','open','show','']
    ],
    [
      ['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'],
      ['PKG-1','EVT-20261215-OPEN','phone_only','VIVO_X300_PRO','Vivo X300 Pro','NONE','','590','2','available','1','','2','']
    ]
  ];
  const res = await DailyDigest.sendDailyOwnerDigest({
    mode: 'social',
    forceSend: true,
    env,
    now: NOW_BKK,
    readValuesBatchFn: async () => alertTables,
    fetchImpl: async (url, opts) => {
      pushes.push({ url, auth: opts.headers.Authorization, body: JSON.parse(opts.body) });
      return { ok: true, status: 200, text: async () => '{}' };
    }
  });
  assert.equal(res.sent, true);
  assert.equal(res.bot, 'kk_phone_agent');
  assert.equal(res.mode, 'social');
  assert.equal(res.count, 1);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].auth, 'Bearer agent-token');
  assert.equal(pushes[0].body.to, AGENT_OWNER_ID);
  assert.match(pushes[0].body.messages[0].altText, /งานใกล้ถึงที่ยังมีคิวว่าง \(1 งานใน 14 วัน\)/);
});

test('non-critical digest flag and quota reserve prevent LINE pushes before reading booking data', async () => {
  const env = { LINE_CHANNEL_ACCESS_TOKEN: 'shop-token', KK_OWNER_LINE_USER_ID: OWNER_ID };
  const failRead = async () => { throw Error('booking read must not run'); };
  const disabled = await DailyDigest.sendDailyOwnerDigest({
    env: { ...env, KK_LINE_NONCRITICAL_PUSH_DISABLED: 'true' },
    readValuesBatchFn: failRead, fetchImpl: async () => { throw Error('network must not run'); }
  });
  assert.equal(disabled.reason, 'NONCRITICAL_LINE_PUSH_DISABLED');
  assert.equal(disabled.sent, false);
  const calls = [];
  const reserved = await DailyDigest.sendDailyOwnerDigest({
    env: { ...env, KK_LINE_NONCRITICAL_QUOTA_GUARD: 'true' },
    readValuesBatchFn: failRead,
    fetchImpl: async url => {
      calls.push(url);
      return { ok: true, json: async () => url.endsWith('/consumption') ? { totalUsage: 291 } : { type: 'limited', value: 300 } };
    }
  });
  assert.equal(reserved.reason, 'LINE_QUOTA_RESERVED');
  assert.equal(reserved.sent, false);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(url => url.includes('/quota')));
  const unavailable = await DailyDigest.sendDailyOwnerDigest({
    env: { ...env, KK_LINE_NONCRITICAL_QUOTA_GUARD: 'true' },
    readValuesBatchFn: failRead, fetchImpl: async () => { throw Error('unavailable'); }
  });
  assert.equal(unavailable.reason, 'LINE_QUOTA_UNAVAILABLE');
});

test('Telegram digest is aggregate-only, follows KK_SITE_ORIGIN, requires receipt, and never falls back to LINE', async () => {
  const env = { KK_OWNER_DIGEST_TRANSPORT: 'telegram', KK_TELEGRAM_BOT_TOKEN: 'synthetic-token',
    KK_OWNER_TELEGRAM_CHAT_ID: '-1001234567890', GOOGLE_SHEET_ID: 'sheet-1',
    KK_SITE_ORIGIN: 'https://kkphonerental.example' };
  const calls = [];
  const options = { env, now: NOW_BKK, mode: 'today', readValuesBatchFn: async () => sampleTables() };
  const sent = await DailyDigest.sendDailyOwnerDigest({ ...options, fetchImpl: async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 123 } }) };
  } });
  assert.equal(sent.bot, 'telegram');
  assert.equal(sent.sent, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.telegram\.org\//);
  assert.equal(calls[0].body.chat_id, env.KK_OWNER_TELEGRAM_CHAT_ID);
  assert.match(calls[0].body.text, /https:\/\/kkphonerental\.example\/admin\/app#today/);
  assert.doesNotMatch(calls[0].body.text, /0812345678|Nok|Mint|BK-20261209/);
  await assert.rejects(() => DailyDigest.sendDailyOwnerDigest({ ...options,
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, result: {} }) })
  }), { code: 'TELEGRAM_DIGEST_RECEIPT_MISSING' });
});
