'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const C=require('../server/kk-ultra-deep-shard-checkpoint');
const E=require('../server/kk-ultra-deep-provider-executor');
const scope={month:'2026-12',phase:'DISCOVERY'};
const task={source_tier:'SOCIAL',source_id:'x',query:'artist December',query_variants:['artist Bangkok'],providers:['DDG_HTML'],stop_condition:'EXHAUST_BOUNDED_VARIANTS_AND_RECORD_RECEIPTS'};
const plan={gap_tasks:[task,{...task,source_id:'y'}]};
function result(t=task,patch={}){
 return {version:E.VERSION,status:'GAP_UNRESOLVED',provider:null,source_tier:t.source_tier,attempts:E.queryVariants(t).map(query=>({provider:'DDG_HTML',query,status:'NO_EVIDENCE',count:0})),candidates:[],candidate_truncated:false,dropped_unique_candidate_count:0,dropped_uninspected_row_count:0,authoritative:false,verifier_required:true,production_writes:0,...patch};
}
function envelope(p=plan,options=scope,results=p.gap_tasks.map(t=>result(t))){return C.buildShardReceipt(p,options,{results,authoritative:false,production_writes:0});}
function reordered(v){if(Array.isArray(v))return v.map(reordered);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).reverse().map(k=>[k,reordered(v[k])]));return v;}
function resign(e){const {receipt_hash,...unsigned}=e;return {...C.canonical(unsigned),receipt_hash:C.digest(unsigned)};}
test('canonical envelope survives JSONB key reordering and matches deployed edge wire hash',()=>{
 const e=envelope();const {receipt_hash,...unsigned}=e;
 assert.equal(crypto.createHash('sha256').update(JSON.stringify(unsigned)).digest('hex'),receipt_hash);
 assert.equal(C.validHash(reordered(e)),true);
 const assembled=C.collect(plan,{...scope,receipts:[reordered(e)]});
 assert.equal(assembled.assembled,true);assert.equal(assembled.completed_count,2);
 assert.equal(assembled.full,false);assert.equal(assembled.ready_for_verifier,false);assert.equal(assembled.authoritative,false);
});
test('fingerprint binds direct source, date window, stop condition and query ordering',()=>{
 for(const change of [{direct_url:'https://example.org/events'},{date_window:{start:'2026-12-01',end:'2026-12-31'}},{stop_condition:'FIRST_USABLE_EVIDENCE_OR_BOUNDED_NO_EVIDENCE'},{query:'changed'}]){
  assert.notEqual(C.planFingerprint(plan,scope.month,scope.phase),C.planFingerprint({gap_tasks:[{...task,...change},plan.gap_tasks[1]]},scope.month,scope.phase));
 }
});
test('shard ranges are bounded and no gaps or overlaps can certify assembly',()=>{
 const first=envelope(plan,{...scope,start:0,limit:1},[result(task)]);
 const second=envelope(plan,{...scope,start:1,limit:1},[result(plan.gap_tasks[1])]);
 assert.equal(C.collect(plan,{...scope,receipts:[first,second]}).assembled,true);
 assert.deepEqual(C.collect(plan,{...scope,receipts:[first]}).missing_indexes,[1]);
 assert.equal(C.collect(plan,{...scope,receipts:[first,first,second]}).assembled,false);
 for(const invalid of [{start:'0'},{limit:17},{start:2},{limit:0}])assert.throws(()=>C.selectShard(plan,{...scope,...invalid}),{code:'SHARD_RANGE_INVALID'});
});
test('truncated provider output and missing bounded query evidence stay incomplete',()=>{
 for(const patch of [{candidate_truncated:true},{dropped_uninspected_row_count:1},{attempts:[{provider:'DDG_HTML',query:task.query,status:'NO_EVIDENCE',count:0}]},{attempts:[{provider:'DDG_HTML',query:'unrelated',status:'NO_EVIDENCE',count:0}]},{attempts:[{provider:'DDG_HTML',query:task.query,status:'NO_EVIDENCE',count:1}]}]){
  const e=envelope(plan,scope,[result(task,patch),result(plan.gap_tasks[1])]);assert.equal(C.collect(plan,{...scope,receipts:[e]}).assembled,false);
 }
});
test('named direct URL cannot be covered solely by search and source evidence cannot be forged by completed flag',()=>{
 const t={...task,direct_url:'https://example.org/events',providers:['OFFICIAL_DIRECT','DDG_HTML']},p={gap_tasks:[t]};
 const e=envelope(p,scope,[result(t)]);assert.equal(e.records[0].result.completed,false);
 const forged=resign({...e,records:[{...e.records[0],result:{...e.records[0].result,completed:true}}]});
 assert.equal(C.collect(p,{...scope,receipts:[forged]}).assembled,false);
 const good=result(t,{attempts:[{provider:'OFFICIAL_DIRECT',query:t.query,status:'NO_EVIDENCE',count:0},...result(t).attempts]});
 assert.equal(C.collect(p,{...scope,receipts:[envelope(p,scope,[good])]}).assembled,true);
});
test('reject malformed executor authority, nonzero writes and mismatched identity',()=>{
 assert.throws(()=>envelope(plan,scope,[result(task,{production_writes:1}),result(plan.gap_tasks[1])]),{code:'SHARD_EXECUTOR_CONTRACT_INVALID'});
 const e=envelope();assert.equal(C.collect(plan,{...scope,receipts:[{...e,task_count:3}]}).assembled,false);
 assert.equal(C.collect(plan,{...scope,receipts:[resign({...e,records:[{...e.records[0],task_hash:'a'.repeat(64)},e.records[1]]})]}).assembled,false);
 assert.equal(C.validHash({...e,records:[]}),false);
});
test('actual current executor produces read-only bounded diagnostic envelope with public candidates',async()=>{
 const p={gap_tasks:[task]};
 const e=await C.executeShard(p,{...scope,providers:{DDG_HTML:async()=>[{title:'Artist concert',event_date:'2026-12-12',source_url:'https://example.org/event',confidence:0.9}]}});
 assert.equal(e.production_writes,0);assert.equal(e.records[0].result.candidates.length,1);assert.equal(e.records[0].result.completed,true);
 assert.equal(C.collect(p,{...scope,receipts:[e]}).assembled,true);
});
