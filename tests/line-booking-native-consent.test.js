'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const Native=require('../server/line-booking-native-consent');
const OWNER='U'+'a'.repeat(32),CUSTOMER='U'+'b'.repeat(32),STRANGER='U'+'c'.repeat(32);
const BOT='U'+'e'.repeat(32);
const BID='BK-SYNTHETIC-2026-001';
const RID='line:'+'d'.repeat(48);
const STAGING_SHEET='1SyntheticOnlyWorkbook1234567890';
const NOW=Date.now();
function env(){
  return {
    KK_LINE_BOOKING_AUTOMATION_ENABLED:'true',
    KK_LINE_NATIVE_CONSENT_V1_ENABLED:'true',
    KK_LINE_INITIAL_OUTBOX_V1_ENABLED:'true',KK_LINE_OWNER_OUTBOX_V1_ENABLED:'true',
    KK_ADMIN_API_KEY:'test-admin-not-for-provider',
    KK_ADMIN_SCRIPT_URL:'https://script.google.com/macros/s/TEST_ONLY/exec',
    KK_OWNER_LINE_USER_ID:OWNER,LINE_CHANNEL_SECRET:'test-messaging-api-signature-key',
    LINE_CHANNEL_ACCESS_TOKEN:'test-provider-access-token',
    KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET:'isolated_synthetic_native_consent_secret_2026',
    KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET:'isolated_synthetic_initial_outbox_secret',
    KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET:'isolated_synthetic_owner_outbox_secret'
  };
}
function event(data,userId=CUSTOMER){
  return {type:'postback',replyToken:'SYNTHETIC_REPLY',timestamp:NOW,
    source:{type:'user',userId},postback:{data}};
}
function issue(e=env()){
  return Native.issue({bookingId:BID,requestId:RID,userId:CUSTOMER,timestamp:NOW},e,NOW);
}
function stagingEnv(){
  return {...env(),
    KK_LINE_BOOKING_TEST_MODE:'true',
    KK_LINE_BOOKING_TEST_BOT_ID:BOT,
    KK_LINE_BOOKING_TEST_USER_IDS:OWNER+','+CUSTOMER,
    KK_LINE_BOOKING_TEST_ORIGIN:'https://line-preview.example',
    KK_LINE_BOOKING_TEST_SCOPE:'synthetic_scope_one',
    KK_LINE_BOOKING_TEST_WINDOW_START:new Date(NOW-60000).toISOString(),
    KK_LINE_BOOKING_TEST_WINDOW_END:new Date(NOW+60000).toISOString(),
    KK_LINE_BOOKING_TEST_EVENT_IDS:'EVT-SYNTHETIC',
    KK_LINE_BOOKING_TEST_SHEET_ID:STAGING_SHEET,
    GOOGLE_SHEET_ID:STAGING_SHEET,
    KK_CORE_SHEET_REQUIRE_PRIVATE:'1',
    KK_LINE_APPROVAL_SECRET:'synthetic_approval_secret_scope_only'
  };
}
test('native consent is default-OFF and needs separate durable owner/initial dispatcher gates',()=>{
  assert.equal(Native.enabled({}),false);
  assert.equal(Native.ready({}),false);
  assert.throws(()=>Native.issue({bookingId:BID,requestId:RID,userId:CUSTOMER,timestamp:NOW},{}),
    {code:'LINE_NATIVE_CONSENT_NOT_READY'});
  for(const key of ['KK_LINE_INITIAL_OUTBOX_V1_ENABLED','KK_LINE_OWNER_OUTBOX_V1_ENABLED',
                    'KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET']){
    const e={...env(),[key]:''};
    assert.equal(Native.ready(e),false,key);
  }
  for(const other of ['KK_ADMIN_API_KEY','KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET',
                      'KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET','LINE_CHANNEL_SECRET']){
    assert.equal(Native.ready({...env(),KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET:env()[other]}),false);
  }
});
test('signed consent token is per-booking, per-request, per-LINE user and time-bound',()=>{
  const e=env(),t=issue(e),userEvent=event(t);
  const parsed=Native.parse(t,userEvent,e,NOW);
  assert.equal(parsed.booking_id,BID);
  assert.equal(parsed.request_id,RID);
  assert.equal(parsed.user_id,CUSTOMER);
  assert.match(t,/^kkc1\|BK-SYNTHETIC-2026-001\|line:[a-f0-9]{48}\|[0-9]{13}\|[A-Za-z0-9_-]{32}$/);
  assert.equal(Native.parse(t,event(t,STRANGER),e,NOW),null);
  assert.equal(Native.parse(t,{...userEvent,source:{type:'group',userId:CUSTOMER}},e,NOW),null);
  assert.equal(Native.parse(t.replace(BID,BID+'x'),event(t.replace(BID,BID+'x')),e,NOW),null);
  assert.equal(Native.parse(t.replace(RID,'line:'+'e'.repeat(48)),event(t.replace(RID,'line:'+'e'.repeat(48))),e,NOW),null);
  assert.equal(Native.parse(t,userEvent,{...e,LINE_CHANNEL_SECRET:'rotated-secret'},NOW),null);
  assert.equal(Native.parse(t,userEvent,e,NOW+7*86400000+1),null);
  assert.throws(()=>Native.issue({bookingId:BID,requestId:RID,userId:CUSTOMER,
    timestamp:NOW-7*86400000-1},e,NOW),{code:'LINE_NATIVE_CONSENT_TIME_INVALID'});
});
test('staging consent is isolated by each approved target setting and its time window',()=>{
  const staging=stagingEnv(),data=issue(staging),click=event(data);
  assert.equal(Native.parse(data,click,staging,NOW).request_id,RID);
  assert.equal(Native.parse(data,click,env(),NOW),null);
  assert.equal(Native.parse(issue(),event(issue()),staging,NOW),null);
  for(const patch of [
    {KK_LINE_BOOKING_TEST_ORIGIN:'https://other-preview.example'},
    {KK_LINE_BOOKING_TEST_SCOPE:'synthetic_scope_two'},
    {KK_LINE_BOOKING_TEST_WINDOW_END:new Date(NOW+120000).toISOString()},
    {KK_LINE_BOOKING_TEST_EVENT_IDS:'EVT-OTHER-SYNTHETIC'}
  ]){
    const other={...staging,...patch};
    assert.notEqual(issue(other),data);
    assert.equal(Native.parse(data,click,other,NOW),null);
  }
  assert.equal(Native.parse(data,click,staging,NOW+60001),null);
  assert.equal(Native.parse(data,{...click,timestamp:NOW-60001},staging,NOW),null);
  assert.throws(()=>Native.issue({bookingId:BID,requestId:RID,userId:CUSTOMER,
    timestamp:NOW-60001},staging,NOW),{code:'LINE_NATIVE_CONSENT_TIME_INVALID'});
  assert.throws(()=>issue({...staging,KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET:staging.KK_LINE_APPROVAL_SECRET}),
    {code:'LINE_BOOKING_TEST_TARGET_INVALID'});
});
test('native consent Terms links use the authorized staging origin and preserve production',()=>{
  const staging=stagingEnv();
  assert.equal(Native.consentFooter(issue(staging),staging).contents[2].action.uri,
    'https://line-preview.example/terms/');
  assert.equal(Native.consentFooter(issue(),env()).contents[2].action.uri,
    'https://kk-phone-rental.vercel.app/terms/');
});
test('native staging consent stops before mutation or reply if the Apps Script writer cannot prove its binding',async()=>{
  const e=stagingEnv(),click=event(issue(e));
  const writer=require('../server/line-booking-owner-approval');
  const calls=[];
  const fetchImpl=async (_url,request)=>{
    const body=JSON.parse(request.body);
    calls.push(body.action);
    assert.equal(body.line_test_sheet_id,STAGING_SHEET);
    return {ok:true,status:200,text:async()=>JSON.stringify({ok:true,
      native_consent_ready:true,native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',
      terms_version:'KK-TERMS-2026-11-06'
    })};
  };
  const options={signatureVerified:true,appsScriptCall:writer.appsScriptCall,
    reply:async()=>assert.fail('no LINE reply without exact writer binding')};
  await assert.rejects(Native.processPostback(click,{...e,GOOGLE_SHEET_ID:'synthetic-different-sheet-01'},
    fetchImpl,options),{code:'LINE_BOOKING_TEST_WRITER_UNVERIFIED'});
  assert.deepEqual(calls,[]);
  await assert.rejects(Native.processPostback(click,e,fetchImpl,options),{code:'LINE_NATIVE_CONSENT_READBACK_FAILED'});
  assert.deepEqual(calls,['lineNativeConsentReadiness']);
});
test('signed native staging HTTP route reaches the pinned writer without sending data to an inherited Inbox',async t=>{
  const e={...stagingEnv(),
    KK_INBOX_SUPABASE_URL:'https://inherited-inbox.example',
    KK_INBOX_SUPABASE_SERVICE_ROLE_KEY:'synthetic-unused-inbox-key'
  },originalEnv=process.env;
  process.env={...e};
  t.after(()=>{process.env=originalEnv;});
  const actions=[],replies=[],destinations=[];
  t.mock.method(globalThis,'fetch',async (url,request)=>{
    destinations.push(url);
    if(url==='https://api.line.me/v2/bot/info'){
      assert.equal(request.method,'GET');
      assert.equal(request.headers.Authorization,'Bearer '+e.LINE_CHANNEL_ACCESS_TOKEN);
      assert.equal(request.redirect,'error');
      return Response.json({userId:BOT});
    }
    const body=JSON.parse(request.body);
    if(url===e.KK_ADMIN_SCRIPT_URL){
      actions.push(body.action);
      assert.equal(body.line_test_sheet_id,STAGING_SHEET);
      if(body.action==='lineNativeConsentReadiness'){
        return {ok:true,status:200,text:async()=>JSON.stringify({ok:true,data:{
          native_consent_ready:true,native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',
          terms_version:'KK-TERMS-2026-11-06',line_test_writer_version:'KK_LINE_TEST_WRITER_V2'
        }})};
      }
      assert.equal(body.booking_id,BID);
      assert.equal(body.request_id,RID);
      assert.equal(body.source_user_id,CUSTOMER);
      return {ok:true,status:200,text:async()=>JSON.stringify({ok:true,data:{
        booking_id:BID,request_id:RID,terms_version:'KK-TERMS-2026-11-06',
        booking_status:'pending',terms_confirmed:true,idempotent_replay:false
      }})};
    }
    assert.equal(url,'https://api.line.me/v2/bot/message/reply');
    replies.push(body);
    return {ok:true,status:200};
  });
  const handler=require('../api/line-webhook');
  const response=await receiveStaging(e,{destination:BOT,events:[
    {type:'message',webhookEventId:'synthetic-staging-image-event',timestamp:NOW,
      source:{type:'user',userId:CUSTOMER},message:{type:'image',id:'123456789012345'}},
    event('unsupported-staging-postback'),
    event(issue(e))
  ]},handler);

  assert.equal(response.statusCode,200);
  assert.equal(response.body,'OK');
  assert.deepEqual(actions,['lineNativeConsentReadiness',Native.CONSENT_ACTION]);
  assert.deepEqual(destinations,['https://api.line.me/v2/bot/info',e.KK_ADMIN_SCRIPT_URL,e.KK_ADMIN_SCRIPT_URL,
    'https://api.line.me/v2/bot/message/reply']);
  assert.equal(replies.length,1);
  assert.match(replies[0].messages[0].text,/บันทึกการยอมรับเงื่อนไข/);
});
async function receiveStaging(env,payload,handler=require('../api/line-webhook')){
  const rawBody=Buffer.from(JSON.stringify(payload));
  const signature=createHmac('sha256',env.LINE_CHANNEL_SECRET).update(rawBody).digest('base64');
  const response={setHeader(){},end(value){this.body=value;}};
  await handler({method:'POST',rawBody,
    headers:{host:new URL(env.KK_LINE_BOOKING_TEST_ORIGIN).host,'x-line-signature':signature}
  },response);
  return response;
}
test('native staging rejects a foreign destination or a mismatched token before the writer and delivery',async t=>{
  const e=stagingEnv(),originalEnv=process.env;
  process.env={...e};
  t.after(()=>{process.env=originalEnv;});
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,request)=>{
    calls.push([url,request.method]);
    return Response.json({userId:STRANGER});
  });
  const events=[event(issue(e))];
  delete process.env.KK_LINE_BOOKING_TEST_BOT_ID;
  assert.equal((await receiveStaging(e,{destination:BOT,events})).statusCode,503);
  process.env.KK_LINE_BOOKING_TEST_BOT_ID=BOT;
  for(const destination of [undefined,STRANGER])
    assert.equal((await receiveStaging(e,{destination,events})).statusCode,403);
  assert.deepEqual(calls,[]);
  assert.equal((await receiveStaging(e,{destination:BOT,events})).statusCode,503);
  assert.deepEqual(calls,[['https://api.line.me/v2/bot/info','GET']]);
});
test('accepted native postback writes one exact authenticated canonical receipt, reply only after readback',async()=>{
  const e=env(),data=issue(),calls=[],replies=[];
  const accepted=await Native.processPostback(event(data),e,async()=>{throw Error('unexpected fetch');},{
    signatureVerified:true,
    appsScriptCall:async payload=>{calls.push(payload);return {data:{
      booking_id:BID,request_id:RID,terms_version:'KK-TERMS-2026-11-06',
      booking_status:'pending',terms_confirmed:true,idempotent_replay:false
    }};},
    reply:async(token,message)=>replies.push({token,message})
  });
  assert.equal(accepted.status,'ACCEPTED');
  assert.equal(calls.length,1);
  assert.deepEqual(Object.keys(calls[0]).sort(),[
    'action','booking_id','native_consent_dispatch_key','request_id',
    'source_user_id','terms_version'
  ]);
  assert.equal(calls[0].action,Native.CONSENT_ACTION);
  assert.equal(calls[0].source_user_id,CUSTOMER);
  assert.equal(replies.length,1);
  assert.match(replies[0].message.text,/บันทึกการยอมรับเงื่อนไข/);
});
test('invalid, unsigned and foreign LINE postbacks never touch canonical data or send LINE',async()=>{
  const e=env(),t=issue();let calls=0,replies=0;
  const deps={appsScriptCall:async()=>{calls++;throw Error('not allowed');},
    reply:async()=>{replies++;throw Error('not allowed');}};
  for(const [value,ev,verified] of [
    [t,event(t,STRANGER),true],
    [t,event(t),false],
    [t.replace('kkc1','kkc2'),event(t.replace('kkc1','kkc2')),true],
    [t,{...event(t),source:{type:'group',userId:CUSTOMER}},true]
  ]){
    const out=await Native.processPostback(ev,e,async()=>{},{
      ...deps,signatureVerified:verified});
    assert.notEqual(out.status,'ACCEPTED');
  }
  assert.equal(calls,0);assert.equal(replies,0);
});
test('idempotent canonical replay never emits a duplicate customer confirmation',async()=>{
  const e=env(),data=issue();let sent=0;
  const process=(status,confirmed,replay=true)=>Native.processPostback(event(data),e,async()=>{},{
    signatureVerified:true,
    appsScriptCall:async()=>({ok:true,data:{booking_id:BID,request_id:RID,
      terms_version:'KK-TERMS-2026-11-06',booking_status:status,
      terms_confirmed:confirmed,idempotent_replay:replay}}),
    reply:async()=>{sent++;}
  });
  for(const status of ['pending','confirmed','prepared','completed','cancelled'])
    assert.equal((await process(status,true)).status,'ALREADY_ACCEPTED');
  assert.equal((await process('cancelled',false)).status,'BOOKING_CLOSED');
  await assert.rejects(()=>process('confirmed',true,false),{code:'LINE_NATIVE_CONSENT_READBACK_FAILED'});
  await assert.rejects(()=>process('confirmed',false),{code:'LINE_NATIVE_CONSENT_READBACK_FAILED'});
  await assert.rejects(()=>process('archived',true),{code:'LINE_NATIVE_CONSENT_READBACK_FAILED'});
  assert.equal(sent,0);
});
test('canonical response mismatch fails closed before replying to the customer',async()=>{
  const e=env(),t=issue();let replies=0;
  await assert.rejects(()=>Native.processPostback(event(t),e,async()=>{},{
    signatureVerified:true,
    appsScriptCall:async()=>({data:{booking_id:'FOREIGN',request_id:RID,
      terms_version:'KK-TERMS-2026-11-06',booking_status:'pending',
      terms_confirmed:true,idempotent_replay:false}}),
    reply:async()=>{replies++;}
  }),{code:'LINE_NATIVE_CONSENT_READBACK_FAILED'});
  assert.equal(replies,0);
});
test('canonical GAS accepts same LINE customer only under document lock and blocks premature Confirm',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','apps-script','Code.gs'),'utf8');
  assert.match(source,/case 'acceptLineBookingTerms': result = kkApiAcceptLineBookingTerms_\(payload\); break;/);
  const begin=source.indexOf('function kkApiAcceptLineBookingTerms_');
  const end=source.indexOf('function kkApiDecideLineBookingPending_',begin);
  assert.ok(begin>0&&end>begin);
  const body=source.slice(begin,end);
  assert.match(body,/kkLineNativeConsentRequireDispatch_\(payload\)/);
  assert.match(body,/kkAcquireDocumentLock_\('LINE native consent receipt',12000\)/);
  assert.match(body,/String\(current\[5\]\|\|''\)\.trim\(\)!==userId/);
  assert.match(body,/kkBookingRequestIdFromNote_\(note\)!==requestId/);
  assert.match(body,/kkLineNativeConsentReceiptTime_\(after\[19\]\)!==expectedTime/);
  assert.match(source,/kkLineNativeConsentApprovalReady_\(canonical\.current\[19\],decision\)/);
  assert.match(source,/kkLineNativeConsentApprovalReady_\(current\[19\],decision\)/);
  assert.match(source,/terms_confirmation_required:true,idempotent_replay:true/);
  assert.doesNotMatch(body,/createSheet\(|insertSheet\(|createBooking\(/);
});


test('native GAS readiness preflight rejects an old or mismatched deployment before any Booking write',async()=>{
  const e=env(),calls=[];
  const accepted=await Native.preflightGas(e,async()=>{},async payload=>{
    calls.push(payload);return {data:{
      native_consent_ready:true,
      native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',
      terms_version:'KK-TERMS-2026-11-06'
    }};
  });
  assert.equal(accepted.ready,true);
  assert.deepEqual(Object.keys(calls[0]).sort(),['action','native_consent_dispatch_key']);
  assert.equal(calls[0].action,'lineNativeConsentReadiness');
  for(const result of [
    {data:{native_consent_ready:false,native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',terms_version:'KK-TERMS-2026-11-06'}},
    {data:{native_consent_ready:true,native_consent_version:'OLDER_GAS',terms_version:'KK-TERMS-2026-11-06'}},
    {data:{native_consent_ready:true,native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',terms_version:'UNKNOWN_TERMS'}}
  ])await assert.rejects(
    ()=>Native.preflightGas(e,async()=>{},async()=>result),
    {code:'LINE_NATIVE_CONSENT_READBACK_FAILED'}
  );
});
test('native GAS version mismatch blocks Pending before canonical writer or owner Push',async()=>{
  const Webhook=require('../server/line-booking-webhook')._test;
  const e=env(),actions=[],now=Date.now();
  const event={type:'message',replyToken:'SYNTHETIC_REPLY',
    webhookEventId:'SYNTHETIC_NATIVE_PREWRITE',timestamp:now,
    source:{type:'user',userId:CUSTOMER},message:{type:'text',
      text:'สนใจเช่า Phone\nงาน: Synthetic Event\nวันที่: 18/12/2026\nสถานที่: Synthetic Hall\nชื่อเล่น: Synthetic Customer'}};
  const web='event_id,event_name,event_date_text,venue,poster_image_url,action_for_web,booking_status_for_web,available_phone_count\nEVT-TEST,Synthetic Event,18/12/2026,Synthetic Hall,,show,เปิดจอง,1';
  const packages='package_id,event_id,package_type,model_display,price,available_count,package_status\nTPL-PHONE,EVT-TEST,phone_only,Phone,790,1,available';
  const fetchImpl=async(url,opts)=>{
    const name=String(url);
    if(name.includes('08_Web_Ready'))return {ok:true,status:200,text:async()=>web};
    if(name.includes('09_Web_Packages'))return {ok:true,status:200,text:async()=>packages};
    if(name.includes('script.google.com')){
      actions.push(JSON.parse(opts.body).action);
      return {ok:true,status:200,text:async()=>JSON.stringify({ok:false,error_code:'OLD_DEPLOYED_VERSION'})};
    }
    throw Error('unexpected provider call before canonical native readiness');
  };
  await assert.rejects(()=>Webhook.processEvent(event,e,fetchImpl,{signatureVerified:true}),
    {code:'LINE_BOOKING_UPSTREAM_FAILED'});
  assert.deepEqual(actions,['lineNativeConsentReadiness']);
});


test('native consent cannot be issued when the configured owner target is not the enrolled private owner',()=>{
 const e=env();
 assert.equal(Native.ready(e),true);
 assert.equal(Native.ready({...e,KK_OWNER_LINE_TARGET_ID:OWNER}),true);
 for(const patch of [{KK_OWNER_LINE_USER_ID:'UINVALID'},{KK_OWNER_LINE_TARGET_ID:CUSTOMER},{KK_OWNER_LINE_TARGET_ID:'C'+'b'.repeat(32)},{KK_OWNER_LINE_TARGET_ID:'R'+'b'.repeat(32)}]){
   assert.equal(Native.ready({...e,...patch}),false);
   assert.throws(()=>issue({...e,...patch}),{code:'LINE_NATIVE_CONSENT_NOT_READY'});
 }
});

test('staging owner cannot decide via a legacy writer missing under-lock request binding', async () => {
  const api=require('../server/line-booking-owner-approval');
  const e=stagingEnv(),click=event(api.decisionData('approve',BID,e,RID),OWNER);
  for(const stage of ['lineNativeConsentReadiness','lineOwnerOutboxReadiness']) {
    const seen=[];
    await assert.rejects(api.processOwnerPostback(click,e,async (url,init)=>{
      assert.equal(url,e.KK_ADMIN_SCRIPT_URL);
      const {action,line_test_sheet_id}=JSON.parse(init.body);
      assert.equal(line_test_sheet_id,STAGING_SHEET);
      seen.push(action);
      const data={native_consent_ready:true,native_consent_version:'KK_LINE_NATIVE_CONSENT_V1',
        terms_version:'KK-TERMS-2026-11-06',outbox_mode:'KK_LINE_OWNER_OUTBOX_V1',ready:true,columns:11,
        line_test_writer_version:action===stage?'KK_LINE_TEST_WRITER_V1':'KK_LINE_TEST_WRITER_V2'};
      return Response.json({ok:true,data});
    }),{code:stage==='lineNativeConsentReadiness'?'LINE_NATIVE_CONSENT_READBACK_FAILED':'LINE_OWNER_OUTBOX_PREFLIGHT_FAILED'});
    assert.deepEqual(seen,['lineNativeConsentReadiness','lineOwnerOutboxReadiness'].slice(0,stage==='lineNativeConsentReadiness'?1:2));
  }
});
