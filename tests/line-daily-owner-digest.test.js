'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DailyDigest = require('../server/line-daily-owner-digest.js');

const OWNER_ID = 'U11111111111111111111111111111111';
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
      ['BK-20261210-001','2026-12-02','confirmed','EVT-B','Beam',OTHER_ID,'','LINE','phone_lens_bundle','PHONE-004','','16:00','','unpaid','0','','','','','','Fanmeet Beta','2026-12-10','C4','1290']
    ],
    // 01_Events!A4:I
    [
      ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'],
      ['EVT-A','Concert Alpha','2026-12-09','IMPACT Arena','','open','TRUE','','OK'],
      ['EVT-B','Fanmeet Beta','2026-12-10','Union Hall','','open','TRUE','','OK']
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

test('extractDigestFromTables filters active today & tomorrow bookings, sorts by pickup time, and resolves venue & model names', () => {
  const [bookingsValues, eventsValues, assetsValues, modelsValues] = sampleTables();
  const ds = DailyDigest.extractDigestFromTables({
    bookingsValues, eventsValues, assetsValues, modelsValues, now: NOW_BKK
  });

  assert.equal(ds.today_key, '2026-12-09');
  assert.equal(ds.tomorrow_key, '2026-12-10');
  assert.equal(ds.today_items.length, 2); // cancelled excluded
  assert.equal(ds.today_items[0].customer_name, 'Mint'); // 15:00 before 17:30
  assert.equal(ds.today_items[0].venue, 'IMPACT Arena');
  assert.match(ds.today_items[0].equipment_label, /Vivo X300 Pro \(PHONE-001\)/);
  assert.equal(ds.today_items[1].customer_name, 'Nok');
  assert.match(ds.today_items[1].equipment_label, /Vivo X500 Pro Max \(PHONE-003\) \+ Lens 400mm \(LENS-001\)/);
  assert.equal(ds.tomorrow_items.length, 1);
  assert.equal(ds.tomorrow_items[0].venue, 'Union Hall');

  const flex = DailyDigest.buildDailyDigestFlex({ mode: 'today', dataset: ds, includeQuickReply: true });
  assert.equal(flex.type, 'flex');
  assert.match(flex.altText, /งานปล่อยเช่าวันนี้ \(2 คิว\)/);
  assert.match(flex.altText, /พรุ่งนี้ 1 คิว/);
  assert.equal(flex.quickReply.items.length, 2);
});

test('sendDailyOwnerDigest skips empty days to save LINE quota, sends on active days, and deduplicates executionId', async () => {
  DailyDigest._clearSeenExecutions();
  const pushes = [];
  const mockFetch = async (url, opts) => {
    pushes.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200, text: async () => '{}' };
  };
  const env = {
    LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
    KK_OWNER_LINE_USER_ID: OWNER_ID,
    GOOGLE_SHEET_ID: 'sheet-1'
  };

  // 1) Completely empty today + tomorrow -> skipped when forceSend=false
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
  assert.equal(skipped.ok, true);
  assert.equal(skipped.sent, false);
  assert.equal(skipped.skipped, true);
  assert.equal(pushes.length, 0);

  // 2) Manual forceSend=true sends even on empty day
  const forced = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today', forceSend: true, env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => emptyTables
  });
  assert.equal(forced.sent, true);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].body.to, OWNER_ID);

  // 3) Scheduled run with active bookings sends once and deduplicates repeat executionId
  const sent1 = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today', forceSend: false, executionId: 'exec-123', env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => sampleTables()
  });
  assert.equal(sent1.sent, true);
  assert.equal(sent1.today_count, 2);
  assert.equal(sent1.tomorrow_count, 1);
  assert.equal(pushes.length, 2);

  const dup = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today', forceSend: false, executionId: 'exec-123', env, now: NOW_BKK,
    fetchImpl: mockFetch, readValuesBatchFn: async () => sampleTables()
  });
  assert.equal(dup.skipped, true);
  assert.equal(dup.reason, 'DUPLICATE_EXECUTION_ID');
  assert.equal(pushes.length, 2);
});

test('handleOwnerDigestQuery strictly enforces verified signature and exact Owner LINE userId', async () => {
  const env = { KK_OWNER_LINE_USER_ID: OWNER_ID, GOOGLE_SHEET_ID: 'sheet-1' };
  const replies = [];
  const replyFn = async (token, msg) => replies.push({ token, msg });

  // Non-owner MUST NOT receive store schedule
  const otherRes = await DailyDigest.handleOwnerDigestQuery(
    { replyToken: 't1', source: { type: 'user', userId: OTHER_ID }, message: { type: 'text', text: 'งานวันนี้' } },
    env,
    { signatureVerified: true, replyFn, now: NOW_BKK, readValuesBatchFn: async () => sampleTables() }
  );
  assert.equal(otherRes.handled, false);
  assert.equal(replies.length, 0);

  // Unverified signature MUST NOT reply even for owner ID
  const unsignedRes = await DailyDigest.handleOwnerDigestQuery(
    { replyToken: 't2', source: { type: 'user', userId: OWNER_ID }, message: { type: 'text', text: 'งานวันนี้' } },
    env,
    { signatureVerified: false, replyFn, now: NOW_BKK, readValuesBatchFn: async () => sampleTables() }
  );
  assert.equal(unsignedRes.handled, false);
  assert.equal(replies.length, 0);

  // Verified Owner gets free replyToken Flex Card for both today and tomorrow
  const ownerToday = await DailyDigest.handleOwnerDigestQuery(
    { replyToken: 't3', source: { type: 'user', userId: OWNER_ID }, message: { type: 'text', text: 'งานวันนี้' } },
    env,
    { signatureVerified: true, replyFn, now: NOW_BKK, readValuesBatchFn: async () => sampleTables() }
  );
  assert.equal(ownerToday.handled, true);
  assert.equal(ownerToday.status, 'OWNER_DIGEST_TODAY_REPLIED');
  assert.equal(replies.length, 1);
  assert.equal(replies[0].msg.type, 'flex');

  const ownerTomorrow = await DailyDigest.handleOwnerDigestQuery(
    { replyToken: 't4', source: { type: 'user', userId: OWNER_ID }, message: { type: 'text', text: 'งานพรุ่งนี้' } },
    env,
    { signatureVerified: true, replyFn, now: NOW_BKK, readValuesBatchFn: async () => sampleTables() }
  );
  assert.equal(ownerTomorrow.handled, true);
  assert.equal(ownerTomorrow.status, 'OWNER_DIGEST_TOMORROW_REPLIED');
  assert.equal(replies.length, 2);
  assert.match(replies[1].msg.altText, /เตรียมเครื่องพรุ่งนี้ \(1 คิว\)/);
});

test('Vercel Schedule 08:00 Asia/Bangkok private trigger and Admin manual button contracts are intact', () => {
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const sched = vercel.schedules && vercel.schedules['daily-owner-rental-digest'];
  assert.ok(sched, 'Missing daily-owner-rental-digest schedule in vercel.json');
  assert.equal(sched.schedule, '0 8 * * *');
  assert.equal(sched.timezone, 'Asia/Bangkok');
  assert.equal(sched.function, 'api/kk-daily-digest');

  const fnCfg = vercel.functions && vercel.functions['api/kk-daily-digest.mjs'];
  assert.ok(fnCfg && Array.isArray(fnCfg.experimentalTriggers));
  assert.equal(fnCfg.experimentalTriggers[0].type, 'schedule/v1beta');

  const mjsSrc = fs.readFileSync(path.join(ROOT, 'api', 'kk-daily-digest.mjs'), 'utf8');
  assert.match(mjsSrc, /handleSchedule/);
  assert.match(mjsSrc, /sendDailyOwnerDigest/);

  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'api', 'kk-admin-guard.js'), 'utf8');
  const webhookJs = fs.readFileSync(path.join(ROOT, 'server', 'line-booking-webhook.js'), 'utf8');
  assert.ok(adminHtml.includes('id="todaySendLineDigestBtn"'));
  assert.match(guardJs, /sendDailyOwnerDigest/);
  assert.match(webhookJs, /DailyDigest\.handleOwnerDigestQuery/);
});
