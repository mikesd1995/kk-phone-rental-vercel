'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ROOT=path.join(__dirname,'..');
const Direct=require('../server/kk-ultra-deep-direct-zero-cost.js');

test('V22 rejects malformed month before any live provider call',async()=>{
  await assert.rejects(()=>Direct.run({month:'2026-1'}),e=>e&&e.code==='ULTRA_DEEP_MONTH_INVALID');
});

test('V22 direct action stays behind existing admin authentication gate',()=>{
  const src=fs.readFileSync(require.resolve('../api/kk-admin-guard.js'),'utf8');
  const auth=src.indexOf("if(!signedSession&&!legacyPinOk) return reply(res,401");
  const direct=src.indexOf("if(action==='ultraDeepDirectRun')");
  assert.ok(auth>0&&direct>auth,'direct run must execute only after signed-session/PIN authorization');
  assert.match(src,/const commit=payload\.commit===true/);
  assert.match(src,/executeWrites:commit/);
  assert.match(src,/READ_ONLY_WRITE_INVARIANT_BROKEN/);
});

test('direct runtime executes only the current governed V2 stages in safe order',()=>{
  const src=fs.readFileSync(require.resolve('../server/kk-ultra-deep-direct-zero-cost.js'),'utf8');
  const stages=['Runtime.runMonthlyUltraDeep','Verifier.verifyBatch','Pricing.scanBatch','planningSnapshot=await Production.freshSnapshot','Commercial.prepareBatch','V2Adapter.buildReadOnlyPlan','V2Writer.createPlan','V2Writer.execute(updatePlan','V2Writer.executeCreate','v2_acceptance'];
  let last=-1;for(const stage of stages){const i=src.indexOf(stage);assert.ok(i>last,'stage missing or out of order: '+stage);last=i;}
  assert.doesNotMatch(src,/Production\.execute\(/);
  assert.match(src,/BLOCKED_DISCOVERY_NOT_FULL/);
  assert.match(src,/BLOCKED_NO_VERIFIED_CANDIDATES/);
  assert.match(src,/BLOCKED_NO_COMMERCIAL_CANDIDATES/);
  assert.match(src,/BLOCKED_COMMIT_SNAPSHOT_UNAVAILABLE/);
});


test('V23 preflights storefront and full-booking capacity before discovery',()=>{
  const src=fs.readFileSync(require.resolve('../server/kk-ultra-deep-direct-zero-cost.js'),'utf8');
  const preflight=src.indexOf('Production.freshSnapshot');
  const discovery=src.indexOf('Runtime.runMonthlyUltraDeep');
  assert.ok(preflight>0&&discovery>preflight,'fresh storefront SOT must be read before discovery');
  assert.match(src,/full_booking_dates/);
  assert.match(src,/phone_capacity/);
  assert.match(src,/READ_ONLY_ACCEPTANCE/);
});


test('V25 Vercel-native path requires authenticated production OIDC control before Full Loop',()=>{
  const src=fs.readFileSync(path.join(__dirname,'..','api','kk-admin-guard.js'),'utf8');
  const start=src.indexOf("if(action==='ultraDeepVercelNativeRun')");
  assert.ok(start>0);
  const block=src.slice(start,start+2600);
  assert.ok(block.indexOf('AdminWriteControl.health()')>=0);
  assert.ok(block.indexOf("authenticated===true")>=0);
  assert.ok(block.indexOf('UltraDeepDirect.run')>block.indexOf('AdminWriteControl.health()'));
  assert.ok(block.indexOf('executeWrites:commit')>=0);
  assert.ok(block.indexOf('READ_ONLY_WRITE_INVARIANT_BROKEN')>=0);
  assert.ok(block.indexOf("execution_path:'VERCEL_PRODUCTION_OIDC'")>=0);
});


test('V26 machine ingress is authorization-queue gated and cannot accept arbitrary month or commit',()=>{
  const source=fs.readFileSync(path.join(ROOT,'api','kk-scanner-dispatch.js'),'utf8');
  assert.match(source,/ultraDeepMachineRun/);
  assert.match(source,/commandClaim/);
  assert.match(source,/claim\.command\.month/);
  assert.match(source,/claim\.command\.commit/);
  assert.match(source,/KK_ULTRA_DEEP_DISPATCH_SECRET/);
  assert.match(source,/MACHINE_COMMIT_NATIVE_APPROVAL_REQUIRED/);
  assert.match(source,/MACHINE_TERMINAL_RECEIPT_UNVERIFIED/);
  assert.doesNotMatch(source,/machineInput\.month/);
  assert.doesNotMatch(source,/machineInput\.commit/);
  assert.match(source,/commandComplete/);
  assert.match(source,/READ_ONLY_WRITE_INVARIANT_BROKEN/);
});


test('scanner ingress GET acceptance is queue-authorized and permanently read-only',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','api','kk-scanner-dispatch.js'),'utf8');
  assert.match(source,/readonly_command_id/);
  assert.match(source,/commandClaim/);
  assert.match(source,/GET_COMMIT_FORBIDDEN/);
  assert.match(source,/executeWrites:false/);
  assert.match(source,/READ_ONLY_WRITE_INVARIANT_BROKEN/);
  assert.match(source,/ULTRA_DEEP_V2_READ_ONLY_GET/);
});

test('Smart Loop exposes one authenticated operational action without weakening write guards',()=>{
  const src=fs.readFileSync(require.resolve('../api/kk-admin-guard.js'),'utf8');
  const auth=src.indexOf("if(!signedSession&&!legacyPinOk) return reply(res,401");
  const smart=src.indexOf("if(action==='smartLoopRun')");
  assert.ok(auth>0&&smart>auth,'Smart Loop must remain behind existing Admin authentication');
  assert.match(src,/ULTRA_DEEP_ACTIONS = new Set\(\[[^\]]*'smartLoopRun'/);
  assert.match(src,/ULTRA_DEEP_ACTIONS = new Set\(\[[^\]]*'ultraDeepDirectRun'/);
  const block=src.slice(smart,smart+2600);
  assert.match(block,/operational:true/);
  assert.match(block,/executeWrites:commit/);
  assert.match(block,/READ_ONLY_WRITE_INVARIANT_BROKEN/);
  assert.match(block,/audit_blocking:commit/);
  const runtime=fs.readFileSync(require.resolve('../server/kk-ultra-deep-direct-zero-cost.js'),'utf8');
  assert.match(runtime,/options\.executeWrites===true&&discovery\.audit_required===true/);
  assert.ok(runtime.indexOf('BLOCKED_NATIVE_AUDIT_QUEUE_RECEIPT')<runtime.indexOf('V2Writer.execute(updatePlan'));
  assert.match(block,/V2_READ_ONLY_READY/);
});


test('only an unambiguous legacy single-phone catalogue may provide a scalar fallback',()=>{
  const src=fs.readFileSync(require.resolve('../server/kk-ultra-deep-direct-zero-cost.js'),'utf8');
  assert.match(src,/package_type\)\.toLowerCase\(\)==='phone_only'/);
  assert.match(src,/activeTemplates\.length===3&&phoneTemplates\.length===1/);
  assert.match(src,/store_baseline_prices:baselinePrices/);
  assert.match(src,/approved:true/);
});
