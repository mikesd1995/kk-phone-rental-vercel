'use strict';
// Execute only the canonical GAS consent functions in a deliberately isolated VM.
// Synthetic Booking row, synthetic LINE identity, zero external API calls.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','apps-script','Code.gs'),'utf8');
const begin=source.indexOf('function kkLineNativeConsentRequirePrivateCore_');
const end=source.indexOf('\nfunction kkApiDecideLineBookingPending_',begin);
assert.ok(begin>0&&end>begin,'canonical native consent implementation found');
const consentSource=source.slice(begin,end);
const BID='BK-SYNTHETIC-2026-100';
const RID='line:'+'e'.repeat(48);
const USER='U'+'f'.repeat(32);
const KEY='synthetic_native_consent_dispatch_key_2026';
function fixture(overrides={}){
  const note='LINE webhook intake [KK_REQ:'+RID+']';
  const row=[BID,new Date(),'pending','EVT-TEST','Synthetic',USER,'','LINE','phone_only','','',
    '13:00','','unpaid',0,'','','',0,note];
  const props={
    KK_LENS_COMPAT_PATCH_VERSION:'v16.7.0_PHASE3_9_5_14_EXACT_MODEL_HOLDS_20261124',
    KK_LINE_NATIVE_CONSENT_V1_ENABLED:'true',
    KK_LINE_INITIAL_OUTBOX_V1_ENABLED:'true',
    KK_LINE_OWNER_OUTBOX_V1_ENABLED:'true',
    KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET:KEY,
    KK_ADMIN_API_KEY:'admin_other_secret',
    KK_LINE_INITIAL_OUTBOX_DISPATCH_SECRET:'initial_other_secret_0123456789',
    KK_LINE_OWNER_OUTBOX_DISPATCH_SECRET:'owner_other_secret_0123456789',
    ...(overrides.properties||{})
  };
  let writes=0,flushes=0,releases=0;
  if(overrides.status)row[2]=overrides.status;
  const spreadsheet={getRange(index,col){
    assert.equal(index,5);
    return {
      getValues(){return [col===1?row.slice():[row[col-1]]]},
      setValue(value){assert.equal(col,20);writes++;row[19]=overrides.rewriteNote?overrides.rewriteNote(value):value;},
    };
  }};
  const context={
    KK_LENS_COMPAT_PATCH_VERSION:'v16.7.0_PHASE3_9_5_14_EXACT_MODEL_HOLDS_20261124',
    PropertiesService:{getScriptProperties(){return {getProperty(k){return props[k]||''}}}},
    kkAcquireDocumentLock_(){return {releaseLock(){releases++}}},
    kkFindBookingRow_(_sh,id){assert.equal(id,BID);return 5},
    kkSheet_(){return spreadsheet},
    kkLineInitialOutboxEnabled_(){return props.KK_LINE_INITIAL_OUTBOX_V1_ENABLED==='true'},
    kkLineOwnerOutboxEnabled_(){return props.KK_LINE_OWNER_OUTBOX_V1_ENABLED==='true'},
    kkBookingRequestIdFromNote_(value){
      const m=String(value).match(/line:[a-f0-9]{48}/);return m?m[0]:'';
    },
    kkCanonicalWorkbook_(){return {getId(){return 'synthetic-private-core-id'}}},
    SpreadsheetApp:{flush(){flushes++}},
    DriveApp:{Access:{PRIVATE:'PRIVATE',ANYONE_WITH_LINK:'ANYONE_WITH_LINK',ANYONE:'ANYONE',DOMAIN:'DOMAIN'},
      getFileById(id){assert.equal(id,'synthetic-private-core-id');
        if(overrides.driveUnavailable)throw Error('SYNTHETIC_DRIVE_READ_FAILED');
        return {getSharingAccess(){return overrides.access||'PRIVATE'}};
      }},
    KK:{bookings:'00_Master_Booking'},
    console
  };
  vm.runInNewContext(consentSource+
    '\n;globalThis.native={accept:kkApiAcceptLineBookingTerms_,approvalReady:kkLineNativeConsentApprovalReady_,readiness:kkApiLineNativeConsentReadiness_};',
    context,{timeout:1000});
  return {accept:context.native.accept,approvalReady:context.native.approvalReady,readiness:context.native.readiness,row,props,
    stats(){return {writes,flushes,releases}},
    payload(patch={}){return {booking_id:BID,request_id:RID,source_user_id:USER,
      terms_version:'KK-TERMS-2026-11-06',native_consent_dispatch_key:KEY,...patch}}};
}
test('real GAS source writes Terms acceptance in canonical Booking note under document lock only once',()=>{
  const h=fixture();const first=h.accept(h.payload());
  assert.equal(first.terms_confirmed,true);assert.equal(first.booking_id,BID);
  assert.equal(first.booking_status,'pending');assert.equal(first.idempotent_replay,false);
  assert.match(h.row[19],/TERMS_ACK_BACKEND:KK-TERMS-2026-11-06/);
  assert.match(h.row[19],/TERMS_AT:[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/);
  assert.deepEqual(h.stats(),{writes:1,flushes:1,releases:1});
  const replay=h.accept(h.payload());
  assert.equal(replay.idempotent_replay,true);
  assert.deepEqual(h.stats(),{writes:1,flushes:1,releases:2});
});
test('real GAS acceptance rejects foreign LINE actors, wrong request, revoked flag and reused dispatch keys',()=>{
  for(const [caseIndex,changed] of [
    h=>h.payload({source_user_id:'U'+'1'.repeat(32)}),
    h=>h.payload({request_id:'line:'+'a'.repeat(48)}),
    h=>h.payload({terms_version:'KK-TERMS-EXPIRED'}),
    h=>h.payload({native_consent_dispatch_key:'bad'}),
    h=>{h.props.KK_LINE_NATIVE_CONSENT_V1_ENABLED='false';return h.payload()},
    h=>{h.props.KK_LINE_NATIVE_CONSENT_DISPATCH_SECRET=h.props.KK_ADMIN_API_KEY;return h.payload()},
    h=>{h.row[2]='confirmed';return h.payload()}
  ].entries()){
    const h=fixture();assert.throws(()=>h.accept(changed(h)));
    assert.equal(h.stats().writes,0);
    assert.equal(h.stats().releases,[0,1,6].includes(caseIndex)?1:0,
      'all acquired locks must release; early authorization rejects never acquire');
  }
});

test('already-decided LINE bookings acknowledge an exact consent replay without changing the row',()=>{
  const h=fixture();
  h.accept(h.payload());
  const note=h.row[19];
  for(const status of ['confirmed','prepared','completed','cancelled']){
    h.row[2]=status;
    const replay=h.accept(h.payload());
    assert.equal(replay.booking_status,status);
    assert.equal(replay.terms_confirmed,true);
    assert.equal(replay.idempotent_replay,true);
    assert.equal(h.row[19],note);
    assert.throws(()=>h.accept(h.payload({source_user_id:'U'+'a'.repeat(32)})),/IDENTITY_OR_STATUS_MISMATCH/);
  }
  assert.equal(h.stats().writes,1);
  assert.equal(h.stats().flushes,1);

  const cancelled=fixture({status:'cancelled'});
  const closed=cancelled.accept(cancelled.payload());
  assert.equal(closed.booking_status,'cancelled');
  assert.equal(closed.terms_confirmed,false);
  assert.equal(closed.idempotent_replay,true);
  assert.doesNotMatch(cancelled.row[19],/TERMS_AT/);
  assert.deepEqual(cancelled.stats(),{writes:0,flushes:0,releases:1});
});
test('GAS owner approval only enables Confirm after authenticated receipt; Reject remains possible',()=>{
  const h=fixture();
  assert.equal(h.approvalReady(h.row[19],'approve'),false);
  assert.equal(h.approvalReady(h.row[19],'reject'),true);
  h.accept(h.payload());
  assert.equal(h.approvalReady(h.row[19],'approve'),true);
  h.props.KK_LINE_NATIVE_CONSENT_V1_ENABLED='false';
  assert.equal(h.approvalReady('','approve'),true,'prior deployments stay unmodified until gated enablement');
});


test('deployed native GAS readiness requires the exact enabled writer, distinct dispatcher and both canonical outboxes',()=>{
  const h=fixture();
  const ready=h.readiness(h.payload());
  assert.equal(ready.native_consent_ready,true);
  assert.equal(ready.native_consent_version,'KK_LINE_NATIVE_CONSENT_V1');
  assert.equal(ready.terms_version,'KK-TERMS-2026-11-06');
  assert.equal(h.stats().writes,0);
  for(const key of ['KK_LINE_NATIVE_CONSENT_V1_ENABLED',
      'KK_LINE_INITIAL_OUTBOX_V1_ENABLED','KK_LINE_OWNER_OUTBOX_V1_ENABLED']){
    const x=fixture();x.props[key]='false';
    assert.throws(()=>x.readiness(x.payload()),/DISABLED|NOT_READY/);
    assert.equal(x.stats().writes,0);
  }
  for(const marker of ['', 'legacy']){
    const x=fixture();x.props.KK_LENS_COMPAT_PATCH_VERSION=marker;
    assert.throws(()=>x.readiness(x.payload()),/LINE_STOCK_FORMULA_MIGRATION_NOT_READY/);
    assert.equal(x.stats().writes,0);
  }
  assert.throws(()=>h.readiness(h.payload({native_consent_dispatch_key:'forged'})));
  assert.equal(h.stats().writes,0);
});

test('private Core access gate denies public sharing on Terms readiness and consent before any customer data mutation',()=>{
  for(const access of ['ANYONE_WITH_LINK','ANYONE','DOMAIN','OTHER']){
    const h=fixture({access});
    assert.throws(()=>h.readiness(h.payload()),/LINE_NATIVE_CONSENT_PUBLIC_CORE_DENIED/);
    assert.throws(()=>h.accept(h.payload()),/LINE_NATIVE_CONSENT_PUBLIC_CORE_DENIED/);
    assert.deepEqual(h.stats(),{writes:0,flushes:0,releases:0});
  }
  const unknown=fixture({driveUnavailable:true});
  assert.throws(()=>unknown.readiness(unknown.payload()),/SYNTHETIC_DRIVE_READ_FAILED/);
  assert.throws(()=>unknown.accept(unknown.payload()),/SYNTHETIC_DRIVE_READ_FAILED/);
  assert.equal(unknown.stats().writes,0);
});
test('canonical Pending / owner durable decision writers invoke privacy gate before any admission claim or outbox intent',()=>{
  const pending=source.slice(source.indexOf('function kkApiCreateLineBookingPending_'),source.indexOf('\n// Initial notifications have a separate',source.indexOf('function kkApiCreateLineBookingPending_')));
  const decision=source.slice(source.indexOf('function kkApiDecideLineBookingPendingDurable_'),source.indexOf('\nfunction kkApiLineOwnerOutboxReadiness_',source.indexOf('function kkApiDecideLineBookingPendingDurable_')));
  for(const body of [pending,decision]){
    assert.match(body,/kkLineNativeConsentRequirePrivateCore_\(\)/);
  }
  assert.ok(pending.indexOf('kkLineNativeConsentRequirePrivateCore_()')<pending.indexOf('kkLineInitialOutboxPrepare_'));
  assert.ok(decision.indexOf('kkLineNativeConsentRequirePrivateCore_()')<decision.indexOf('kkLineOwnerOutboxFind_'));
});


test('native direct GAS decision entrypoint denies unsafe ACL and missing outboxes before any decision writer',()=>{
  const start=source.indexOf('function kkApiDecideLineBookingPending_(');
  const end=source.indexOf('\nfunction kkApiCreateBooking_',start);
  assert.ok(start>=0 && end>start,'actual GAS decision dispatcher is found');
  const decisionSource=source.slice(start,end);
  const cases=[
    {native:true,initial:true,owner:true,privateCore:false,blocked:'PRIVATE_DENIED'},
    {native:true,initial:false,owner:true,privateCore:true,blocked:'LINE_NATIVE_CONSENT_OUTBOX_NOT_READY'},
    {native:true,initial:true,owner:false,privateCore:true,blocked:'LINE_NATIVE_CONSENT_OUTBOX_NOT_READY'},
    {native:true,initial:true,owner:true,privateCore:true,blocked:''},
    {native:false,initial:false,owner:true,privateCore:false,blocked:''}
  ];
  for(const c of cases){
    let decisions=0,privateChecks=0;
    const context={
      kkLineNativeConsentEnabled_:()=>c.native,
      kkLineInitialOutboxEnabled_:()=>c.initial,
      kkLineOwnerOutboxEnabled_:()=>c.owner,
      kkLineNativeConsentRequirePrivateCore_:()=>{
        privateChecks++;
        if(!c.privateCore)throw new Error('PRIVATE_DENIED');
      },
      kkApiDecideLineBookingPendingDurable_:()=>{
        decisions++;
        return {booking_status:'confirmed'};
      }
    };
    vm.runInNewContext(decisionSource+'\n;globalThis.decide=kkApiDecideLineBookingPending_;',context,{timeout:1000});
    if(c.blocked){
      assert.throws(()=>context.decide({booking_id:BID,decision:'approve'}),new RegExp(c.blocked));
      assert.equal(decisions,0,'blocked route must never write any booking decision');
    }else{
      assert.equal(context.decide({booking_id:BID,decision:'approve'}).booking_status,'confirmed');
      assert.equal(decisions,1);
    }
    assert.equal(privateChecks,c.native&&c.initial&&c.owner?1:0,
      'private ACL checked only when native mode and both outboxes are enabled');
  }
});

const BACKEND_ACK='TERMS_ACK_BACKEND:KK-TERMS-2026-11-06';
const VALID_UTC='TERMS_AT:2026-11-24T01:00:00.000Z';

test('native Approve does not accept legacy, malformed, ambiguous or detached consent evidence',()=>{
  for(const incomplete of [BACKEND_ACK,
    BACKEND_ACK+' | TERMS_AT:2026-02-30T01:00:00.000Z',
    BACKEND_ACK+' | TERMS_AT:2026-11-24T08:00:00.000+07:00',
    BACKEND_ACK+' | '+BACKEND_ACK+' | '+VALID_UTC,
    BACKEND_ACK+' | '+VALID_UTC+' | TERMS_AT:garbled',
    BACKEND_ACK+' | unrelated | '+VALID_UTC]){
    const h=fixture();
    h.row[19]+=' | '+incomplete;
    assert.equal(h.approvalReady(h.row[19],'approve'),false,incomplete);
    assert.equal(h.approvalReady(h.row[19],'reject'),true);
    assert.equal(h.stats().writes,0);
  }
});

test('only a fresh authenticated postback replaces incomplete pending proof, once',()=>{
  const h=fixture();
  h.row[19]+=' | '+BACKEND_ACK+' | TERMS_AT:garbled | retain this note';
  assert.throws(()=>h.accept(h.payload({native_consent_dispatch_key:'bad'})));
  assert.equal(h.stats().writes,0);
  const fresh=h.accept(h.payload());
  assert.equal(fresh.idempotent_replay,false);
  assert.match(h.row[19],/retain this note/);
  assert.equal(h.row[19].split(' | ').filter(x=>x===BACKEND_ACK).length,1);
  assert.doesNotMatch(h.row[19],/garbled/);
  assert.equal(h.approvalReady(h.row[19],'approve'),true);
  assert.equal(h.accept(h.payload()).idempotent_replay,true);
  assert.equal(h.stats().writes,1);
});

test('canonical readback must contain the timestamp just written, not a different valid receipt',()=>{
  const h=fixture({rewriteNote(value){
    return value.replace(/TERMS_AT:[^ |]+/,VALID_UTC);
  }});
  assert.throws(()=>h.accept(h.payload()),/LINE_NATIVE_CONSENT_EXACT_READBACK_FAILED/);
  assert.deepEqual(h.stats(),{writes:1,flushes:1,releases:1});
});
