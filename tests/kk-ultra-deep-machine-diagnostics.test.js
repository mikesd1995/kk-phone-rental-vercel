'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Direct=require('../server/kk-ultra-deep-direct-zero-cost');
const Control=require('../server/admin-write-control-oidc');
const handler=require('../api/kk-scanner-dispatch');
const command_id='11111111-1111-4111-8111-111111111111';
const secret='fixture-machine-runner-secret-at-least-32-chars';
const oldSecret=process.env.KK_ULTRA_DEEP_DISPATCH_SECRET;
process.env.KK_ULTRA_DEEP_DISPATCH_SECRET=secret;
test.after(()=>{if(oldSecret===undefined)delete process.env.KK_ULTRA_DEEP_DISPATCH_SECRET;else process.env.KK_ULTRA_DEEP_DISPATCH_SECRET=oldSecret;});
const headers={authorization:'Bearer '+secret};
const command={command_id,command_kind:'FULL_READ_ONLY',month:'2026-10',commit:false};
const accepted={ok:true,authenticated:true,completed:true,business_writes:0,google_sheet_writes:0};
for(const method of ['GET','POST']) test(method+' machine preserves failed discovery diagnostic and zero-write terminal receipt',async t=>{
 const completions=[];
 t.mock.method(Control,'call',async(action,payload)=>{
  if(action==='commandClaim')return {ok:true,authenticated:true,command};
  completions.push(payload);return accepted;
 });
 const diagnostic={schema:'KK_ULTRA_DEEP_DISCOVERY_DIAGNOSTIC_V1',full:false,blockers:['SOURCE_UNIVERSE_INCOMPLETE'],production_writes:0};
 t.mock.method(Direct,'run',async()=>({status:'BLOCKED_DISCOVERY_NOT_FULL',discovery:{diagnostic},production_writes:0}));
 const res={setHeader(){},end(body){this.body=JSON.parse(body);}};
 await handler({method,headers,url:method==='GET'?'/api/kk-scanner-dispatch?readonly_command_id='+command_id:'/api/kk-scanner-dispatch',body:{action:'ultraDeepMachineRun',command_id}},res);
 assert.equal(res.statusCode,409);
 assert.deepEqual(res.body.discovery_diagnostic,diagnostic);
 assert.equal(res.body.business_writes,0);
 assert.equal(completions[0].status,'FAILED');
});


test('machine completion persists first inner discovery blocker',async t=>{
 const completions=[];
 t.mock.method(Control,'call',async(action,payload)=>{
  if(action==='commandClaim')return {ok:true,authenticated:true,command};
  completions.push(payload);return accepted;
 });
 const diagnostic={schema:'KK_ULTRA_DEEP_DISCOVERY_DIAGNOSTIC_V1',full:false,blockers:['SOURCE_UNIVERSE_INCOMPLETE'],production_writes:0};
 t.mock.method(Direct,'run',async()=>({status:'BLOCKED_DISCOVERY_NOT_FULL',discovery:{diagnostic},production_writes:0}));
 const res={setHeader(){},end(body){this.body=JSON.parse(body);}};
 await handler({method:'GET',headers,url:'/api/kk-scanner-dispatch?readonly_command_id='+command_id,body:{}},res);
 assert.equal(completions[0].error_code,'SOURCE_UNIVERSE_INCOMPLETE');
 assert.equal(completions[0].production_writes,0);
});


test('machine completion persists bounded provider preflight statuses',async t=>{
 const completions=[];
 t.mock.method(Control,'call',async(action,payload)=>{
  if(action==='commandClaim')return {ok:true,authenticated:true,command};
  completions.push(payload);return accepted;
 });
 const diagnostic={schema:'KK_ULTRA_DEEP_DISCOVERY_DIAGNOSTIC_V1',full:false,blockers:['UNKNOWN_URL_SEARCH_PREFLIGHT_FAILED'],receipts:{preflight:[{attempts:[{provider:'DDG_HTML',status:'NO_EVIDENCE'},{provider:'BING_HTML',status:'PROVIDER_ERROR'},{provider:'SEARXNG',status:'NOT_BOUND'}]}]},production_writes:0};
 t.mock.method(Direct,'run',async()=>({status:'BLOCKED_DISCOVERY_NOT_FULL',discovery:{diagnostic},production_writes:0}));
 const res={setHeader(){},end(body){this.body=JSON.parse(body);}};
 await handler({method:'GET',headers,url:'/api/kk-scanner-dispatch?readonly_command_id='+command_id,body:{}},res);
 assert.equal(completions[0].error_code,'PREFLIGHT_DDG_HTML_NO_EVIDENCE__BING_HTML_PROVIDER_ERROR__SEARXNG_NOT_BOUND');
 assert.equal(completions[0].production_writes,0);
});


test('machine marks exact V2 read-only READY as COMPLETE with zero writes',async t=>{
 const completions=[];
 t.mock.method(Control,'call',async(action,payload)=>{
  if(action==='commandClaim')return {ok:true,authenticated:true,command};
  completions.push(payload);return accepted;
 });
 t.mock.method(Direct,'run',async()=>({
  status:'V2_READ_ONLY_READY',
  v2_read_only:{status:'READY'},
  production_writes:0
 }));
 const res={setHeader(){},end(body){this.body=JSON.parse(body);}};
 await handler({method:'GET',headers,url:'/api/kk-scanner-dispatch?readonly_command_id='+command_id,body:{}},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.ok,true);
 assert.equal(completions[0].status,'COMPLETE');
 assert.equal(completions[0].error_code,null);
 assert.equal(completions[0].production_writes,0);
});

test('machine does not treat V2 read-only HOLD as COMPLETE',async t=>{
 const completions=[];
 t.mock.method(Control,'call',async(action,payload)=>{
  if(action==='commandClaim')return {ok:true,authenticated:true,command};
  completions.push(payload);return accepted;
 });
 t.mock.method(Direct,'run',async()=>({
  status:'V2_READ_ONLY_HOLD',
  v2_read_only:{status:'HOLD'},
  production_writes:0
 }));
 const res={setHeader(){},end(body){this.body=JSON.parse(body);}};
 await handler({method:'GET',headers,url:'/api/kk-scanner-dispatch?readonly_command_id='+command_id,body:{}},res);
 assert.equal(res.statusCode,409);
 assert.equal(res.body.ok,false);
 assert.equal(completions[0].status,'FAILED');
});

function res(){return {setHeader(){},end(body){this.body=JSON.parse(body);}};}
test('UUID alone, incorrect token and conflicting route selectors cannot claim queue commands',async t=>{
 let calls=0;t.mock.method(Control,'call',async()=>{calls++;throw Error('must not claim');});
 const url='/?readonly_command_id='+command_id;
 for(const h of [{},{authorization:'Bearer incorrect'}]){
  const a=res();await handler({method:'GET',headers:h,url},a);assert.equal(a.statusCode,401);
  const b=res();await handler({method:'POST',headers:h,url:'/',body:{action:'ultraDeepMachineRun',command_id}},b);assert.equal(b.statusCode,401);
 }
 for(const bad of [url+'&readonly_command_id='+command_id,url+'&shard_command_id='+command_id,'/?readonly_command_id=']){
  const x=res();await handler({method:'GET',headers,url:bad},x);assert.equal(x.statusCode,400);
 }
 const shard=res();await handler({method:'GET',headers,url:'/?shard_command_id='+command_id},shard);assert.equal(shard.statusCode,409);
 assert.equal(calls,0);
});
test('queue command must match exact ID, kind, month and explicit read-only flag before runtime',async t=>{
 let claim=command,calls=0;
 t.mock.method(Control,'call',async()=>({ok:true,authenticated:true,command:claim}));
 t.mock.method(Direct,'run',async()=>{calls++;throw Error('unexpected runtime');});
 for(const patch of [{command_id:'other'},{command_kind:'SHARDED_READ_ONLY'},{month:'2026-13'},{commit:undefined},{commit:'false'}]){
  claim={...command,...patch};const x=res();await handler({method:'GET',headers,url:'/?readonly_command_id='+command_id},x);assert.equal(x.statusCode,409);
 }
 assert.equal(calls,0);
});
test('even authorized queued commit is blocked on both machine transports before business dispatch',async t=>{
 let calls=0,terminals=[];
 t.mock.method(Control,'call',async(action,payload)=>{if(action==='commandClaim')return {ok:true,authenticated:true,command:{...command,commit:true}};terminals.push(payload);return accepted;});
 t.mock.method(Direct,'run',async()=>{calls++;throw Error('must never run');});
 for(const method of ['GET','POST']){
  const x=res();await handler({method,headers,url:method==='GET'?'/?readonly_command_id='+command_id:'/',body:{action:'ultraDeepMachineRun',command_id}},x);
  assert.equal(x.statusCode,method==='GET'?405:409);assert.equal(x.body.business_writes,0);
 }
 assert.equal(calls,0);assert.equal(terminals.length,2);assert.ok(terminals.every(x=>x.status==='FAILED'&&x.production_writes===0));
});
test('READY does not become COMPLETE without exact terminal receipt; no contradictory retry',async t=>{
 const actions=[];
 t.mock.method(Direct,'run',async()=>({status:'V2_READ_ONLY_READY',v2_read_only:{status:'READY'},production_writes:0}));
 for(const bad of [{ok:true,authenticated:true,completed:false,business_writes:0,google_sheet_writes:0},null,{...accepted,business_writes:1}]){
  t.mock.method(Control,'call',async(action,payload)=>{actions.push(action);if(action==='commandClaim')return {ok:true,authenticated:true,command};return bad;});
  const x=res();await handler({method:'GET',headers,url:'/?readonly_command_id='+command_id},x);
  assert.equal(x.statusCode,503);assert.equal(x.body.ok,false);assert.equal(x.body.terminal_receipt_verified,false);assert.equal(x.body.error_code,'MACHINE_TERMINAL_RECEIPT_UNVERIFIED');
  t.mock.restoreAll();t.mock.method(Direct,'run',async()=>({status:'V2_READ_ONLY_READY',v2_read_only:{status:'READY'},production_writes:0}));
 }
 assert.deepEqual(actions,['commandClaim','commandComplete','commandClaim','commandComplete','commandClaim','commandComplete']);
});
test('missing write count is not silently converted to zero or persisted as verified terminal',async t=>{
 let completions=0;t.mock.method(Control,'call',async action=>{if(action==='commandClaim')return {ok:true,authenticated:true,command};completions++;return accepted;});
 t.mock.method(Direct,'run',async()=>({status:'V2_READ_ONLY_READY',v2_read_only:{status:'READY'}}));
 const x=res();await handler({method:'GET',headers,url:'/?readonly_command_id='+command_id},x);
 assert.equal(x.statusCode,500);assert.equal(x.body.business_writes,null);assert.equal(completions,0);
});

test('thrown read-only runtime leaves command outcome unverified without fabricated zero-write terminal',async t=>{
 let completions=0;t.mock.method(Control,'call',async action=>{if(action==='commandClaim')return {ok:true,authenticated:true,command};completions++;return accepted;});
 t.mock.method(Direct,'run',async()=>{throw Error('transport outcome unknown');});
 const x=res();await handler({method:'GET',headers,url:'/?readonly_command_id='+command_id},x);
 assert.equal(x.statusCode,503);assert.equal(x.body.error_code,'MACHINE_RUNTIME_OUTCOME_UNVERIFIED');assert.equal(x.body.business_writes,null);assert.equal(completions,0);
 assert.doesNotMatch(JSON.stringify(x.body),/transport outcome unknown/);
});
