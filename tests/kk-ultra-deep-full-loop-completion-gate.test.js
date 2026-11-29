'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Gate=require('../server/kk-ultra-deep-full-loop-completion-gate.js');

const discovery={full:true,status:'READY_FOR_VERIFIER'};
const completeCandidate={
 candidate_id:'E1',verified:true,deduplicated:true,
 pricing:{competitor_evidence:[{source_url:'https://competitor.example/post'}],final_price:690},
 poster:{verified:true,image_url:'https://official.example/poster.jpg'},
 storefront_compared:true,publish_required:true,governed_publish:true,production_readback:true
};

test('blocks the exact 2026-10-02 failure mode: discovery alone is never Ultra Deep COMPLETE',()=>{
 const r=Gate.evaluate({discovery,candidates:[{candidate_id:'E1'}],final_report_ready:true});
 assert.equal(r.complete,false);
 assert.equal(r.status,'BLOCKED_INCOMPLETE_FULL_LOOP');
 assert.ok(r.candidates[0].blockers.includes('PRICING_EVIDENCE_OR_FALLBACK_MISSING'));
 assert.ok(r.candidates[0].blockers.includes('VERIFIED_POSTER_MISSING'));
 assert.ok(r.candidates[0].blockers.includes('STOREFRONT_COMPARISON_MISSING'));
});

test('zero competitor is allowed only with explicit fallback and final KK price',()=>{
 const c={...completeCandidate,pricing:{competitor_evidence:[],fallback_applied:true,proposal_source:'COMPARABLE_FALLBACK',final_price:590}};
 const r=Gate.evaluate({discovery,candidates:[c],final_report_ready:true});
 assert.equal(r.complete,true);
});

test('publish-required candidate cannot complete without governed publish and production readback',()=>{
 const c={...completeCandidate,governed_publish:false,production_readback:false};
 const r=Gate.evaluate({discovery,candidates:[c],final_report_ready:true});
 assert.equal(r.complete,false);
 assert.ok(r.candidates[0].blockers.includes('GOVERNED_PUBLISH_NOT_PROVEN'));
 assert.ok(r.candidates[0].blockers.includes('PRODUCTION_READBACK_NOT_PROVEN'));
});

test('complete means every stage has evidence',()=>{
 const r=Gate.evaluate({discovery,candidates:[completeCandidate],final_report_ready:true});
 assert.equal(r.complete,true);
 assert.equal(r.production_completion_claim_allowed,true);
});

test('all verified candidates may complete as a zero-write no-op only when every one has an allowed terminal disposition',()=>{
 const r=Gate.evaluate({
  discovery,
  candidates:[],
  verified_candidate_count:3,
  terminal_dispositions:[
   {event_key:'A',status:'SKIPPED_BOOKING_DATE'},
   {event_key:'B',status:'SKIPPED_EVENT_HISTORY'},
   {event_key:'C',status:'SKIPPED_OWNER_HIDDEN'}
  ],
  final_report_ready:true
 });
 assert.equal(r.complete,true);
 assert.equal(r.status,'COMPLETE');
 assert.equal(r.completion_mode,'SAFE_NOOP_TERMINAL_DISPOSITIONS');
 assert.equal(r.terminal_disposition_count,3);
 assert.equal(r.production_completion_claim_allowed,true);
});

test('safe no-op cannot pass when terminal disposition coverage is incomplete',()=>{
 const r=Gate.evaluate({
  discovery,
  candidates:[],
  verified_candidate_count:2,
  terminal_dispositions:[{event_key:'A',status:'SKIPPED_BOOKING_DATE'}],
  final_report_ready:true
 });
 assert.equal(r.complete,false);
 assert.ok(r.blockers.includes('TERMINAL_DISPOSITION_COVERAGE_MISMATCH'));
});

test('safe no-op cannot hide ambiguous or unresolved reconciliation',()=>{
 const r=Gate.evaluate({
  discovery,
  candidates:[],
  verified_candidate_count:1,
  terminal_dispositions:[{event_key:'A',status:'HOLD_AMBIGUOUS_EXISTING'}],
  final_report_ready:true
 });
 assert.equal(r.complete,false);
 assert.ok(r.blockers.includes('UNSAFE_TERMINAL_DISPOSITION'));
});

test('zero candidates with no verified-input accounting remains blocked',()=>{
 const r=Gate.evaluate({discovery,candidates:[],verified_candidate_count:0,terminal_dispositions:[],final_report_ready:true});
 assert.equal(r.complete,false);
 assert.ok(r.blockers.includes('NO_VERIFIED_CANDIDATES'));
});


const lead={event_id:'EVT-A',event_date:'2026-11-05',title:'Audit event',required_access_variants:['FAN_ZONE','GREEN_CARPET']};
const readback={...lead,access_variants:['FAN_ZONE','GREEN_CARPET']};
const audited={discovery:{...discovery,audit_required:true},candidates:[completeCandidate],final_report_ready:true,audit_discovery_leads:[lead],candidate_queue_readback_verified:true};
test('audited full loop needs exact dated identity, verified queue and every access variant',()=>{
 for(const q of [[],[{...readback,event_id:'EVT-B'}],[{...readback,event_id:''}],[{...readback,event_date:'2026-11-06'}],[{...readback,access_variants:['FAN_ZONE']}],[readback,readback]]) {
  const out=Gate.evaluate({...audited,candidate_queue_readback:q});
  assert.equal(out.complete,false);assert.equal(out.production_completion_claim_allowed,false);
 }
 assert.equal(Gate.evaluate({...audited,candidate_queue_readback:[readback],candidate_queue_readback_verified:false}).complete,false);
 assert.equal(Gate.evaluate({...audited,candidate_queue_readback:[readback]}).complete,true);
});
test('required or malformed audit leads cannot silently become unaudited completion',()=>{
 for(const leads of [undefined,[],{},[null],[{...lead,event_date:'2026-02-30'}],[{...lead,required_access_variants:'FAN_ZONE'}]]) assert.equal(Gate.evaluate({...audited,audit_discovery_leads:leads,candidate_queue_readback:[readback]}).complete,false);
});
test('terminal audit disposition requires explicit verification and unambiguous exact identity',()=>{
 const closed={...lead,status:'SKIPPED_FULL_BOOKING_DATE'};
 const base={...audited,candidate_queue_readback:[],terminal_dispositions:[closed]};
 assert.equal(Gate.evaluate(base).complete,false);
 assert.equal(Gate.evaluate({...base,terminal_dispositions_verified:true}).complete,true);
 assert.equal(Gate.evaluate({...base,terminal_dispositions_verified:true,terminal_dispositions:[{...closed,status:'HOLD_AMBIGUOUS_EXISTING'}]}).complete,false);
 assert.equal(Gate.evaluate({...base,terminal_dispositions_verified:true,candidate_queue_readback:[readback]}).complete,false);
});

test('price completion requires positive finite scalar and independent pricing evidence',()=>{
 for(const price of [null,undefined,'',' ',false,true,[],[690],{},0,-1,Infinity,NaN]){
  const out=Gate.evaluateCandidate({...completeCandidate,pricing:{fallback_applied:true,final_price:price}});
  assert.equal(out.complete,false);assert.ok(out.blockers.includes('FINAL_KK_PRICE_MISSING'));
 }
 const missing=Gate.evaluateCandidate({...completeCandidate,pricing:{final_price:690}});
 assert.ok(missing.blockers.includes('PRICING_EVIDENCE_OR_FALLBACK_MISSING'));
 assert.equal(Gate.evaluateCandidate({...completeCandidate,pricing:{fallback_applied:true,final_price:'690'}}).complete,true);
});
test('duplicate or blank safe terminal identities cannot satisfy no-op accounting',()=>{
 for(const ids of [['A','a'],['A','']]){
  const out=Gate.evaluate({discovery,candidates:[],verified_candidate_count:2,terminal_dispositions:ids.map(event_key=>({event_key,status:'SKIPPED_BOOKING_DATE'})),final_report_ready:true});
  assert.equal(out.complete,false);assert.ok(out.blockers.includes('TERMINAL_IDENTITY_MISSING_OR_DUPLICATE'));
 }
});
test('malformed candidate rows block completion rather than throwing',()=>{
 for(const c of [null,[],false,'candidate'])assert.equal(Gate.evaluate({discovery,candidates:[c],final_report_ready:true}).complete,false);
});
