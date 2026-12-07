'use strict';

const assert = require('node:assert/strict');
const {createHmac} = require('node:crypto');
const {Readable} = require('node:stream');
const test = require('node:test');
const webhook = require('../api/line-webhook');
const {harness, OWNER, CUSTOMER, SECRET, BID} = require('./fixtures/line-initial-outbox-harness');

const ORIGIN = 'https://native-flow.example.test';
const GAS_URL = 'https://script.google.com/macros/s/SYNTHETIC/exec';
const WORKBOOK = 'isolated_synthetic_workbook_01';
const BOT = 'U'+'f'.repeat(32);
const OWNER_KEY = 'distinct_owner_dispatch_secret_20261114';
const CONSENT_KEY = 'distinct_native_consent_dispatch_secret';

function buttonData(call, prefix) {
  const matches = JSON.stringify(call.body.messages[0]).matchAll(/"data":"([^"]+)"/g);
  const postback = Array.from(matches, match => match[1]).find(data => data.startsWith(prefix));
  assert.ok(postback, 'expected signed postback in emitted Flex');
  return postback;
}

test('signed native LINE intake and consent produce one Booking and one durable decision delivery', async t => {
  const now = Date.now();
  const receiptTime = new Date(now + 1234).toISOString();
  const GasDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [receiptTime])); }
  };
  const env = {
    KK_LINE_BOOKING_AUTOMATION_ENABLED:'true',
    KK_LINE_INITIAL_OUTBOX_V1_ENABLED:'true',
    KK_LINE_OWNER_OUTBOX_V1_ENABLED:'true',
    KK_LINE_NATIVE_CONSENT_V1_ENABLED:'true',
    KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET:SECRET,
    KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET:OWNER_KEY,
    KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET:CONSENT_KEY,
    KK_ADMIN_SCRIPT_URL:GAS_URL,
    KK_ADMIN_API_KEY:'distinct-admin-key',
    KK_OWNER_LINE_USER_ID:OWNER,
    LINE_CHANNEL_ACCESS_TOKEN:'synthetic-provider-token',
    LINE_CHANNEL_SECRET:'synthetic-webhook-secret',
    KK_LINE_APPROVAL_SECRET:'distinct_staging_signature_key_0123456',
    KK_LINE_BOOKING_TEST_MODE:'true',
    KK_LINE_BOOKING_TEST_BOT_ID:BOT,
    KK_LINE_BOOKING_TEST_ORIGIN:ORIGIN,
    KK_LINE_BOOKING_TEST_USER_IDS:[OWNER,CUSTOMER].join(','),
    KK_LINE_BOOKING_TEST_SCOPE:'native-integration-scope',
    KK_LINE_BOOKING_TEST_WINDOW_START:new Date(now - 60000).toISOString(),
    KK_LINE_BOOKING_TEST_WINDOW_END:new Date(now + 60000).toISOString(),
    KK_LINE_BOOKING_TEST_EVENT_IDS:'EVT-SYNTHETIC',
    KK_LINE_BOOKING_TEST_SHEET_ID:WORKBOOK,
    GOOGLE_SHEET_ID:WORKBOOK,
    KK_CORE_SHEET_REQUIRE_PRIVATE:'1'
  };
  const gas = harness({nativeFlow:true, workbookId:WORKBOOK, Date:GasDate, properties:env});
  const originalEnv = process.env;
  process.env = env;
  t.after(() => { process.env = originalEnv; });

  const provider = [];
  const writer = [];
  const publicCsv = {
    '08_Web_Ready':'event_id,event_name,event_date_text,venue,poster_image_url,action_for_web,booking_status_for_web,available_phone_count\n' +
      'EVT-SYNTHETIC,Synthetic Event,18/11/2026,Synthetic Hall,,show,เปิดจอง,1',
    '09_Web_Packages':'package_id,event_id,package_type,model_display,price,available_count,package_status\n' +
      'TPL-PHONE,EVT-SYNTHETIC,phone_only,Phone,790,1,available'
  };

  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const target = new URL(url);
    if(url==='https://api.line.me/v2/bot/info'){
      assert.equal(request.method,'GET');
      assert.equal(request.headers.Authorization,'Bearer '+env.LINE_CHANNEL_ACCESS_TOKEN);
      return Response.json({userId:BOT});
    }
    if (target.origin === ORIGIN && target.pathname === '/api/kk-data') {
      const csv = publicCsv[target.searchParams.get('sheet')];
      assert.ok(csv, 'only synthetic public datasets are available');
      assert.equal(request.redirect, 'error');
      return {ok:true,status:200,url,text:async () => csv};
    }
    const body = JSON.parse(request.body);
    if (url === GAS_URL) {
      assert.equal(body.line_test_sheet_id, WORKBOOK);
      const raw = gas.post(request.body);
      writer.push({action:body.action, result:JSON.parse(raw)});
      return new Response(raw, {status:200});
    }
    assert.equal(target.origin, 'https://api.line.me');
    assert.match(target.pathname, /^\/v2\/bot\/message\/(?:push|reply)$/);
    provider.push({kind:target.pathname.split('/').at(-1), body});
    const id = 'synthetic-provider-receipt-' + provider.length;
    return new Response(JSON.stringify({sentMessages:[{id}]}), {
      status:200, headers:{'x-line-request-id':id}
    });
  });

  async function receive(event) {
    const raw = Buffer.from(' { "destination": "' + BOT + '", "events": [' + JSON.stringify(event) + '] }\n');
    const request = Readable.from([raw.subarray(0,19),raw.subarray(19)]);
    request.method = 'POST';
    request.headers = {
      host:new URL(ORIGIN).host,
      'x-line-signature':createHmac('sha256',env.LINE_CHANNEL_SECRET).update(raw).digest('base64')
    };
    const response = {setHeader(){},end(body){this.body=body;}};
    await webhook(request,response);
    assert.deepEqual([response.statusCode,response.body], [200,'OK'],
      JSON.stringify({actions:writer.map(step => step.action), errors:gas.errors}));
  }

  function click(id,userId,data) {
    return receive({type:'postback',timestamp:now,webhookEventId:id,replyToken:id,
      source:{type:'user',userId},postback:{data}});
  }

  const intake = {type:'message',timestamp:now,webhookEventId:'initial-message',replyToken:'customer-pending',
    source:{type:'user',userId:CUSTOMER},message:{type:'text',text:
      'สนใจเช่า Phone\nงาน: Synthetic Event\nวันที่: 18/11/2026\nสถานที่: Synthetic Hall\nชื่อเล่น: Synthetic Customer\nเวลารับอุปกรณ์: 16:00'}};
  await receive(intake);

  assert.deepEqual(provider.map(call => [call.kind,call.body.to || call.body.replyToken]),
    [['push',OWNER],['reply','customer-pending']]);
  assert.deepEqual(gas.ledger.rows.slice(1).map(row => [row[2],row[3],row[5]]), [
    ['OWNER_APPROVAL_PUSH','SENT','synthetic-provider-receipt-1'],
    ['CUSTOMER_PENDING_REPLY','SENT','synthetic-provider-receipt-2']
  ]);
  assert.equal(gas.bookings.rows[4][0], BID);
  assert.equal(gas.bookings.rows[4][2], 'pending');
  const approve = buttonData(provider[0], 'kkt1|approve|');
  const consent = buttonData(provider[1], 'kkc1|');
  const pendingNote = gas.bookings.rows[4][19];

  await click('early-approve',OWNER,approve);
  assert.equal(gas.bookings.rows[4][2], 'pending');
  assert.equal(gas.bookings.rows[4][19], pendingNote);
  assert.equal(gas.decisions.rows.length, 1);
  assert.equal(writer.at(-1).result.terms_confirmation_required, true);
  assert.equal(provider.length, 3);
  assert.equal(provider[2].body.replyToken, 'early-approve');

  await click('customer-consent',CUSTOMER,consent);
  assert.equal(gas.bookings.rows[4][2], 'pending');
  const acceptedNote = pendingNote + ' | TERMS_ACK_BACKEND:KK-TERMS-2026-11-06 | TERMS_AT:' + receiptTime;
  assert.equal(gas.bookings.rows[4][19], acceptedNote);
  assert.equal(writer.at(-1).result.terms_confirmed, true);
  assert.equal(provider.length, 4);

  await click('owner-approve',OWNER,approve);
  assert.equal(gas.bookings.rows[4][2], 'confirmed');
  assert.equal(gas.bookings.rows[4][19], acceptedNote);
  assert.deepEqual(gas.decisions.rows.slice(1).map(row => [row[1],row[2],row[3],row[5],row[6]]),
    [[BID,'approve','SENT','synthetic-provider-receipt-5',CUSTOMER]]);
  assert.deepEqual(provider.slice(4).map(call => [call.kind,call.body.to || call.body.replyToken]),
    [['push',CUSTOMER],['reply','owner-approve']]);

  const writes = gas.stats().writes;
  const claims = {...gas.stored};
  await click('owner-approval-replay',OWNER,approve);
  assert.equal(writer.at(-1).action, 'decideLineBookingPending');
  assert.equal(writer.at(-1).result.outbox_state, 'SENT');
  assert.equal(writer.at(-1).result.idempotent_replay, true);

  await click('customer-consent',CUSTOMER,consent);
  assert.equal(writer.at(-1).action, 'acceptLineBookingTerms');
  assert.equal(writer.at(-1).result.booking_status, 'confirmed');
  assert.equal(writer.at(-1).result.terms_confirmed, true);
  assert.equal(writer.at(-1).result.idempotent_replay, true);

  await receive({...intake,deliveryContext:{isRedelivery:true}});
  assert.equal(writer.at(-1).action, 'createLineBookingPending');
  assert.equal(writer.at(-1).result.booking_status, 'confirmed');
  assert.equal(writer.at(-1).result.idempotent_replay, true);
  assert.deepEqual(writer.at(-1).result.initial_outbox.deliveries.map(record => record.state), ['SENT','SENT']);

  assert.equal(gas.bookings.rows[4][2], 'confirmed');
  assert.equal(gas.bookings.rows[4][19], acceptedNote);
  assert.equal(gas.stats().writes, writes);
  assert.deepEqual(gas.stored, claims);
  assert.equal(gas.stats().allocations, 1);
  assert.equal(gas.ledger.rows.length, 3);
  assert.equal(gas.decisions.rows.length, 2);
  assert.equal(provider.length, 6);
  assert.deepEqual(gas.errors, []);
});
