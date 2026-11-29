'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

const apps=fs.readFileSync('apps-script/Code.gs','utf8');
const admin=fs.readFileSync('admin/admin.js','utf8');

function fn(source,name){
  const start=source.indexOf('function '+name+'(');
  assert.notEqual(start,-1,'missing '+name);
  const next=source.indexOf('\nfunction ',start+10);
  return source.slice(start,next===-1?source.length:next);
}

test('all legacy event/package mutations are serialized by the document lock',()=>{
  for(const name of ['kkApiUpdateEvent_','kkApiCreatePackage_','kkApiUpdatePackage_']){
    const block=fn(apps,name);
    assert.match(block,/kkAcquireDocumentLock_\(/,name+' must acquire the document lock');
    assert.match(block,/finally\s*\{\s*lock\.releaseLock\(\)/,name+' must release the document lock');
  }
});

test('event price snapshot and restore execute inside the same serialized update',()=>{
  const block=fn(apps,'kkApiUpdateEvent_');
  assert.ok(block.indexOf("kkAcquireDocumentLock_('update event'") < block.indexOf('kkSnapshotWebPackagePricesForEvent_'));
  assert.ok(block.indexOf('kkSnapshotWebPackagePricesForEvent_') < block.indexOf('kkRestoreWebPackagePricesForEvent_'));
});

test('Admin browser admits only one mutation at a time while allowing readback snapshots',()=>{
  assert.match(admin,/mutationAction:""/);
  assert.match(admin,/if\(isMutation && state\.mutationAction\)/);
  assert.match(admin,/err\.code="ADMIN_MUTATION_IN_FLIGHT"/);
  assert.match(admin,/if\(isMutation\) state\.mutationAction=action/);
  assert.match(admin,/finally\{[\s\S]*state\.mutationAction===action[\s\S]*state\.mutationAction=""/);
  assert.match(admin,/const readOnlyActions=\["snapshot","snapshotHealth","systemHealth","phase1Health"\]/);
});


test('native scanner metadata fence validates current canonical identity and owner lock before mutation',()=>{
  const vm=require('node:vm');
  let enabled='1',history=null;
  const context=vm.createContext({PropertiesService:{getScriptProperties:()=>({getProperty:()=>enabled})},
    kkDateKey_:v=>String(v).replace(/-/g,''),kkIsTrue_:v=>v===true,kkFindVisibilityHistory_:()=>history});
  vm.runInContext(fn(apps,'kkScannerMarkedWrite_')+'\n'+fn(apps,'kkAssertScannerMetadataFence_'),context);
  const current=['E1','Artist Fanmeet','2026-12-07','Old Hall','https://example.test/old.jpg','open',true,'owner note'];
  const payload={action:'updateEvent',event_id:'E1',venue:'New Hall',note:'ULTRA_DEEP_V2_VERIFIED_METADATA',scanner_write_fence:{version:'KK_SCANNER_NATIVE_METADATA_FENCE_V1',field:'venue',expected_title:'Artist Fanmeet',expected_date:'2026-12-07',expected_value:'Old Hall'}};
  assert.equal(context.kkAssertScannerMetadataFence_(payload,current),true);
  assert.equal(context.kkAssertScannerMetadataFence_({action:'updateEvent',event_id:'E1',venue:'Owner venue'},current),false);
  for(const bad of [{...payload,event_id:'OTHER'},{...payload,scanner_write_fence:{...payload.scanner_write_fence,expected_date:'2026-12-08'}},{...payload,scanner_write_fence:{...payload.scanner_write_fence,expected_value:'Stale Hall'}},{...payload,active_on_web:false},{...payload,override_price:890},{...payload,venue:'Old Hall'}]){
    assert.throws(()=>context.kkAssertScannerMetadataFence_(bad,current),/SCANNER_/);
  }
  history={lock_state:'LOCKED'};assert.throws(()=>context.kkAssertScannerMetadataFence_(payload,current),/SCANNER_OWNER_EVENT_PROTECTED/);
  history=null;assert.throws(()=>context.kkAssertScannerMetadataFence_(payload,[...current.slice(0,6),false,current[7]]),/SCANNER_OWNER_EVENT_PROTECTED/);
  enabled='';assert.throws(()=>context.kkAssertScannerMetadataFence_(payload,current),/SCANNER_NATIVE_FENCE_DISABLED/);
});
test('native scanner checks run under ScriptLock before any poster or Core write and preserve owner note',()=>{
 const update=fn(apps,'kkApiUpdateEvent_');
 assert.ok(update.indexOf('kkAcquireDocumentLock_')<update.indexOf('kkAssertScannerMetadataFence_'));
 assert.ok(update.indexOf('kkAssertScannerMetadataFence_')<update.indexOf('kkSnapshotWebPackagePricesForEvent_'));
 assert.ok(update.indexOf('kkAssertScannerMetadataFence_')<update.indexOf('kkPosterForWrite_'));
 assert.match(update,/!scannerFenced && payload\.note/);
 assert.match(fn(apps,'kkApiCreateEvent_'),/SCANNER_NATIVE_CREATE_APPROVAL_REQUIRED/);
 assert.match(fn(apps,'kkApiUpsertEventOverride_'),/SCANNER_NATIVE_PRICE_APPROVAL_REQUIRED/);
});
