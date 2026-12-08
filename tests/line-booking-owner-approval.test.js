'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Approval=require('../server/line-booking-owner-approval');
const OWNER='U'+'a'.repeat(32);
const CUSTOMER='U'+'c'.repeat(32);
const FOREIGN='U'+'b'.repeat(32);

function env(){
  return {
    KK_LINE_BOOKING_AUTOMATION_ENABLED:'true',
    KK_ADMIN_SCRIPT_URL:'https://script.google.com/macros/s/DEPLOYMENT/exec',
    KK_ADMIN_API_KEY:'admin-api-key',
    LINE_CHANNEL_ACCESS_TOKEN:'line-token',
    LINE_CHANNEL_SECRET:'line-secret',
    KK_OWNER_LINE_USER_ID:OWNER,
    KK_OWNER_LINE_TARGET_ID:OWNER
  };
}
function response(body,status=200){
  return {ok:status>=200&&status<300,status,text:async()=>typeof body==='string'?body:JSON.stringify(body)};
}

test('automation stays fail-closed until all production bindings are present',()=>{
  const r=Approval.automationReadiness({});
  assert.equal(r.ready,false);
  assert.ok(r.reasons.includes('AUTOMATION_DISABLED'));
  assert.ok(r.reasons.includes('OWNER_USER_ID_MISSING'));
});

test('malformed owner identities and push targets block booking automation before any write',async()=>{
  const valid=env();
  assert.equal(Approval.automationReadiness(valid).ready,true);
  const invalid=[
    [{KK_OWNER_LINE_USER_ID:'UOWNER'},'OWNER_USER_ID_INVALID'],
    [{KK_OWNER_LINE_USER_ID:'C'+'b'.repeat(32)},'OWNER_USER_ID_INVALID'],
    [{KK_OWNER_LINE_USER_ID:'U'+'G'.repeat(32)},'OWNER_USER_ID_INVALID'],
    [{KK_OWNER_LINE_TARGET_ID:'UOWNER'},'OWNER_TARGET_ID_INVALID'],
    [{KK_OWNER_LINE_TARGET_ID:'https://invalid.example/line'},'OWNER_TARGET_ID_INVALID']
  ];
  for(const [patch,code] of invalid){
    const readiness=Approval.automationReadiness({...valid,...patch});
    assert.equal(readiness.ready,false);
    assert.ok(readiness.reasons.includes(code),code);
  }
  assert.equal(Approval.automationReadiness({...valid,
    KK_OWNER_LINE_TARGET_ID:'C'+'b'.repeat(32)}).ready,true,
    'well-formed group IDs preserve the existing explicit target capability');
  let providerCalls=0;
  await assert.rejects(()=>Approval.createPendingBooking(
    {webhookEventId:'evt-synthetic-owner-invalid',source:{type:'user',userId:'U'+'c'.repeat(32)}},
    {nickname:'Synthetic',phone:''},
    {event_id:'EVT-SYNTHETIC',template_id:'TPL-SYNTHETIC',package_id:'PKG-SYNTHETIC'},
    {...valid,KK_OWNER_LINE_USER_ID:'UOWNER'},
    async()=>{providerCalls++;throw Error('must not reach provider');}
  ),err=>err&&err.code==='LINE_BOOKING_AUTOMATION_NOT_READY');
  assert.equal(providerCalls,0);
});

test('malformed signed customer ID is rejected before any canonical Apps Script pending write',async()=>{
 let upstream=0;
 for(const userId of ['U1','UCUSTOMER','U'+'g'.repeat(32),'C'+'a'.repeat(32)]){
   await assert.rejects(()=>Approval.createPendingBooking(
     {webhookEventId:'evt-invalid-line-customer',source:{type:'user',userId}},
     {nickname:'Synthetic',phone:''},{event_id:'EVT-1',template_id:'TPL-1'},
     env(),async()=>{upstream++;throw Error('must not reach Apps Script');}
   ),err=>err&&err.code==='LINE_CUSTOMER_USER_ID_INVALID');
 }
 assert.equal(upstream,0);
});

test('signed approval payload rejects tampering',()=>{
  const e=env();
  const data=Approval.decisionData('approve','BK-1',e);
  assert.deepEqual(Approval.parseDecisionData(data,e),{decision:'approve',booking_id:'BK-1'});
  assert.equal(Approval.parseDecisionData(data.replace('BK-1','BK-2'),e),null);
});

test('pending intake writes only the governed pending action and requires booking_id readback',async()=>{
  const calls=[];
  const fetchImpl=async(url,opt)=>{
    calls.push({url,opt,body:JSON.parse(opt.body)});
    return response({ok:true,booking_id:'BK-20261003-001',row_number:25,booking_status:'pending'});
  };
  const result=await Approval.createPendingBooking(
    {webhookEventId:'evt-1',source:{type:'user',userId:CUSTOMER}},
    {nickname:'Mint',phone:'0812345678',pickup_time:'16:00'},
    {event_id:'EVT-1',template_id:'TPL-1',package_id:'PKG-1'},
    env(),fetchImpl
  );
  assert.equal(result.booking_id,'BK-20261003-001');
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.action,'createLineBookingPending');
  assert.match(calls[0].body.request_id,/^line:[a-f0-9]{48}$/);
  assert.equal(calls[0].body.booking_status,'pending');
  assert.equal(calls[0].body.payment_status,'unpaid');
  assert.equal(calls[0].body.phone_asset_id,undefined);
  assert.equal(calls[0].body.lens_asset_id,undefined);
});


test('foreign customer without phone stays pending via verified LINE contact; owner card is truthful',async()=>{
 const calls=[];
 const fetchImpl=async(_url,opt)=>{
   calls.push(JSON.parse(opt.body));
   return response({ok:true,booking_id:'BK-FOREIGN-001',row_number:26,booking_status:'pending'});
 };
 const result=await Approval.createPendingBooking(
   {webhookEventId:'evt-international-03',source:{type:'user',userId:FOREIGN}},
   {nickname:'Alex',phone:''},
   {event_id:'EVT-1',template_id:'TPL-1',package_id:'PKG-1'},
   env(),fetchImpl
 );
 assert.equal(result.booking_id,'BK-FOREIGN-001');
 assert.equal(calls.length,1);
 assert.equal(calls[0].customer_contact,FOREIGN);
 assert.equal(calls[0].customer_phone,'');
 assert.equal(calls[0].booking_status,'pending');
 assert.equal(calls[0].payment_status,'unpaid');
 const ownerCard=Approval.ownerApprovalMessage({
   booking_id:'BK-FOREIGN-001',event_name:'Concert',phone:'',nickname:'Alex'
 },env());
 assert.match(JSON.stringify(ownerCard),/ติดต่อทาง LINE · ไม่ระบุเบอร์โทรศัพท์/);
});

test('missing customer LINE identity fails before any booking write',async()=>{
  let calls=0;
  await assert.rejects(
    ()=>Approval.createPendingBooking(
      {webhookEventId:'evt-no-user',source:{type:'group'}},
      {nickname:'Mint',phone:'0812345678'},
      {event_id:'EVT-1',template_id:'TPL-1'},
      env(),
      async()=>{calls++;throw new Error('network must not run');}
    ),
    err=>err&&err.code==='LINE_CUSTOMER_USER_ID_REQUIRED'
  );
  assert.equal(calls,0);
});

test('owner approval requires exact owner identity and performs atomic decision before customer send',async()=>{
  const e=env();
  const data=Approval.decisionData('approve','BK-1',e);
  let calls=[];
  const fetchImpl=async(url,opt)=>{
    const body=JSON.parse(opt.body);
    calls.push({url,body});
    if(url.startsWith('https://script.google.com/')){
      assert.equal(body.action,'decideLineBookingPending');
      assert.equal(body.booking_id,'BK-1');
      assert.equal(body.decision,'approve');
      return response({ok:true,booking_id:'BK-1',booking_status:'confirmed',customer_contact:'Ucccccccccccccccccccccccccccccccc',idempotent_replay:false});
    }
    return response({ok:true});
  };
  const r=await Approval.processOwnerPostback({
    type:'postback',replyToken:'reply-owner',source:{type:'user',userId:OWNER},postback:{data}
  },e,fetchImpl);
  assert.equal(r.handled,true);
  assert.equal(r.status,'CONFIRMED');
  assert.equal(calls.filter(x=>x.url.startsWith('https://script.google.com/')).length,1);
  assert.equal(calls.filter(x=>x.url.includes('/reply')).length,1);
  const customerPush=calls.find(x=>x.url.includes('/push')&&x.body.to==='Ucccccccccccccccccccccccccccccccc');
  assert.ok(customerPush);
  assert.match(customerPush.body.messages[0].text,/ยืนยันการจองแล้ว/);
});


test('owner decision fails closed if canonical customer contact is missing',async()=>{
  const e=env();
  const data=Approval.decisionData('approve','BK-NO-CONTACT',e);
  let lineSends=0;
  await assert.rejects(
    ()=>Approval.processOwnerPostback({
      type:'postback',source:{type:'user',userId:OWNER},postback:{data}
    },e,async(url,opt)=>{
      if(String(url).startsWith('https://script.google.com/')){
        return response({ok:true,booking_id:'BK-NO-CONTACT',booking_status:'confirmed',idempotent_replay:false});
      }
      lineSends++;
      return response({ok:true});
    }),
    err=>err&&err.code==='LINE_CUSTOMER_CONTACT_READBACK_REQUIRED'
  );
  assert.equal(lineSends,0);
});

test('non-owner postback cannot mutate booking state',async()=>{
  const e=env();
  const data=Approval.decisionData('reject','BK-2',e);
  let calls=0;
  const r=await Approval.processOwnerPostback({
    type:'postback',source:{type:'user',userId:'UATTACKER'},postback:{data}
  },e,async()=>{calls++;throw new Error('must not call network');});
  assert.equal(r.handled,true);
  assert.equal(r.status,'UNAUTHORIZED_OWNER');
  assert.equal(calls,0);
});

test('Apps Script owner decision is a separate atomic pending-only action',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','apps-script','Code.gs'),'utf8');
  assert.match(source,/case 'decideLineBookingPending': result = kkApiDecideLineBookingPending_\(payload\); break;/);
  const start=source.indexOf('function kkApiDecideLineBookingPending_');
  const end=source.indexOf('\nfunction kkApiCreateBooking_',start);
  assert.ok(start>=0&&end>start);
  const body=source.slice(start,end);
  assert.match(body,/kkAcquireDocumentLock_\('LINE owner booking decision', 12000\)/);
  assert.match(body,/currentStatus !== 'pending'/);
  assert.match(body,/targetStatus = decision === 'approve' \? 'confirmed' : 'cancelled'/);
  assert.match(body,/idempotent_replay: true/);
  assert.match(body,/SpreadsheetApp\.flush\(\)/);
  assert.match(body,/Owner decision readback failed/);
  assert.match(body,/LINE customer contact readback failed/);
  assert.match(body,/customer_contact: customerContact/);
  assert.match(body,/customerContact = String\(current\[5\]/);
  assert.match(body,/String\(persisted\[5\]/);
});


test('owner Confirm before native customer consent replies WAITING and never pushes customer or mutates Booking again',async()=>{
  const e=env(),bookingId='BK-SYNTHETIC-CONSENT-1';
  const data=Approval.decisionData('approve',bookingId,e);
  const upstream=[],provider=[];
  const responseFn=async(url,options)=>{
    const request=JSON.parse(options.body);
    if(String(url).startsWith('https://script.google.com/')){
      upstream.push(request);
      return response({ok:true,booking_id:bookingId,booking_status:'pending',
        terms_confirmation_required:true,idempotent_replay:true});
    }
    provider.push({url,request});
    return response({ok:true});
  };
  const result=await Approval.processOwnerPostback({
    type:'postback',replyToken:'synthetic-owner-reply',source:{type:'user',userId:OWNER},
    postback:{data}
  },e,responseFn);
  assert.equal(result.handled,true);
  assert.equal(result.status,'WAITING_CUSTOMER_CONSENT');
  assert.equal(result.customer_notifications,0);
  assert.equal(upstream.length,1);
  assert.equal(upstream[0].action,'decideLineBookingPending');
  assert.equal(provider.filter(x=>x.url.includes('/push')).length,0);
  assert.equal(provider.filter(x=>x.url.includes('/reply')).length,1);
  assert.match(provider[0].request.messages[0].text,/ต้องกดยอมรับเงื่อนไข/);
});
test('malformed consent-required GAS receipt cannot acknowledge owner as safely blocked',async()=>{
  const e=env(),bookingId='BK-SYNTHETIC-CONSENT-2';
  let sendCount=0;
  await assert.rejects(()=>Approval.processOwnerPostback({
    type:'postback',replyToken:'synthetic-owner-reply',source:{type:'user',userId:OWNER},
    postback:{data:Approval.decisionData('approve',bookingId,e)}
  },e,async(url)=>{
    if(String(url).startsWith('https://script.google.com/'))
      return response({ok:true,booking_id:bookingId,booking_status:'confirmed',
        terms_confirmation_required:true,idempotent_replay:false});
    sendCount++;return response({ok:true});
  }),{code:'LINE_NATIVE_CONSENT_READBACK_FAILED'});
  assert.equal(sendCount,0);
});


test('owner signed Confirm cannot reach canonical decision when deployed GAS native version is stale',async()=>{
  const e={...env(),
    KK_LINE_NATIVE_CONSENT_V1_ENABLED:'true',
    KK_LINE_INITIAL_OUTBOX_V1_ENABLED:'true',
    KK_LINE_OWNER_OUTBOX_V1_ENABLED:'true',
    KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET:'native_distinct_dispatch_secret_synthetic_2026',
    KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET:'initial_distinct_dispatch_secret_synthetic_2026',
    KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET:'owner_distinct_dispatch_secret_synthetic_2026'
  };
  const actions=[];let providerSends=0;
  await assert.rejects(()=>Approval.processOwnerPostback({
    type:'postback',replyToken:'OWNER_REPLY',
    source:{type:'user',userId:OWNER},
    postback:{data:Approval.decisionData('approve','BK-NATIVE-OLD-GAS',e)}
  },e,async(url,opt)=>{
    if(String(url).startsWith('https://script.google.com/')){
      actions.push(JSON.parse(opt.body).action);
      return response({ok:false,error_code:'OLD_GAS_VERSION'});
    }
    providerSends++;return response({ok:true});
  }),{code:'LINE_BOOKING_UPSTREAM_FAILED'});
  assert.deepEqual(actions,['lineNativeConsentReadiness']);
  assert.equal(providerSends,0);
});


test('owner Flex uses bounded valid Unicode for all display fields without altering signed booking identity',()=>{
 const huge='ไทย📱\uD800A\uDC00\r\n'.repeat(8000),id='BK-SYNTHETIC-OWNER';
 const card=Approval.ownerApprovalMessage({booking_id:id,event_name:huge,event_date:huge,package_name:huge,price_display:huge,nickname:huge,phone:huge,pickup_time:huge},env());
 assert.ok(Buffer.byteLength(JSON.stringify(card),'utf8')<30*1024);
 assert.ok(card.altText.length<=400);
 for(const field of card.contents.body.contents.filter(x=>x.type==='text')){
   assert.ok(Array.from(field.text).length<=220);
   assert.doesNotMatch(field.text,/[\u0000-\u001F\u007F]/);
   assert.doesNotMatch(field.text,/[\uD800-\uDFFF]/u);
 }
 for(const [i,decision] of ['approve','reject'].entries()){
   const action=card.contents.footer.contents[i].action;
   assert.deepEqual(Approval.parseDecisionData(action.data,env()),{decision,booking_id:id});
 }
});
test('owner decision rejects malformed and oversized booking identities instead of truncating action data',()=>{
 for(const id of ['BK|BAD','BK\\nBAD','BK😀','B'.repeat(129)]){
   assert.throws(()=>Approval.decisionData('approve',id,env()),{code:'LINE_APPROVAL_DATA_INCOMPLETE'});
   assert.throws(()=>Approval.ownerApprovalMessage({booking_id:id},env()),{code:'LINE_APPROVAL_DATA_INCOMPLETE'});
 }
});
test('native owner cards require exact private owner recipient and direct user postback before any provider call',async()=>{
 const native={...env(),KK_LINE_NATIVE_CONSENT_V1_ENABLED:'true'};
 for(const target of ['C'+'b'.repeat(32),'R'+'b'.repeat(32),FOREIGN]){
   const invalid={...native,KK_OWNER_LINE_TARGET_ID:target};
   assert.equal(Approval.automationReadiness(invalid).ready,false);
   assert.ok(Approval.automationReadiness(invalid).reasons.includes('NATIVE_PRIVATE_OWNER_TARGET_REQUIRED'));
 }
 let calls=0;
 for(const source of [{type:'group',userId:OWNER},{type:'room',userId:OWNER},{userId:OWNER}]){
   const result=await Approval.processOwnerPostback({type:'postback',source,postback:{data:Approval.decisionData('approve','BK-TEST',native)}},native,async()=>{calls++;throw Error('must not dispatch');});
   assert.equal(result.status,'NATIVE_PRIVATE_OWNER_REQUIRED');assert.equal(result.customer_notifications,0);
 }
 const wrong={...native,KK_OWNER_LINE_TARGET_ID:FOREIGN};
 const result=await Approval.processOwnerPostback({type:'postback',source:{type:'user',userId:OWNER},postback:{data:Approval.decisionData('reject','BK-TEST',wrong)}},wrong,async()=>{calls++;throw Error('must not dispatch');});
 assert.equal(result.status,'NATIVE_PRIVATE_OWNER_REQUIRED');assert.equal(calls,0);
});
