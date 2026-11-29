'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const Control=require('../server/admin-write-control-oidc');
const DedicatedWriter=require('../api/lib/admin-google-sheets-writer');
const DirectWriter=require('../server/admin-direct-writer');
const SnapshotV6=require('../api/kk-admin-snapshot-v6');

test('write-control bridge is pinned to canonical Supabase project and function',()=>{
  assert.equal(Control.CONTROL_PROJECT_REF,'mxjnjujqjybqughsnqbz');
  assert.equal(Control.CONTROL_FUNCTION,'kk-admin-write-control');
  assert.equal(Control.endpoint(),'https://mxjnjujqjybqughsnqbz.supabase.co/functions/v1/kk-admin-write-control');
  assert.equal(Control.CONTROL_TIMEOUT_MS,5000);
});

test('write-control uses official Vercel OIDC helper and fails closed without token',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','server','admin-write-control-oidc.js'),'utf8');
  assert.match(source,/require\('@vercel\/functions\/oidc'\)/);
  assert.match(source,/getVercelOidcToken/);
  assert.doesNotMatch(source,/process\.env\.VERCEL_OIDC_TOKEN/);
  let calls=0;
  const result=await Control.health({
    getTokenImpl:async()=> '',
    fetchImpl:async()=>{calls+=1;throw new Error('must not call');}
  });
  assert.equal(result.ok,false);
  assert.equal(result.attempted,false);
  assert.equal(result.error_code,'VERCEL_OIDC_TOKEN_MISSING');
  assert.equal(calls,0);
});

test('dedicated writer credential namespace never inherits generic reader credentials',()=>{
  const generic={
    GOOGLE_SHEET_ID:DirectWriter.CORE_SHEET_ID,
    GOOGLE_SERVICE_ACCOUNT_EMAIL:'reader@example.test',
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY:'reader-key',
    KK_ADMIN_DIRECT_WRITER_ENABLED:'1',
    KK_ADMIN_DIRECT_WRITER_ACCEPTED:'1',
    KK_ADMIN_DIRECT_WRITER_WRITE_PROBE_PASSED:'1'
  };
  assert.equal(DedicatedWriter.configState(generic).credentialsReady,false);
  assert.equal(DirectWriter.state(generic).credentials_ready,false);
  assert.equal(DirectWriter.state(generic).ready,false);
});

test('dedicated writer identity still requires enable acceptance and write probe',()=>{
  const env={
    GOOGLE_SHEET_ID:DirectWriter.CORE_SHEET_ID,
    GOOGLE_ADMIN_WRITER_SERVICE_ACCOUNT_EMAIL:'writer@example.test',
    GOOGLE_ADMIN_WRITER_SERVICE_ACCOUNT_PRIVATE_KEY:'writer-key'
  };
  const s=DirectWriter.state(env);
  assert.equal(s.credentials_ready,true);
  assert.equal(s.auth_mode,'dedicated_service_account');
  assert.equal(s.enabled,false);
  assert.equal(s.accepted,false);
  assert.equal(s.write_probe_passed,false);
  assert.equal(s.ready,false);
});

test('Supabase function config keeps custom Vercel OIDC verification enabled in handler',()=>{
  const config=fs.readFileSync(path.join(__dirname,'..','supabase','config.toml'),'utf8');
  assert.match(config,/\[functions\.kk-admin-write-control\]/);
  assert.match(config,/\[functions\.kk-admin-write-control\][\s\S]*verify_jwt\s*=\s*false/);
  const source=fs.readFileSync(path.join(__dirname,'..','supabase','functions','kk-admin-write-control','index.ts'),'utf8');
  assert.match(source,/TEAM_ID = "team_uaeOdVIjXMSW690ZM2wPuJyt"/);
  assert.match(source,/PROJECT_ID = "prj_snbAmpya7YGmOuMbv1o8T16ouxl6"/);
  assert.match(source,/ENVIRONMENT = "production"/);
  assert.match(source,/business_writes: 0/g);
  assert.match(source,/google_sheet_writes: 0/g);
});

test('admin write-control migrations preserve service-role-only access and single-row lock return',()=>{
  const first=fs.readFileSync(path.join(__dirname,'..','supabase','migrations','20260922130544_admin_write_lock_idempotency_v1.sql'),'utf8');
  assert.match(first,/revoke all on table public\.kk_admin_write_locks from anon, authenticated/i);
  assert.match(first,/grant select, insert, update, delete on table public\.kk_admin_write_locks to service_role/i);
  assert.match(first,/revoke all on function public\.kk_admin_lock_acquire\(text,text,integer\) from public, anon, authenticated/i);

  const finalMigration=fs.readFileSync(path.join(__dirname,'..','supabase','migrations','20260922130931_admin_write_lock_single_row_return_v1.sql'),'utf8');
  assert.match(finalMigration,/if found then[\s\S]*return query select true, v_token, v_lease;[\s\S]*return;[\s\S]*end if;/i);
});


test('authenticated diagnostic separates control health from writer activation and remains zero-write',()=>{
  const p=SnapshotV6._test.directWriterHealthPayload(
    {ok:true,authenticated:true,version:'kk-admin-write-control-v1',business_writes:0,google_sheet_writes:0},
    {ok:false,configured:false,enabled:false,error_code:'ADMIN_WRITER_NOT_CONFIGURED'}
  );
  assert.equal(p.ok,true);
  assert.equal(p.stage,'WRITER_CREDENTIAL_PENDING');
  assert.equal(p.direct_writer_ready,false);
  assert.equal(p.business_writes,0);
  assert.equal(p.google_sheet_writes,0);
});

test('V27 Ultra Deep machine command contract is service-role-only and preserved by bridge',()=>{
  const bridge=fs.readFileSync(path.join(__dirname,'..','server','admin-write-control-oidc.js'),'utf8');
  const edge=fs.readFileSync(path.join(__dirname,'..','supabase','functions','kk-admin-write-control','index.ts'),'utf8');
  const migration=fs.readFileSync(path.join(__dirname,'..','supabase','migrations','20261003193000_ultra_deep_v27_unified_control_plane.sql'),'utf8');
  assert.match(bridge,/'command'/);
  assert.match(bridge,/'completed'/);
  assert.match(edge,/action === "commandClaim"/);
  assert.match(edge,/action === "commandComplete"/);
  assert.match(migration,/kk_ultra_deep_commands/);
  assert.match(migration,/enable row level security/i);
  assert.match(migration,/revoke all on table public\.kk_ultra_deep_commands from public,anon,authenticated/i);
  assert.match(migration,/grant execute on function public\.kk_ultra_deep_command_claim\(uuid\) to service_role/i);
});

test('OIDC write control rejects HTTP error bodies claiming success and reserved action overrides',async()=>{
 const token=async()=> 'fixture-oidc-token';
 for(const fixture of [{ok:false,status:503},{ok:true,status:403},{ok:true,status:200,body:[]},{ok:true,status:200,body:null}]){
  const result=await Control.health({getTokenImpl:token,fetchImpl:async()=>({ok:fixture.ok,status:fixture.status,json:async()=>Object.hasOwn(fixture,'body')?fixture.body:{ok:true,authenticated:true,command:{secret:'not returned'}}})});
  assert.equal(result.ok,false);assert.equal(result.authenticated,false);assert.equal(result.error_code,'WRITE_CONTROL_REMOTE_FAILED');assert.equal(Object.hasOwn(result,'command'),false);
 }
 const result=await Control.call('health',{action:'commandClaim',version:'override'},{getTokenImpl:token,fetchImpl:async(_,init)=>{
  assert.deepEqual(JSON.parse(init.body),{action:'health',version:'v1'});return {ok:true,status:200,json:async()=>({ok:true,authenticated:true,version:'fixture'})};
 }});
 assert.equal(result.ok,true);assert.equal(result.authenticated,true);
});

test('live reconciled shard actions preserve production OIDC and read-only boundaries',()=>{
 const src=fs.readFileSync(path.join(__dirname,'..','supabase','functions','kk-admin-write-control','index.ts'),'utf8');
 const auth=src.indexOf('await verifyVercelIdentity(token)');
 const inspect=src.indexOf('if (action === "shardCommandInspect")'),store=src.indexOf('if (action === "shardReceiptStore")'),list=src.indexOf('if (action === "shardReceiptList")'),end=src.indexOf('if (action === "commandComplete")');
 assert.ok(auth>0&&auth<inspect&&inspect<store&&store<list&&list<end);
 const a=src.slice(inspect,store),b=src.slice(store,list),c=src.slice(list,end);
 assert.match(a,/command\.commit!==false/);assert.match(a,/command\.command_kind!=="SHARDED_READ_ONLY"/);assert.match(a,/command\.production_writes!==0/);
 assert.match(b,/envelope\.authoritative !== false/);assert.match(b,/envelope\.production_writes !== 0/);assert.match(b,/actualHash !== suppliedHash/);assert.match(b,/kk_ultra_deep_scan_shard_insert/);
 assert.match(c,/kk_ultra_deep_scan_shards/);assert.match(c,/method:"GET"/);assert.match(c,/read_only:true/);
 for(const block of [a,b,c])assert.doesNotMatch(block,/createBooking|updateEvent|googleapis\.com/);
});

test('historical shard migrations are tracked under provider-applied versions, not duplicate draft filenames',()=>{
 const directory=path.join(__dirname,'..','supabase','migrations');
 const names=fs.readdirSync(directory);
 for(const stale of ['20261010002000_ultradeep_readonly_scan_shards.sql','20261010162000_ultradeep_readonly_shard_privilege_lockdown.sql'])assert.equal(names.includes(stale),false);
 const schema=fs.readFileSync(path.join(directory,'20261010155350_kk_ultradeep_shard_readonly_runtime_20261010.sql'),'utf8');
 const acl=fs.readFileSync(path.join(directory,'20261010155501_kk_ultradeep_shard_service_role_immutable_acl_20261010.sql'),'utf8');
 assert.match(schema,/kk_ultra_deep_sharded_readonly_check/);assert.match(schema,/commit=false and production_writes=0/);
 assert.match(schema,/SHARD_IMMUTABLE_CONFLICT/);assert.match(schema,/security definer set search_path=''/);
 assert.match(schema,/revoke all on function public\.kk_ultra_deep_scan_shard_insert/);
 assert.match(acl,/from public, anon, authenticated, service_role/);assert.match(acl,/grant select, insert on table public\.kk_ultra_deep_scan_shards to service_role/);
 assert.doesNotMatch(acl,/grant\s+(?:all|update|delete|truncate)\b/i);
});
