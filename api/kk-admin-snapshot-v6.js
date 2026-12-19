// KK Phone Rental — Snapshot Contract Classifier v6
// Thin safety wrapper over v5 plus signed Admin session gate.
const {installRuntimeWarningTracer}=require('../server/runtime-warning-tracer');
installRuntimeWarningTracer('kk-admin-snapshot-v6');
const V5 = require('../server/legacy/kk-admin-snapshot-v5.js');
const AdminSecurity = require('../server/admin-session.js');
const AdminMakeGate = require('../server/admin-make-gate.js');
const AdminWriteControl = require('../server/admin-write-control-oidc.js');
const AdminGoogleWriter = require('../server/lib/admin-google-sheets-writer.js');
const OpsProjection = require('../server/kk-admin-ops-projection.js');

const ADAPTER_VERSION = 'admin-snapshot-contract-repair-v6';
const REQUIRED = ['events','bookings','current_bookings','assets'];

function requestAction(req){
  if(req.method==='GET'||req.method==='POST'){
    const u=new URL(req.url||'/api/kk-admin','http://localhost');
    if(req.method==='GET') return String(u.searchParams.get('action')||'snapshot');
    return String(u.searchParams.get('action')||'');
  }
  return '';
}

function classifyHealth(health){
  if(!health || typeof health!=='object') return null;
  const counts=health.counts||{};
  const nullKeys=REQUIRED.filter(k=>counts[k]===null || counts[k]===undefined);
  if(nullKeys.length===REQUIRED.length && !health.backend_version){
    return 'SNAPSHOT_CONTRACT_ALL_REQUIRED_ARRAYS_INVALID_AND_BACKEND_VERSION_MISSING';
  }
  if(nullKeys.length===REQUIRED.length){
    return 'SNAPSHOT_CONTRACT_ALL_REQUIRED_ARRAYS_INVALID';
  }
  if(nullKeys.length){
    return 'SNAPSHOT_CONTRACT_PARTIAL_REQUIRED_ARRAYS_INVALID:'+nullKeys.join(',');
  }
  return health.ok===false ? 'SNAPSHOT_VALIDATION_FAILED' : 'SNAPSHOT_CONTRACT_VALID';
}

function replyJson(res,status,body){
  res.statusCode=status;
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('X-KK-Admin-Write-Control','health-v1');
  res.end(JSON.stringify(body||{}));
}

function directWriterHealthPayload(control,writer){
  const controlOk=!!(control&&control.ok===true&&control.authenticated===true);
  const writerConfigured=!!(writer&&writer.configured===true);
  const writerEnabled=!!(writer&&writer.enabled===true);
  const writerOk=!!(writer&&writer.ok===true);
  return {
    ok:controlOk,
    stage:!controlOk?'CONTROL_UNAVAILABLE':(!writerConfigured?'WRITER_CREDENTIAL_PENDING':(!writerEnabled?'WRITER_DISABLED':(writerOk?'DIRECT_WRITER_READY':'WRITER_HEALTH_FAILED'))),
    write_control:control||{ok:false,error_code:'WRITE_CONTROL_UNAVAILABLE'},
    google_writer:writer||{ok:false,configured:false,enabled:false,error_code:'ADMIN_WRITER_UNAVAILABLE'},
    direct_writer_ready:controlOk&&writerConfigured&&writerEnabled&&writerOk,
    business_writes:0,
    google_sheet_writes:0
  };
}

async function handleDirectWriterHealth(res){
  const [control,writer]=await Promise.all([
    AdminWriteControl.health(),
    AdminGoogleWriter.health()
  ]);
  const body=directWriterHealthPayload(control,writer);
  return replyJson(res,body.ok?200:503,body);
}

function enrich(body){
  if(!body || typeof body!=='object') return body;
  body.snapshot_adapter_version=ADAPTER_VERSION;
  const health=body.data && body.data.counts ? body.data : body.snapshot_health;
  const classification=classifyHealth(health);
  if(health && classification){
    health.snapshot_adapter_version=ADAPTER_VERSION;
    health.contract_classification=classification;
    health.warnings=Array.isArray(health.warnings)?health.warnings:[];
    if(classification!=='SNAPSHOT_CONTRACT_VALID'){
      const note='Contract classifier: '+classification+'; inspect deployed Apps Script snapshot response before changing Sheet data.';
      if(!health.warnings.includes(note)) health.warnings.push(note);
    }
  }
  if(classification) body.contract_classification=classification;
  return body;
}

// Private, read-only Operations response: retain existing signed-session gate and
// V5 private snapshot reader, but strip customer data on the server *before* response.
async function handleOperationsSnapshot(req,res){
  // A legacy PIN is not enough: this projection requires the signed Admin cookie.
  if(!AdminSecurity.hasValidSession(req)){
    return replyJson(res,401,{ok:false,error_code:'OPS_SESSION_REQUIRED'});
  }
  // A separate response object is the privacy boundary. Upstream can write only
  // into this isolated receiver; the real network response is never handed to V5.
  const headers=new Map();
  let upstreamBody='';
  let ended=0;
  let streamed=false;
  const upstream={
    statusCode:200,
    setHeader(name,value){headers.set(String(name).toLowerCase(),String(value));return this;},
    getHeader(name){return headers.get(String(name).toLowerCase());},
    write(){streamed=true;return false;},
    writeHead(status){this.statusCode=Number(status)||500;return this;},
    end(chunk){ended++;if(ended===1)upstreamBody=String(chunk??'');return undefined;}
  };
  try{
    const url=new URL(req.url||'/api/kk-admin','http://localhost');
    url.searchParams.set('action','snapshot');
    // Reuse the signed-session-authorized request as a prototype only. The
    // legacy snapshot reader still expects a PIN header, so provide it in a
    // separate internal request after authentication instead of relying on
    // mutation of IncomingMessage headers (which may be immutable).
    const legacyReq=Object.create(req);
    Object.defineProperties(legacyReq,{
      url:{value:url.pathname+url.search,writable:true,configurable:true,enumerable:true},
      headers:{value:{...(req.headers||{}),'x-admin-pin':String(process.env.KK_ADMIN_PIN||'').trim()},writable:true,configurable:true,enumerable:true}
    });
    await V5(legacyReq,upstream);
    // Never send a partial, streaming, failed or double-terminated upstream body.
    if(ended!==1||streamed||upstream.statusCode!==200){
      return replyJson(res,503,{ok:false,error_code:'OPS_SOURCE_UNAVAILABLE'});
    }
    // Reject oversized/ill-formed upstream envelopes before creating output.
    if(upstreamBody.length>12*1024*1024){
      return replyJson(res,503,{ok:false,error_code:'OPS_SOURCE_UNAVAILABLE'});
    }
    let safe;
    try{safe=OpsProjection.project(JSON.parse(upstreamBody));}
    catch(_){return replyJson(res,503,{ok:false,error_code:'OPS_PROJECTION_REJECTED'});}
    res.setHeader('X-KK-Ops-Projection-Version',OpsProjection.VERSION);
    res.setHeader('X-Content-Type-Options','nosniff');
    return replyJson(res,200,safe);
  }catch(_){
    return replyJson(res,503,{ok:false,error_code:'OPS_SOURCE_UNAVAILABLE'});
  }
}

async function handleOpsHubSnapshot(req,res){
  if(!AdminSecurity.hasValidSession(req)){
    return replyJson(res,401,{ok:false,error_code:'OPS_SESSION_REQUIRED'});
  }
  try{
    const OpsHub=require('../server/kk-ops-hub.js');
    const payload=await OpsHub.fetchOpsHubSnapshot({
      env:process.env,
      writeHealthFn:async()=>{
        const [control,writer]=await Promise.all([
          AdminWriteControl.health(),
          AdminGoogleWriter.health()
        ]);
        return directWriterHealthPayload(control,writer);
      }
    });
    res.setHeader('X-KK-Ops-Hub-Version',OpsHub.VERSION);
    res.setHeader('X-Content-Type-Options','nosniff');
    return replyJson(res,200,payload);
  }catch(_){
    return replyJson(res,503,{ok:false,error_code:'OPS_HUB_UNAVAILABLE'});
  }
}

async function handleOpsHubRecord(req,res){
  if(!AdminSecurity.hasValidSession(req)){
    return replyJson(res,401,{ok:false,error_code:'OPS_SESSION_REQUIRED'});
  }
  if(!AdminSecurity.sameOrigin(req)){
    return replyJson(res,403,{ok:false,error_code:'OPS_HUB_ORIGIN_REJECTED'});
  }
  let body;
  try{
    body=await AdminSecurity._test.bodyOf(req);
  }catch(_){
    return replyJson(res,413,{ok:false,error_code:'OPS_HUB_BODY_REJECTED'});
  }
  try{
    const OpsHub=require('../server/kk-ops-hub.js');
    const result=await OpsHub.recordOpsHubEvent({env:process.env,payload:body});
    res.setHeader('X-KK-Ops-Hub-Version',OpsHub.VERSION);
    res.setHeader('X-Content-Type-Options','nosniff');
    return replyJson(res,result.status||(result.ok?200:400),result);
  }catch(_){
    return replyJson(res,503,{ok:false,error_code:'OPS_HUB_RECORD_UNAVAILABLE'});
  }
}

async function handleOpsHubUltraDeepScan(req,res){
  if(!AdminSecurity.hasValidSession(req)){
    return replyJson(res,401,{ok:false,error_code:'OPS_SESSION_REQUIRED'});
  }
  if(!AdminSecurity.sameOrigin(req)){
    return replyJson(res,403,{ok:false,error_code:'OPS_HUB_ORIGIN_REJECTED'});
  }
  let body={};
  try{
    body=await AdminSecurity._test.bodyOf(req);
  }catch(_){
    return replyJson(res,413,{ok:false,error_code:'OPS_HUB_BODY_REJECTED'});
  }
  try{
    const OpsHub=require('../server/kk-ops-hub.js');
    const result=await OpsHub.runUltraDeepReadOnlyScan({env:process.env,payload:body});
    res.setHeader('X-KK-Ops-Hub-Version',OpsHub.VERSION);
    res.setHeader('X-Content-Type-Options','nosniff');
    return replyJson(res,result.status||(result.ok?200:503),result);
  }catch(_){
    return replyJson(res,503,{ok:false,error_code:'ULTRA_DEEP_SCAN_UNAVAILABLE',production_writes:0,business_writes:0});
  }
}

module.exports=async function handler(req,res){
  // The private Operations routes must not be rerouted by the user-controlled
  // __kk_gate query parameter before their own signed-session authorization.
  const action=requestAction(req);
  if(req.method==='GET'&&action==='operationsSnapshot'){
    if(!AdminSecurity.authorizeApi(req,res)) return;
    return handleOperationsSnapshot(req,res);
  }
  if(req.method==='GET'&&action==='opsHubSnapshot'){
    if(!AdminSecurity.authorizeApi(req,res)) return;
    return handleOpsHubSnapshot(req,res);
  }
  if(req.method==='POST'&&action==='opsHubRecord'){
    if(!AdminSecurity.authorizeApi(req,res)) return;
    return handleOpsHubRecord(req,res);
  }
  if(req.method==='POST'&&action==='opsHubUltraDeepScan'){
    if(!AdminSecurity.authorizeApi(req,res)) return;
    return handleOpsHubUltraDeepScan(req,res);
  }
  const gate=AdminSecurity.gateMode(req);
  if(gate==='make-verify') return AdminMakeGate.handleVerify(req,res);
  if(gate==='make-health') return AdminMakeGate.handleHealth(req,res);
  if(gate) return AdminSecurity.handleGate(req,res,gate);
  if(!AdminSecurity.authorizeApi(req,res)) return;

  if(req.method==='GET'&&action==='customerHistory'){
    try{
      const history=await require('../server/rental-dashboard-core.js').readCustomerHistoryProjection();
      return replyJson(res,200,{ok:true,data:history});
    }catch(_){return replyJson(res,503,{ok:false,error:'CRM history unavailable',error_code:'CRM_HISTORY_UNAVAILABLE'});}
  }
  if(req.method==='GET'&&action==='writeControlHealth'){
    return handleDirectWriterHealth(res);
  }
  const originalEnd=res.end.bind(res);
  res.setHeader('X-KK-Snapshot-Adapter-Version',ADAPTER_VERSION);
  res.end=(chunk,encoding,cb)=>{
    let output=chunk;
    try{
      output=JSON.stringify(enrich(JSON.parse(String(chunk))));
    }catch(_){
      // Empty or non-JSON responses pass through unchanged.
    }
    if(!res.headersSent){
      // The legacy handler sets its own version after the wrapper is installed.
      res.setHeader('X-KK-Snapshot-Adapter-Version',ADAPTER_VERSION);
      if(output!==chunk&&typeof res.removeHeader==='function') res.removeHeader('Content-Length');
    }
    return originalEnd(output,encoding,cb);
  };
  await V5(req,res);
};

module.exports._test={classifyHealth,enrich,requestAction,directWriterHealthPayload,handleDirectWriterHealth,handleOperationsSnapshot,handleOpsHubSnapshot,handleOpsHubRecord,handleOpsHubUltraDeepScan};
