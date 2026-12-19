'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const Approval = require('../server/line-booking-owner-approval');

const BOOKING = 'BK-20261112-001';
const CUSTOMER = 'U' + 'c'.repeat(32);
const OWNER = 'U' + 'a'.repeat(32);
const HEADERS = ['outbox_id','booking_id','decision','state',
  'retry_key','provider_message_id','recipient','message_type','request_id','updated_at','created_at'];
const RETRY = '23ce4567-e89b-42d3-a456-426614174002';
const DISPATCH = 'synthetic_line_owner_dispatch_private_key_2026';
const env = () => ({
  KK_LINE_BOOKING_AUTOMATION_ENABLED: 'true',
  KK_LINE_OWNER_OUTBOX_V1_ENABLED: 'true',
  KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET: DISPATCH,
  KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/SYNTHETIC/exec',
  KK_ADMIN_API_KEY: 'test-admin-key',
  KK_OWNER_LINE_USER_ID: OWNER,
  LINE_CHANNEL_ACCESS_TOKEN: 'test-token',
  LINE_CHANNEL_SECRET: 'test-secret'
});
const response = (value, code=200) => ({
  ok: code >= 200 && code < 300,
  status: code, headers: {get: ()=>'provider-request-1'},
  text: async () => JSON.stringify(value)
});
function makeBooking(status='pending') {
  const row = Array(20).fill('');
  row[0] = BOOKING; row[2] = status; row[5] = CUSTOMER;
  row[7] = 'LINE'; row[13] = 'unpaid';
  row[19] = '[KK_REQ:line:'+'a'.repeat(48)+']';
  return row;
}
function fakeSheet(rows) {
  return {
    rows,
    getLastRow(){return this.rows.length;},
    getRange(row,col,height,width) {
      const table=this;
      return {
        getValues() {
          return Array.from({length:height},(_,i)=>
            Array.from({length:width},(_,j)=>
              table.rows[row-1+i] ? table.rows[row-1+i][col-1+j] : ''));
        },
        setValues(values) {
          for(let i=0;i<height;i++){
            if(!table.rows[row-1+i])table.rows[row-1+i]=Array(Math.max(20,col+width-1)).fill('');
            for(let j=0;j<width;j++) table.rows[row-1+i][col-1+j]=values[i][j];
          }
        }
      };
    }
  };
}
function appsScriptHarness({outboxEnabled=true,header=HEADERS,booking='pending',admissionClaim=null}={}) {
  const source=fs.readFileSync(path.join(__dirname,'..','apps-script/Code.gs'),'utf8');
  const start=source.indexOf('const KK_LINE_OWNER_OUTBOX_VERSION_');
  const end=source.indexOf('function kkApiDecideLineBookingPending_(payload)',start);
  assert.ok(start>0 && end>start,'canonical outbox functions present');
  const bookingSheet=fakeSheet([Array(20).fill(''),Array(20).fill(''),
    Array(20).fill(''),Array(20).fill(''),makeBooking(booking)]);
  const ledger=fakeSheet([header]);
  let lockHeld=false,flushes=0,failOnFlush=0;
  const context={
    SpreadsheetApp: {flush(){flushes++;if(failOnFlush===flushes)throw Error('synthetic crash after write');}},
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>key==='KK_LINE_OWNER_OUTBOX_V1_ENABLED'?(outboxEnabled?'true':'false'):
        key==='KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET'?DISPATCH:
        key==='KK_ADMIN_API_KEY'?'distinct-admin-key':key.startsWith('KK_LINE_BOOKING_REQ_')&&admissionClaim?JSON.stringify(admissionClaim):''})},
    Utilities:{
      DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},
      computeDigest:(_alg,input)=>Array.from(crypto.createHash('sha256').update(input).digest())
    },
    kkSheet_(name){
      if(name==='00_Master_Booking')return bookingSheet;
      if(name==='19_Line_Decision_Outbox')return ledger;
      throw Error('Missing sheet');
    },
    KK:{bookings:'00_Master_Booking'},
    kkAcquireDocumentLock_(){
      assert.equal(lockHeld,false,'document lock must not nest');
      lockHeld=true;return {releaseLock(){lockHeld=false;}};
    },
    kkFindBookingRow_(_empty,id){if(id!==BOOKING)throw Error('Booking not found');return 5;},
    kkBookingRequestIdFromNote_(note){
      const m=String(note).match(/\[KK_REQ:([A-Za-z0-9._:-]{8,128})\]/);
      return m?m[1]:'';
    }
  };
  vm.createContext(context);
  for(const name of ['kkLineBookingRequestKey_','kkBookingTemplateIdFromNote_','kkBookingQuotedPriceFromNote_','kkBookingBindingMatches_']){
    const a=source.indexOf('function '+name+'('),b=source.indexOf('\nfunction ',a+1);
    assert.ok(a>=0&&b>a);
    vm.runInContext(source.slice(a,b),context,{filename:name+'.gs'});
  }
  vm.runInContext(source.slice(start,end),context,{filename:'AppsScriptOwnerOutbox.gs'});
  const api={
    decide:p=>context.kkApiDecideLineBookingPendingDurable_({...p,outbox_dispatch_key:DISPATCH}),
    decideRaw:p=>context.kkApiDecideLineBookingPendingDurable_(p),
    claim:p=>context.kkApiClaimLineBookingDecisionDelivery_(p),
    settle:p=>context.kkApiSettleLineBookingDecisionDelivery_(p),
    readiness:p=>context.kkApiLineOwnerOutboxReadiness_(p),
    bookingSheet,ledger,
    crashAtFlush:n=>{failOnFlush=n;},
    flushCount:()=>flushes
  };
  return api;
}
const decision = {booking_id:BOOKING,decision:'approve'};

test('canonical outbox rejects malformed inherited recipients before intent or Booking mutation',()=>{
 for(const contact of ['U'+'z'.repeat(32),'U'+'a'.repeat(31),'U'+'A'.repeat(32),'C'+'a'.repeat(32)]){
  const s=appsScriptHarness();s.bookingSheet.rows[4][5]=contact;
  assert.throws(()=>s.decide(decision),/CUSTOMER_CONTACT_UNVERIFIED/);
  assert.equal(s.bookingSheet.rows[4][2],'pending');
  assert.equal(s.ledger.rows.length,1);
 }
});

test('full canonical outbox blocks new intent before Booking mutation',()=>{
 for(const count of [20000,20001]){
  const s=appsScriptHarness();
  while(s.ledger.rows.length<count)s.ledger.rows.push(Array(11).fill('historical'));
  assert.throws(()=>s.decide(decision),/CAPACITY_REVIEW_REQUIRED/);
  assert.equal(s.bookingSheet.rows[4][2],'pending');
  assert.equal(s.ledger.rows.length,count);
 }
});

test('last permitted outbox slot remains claimable and settleable after capacity fills',()=>{
 const s=appsScriptHarness();
 while(s.ledger.rows.length<19999)s.ledger.rows.push(Array(11).fill('historical'));
 const created=s.decide(decision);
 assert.equal(s.ledger.rows.length,20000);
 const request={...decision,outbox_id:created.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH};
 assert.equal(s.claim(request).claimed,true);
 // Existing durable work must remain reconcilable if imported legacy rows
 // already exceeded the admission limit; this never permits a new intent.
 s.ledger.rows.push(Array(11).fill('historical'));
 const settled=s.settle({...request,delivery_state:'SENT',provider_message_id:'synthetic-message-1'});
 assert.equal(settled.outbox_state,'SENT');
});

test('canonical Apps Script: INTENT is durable before booking status and READY',()=>{
  const s=appsScriptHarness();
  const result=s.decide(decision);
  assert.equal(result.booking_status,'confirmed');
  assert.equal(result.idempotent_replay,true,'old webhook may never bypass durable sender');
  assert.equal(result.outbox_state,'READY');
  assert.equal(s.bookingSheet.rows[4][2],'confirmed');
  assert.equal(s.ledger.rows.length,2);
  assert.equal(s.ledger.rows[1][1],BOOKING);
  assert.equal(s.ledger.rows[1][6],CUSTOMER);
  assert.equal(s.ledger.rows[1][7],'CUSTOMER_DECISION');
  assert.equal(s.ledger.rows[1][8],'line:'+'a'.repeat(48));
  assert.deepEqual(JSON.parse(JSON.stringify(s.readiness({outbox_dispatch_key:DISPATCH}))),{outbox_mode:'KK_LINE_OWNER_OUTBOX_V1',ready:true,columns:11});
  assert.equal(s.ledger.rows[1][3],'READY');
  assert.match(s.ledger.rows[1][0],/^LINE_OWNER_V1_[a-f0-9]{48}$/);
  assert.equal(s.decide(decision).outbox_state,'READY');
  assert.equal(s.ledger.rows.length,2,'canonical replay never creates a second intent');
});
test('canonical Apps Script: crash AFTER booking update recovers from durable INTENT',()=>{
  const s=appsScriptHarness();
  s.crashAtFlush(2);
  assert.throws(()=>s.decide(decision),/synthetic crash/);
  assert.equal(s.bookingSheet.rows[4][2],'confirmed');
  assert.equal(s.ledger.rows[1][3],'INTENT');
  s.crashAtFlush(0);
  assert.equal(s.decide(decision).outbox_state,'READY');
  assert.equal(s.ledger.rows.length,2);
});
test('canonical Apps Script: wrong schema fails before mutating Booking',()=>{
  const s=appsScriptHarness({header:['unexpected']});
  assert.throws(()=>s.decide(decision),/SCHEMA_MISMATCH/);
  assert.equal(s.bookingSheet.rows[4][2],'pending');
  assert.equal(s.ledger.rows.length,1);
});
test('canonical Apps Script: one-time CLAIM -> SENT and no second claim',()=>{
  const s=appsScriptHarness();
  const r=s.decide(decision);
  const p={...decision,outbox_id:r.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH};
  const claim=s.claim(p);
  assert.equal(claim.claimed,true);
  assert.equal(claim.customer_contact,CUSTOMER);
  assert.equal(claim.retry_key,RETRY);
  assert.equal(s.claim(p).claimed,false);
  const ack=s.settle({...p,delivery_state:'SENT',provider_message_id:'line-msg-1'});
  assert.equal(ack.outbox_state,'SENT');
  assert.equal(ack.provider_message_id,'line-msg-1');
  assert.equal(s.settle({...p,delivery_state:'SENT',provider_message_id:'line-msg-1'}).outbox_state,'SENT');
  assert.equal(s.claim(p).claimed,false);
  const sent=s.decide(decision);
  assert.equal(sent.outbox_state,'SENT');
  assert.equal(sent.retry_key,RETRY);
  assert.equal(sent.provider_message_id,'line-msg-1');
  for(const col of [4,5]){
    const saved=s.ledger.rows[1][col];
    s.ledger.rows[1][col]='';
    const ambiguous=s.decide(decision);
    assert.equal(ambiguous.outbox_state,'UNCERTAIN');
    assert.equal(ambiguous.delivery_review_required,true);
    assert.equal(s.claim(p).claimed,false);
    s.ledger.rows[1][col]=saved;
  }
  assert.equal(s.ledger.rows.length,2);
});
test('canonical Apps Script: uncertain provider state never reclaims',()=>{
  const s=appsScriptHarness();
  const r=s.decide(decision),p={...decision,outbox_id:r.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH};
  assert.equal(s.claim(p).claimed,true);
  assert.equal(s.settle({...p,delivery_state:'UNCERTAIN'}).outbox_state,'UNCERTAIN');
  assert.equal(s.claim(p).claimed,false);
  assert.throws(()=>s.settle({...p,delivery_state:'SENT',provider_message_id:'other'}),/ALREADY_SETTLED/);
});
test('canonical Apps Script: wrong decision/key and tampered booking state fail closed',()=>{
  const s=appsScriptHarness(),r=s.decide(decision),p={...decision,outbox_id:r.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH};
  assert.throws(()=>s.claim({...p,decision:'reject'}),/IDENTITY_OR_STATE_MISMATCH/);
  assert.throws(()=>s.claim({...p,outbox_id:'forged'}),/CLAIM_INVALID/);
  assert.equal(s.claim(p).claimed,true);
  s.bookingSheet.rows[4][2]='cancelled';
  assert.throws(()=>s.settle({...p,delivery_state:'SENT',provider_message_id:'line-msg-1'}),/STATUS_DRIFT/);
  assert.equal(s.ledger.rows[1][3],'CLAIMED');
});
test('canonical Apps Script: outbox disabled cannot claim even if sheet exists',()=>{
  const s=appsScriptHarness({outboxEnabled:false});
  assert.throws(()=>s.claim({...decision,outbox_id:'x',retry_key:RETRY,outbox_dispatch_key:DISPATCH}),/DISABLED/);
  assert.equal(s.bookingSheet.rows[4][2],'pending');
});
test('canonical Apps Script: historical approved booking creates no phantom notification',()=>{
  const s=appsScriptHarness({booking:'confirmed'});
  const r=s.decide(decision);
  assert.equal(r.outbox_state,'MISSING');
  assert.equal(r.idempotent_replay,true);
  assert.equal(s.ledger.rows.length,1);
});

function ownerEvent(e) {
  return {
    type:'postback',replyToken:'synthetic-owner-token',
    source:{type:'user',userId:OWNER},
    postback:{data:Approval.decisionData('approve',BOOKING,e)}
  };
}
function transport({initial='READY',replay={},provider='OK',claim='OK',settle='OK',recipient=CUSTOMER}={}) {
  const e=env(),calls=[],outboxId='LINE_OWNER_V1_'+'a'.repeat(48);
  const fetchImpl=async(url,options)=>{
    const request=JSON.parse(options.body);calls.push({url,request,options});
    if(url.startsWith('https://script.google.com/')) {
      if(request.action==='lineOwnerOutboxReadiness') {
        if(request.outbox_dispatch_key!==DISPATCH)return response({ok:false},403);
        return response({ok:true,outbox_mode:'KK_LINE_OWNER_OUTBOX_V1',ready:true,columns:11});
      }
      const baseline={ok:true,booking_id:BOOKING,decision:'approve',outbox_id:outboxId,
        outbox_mode:'KK_LINE_OWNER_OUTBOX_V1'};
      if(request.action==='decideLineBookingPending'){
        if(request.outbox_dispatch_key!==DISPATCH)return response({ok:false},403);
        return response({
        ...baseline,booking_status:'confirmed',idempotent_replay:true,outbox_state:initial,customer_contact:CUSTOMER,
        ...(initial==='SENT'?{retry_key:RETRY,provider_message_id:'line-msg-1',...replay}:{})
        });
      }
      if(request.action==='claimLineBookingDecisionDelivery'){
        if(claim==='BAD')return response({...baseline,claimed:false,outbox_state:'CLAIMED'});
        return response({...baseline,claimed:true,retry_key:request.retry_key,
          outbox_state:'CLAIMED',customer_contact:recipient});
      }
      if(request.action==='settleLineBookingDecisionDelivery'){
        if(settle==='FAIL')return response({ok:false},503);
        return response({...baseline,outbox_state:request.delivery_state,
          provider_message_id:request.provider_message_id});
      }
      throw Error('unexpected Apps Script action '+request.action);
    }
    if(url.endsWith('/push')){
      if(provider==='THROW')throw Error('private provider exception');
      if(provider==='FAIL')return response({error:'private provider payload'},503);
      if(provider==='NO_RECEIPT')return response({sentMessages:[]});
      return response({sentMessages:[{id:'sent-real-id-01'}]});
    }
    if(url.endsWith('/reply'))return response({ok:true});
    throw Error('unexpected url');
  };
  return {e,calls,fetchImpl,outboxId};
}
async function approve(t) {
  return Approval.processOwnerPostback(ownerEvent(t.e),t.e,t.fetchImpl);
}
test('server: decision, claim, provider with durable retry key, settle, then owner reply',async()=>{
  const t=transport(),r=await approve(t);
  assert.equal(r.status,'CONFIRMED');assert.equal(r.delivery_status,'SENT');
  assert.equal(r.provider_receipt,true);assert.equal(r.customer_notifications,1);
  assert.deepEqual(t.calls.map(c=>c.url.startsWith('https://script.google.com/')?c.request.action:c.url.split('/').pop()),
    ['lineOwnerOutboxReadiness','decideLineBookingPending','claimLineBookingDecisionDelivery','push','settleLineBookingDecisionDelivery','reply']);
  const push=t.calls.find(c=>c.url.endsWith('/push'));
  assert.match(push.options.headers['X-Line-Retry-Key'],/^[0-9a-f-]{36}$/);
  assert.equal(push.request.to,CUSTOMER);
  assert.match(push.request.messages[0].text,/ยืนยันการจองแล้ว/);
});
test('server: already SENT does not claim, send or re-reply',async()=>{
  const t=transport({initial:'SENT'}),r=await approve(t);
  assert.equal(r.status,'ALREADY_NOTIFIED');assert.equal(t.calls.length,2);
});
test('server: refused claim cannot reach provider',async()=>{
  const t=transport({claim:'BAD'}),r=await approve(t);
  assert.equal(r.status,'DELIVERY_REVIEW_REQUIRED');
  assert.equal(t.calls.length,3);
});
test('server: malformed canonical recipient is never pushed after a one-time claim',async()=>{
  const invalidRecipients=[
    'U'+'b'.repeat(32),             // valid but different customer
    OWNER,                          // owner must not receive another user's result
    'UOWNER',                        // historical fake fixture must not be accepted
    'U'+'z'.repeat(32),             // not provider-issued hexadecimal
    'U'+'a'.repeat(33),             // valid chars, invalid length
    'C'+'a'.repeat(32),             // group is not a customer identity
    'R'+'a'.repeat(32)              // room is not a customer identity
  ];
  for(const recipient of invalidRecipients){
    const t=transport({recipient});
    const result=await approve(t);
    assert.equal(result.status,'DELIVERY_REVIEW_REQUIRED');
    assert.equal(result.delivery_status,'CLAIM_READBACK_INVALID');
    assert.equal(result.customer_notifications,0);
    assert.equal(result.requires_manual_delivery_review,true);
    assert.deepEqual(t.calls.map(c=>c.url.startsWith('https://script.google.com/')?c.request.action:c.url.split('/').pop()),
      ['lineOwnerOutboxReadiness','decideLineBookingPending','claimLineBookingDecisionDelivery']);
    assert.equal(t.calls.some(c=>c.url.endsWith('/push')||c.url.endsWith('/reply')),false);
  }
});

test('server: provider timeout/rejection/missing receipt all settle UNCERTAIN without resend',async()=>{
  for(const provider of ['THROW','FAIL','NO_RECEIPT']){
    const t=transport({provider}),r=await approve(t);
    assert.equal(r.status,'DELIVERY_REVIEW_REQUIRED',provider);
    assert.equal(r.delivery_status,'UNCERTAIN',provider);
    assert.equal(t.calls.filter(c=>c.url.endsWith('/push')).length,1);
    assert.equal(t.calls.filter(c=>c.url.endsWith('/reply')).length,0);
    const settle=t.calls.find(c=>c.request.action==='settleLineBookingDecisionDelivery');
    assert.equal(settle.request.delivery_state,'UNCERTAIN');
  }
});
test('server: provider accepted but canonical settlement failed remains uncertain',async()=>{
  const t=transport({settle:'FAIL'}),r=await approve(t);
  assert.equal(r.status,'DELIVERY_REVIEW_REQUIRED');
  assert.equal(r.delivery_status,'SETTLEMENT_UNCERTAIN');
  assert.equal(t.calls.filter(c=>c.url.endsWith('/push')).length,1);
  assert.equal(t.calls.filter(c=>c.url.endsWith('/reply')).length,0);
});
test('server: writer without outbox proof stops before claim and provider',async()=>{
  const t=transport(),fetchOrig=t.fetchImpl;
  t.fetchImpl=async(url,opt)=>{
    const r=await fetchOrig(url,opt);
    if(url.startsWith('https://script.google.com/')){
      const x=JSON.parse(await r.text());
      if(JSON.parse(opt.body).action==='decideLineBookingPending')delete x.outbox_mode;
      return response(x);
    }
    return r;
  };
  await assert.rejects(()=>approve(t),err=>err.code==='LINE_OWNER_OUTBOX_READBACK_REQUIRED');
  assert.equal(t.calls.length,2);
});

test('server: unavailable outbox preflight blocks booking decision and provider',async()=>{
  const t=transport(),original=t.fetchImpl;
  t.fetchImpl=async(url,options)=>{
    if(url.startsWith('https://script.google.com/') &&
      JSON.parse(options.body).action==='lineOwnerOutboxReadiness'){
      t.calls.push({url,request:JSON.parse(options.body),options});
      return response({ok:false},503);
    }
    return original(url,options);
  };
  await assert.rejects(()=>approve(t),err=>err.code==='LINE_BOOKING_UPSTREAM_FAILED');
  assert.deepEqual(t.calls.map(c=>c.request.action),['lineOwnerOutboxReadiness']);
});
test('canonical Apps Script: recipient drift after intent cannot authorize claim',()=>{
  const s=appsScriptHarness(),r=s.decide(decision);
  s.bookingSheet.rows[4][5]='U'+'d'.repeat(32);
  assert.throws(()=>s.claim({...decision,outbox_id:r.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH}),
    /IDENTITY_OR_STATE_MISMATCH/);
  assert.equal(s.ledger.rows[1][3],'READY');
});

test('server: missing dispatch secret stops BEFORE even reading canonical booking',async()=>{
  const t=transport();
  delete t.e.KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET;
  await assert.rejects(()=>approve(t),err=>err.code==='LINE_OWNER_OUTBOX_DISPATCH_NOT_READY');
  assert.equal(t.calls.length,0);
});
test('canonical GAS: forged dispatch credential cannot claim or settle',()=>{
  const s=appsScriptHarness(),r=s.decide(decision);
  const p={...decision,outbox_id:r.outbox_id,retry_key:RETRY};
  assert.throws(()=>s.claim({...p,outbox_dispatch_key:'wrong'}),/DISPATCH_UNAUTHORIZED/);
  assert.equal(s.ledger.rows[1][3],'READY');
  assert.equal(s.claim({...p,outbox_dispatch_key:DISPATCH}).claimed,true);
  assert.throws(()=>s.settle({...p,delivery_state:'SENT',provider_message_id:'line-msg-1',
    outbox_dispatch_key:'wrong'}),/DISPATCH_UNAUTHORIZED/);
  assert.equal(s.ledger.rows[1][3],'CLAIMED');
});
test('canonical GAS: a changed request ID never reuses a prior delivery intent',()=>{
  const s=appsScriptHarness(),r=s.decide(decision);
  s.bookingSheet.rows[4][19]='[KK_REQ:line:'+'b'.repeat(48)+']';
  assert.throws(()=>s.claim({...decision,outbox_id:r.outbox_id,retry_key:RETRY,
    outbox_dispatch_key:DISPATCH}),/IDENTITY_OR_STATE_MISMATCH/);
  assert.equal(s.ledger.rows[1][3],'READY');
});

test('canonical GAS: read-only readiness rejects a mismatched dispatcher without touching Booking',()=>{
  const s=appsScriptHarness();
  assert.throws(()=>s.readiness({outbox_dispatch_key:'different-private-key'}),/DISPATCH_UNAUTHORIZED/);
  assert.equal(s.bookingSheet.rows[4][2],'pending');
  assert.equal(s.ledger.rows.length,1);
  assert.equal(s.readiness({outbox_dispatch_key:DISPATCH}).ready,true);
});
test('server: mismatched dispatch secret fails before canonical Booking decision',async()=>{
  const t=transport();
  t.e.KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET='valid_but_mismatched_dispatch_secret_2026';
  await assert.rejects(()=>approve(t),err=>err.code==='LINE_BOOKING_UPSTREAM_FAILED');
  assert.deepEqual(t.calls.map(c=>c.request.action),['lineOwnerOutboxReadiness']);
  assert.equal(t.calls.some(c=>c.url.endsWith('/push')),false);
});
test('server: readiness carries private dispatcher credential only to authenticated canonical URL',async()=>{
  const t=transport();
  await approve(t);
  const readiness=t.calls.find(c=>c.request.action==='lineOwnerOutboxReadiness');
  assert.ok(readiness);
  assert.match(readiness.url,/^https:\/\/script\.google\.com\/macros\/s\//);
  assert.equal(readiness.request.outbox_dispatch_key,DISPATCH);
  assert.equal(t.calls.filter(c=>c.request.action==='decideLineBookingPending').length,1);
});

test('canonical GAS: generic admin key cannot approve governed LINE booking without dispatcher',()=>{
  const s=appsScriptHarness();
  assert.throws(()=>s.decideRaw(decision),/DISPATCH_UNAUTHORIZED/);
  assert.throws(()=>s.decideRaw({...decision,outbox_dispatch_key:'wrong'}),/DISPATCH_UNAUTHORIZED/);
  assert.equal(s.bookingSheet.rows[4][2],'pending');
  assert.equal(s.ledger.rows.length,1);
  const source=fs.readFileSync(path.join(__dirname,'..','apps-script/Code.gs'),'utf8');
  assert.match(source,/function kkApiDecideLineBookingPendingDurable_\(payload\)\s*\{[\s\S]{0,320}kkLineOwnerOutboxRequireDispatch_\(payload\)/);
  assert.match(source,/key === 'outbox_dispatch_key'/);
});
test('server: authenticated canonical decision includes dispatch credential',async()=>{
  const t=transport();
  await approve(t);
  const change=t.calls.find(c=>c.request.action==='decideLineBookingPending');
  assert.equal(change.request.outbox_dispatch_key,DISPATCH);
});


test('owner decision revalidates exact admission template and quote after initial card delivery',()=>{
  const original=makeBooking();
  const req=String(original[19]).match(/\[KK_REQ:([^\]]+)\]/)[1];
  const pin={status:'OK',booking_id:BOOKING,request_id:req,event_id:'EVT-SYNTHETIC',
    template_binding_version:'KK_TEMPLATE_BINDING_V1',template_id:'TPL-X500-PHONE',
    bound_package_type:'phone_only',quoted_price:1090,initial_customer_contact:CUSTOMER};
  for(const note of ['[KK_TEMPLATE:TPL-X300-PHONE] [KK_QUOTE:1090]','[KK_TEMPLATE:TPL-X500-PHONE] [KK_QUOTE:790]','']){
    const f=appsScriptHarness({admissionClaim:pin});
    const row=f.bookingSheet.rows[4];
    row[3]=pin.event_id;row[8]=pin.bound_package_type;
    row[19]+=' '+note;
    assert.throws(()=>f.decide(decision),/TEMPLATE_OR_QUOTE_MISMATCH/);
    assert.equal(row[2],'pending');
    assert.equal(f.ledger.rows.length,1);
  }
  const missing=appsScriptHarness();
  missing.bookingSheet.rows[4][19]+=' [KK_TEMPLATE:TPL-X500-PHONE] [KK_QUOTE:1090]';
  assert.throws(()=>missing.decide(decision),/TEMPLATE_OR_QUOTE_MISMATCH/);
  const valid=appsScriptHarness({admissionClaim:pin});
  const row=valid.bookingSheet.rows[4];
  row[3]=pin.event_id;row[8]=pin.bound_package_type;
  row[19]+=' [KK_TEMPLATE:TPL-X500-PHONE] [KK_QUOTE:1090]';
  assert.equal(valid.decide(decision).booking_status,'confirmed');
});


// Exercise the real GAS cancellation guards and all governed writer paths.
// No production workbook, receipt, customer or provider is used.
function cancelFixture(status='confirmed'){
  const row=makeBooking(status);
  row[3]='EVT-SYNTHETIC';row[4]='Synthetic';row[8]='phone_only';
  row[14]=0;row[18]=0;
  return row;
}
function cancelGasHarness(row,options={}){
  const source=fs.readFileSync(path.join(__dirname,'..','apps-script/Code.gs'),'utf8');
  const sheet=fakeSheet([[],[],[],[],row.slice()]);
  let writes=0,releases=0,held=false;
  const getRange=sheet.getRange.bind(sheet);
  sheet.getRange=(...args)=>{
    const range=getRange(...args);
    const set=range.setValues.bind(range);
    range.setValues=values=>{writes++;set(values);};
    return range;
  };
  const context={
    KK:{bookings:'00_Master_Booking'},kkSheet_:()=>sheet,
    kkAcquireDocumentLock_(){assert.equal(held,false);held=true;return {releaseLock(){held=false;releases++;}};},
    kkFindBookingRow_:()=>5,
    kkApiNumber_:value=>Number(value),
    kkGetEventById_:()=>({event_date:'2026-12-01'}),
    kkBookingTemplateIdFromNote_:()=>'',kkAssignMissingAssetsForPreparedBooking_:()=>{},
    kkActiveHold_:()=>false,kkAssertBookingAssetsNotDoubleBooked_:()=>{},
    kkBookingNoteForUpdate_:(note,previous)=>note+' '+previous,
    kkLineOwnerOutboxEnabled_:()=>false,
    kkBookingRequestIdFromNote_:()=> 'line:'+'a'.repeat(48),
    kkLineNativeConsentApprovalReady_:()=>true,
    kkBookingRequestId_:()=>'',kkBookingNoteWithRequest_:note=>note,
    KK_LENS_COMPAT_PATCH_VERSION:'test-version',
    PropertiesService:{getScriptProperties:()=>({getProperty:()=> 'test-version'})},
    kkNormalizeTemplateIdForEvent_:()=>{throw Error('unexpected allocation');},
    SpreadsheetApp:{flush(){if(options.drift)sheet.rows[4][14]=777;}}
  };
  vm.createContext(context);
  for(const name of ['kkAssertCancellationSafety_','kkAssertCancellationReceiptReadback_',
    'kkLineNativeConsentEnabled_','kkAssertNativeLineBookingEdit_',
    'kkApiDecideLineBookingPending_','kkApiCreateBooking_','kkApiUpdateBooking_']){
    const start=source.indexOf('function '+name+'('),end=source.indexOf('\nfunction ',start+1);
    assert.ok(start>=0&&end>start,name);
    vm.runInContext(source.slice(start,end),context,{filename:name+'.gs'});
  }
  return {context,sheet,writes:()=>writes,releases:()=>releases};
}
test('cancellation: unpaid Admin transition preserves original blank or zero and request note',()=>{
  for(const amount of ['',0]){
    const row=cancelFixture();row[14]=amount;
    const h=cancelGasHarness(row);
    const result=h.context.kkApiUpdateBooking_({booking_id:BOOKING,booking_status:'cancelled',payment_status:'unpaid',amount_received:0});
    assert.equal(result.booking_status,'cancelled');
    assert.deepEqual(h.sheet.rows[4],row.map((value,i)=>i===2?'cancelled':value));
    assert.equal(h.writes(),1);assert.equal(h.releases(),1);
  }
});
test('cancellation: Admin cannot zero or reclassify receipts or cancel after handover',()=>{
  const cases=[
    [13,'paid'],[13,'partial'],[13,'refunded'],[13,''],[14,690],[14,'unknown'],
    [2,'picked_up'],[2,'returned'],[2,'uploaded'],[2,'completed'],[2,'no_show'],
    [12,'19:00'],[15,'returned'],[16,'uploaded'],[17,'synthetic-link'],[18,100]
  ];
  for(const [column,value] of cases){
    const row=cancelFixture();row[column]=value;
    const h=cancelGasHarness(row);
    assert.throws(()=>h.context.kkApiUpdateBooking_({booking_id:BOOKING,booking_status:'cancelled',payment_status:'unpaid',amount_received:0}),/CANCEL_.*REQUIRES_/);
    assert.equal(h.writes(),0);assert.equal(h.releases(),1);
    assert.deepEqual(h.sheet.rows[4],row);
  }
});
test('cancellation: Admin cannot introduce payment or rewrite a historical cancelled receipt',()=>{
  for(const payload of [{payment_status:'paid',amount_received:690},{payment_status:'unpaid',amount_received:690}]){
    const h=cancelGasHarness(cancelFixture());
    assert.throws(()=>h.context.kkApiUpdateBooking_({booking_id:BOOKING,booking_status:'cancelled',...payload}),/CANCEL_RECEIPT_REQUIRES_RECONCILIATION/);
    assert.equal(h.writes(),0);
  }
  const row=cancelFixture('cancelled');row[13]='paid';row[14]=690;
  const h=cancelGasHarness(row);
  assert.throws(()=>h.context.kkApiUpdateBooking_({booking_id:BOOKING,payment_status:'unpaid',amount_received:0}),/CANCELLED_RECEIPT_CHANGE_REQUIRES_RECONCILIATION/);
  assert.equal(h.writes(),0);
  h.context.kkApiUpdateBooking_({booking_id:BOOKING,customer_name:'Updated synthetic'});
  assert.equal(h.sheet.rows[4][13],'paid');assert.equal(h.sheet.rows[4][14],690);
});
test('cancellation: Admin receipt readback drift fails rather than claiming success',()=>{
  const h=cancelGasHarness(cancelFixture(),{drift:true});
  assert.throws(()=>h.context.kkApiUpdateBooking_({booking_id:BOOKING,booking_status:'cancelled'}),/CANCEL_RECEIPT_READBACK_FAILED/);
  assert.equal(h.writes(),1);assert.equal(h.releases(),1);
});
test('cancellation: create cancelled booking is blocked before allocation',()=>{
  const h=cancelGasHarness(cancelFixture());
  assert.throws(()=>h.context.kkApiCreateBooking_({event_id:'EVT-SYNTHETIC',template_id:'TPL-SYNTHETIC',customer_name:'Synthetic',booking_status:'cancelled'}),/CANCEL_REQUIRES_EXISTING_BOOKING/);
  assert.equal(h.writes(),0);assert.equal(h.releases(),1);
});
test('cancellation: legacy LINE reject protects receipts and preserves replay identity',()=>{
  for(const amount of [0,690]){
    const row=cancelFixture('pending');row[14]=amount;
    const h=cancelGasHarness(row);
    const reject={booking_id:BOOKING,decision:'reject'};
    if(amount){
      assert.throws(()=>h.context.kkApiDecideLineBookingPending_(reject),/CANCEL_RECEIPT_REQUIRES_RECONCILIATION/);
      assert.equal(h.writes(),0);assert.deepEqual(h.sheet.rows[4],row);
    }else{
      const first=h.context.kkApiDecideLineBookingPending_(reject);
      assert.equal(first.booking_status,'cancelled');
      assert.equal(h.context.kkApiDecideLineBookingPending_(reject).idempotent_replay,true);
      assert.equal(h.writes(),1);assert.equal(h.sheet.rows[4][19],row[19]);
    }
  }
});
test('cancellation: durable LINE rejects paid or ambiguous receipt before outbox INTENT',()=>{
  for(const [payment,amount] of [['paid',690],['refunded',0],['unpaid',690],['unpaid','unknown']]){
    const h=appsScriptHarness();
    h.bookingSheet.rows[4][13]=payment;h.bookingSheet.rows[4][14]=amount;
    const old=h.bookingSheet.rows[4].slice();
    assert.throws(()=>h.decide({booking_id:BOOKING,decision:'reject'}),/CANCEL_RECEIPT_REQUIRES_RECONCILIATION/);
    assert.equal(h.ledger.rows.length,1);
    assert.deepEqual(h.bookingSheet.rows[4],old);
  }
});
test('cancellation: durable LINE reject crash recovery, one claim and settlement',()=>{
  const h=appsScriptHarness(),request={booking_id:BOOKING,decision:'reject'};
  h.bookingSheet.rows[4][14]=0;
  h.crashAtFlush(2);
  assert.throws(()=>h.decide(request),/synthetic crash/);
  assert.equal(h.bookingSheet.rows[4][2],'cancelled');assert.equal(h.ledger.rows[1][3],'INTENT');
  h.crashAtFlush(0);
  const ready=h.decide(request);
  assert.equal(ready.outbox_state,'READY');
  const claim={...request,outbox_id:ready.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH};
  assert.equal(h.claim(claim).claimed,true);
  assert.equal(h.claim(claim).claimed,false);
  assert.equal(h.settle({...claim,delivery_state:'SENT',provider_message_id:'synthetic-cancel'}).outbox_state,'SENT');
  assert.equal(h.decide(request).outbox_state,'SENT');assert.equal(h.ledger.rows.length,2);
  assert.equal(h.bookingSheet.rows[4][14],0);
});
test('cancellation: receipt drift blocks INTENT recovery or READY delivery, without erasing evidence',()=>{
  for(const crash of [true,false]){
    const h=appsScriptHarness(),request={booking_id:BOOKING,decision:'reject'};
    let ready;
    if(crash){h.crashAtFlush(2);assert.throws(()=>h.decide(request),/synthetic crash/);h.crashAtFlush(0);}
    else ready=h.decide(request);
    h.bookingSheet.rows[4][14]=690;
    if(crash)assert.throws(()=>h.decide(request),/CANCEL_RECEIPT_REQUIRES_RECONCILIATION/);
    else assert.throws(()=>h.claim({...request,outbox_id:ready.outbox_id,retry_key:RETRY,outbox_dispatch_key:DISPATCH}),/CANCEL_RECEIPT_REQUIRES_RECONCILIATION/);
    assert.equal(h.ledger.rows[1][3],crash?'INTENT':'READY');
    assert.equal(h.bookingSheet.rows[4][14],690);
  }
});

test('a removed test recipient is stopped before claim or transport', async () => {
  const dispatcher=require('../server/line-owner-durable-outbox');
  let calls=0;
  const context={bookingId:BOOKING,decision:'approve',data:{
    booking_id:BOOKING,booking_status:'confirmed',decision:'approve',
    outbox_id:'LINE_OWNER_V1_'+'e'.repeat(48),outbox_mode:dispatcher.VERSION,
    outbox_state:'READY',customer_contact:CUSTOMER}};
  const result=await dispatcher.deliverDecision(context,{
    admission:{enabled:true,userIds:[OWNER]},appsScriptCall:async()=>{calls++},fetchImpl:async()=>{calls++}
  });
  assert.equal(result.delivery_status,'RECIPIENT_NOT_VERIFIED');
  assert.equal(result.requires_manual_delivery_review,true);
  assert.equal(result.customer_notifications,0);
  assert.equal(calls,0);
});

test('SENT replay without an exact recipient, claim key or provider receipt never reports notification or resends',async()=>{
  for(const replay of [{retry_key:''},{retry_key:'broken'},{provider_message_id:''},{provider_message_id:' '},
    {provider_message_id:42},{provider_message_id:'x'.repeat(201)},{customer_contact:'invalid'},{delivery_review_required:true}]){
    const t=transport({initial:'SENT',replay}),r=await approve(t);
    assert.equal(r.status,'DELIVERY_REVIEW_REQUIRED');
    assert.equal(r.customer_notifications,0);
    assert.equal(t.calls.length,2);
  }
});
