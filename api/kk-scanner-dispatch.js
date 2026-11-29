'use strict';
// Production deployment retrigger 2026-10-05: no runtime behavior change.

const crypto=require('node:crypto');
const Runtime=require('../server/external-scanner-runtime');
const Ledger=require('../server/runtime-ledger');
const OidcBridge=require('../server/runtime-ledger-oidc-bridge');
const UltraDeepRuntime=require('../server/kk-ultra-deep-runtime-runner');
const UltraDeepDirect=require('../server/kk-ultra-deep-direct-zero-cost.js');
const WriteControl=require('../server/admin-write-control-oidc.js');
const OwnerNotify=require('../server/kk-make-owner-notify.js');

function text(value){
  return String(value==null?'':value).trim();
}

function enabled(value){
  return ['1','true','yes','on'].includes(text(value).toLowerCase());
}

function json(res,status,body){
  res.statusCode=status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.end(JSON.stringify(body));
}

function bodyObject(req){
  if(req.body && typeof req.body==='object' && !Buffer.isBuffer(req.body)) return req.body;
  if(typeof req.body==='string' && req.body.trim()) return JSON.parse(req.body);
  return {};
}

function queryValue(req,key){
  try{
    const parsed=new URL(String(req&&req.url||'/'),'https://kk-local.invalid');
    const values=parsed.searchParams.getAll(key);
    if(values.length>1) return '';
    if(values.length===1) return text(values[0]);
  }catch(_err){}

  // Avoid Vercel's deprecated IncomingMessage.prototype query getter. A plain
  // own query object remains supported for unit/local callers only.
  try{
    const desc=req&&Object.getOwnPropertyDescriptor(req,'query');
    const query=desc&&Object.prototype.hasOwnProperty.call(desc,'value')?desc.value:null;
    if(query&&typeof query==='object'&&Object.prototype.hasOwnProperty.call(query,key)){
      const value=query[key];
      return Array.isArray(value)?text(value[0]):text(value);
    }
  }catch(_err){}
  return '';
}

// The public rewrite may preserve the original URL. Resolve this one mode
// separately so an invalid/duplicate selector never falls into Scanner work.
function ownerTransportMode(req){
  let values=[],pretty=false,invalidUrl=false;
  const raw=String(req&&req.url||'/');
  try{
    const parsed=new URL(raw,'https://kk-local.invalid');
    values=parsed.searchParams.getAll('owner_transport');
    pretty=parsed.pathname==='/api/kk-make-owner-notify';
  }catch(_err){invalidUrl=true;}
  let queryPresent=false,queryValid=true;
  try{
    const desc=req&&Object.getOwnPropertyDescriptor(req,'query');
    const query=desc&&Object.prototype.hasOwnProperty.call(desc,'value')?desc.value:null;
    if(query&&typeof query==='object'){
      const selector=Object.getOwnPropertyDescriptor(query,'owner_transport');
      if(selector){
        queryPresent=true;
        queryValid=Object.prototype.hasOwnProperty.call(selector,'value')&&selector.value==='v1';
      }
    }
  }catch(_err){queryPresent=true;queryValid=false;}
  const requested=pretty||values.length>0||queryPresent||(invalidUrl&&/owner_transport|\/api\/kk-make-owner-notify/.test(raw));
  if(!requested) return '';
  if(invalidUrl||!queryValid||values.length>1||(values.length===1&&values[0]!=='v1')) return 'invalid';
  return 'v1';
}

// A caller-supplied UUID is not a bearer credential. Keep the separate
// operator-runner secret dormant unless explicitly configured in production.
function dispatchAuthorized(req,env=process.env){
 const secret=env.KK_ULTRA_DEEP_DISPATCH_SECRET;
 const header=req&&req.headers&&req.headers.authorization;
 if(typeof secret!=='string'||secret.length<32||typeof header!=='string')return false;
 const m=header.match(/^Bearer ([^\s]+)$/i);if(!m)return false;
 const hash=s=>crypto.createHash('sha256').update(s).digest();
 return crypto.timingSafeEqual(hash(secret),hash(m[1]));
}
function commandSelector(req){
 try{
  const url=new URL(String(req&&req.url||'/'),'https://kk-local.invalid');
  const keys=['readonly_command_id','shard_command_id'];
  const present=keys.flatMap(key=>url.searchParams.getAll(key).map(value=>({key,value})));
  // Query data may be populated by a platform rewrite. Only plain own data
  // descriptors are trusted; conflicts and repeated selectors never execute.
  const desc=req&&Object.getOwnPropertyDescriptor(req,'query');
  const q=desc&&Object.hasOwn(desc,'value')?desc.value:null;
  if(q&&typeof q==='object'){
   for(const key of keys){
    const v=Object.getOwnPropertyDescriptor(q,key);
    if(!v)continue;
    if(!Object.hasOwn(v,'value')||typeof v.value!=='string'||!v.value)return {invalid:true};
    const matches=present.filter(x=>x.key===key);
    if(matches.length){if(matches.length!==1||matches[0].value!==v.value)return {invalid:true};}
    else present.push({key,value:v.value});
   }
  }
  if(present.length>1||present.some(x=>!x.value))return {invalid:true};
  return present[0]||{};
 }catch(_){return {invalid:true};}
}
function machineClaimValid(claim,id){
 const c=claim&&claim.command;
 return !!(claim&&claim.ok===true&&claim.authenticated===true&&c&&c.command_id===id&&c.command_kind==='FULL_READ_ONLY'&&typeof c.commit==='boolean'&&typeof c.month==='string'&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(c.month));
}
function machineResultComplete(result={},commit=false){
 return commit===false&&result&&result.status==='V2_READ_ONLY_READY'&&result.production_writes===0&&result.v2_read_only?.status==='READY';
}
async function terminalMachineReceipt(commandId,result,complete){
 // Do not retry a lost/ambiguous terminal acknowledgement or write a
 // contradictory FAILED record after an unconfirmed COMPLETE attempt.
 const row=await WriteControl.call('commandComplete',{request_id:'ultra-deep-command:'+commandId,command_id:commandId,status:complete?'COMPLETE':'FAILED',production_writes:result.production_writes,error_code:complete?null:terminalErrorCode(result)});
 return !!(row&&row.ok===true&&row.authenticated===true&&row.completed===true&&row.business_writes===0&&row.google_sheet_writes===0);
}
async function runMachine(req,res,commandId,mode){
 const phase=mode==='GET'?'ULTRA_DEEP_V2_READ_ONLY_GET':'ULTRA_DEEP_V2_MACHINE';
 const reply=(status,body)=>json(res,status,{phase,direct_runtime:UltraDeepDirect.VERSION,command_id:commandId,...body});
 if(!dispatchAuthorized(req))return reply(401,{ok:false,error_code:'MACHINE_DISPATCH_AUTH_REQUIRED',business_writes:0});
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(commandId))return reply(400,{ok:false,error_code:'COMMAND_ID_INVALID',business_writes:0});
 let claim;
 try{claim=await WriteControl.call('commandClaim',{request_id:'ultra-deep-command:'+commandId,command_id:commandId});}
 catch(_){return reply(503,{ok:false,error_code:'COMMAND_CLAIM_UNAVAILABLE',business_writes:0});}
 if(!machineClaimValid(claim,commandId))return reply(409,{ok:false,error_code:'COMMAND_CLAIM_IDENTITY_OR_KIND_REJECTED',business_writes:0});
 const commit=claim.command.commit,month=claim.command.month;
 // Neither machine path has native owner approval / global writer fencing.
 // Keep queue execution read-only; never trust a queued commit flag as approval.
 let result;
 if(commit){
  result={status:mode==='GET'?'GET_COMMIT_FORBIDDEN':'MACHINE_COMMIT_NATIVE_APPROVAL_REQUIRED',production_writes:0};
 }else{
  try{result=await UltraDeepDirect.run({month,location:'Bangkok Metropolitan Region Thailand'},{executeWrites:false,env:process.env,fetchImpl:global.fetch,correlation_id:'machine-readonly-'+commandId});}
  catch(_){return reply(503,{ok:false,error_code:'MACHINE_RUNTIME_OUTCOME_UNVERIFIED',business_writes:null,terminal_receipt_verified:false});}
 }
 if(!result||result.production_writes!==0){
  // Missing or nonzero count is an invariant violation, not a verified zero.
  return reply(500,{ok:false,error_code:'READ_ONLY_WRITE_INVARIANT_BROKEN',business_writes:Number.isSafeInteger(result?.production_writes)&&result.production_writes>=0?result.production_writes:null,terminal_receipt_verified:false});
 }
 const complete=machineResultComplete(result,false);
 let terminalVerified=false;
 try{terminalVerified=await terminalMachineReceipt(commandId,result,complete);}catch(_){}
 const diagnostic={month,mode:'READ_ONLY_ACCEPTANCE',status:result.status,blockers:result.blockers||[],discovery_diagnostic:result.discovery&&result.discovery.diagnostic||null,verifier_diagnostic:verifierDiagnostic(result.verifier||{}),preflight:result.preflight||null,production:result.production||null,business_writes:0,terminal_receipt_verified:terminalVerified};
 if(!terminalVerified)return reply(503,{...diagnostic,ok:false,error_code:'MACHINE_TERMINAL_RECEIPT_UNVERIFIED'});
 if(commit)return reply(mode==='GET'?405:409,{...diagnostic,ok:false,error_code:result.status});
 return reply(complete?200:409,{...diagnostic,ok:complete});
}

function terminalErrorCode(result={}){
  const top=text(result&&result.blockers&&result.blockers[0]);
  if(top) return top;
  const diagnostic=result&&result.discovery&&result.discovery.diagnostic||{};
  const inner=text(diagnostic.blockers&&diagnostic.blockers[0]);
  if(inner==='UNKNOWN_URL_SEARCH_PREFLIGHT_FAILED'){
    const rows=diagnostic.receipts&&diagnostic.receipts.preflight;
    const attempts=Array.isArray(rows)&&rows[0]&&Array.isArray(rows[0].attempts)?rows[0].attempts:[];
    const summary=attempts.map(a=>[text(a.provider),text(a.status)].filter(Boolean).join('_')).filter(Boolean).join('__').toUpperCase().replace(/[^A-Z0-9_]/g,'_').slice(0,200);
    if(summary) return 'PREFLIGHT_'+summary;
  }
  return inner||text(result&&result.status)||'FULL_LOOP_NOT_COMPLETE';
}

function verifierDiagnostic(verifier={}){
  const counts=Object.create(null);
  const coverage=verifier&&verifier.verification_coverage;
  const full=coverage&&coverage.blocker_histogram;
  const allowed=new Set(['CANDIDATE_MALFORMED','HTTPS_SOURCE_REQUIRED','EVENT_DATE_REQUIRED','OUTSIDE_TARGET_MONTH','GENERIC_OR_MISSING_TITLE','EVENT_TITLE_TOO_LONG','AGGREGATED_SEARCH_RESULT_TITLE','NON_RENTAL_EVENT_SIGNAL','EVENT_IDENTITY_NOT_STRONG_ENOUGH','VERIFIED_STRUCTURED_IDENTITY_MISMATCH','VERIFIED_PAGE_IDENTITY_REQUIRED','EVENT_STATUS_REQUIRES_REVIEW','VERIFIED_TARGET_MONTH_DATE_REQUIRED','VERIFIED_VENUE_REQUIRED','VERIFIED_EVENT_IDENTITY_REQUIRED','VERIFIED_POSTER_REQUIRED','AUTHORITATIVE_EVENT_SOURCE_REQUIRED','RENTAL_FIT_BELOW_PUBLISH_THRESHOLD','SOURCE_FETCH_FAILED','VERIFIED_SOURCE_METADATA_CONFLICT','UNKNOWN']);
  const keyFor=raw=>allowed.has(raw)?raw:'UNKNOWN';
  if(full&&typeof full==='object'&&!Array.isArray(full)){
    for(const [raw,n] of Object.entries(full)){if(!Number.isSafeInteger(n)||n<0)continue;const key=keyFor(raw);counts[key]=(counts[key]||0)+n;}
  }else{
    const holds=Array.isArray(verifier&&verifier.holds)?verifier.holds:[];
    for(const hold of holds)for(const key of new Set((Array.isArray(hold&&hold.blockers)?hold.blockers:[]).map(keyFor)))counts[key]=(counts[key]||0)+1;
  }
  const blocker_histogram=Object.fromEntries(Object.entries(counts).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,16));
  return {
    status:text(verifier&&verifier.status)||null,
    input_count:Number(verifier&&verifier.input_count||0),
    fetched_count:Number(verifier&&verifier.fetched_count||0),
    verified_count:Number(verifier&&verifier.verified_count||0),
    hold_count:Number(verifier&&verifier.hold_count||0),
    blocker_histogram,
    privacy:'COUNTS_ONLY_NO_TITLE_URL_PAYLOAD',
    production_writes:0
  };
}

function readinessSnapshot(env=process.env){
  const ledger=Ledger.configState(env);
  const externalScannerEnabled=enabled(env.KK_EXTERNAL_SCANNER_ENABLED);
  const mode=text(env.KK_EXTERNAL_SCANNER_MODE).toLowerCase()||'unset';
  const hmacSecretConfigured=!!text(env.KK_EXTERNAL_SCANNER_SECRET);
  const oidcProbeEnabled=enabled(env.KK_RUNTIME_LEDGER_OIDC_PROBE_ENABLED);
  const executionEnabled=enabled(env.KK_EXTERNAL_SCANNER_EXECUTION_ENABLED);
  const searxngConfigured=/^https:\/\//i.test(text(env.KK_SEARXNG_ENDPOINT));
  const builtinUnknownUrlSearch=true;
  const unknownUrlSearchConfigured=builtinUnknownUrlSearch||searxngConfigured;
  const scannerExecutionCapable=externalScannerEnabled && mode==='execute-readonly' && executionEnabled && unknownUrlSearchConfigured;
  return {
    phase:'EXTERNAL_SCANNER_WITNESS_V1',
    machine_ingress_version:'KK_ULTRA_DEEP_MACHINE_V26',
    machine_ingress_auth:'SUPABASE_QUEUE_VERCEL_OIDC',
    external_scanner_enabled:externalScannerEnabled,
    mode,
    hmac_secret_configured:hmacSecretConfigured,
    runtime_ledger_oidc_probe_enabled:oidcProbeEnabled,
    runtime_ledger_enabled:ledger.enabled,
    runtime_ledger_configured:ledger.configured,
    supabase_url_configured:ledger.url_configured,
    supabase_server_key_configured:ledger.server_key_configured,
    supabase_key_mode:ledger.key_mode,
    supabase_project_ref_configured:ledger.project_ref_configured,
    supabase_url_project_ref_resolved:ledger.url_project_ref_resolved,
    supabase_project_binding_matches:ledger.project_binding_matches,
    ready_for_witness:(
      externalScannerEnabled &&
      mode==='witness' &&
      hmacSecretConfigured &&
      ledger.configured
    ),
    execution_enabled:executionEnabled,
    builtin_unknown_url_search:true,
    unknown_url_search_configured:unknownUrlSearchConfigured,
    ready_for_execution:(scannerExecutionCapable && hmacSecretConfigured && ledger.configured),
    scanner_execution_capable:scannerExecutionCapable,
    business_writes_capable:false
  };
}

async function ledgerConnectivityProbe({
  env=process.env,
  listExpectations=Ledger.listExpectations
}={}){
  const ledger=Ledger.configState(env);
  if(!ledger.enabled){
    return {
      attempted:false,
      ok:false,
      error_code:'RUNTIME_LEDGER_DISABLED',
      read_only:true,
      bounded_limit:1,
      business_writes:0
    };
  }
  if(!ledger.configured){
    return {
      attempted:false,
      ok:false,
      error_code:'RUNTIME_LEDGER_NOT_CONFIGURED',
      read_only:true,
      bounded_limit:1,
      business_writes:0
    };
  }

  try{
    const probeLedgerMode=text(env.KK_EXTERNAL_SCANNER_MODE).toLowerCase()==='execute-readonly'?'EXECUTE_READONLY':'WITNESS_ONLY';
    const result=await listExpectations({
      env,
      role:'SCANNER',
      mode:probeLedgerMode,
      limit:1
    });
    return {
      attempted:true,
      ok:true,
      row_count:Array.isArray(result&&result.rows)?result.rows.length:0,
      read_only:true,
      bounded_limit:1,
      business_writes:0
    };
  }catch(err){
    return {
      attempted:true,
      ok:false,
      error_code:String(err&&err.code||'RUNTIME_LEDGER_PROBE_FAILED'),
      remote_status:Number.isInteger(err&&err.status)?err.status:null,
      read_only:true,
      bounded_limit:1,
      business_writes:0
    };
  }
}

module.exports=async function handler(req,res){
  const ownerMode=ownerTransportMode(req);
  if(ownerMode==='invalid') return json(res,400,{ok:false,send_allowed:false,error_code:'OWNER_TRANSPORT_SELECTOR_INVALID',business_writes:0});
  if(ownerMode==='v1') return OwnerNotify(req,res);
  if(req.method==='OPTIONS') return json(res,204,{});
  if(req.method==='GET'){
    const readiness=readinessSnapshot(process.env);
    const selector=commandSelector(req);
    if(selector.invalid)return json(res,400,{ok:false,error_code:'COMMAND_ROUTE_AMBIGUOUS',business_writes:0});
    if(selector.key==='shard_command_id')return json(res,409,{ok:false,error_code:'SHARD_INGRESS_NATIVE_ACCEPTANCE_REQUIRED',business_writes:0});
    if(selector.key==='readonly_command_id')return runMachine(req,res,selector.value,'GET');
    const probeMode=queryValue(req,'probe').toLowerCase();
    if(!probeMode){
      return json(res,200,{ok:true,data:readiness});
    }
    if(probeMode==='ledger'){
      const probe=await ledgerConnectivityProbe({env:process.env});
      return json(res,probe.ok?200:503,{
        ok:probe.ok,
        data:readiness,
        runtime_ledger_probe:probe
      });
    }
    if(probeMode==='ledger-oidc'){
      if(!readiness.runtime_ledger_oidc_probe_enabled){
        const probe={
          attempted:false,
          ok:false,
          error_code:'OIDC_PROBE_DISABLED',
          read_only:true,
          bounded_limit:1,
          business_writes:0
        };
        return json(res,503,{
          ok:false,
          data:readiness,
          runtime_ledger_oidc_probe:probe
        });
      }
      const probe=await OidcBridge.probe({env:process.env});
      return json(res,probe.ok?200:503,{
        ok:probe.ok,
        data:readiness,
        runtime_ledger_oidc_probe:probe
      });
    }
    return json(res,400,{
      ok:false,
      error_code:'UNKNOWN_PROBE',
      data:readiness,
      business_writes:0
    });
  }
  if(req.method!=='POST') return json(res,405,{ok:false,error_code:'METHOD_NOT_ALLOWED'});

  let machineInput={};
  try{machineInput=bodyObject(req);}catch(_err){return json(res,400,{ok:false,error_code:'INVALID_JSON',business_writes:0});}
  if(text(machineInput.action)==='ultraDeepMachineRun'){
    const selector=commandSelector(req);
    if(selector.invalid||selector.key)return json(res,400,{ok:false,error_code:'COMMAND_ROUTE_AMBIGUOUS',business_writes:0});
    return runMachine(req,res,text(machineInput.command_id),'POST');
  }

  const env=process.env;
  if(!enabled(env.KK_EXTERNAL_SCANNER_ENABLED)){
    return json(res,503,{ok:false,error_code:'EXTERNAL_SCANNER_DISABLED',business_writes:0});
  }
  const scannerMode=text(env.KK_EXTERNAL_SCANNER_MODE).toLowerCase();
  if(!['witness','execute-readonly'].includes(scannerMode)){
    return json(res,503,{ok:false,error_code:'EXTERNAL_SCANNER_MODE_INVALID',business_writes:0});
  }
  if(scannerMode==='execute-readonly' && !enabled(env.KK_EXTERNAL_SCANNER_EXECUTION_ENABLED)){
    return json(res,503,{ok:false,error_code:'EXTERNAL_SCANNER_EXECUTION_DISABLED',business_writes:0});
  }

  const secret=text(env.KK_EXTERNAL_SCANNER_SECRET);
  if(!secret){
    return json(res,503,{ok:false,error_code:'EXTERNAL_SCANNER_SECRET_MISSING',business_writes:0});
  }

  const ledger=Ledger.configState(env);
  if(!ledger.configured){
    return json(res,503,{
      ok:false,
      error_code:ledger.enabled?'RUNTIME_LEDGER_NOT_CONFIGURED':'RUNTIME_LEDGER_DISABLED',
      business_writes:0
    });
  }

  let input;
  try{
    input=bodyObject(req);
  }catch(_err){
    return json(res,400,{ok:false,error_code:'INVALID_JSON',business_writes:0});
  }

  let verified;
  try{
    verified=Runtime.verifyEnvelope({
      secret,
      signature:req.headers && req.headers['x-kk-scanner-signature'],
      envelope:input
    });
  }catch(err){
    return json(res,401,{
      ok:false,
      error_code:String(err&&err.code||'TRIGGER_REJECTED'),
      business_writes:0
    });
  }

  const row={
    occurrence_id:verified.envelope.occurrence_id,
    role:'SCANNER',
    scheduled_at:verified.envelope.scheduled_at,
    issued_at:verified.envelope.issued_at,
    source:verified.envelope.source,
    trigger_version:verified.envelope.version,
    nonce:verified.envelope.nonce,
    payload_hash:verified.payload_hash,
    status:'EXPECTED',
    mode:scannerMode==='execute-readonly'?'EXECUTE_READONLY':'WITNESS_ONLY'
  };

  try{
    const result=await Ledger.recordExpectation({env,row});
    if(scannerMode==='witness'){
      return json(res,202,{
        ok:true,
        phase:'EXTERNAL_SCANNER_WITNESS_V1',
        occurrence_id:row.occurrence_id,
        ledger_inserted:result.inserted,
        idempotent_duplicate:result.idempotent_duplicate,
        scanner_execution_started:false,
        business_writes:0
      });
    }
    const scheduledDate=text(verified.envelope.scheduled_at).slice(0,10);
    const scan=await UltraDeepRuntime.runMonthlyUltraDeep({
      current_date:scheduledDate,
      location:'Bangkok Metropolitan Region Thailand'
    },{
      publicWebOptions:{searxng_endpoint:text(env.KK_SEARXNG_ENDPOINT)}
    });
    return json(res,scan.full?202:503,{
      ok:scan.full,
      phase:'EXTERNAL_SCANNER_EXECUTE_READONLY_V1',
      occurrence_id:row.occurrence_id,
      ledger_inserted:result.inserted,
      idempotent_duplicate:result.idempotent_duplicate,
      scanner_execution_started:true,
      scanner_status:scan.status,
      blockers:scan.blockers,
      month:scan.month,
      candidate_count:scan.candidate_count,
      source_universe_complete:scan.source_universe.complete,
      reconciliation_gap_count:scan.reconciliation.reconciliation_gap_count,
      known_miss_complete:scan.known_miss_regression.complete,
      verifier_required:true,
      business_writes:0
    });
  }catch(err){
    return json(res,503,{
      ok:false,
      error_code:String(err&&err.code||'RUNTIME_LEDGER_WRITE_FAILED'),
      business_writes:0
    });
  }
};

module.exports._test={
  bodyObject,
  enabled,
  queryValue,
  verifierDiagnostic,
  readinessSnapshot,
  ledgerConnectivityProbe
};
