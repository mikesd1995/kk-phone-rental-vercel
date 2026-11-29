'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Control=require('../server/admin-write-control-oidc'),C=require('../server/kk-ultra-deep-shard-checkpoint');
const id='123e4567-e89b-42d3-a456-426614174000',scope={month:'2026-12',phase:'DISCOVERY'};
const plan={gap_tasks:[{source_tier:'SOCIAL',query:'artist concert',providers:['DDG_HTML']}]};
const good={ok:true,authenticated:true,business_writes:0,google_sheet_writes:0};
const token=async()=> 'fixture-token';
function options(response,inspect=()=>{}){return {getTokenImpl:token,fetchImpl:async(_,init)=>{inspect(JSON.parse(init.body));return {ok:true,status:200,json:async()=>response};}};}
async function receipt(){return C.executeShard(plan,{...scope,providers:{DDG_HTML:async()=>[]}});}
test('shard inspect requires exact authorized command, zero writes and authenticated provider response',async()=>{
 const command={command_id:id,month:scope.month,commit:false,command_kind:'SHARDED_READ_ONLY',state:'RUNNING'};
 const r=await Control.shardCommandInspect(id,options({...good,command},p=>{assert.equal(p.action,'shardCommandInspect');assert.equal(p.command_id,id);}));
 assert.equal(r.ok,true);assert.deepEqual(r.command,command);
 for(const bad of [{...good,command:{...command,commit:true}},{...good,command:{...command,command_id:'other'}},{...good,command,google_sheet_writes:1},{...good,command,authenticated:false}]){
  assert.equal((await Control.shardCommandInspect(id,options(bad))).ok,false);
 }
});
test('storage sends canonical wire receipt and demands exact accepted receipt identity',async()=>{
 const e=await receipt();const response={...good,command_id:id,month:e.month,phase:e.phase,start:e.start,end:e.end,receipt_hash:e.receipt_hash,status:'STORED'};
 assert.equal((await Control.shardReceiptStore(id,e,options(response,p=>{assert.equal(p.action,'shardReceiptStore');assert.deepEqual(p.receipt,e);}))).ok,true);
 for(const patch of [{command_id:'wrong'},{receipt_hash:'a'.repeat(64)},{start:2},{month:'2026-11'},{status:'ACCEPTED'},{business_writes:1}])assert.equal((await Control.shardReceiptStore(id,e,options({...response,...patch}))).ok,false);
});
test('list rejects invalid receipts and reports possible truncation at live v2 page cap',async()=>{
 const e=await receipt();const response={...good,command_id:id,phase:scope.phase,read_only:true,receipts:[e]};
 assert.equal((await Control.shardReceiptList(id,scope.phase,options(response))).list_complete,true);
 assert.equal((await Control.shardReceiptList(id,scope.phase,options({...response,receipts:Array(20).fill(e)}))).list_complete,false);
 assert.equal((await Control.shardReceiptList(id,scope.phase,options({...response,receipts:[{...e,receipt_hash:'a'.repeat(64)}]}))).ok,false);
 assert.equal((await Control.shardReceiptList(id,scope.phase,options({...response,google_sheet_writes:5}))).ok,false);
});
test('malformed local inputs and missing token never dispatch any network request',async()=>{
 let calls=0;const opts={getTokenImpl:async()=>'',fetchImpl:async()=>{calls++;throw Error('unexpected dispatch');}};
 assert.equal((await Control.shardCommandInspect('invalid',opts)).attempted,false);
 assert.equal((await Control.shardReceiptStore(id,{},opts)).attempted,false);
 assert.equal((await Control.shardReceiptList(id,'WRONG',opts)).attempted,false);
 assert.equal((await Control.shardReceiptList(id,scope.phase,opts)).error_code,'VERCEL_OIDC_TOKEN_MISSING');
 assert.equal(calls,0);
});

test('raw machine control counters and exact identity cannot be laundered through legacy projection',async()=>{
 const command={command_id:id,month:scope.month,commit:false,command_kind:'FULL_READ_ONLY'};
 const p={request_id:'machine:'+id,command_id:id};
 assert.equal((await Control.call('commandClaim',p,options({...good,command}))).ok,true);
 assert.equal((await Control.call('commandComplete',{...p,status:'COMPLETE'},options({...good,completed:true}))).ok,true);
 for(const bad of [{...good,command,google_sheet_writes:1},{...good,command,business_writes:undefined},{...good,command:{...command,command_id:'wrong'}},{...good,command,authenticated:false}]){
  const x=await Control.call('commandClaim',p,options(bad));assert.equal(x.ok,false);assert.equal(x.error_code,'MACHINE_CONTROL_RECEIPT_INVALID');
 }
 for(const bad of [{...good,completed:true,business_writes:1},{...good,completed:true,google_sheet_writes:undefined},{...good,completed:false}]){
  const x=await Control.call('commandComplete',p,options(bad));assert.equal(x.ok,false);assert.equal(x.error_code,'MACHINE_CONTROL_RECEIPT_INVALID');
 }
});
