'use strict';

const CONTROL_PROJECT_REF='mxjnjujqjybqughsnqbz';
const CONTROL_FUNCTION='kk-admin-write-control';
const CONTROL_TIMEOUT_MS=5000;
const SHARD_ACTIONS=new Set(['shardCommandInspect','shardReceiptStore','shardReceiptList']);
const Shards=require('./kk-ultra-deep-shard-checkpoint.js');

function text(value){
  return String(value==null?'':value).trim();
}

function endpoint(){
  return `https://${CONTROL_PROJECT_REF}.supabase.co/functions/v1/${CONTROL_FUNCTION}`;
}

async function officialVercelOidcToken(){
  let oidc;
  try{
    oidc=require('@vercel/functions/oidc');
  }catch(_err){
    return '';
  }
  if(!oidc || typeof oidc.getVercelOidcToken!=='function') return '';
  try{
    return text(await oidc.getVercelOidcToken());
  }catch(_err){
    return '';
  }
}

async function resolveOidcToken({getTokenImpl=officialVercelOidcToken}={}){
  if(typeof getTokenImpl!=='function') return '';
  try{return text(await getTokenImpl());}catch(_err){return '';}
}

async function parseJsonSafe(response){
  try{return await response.json();}catch(_err){return null;}
}

function safeRemote(body,status){
  const out={
    ok:body&&body.ok===true,
    authenticated:body&&body.authenticated===true,
    remote_status:Number.isInteger(status)?status:null,
    business_writes:0,
    google_sheet_writes:0
  };
  const fields=['error_code','version','configured','scope','fencing_token','lock_held','acquired','lease_until','released','committed','failed','completed','receipt','command'];
  for(const key of fields){
    if(body && Object.prototype.hasOwnProperty.call(body,key)) out[key]=body[key];
  }
  return out;
}

async function call(action,payload={},{
  fetchImpl=global.fetch,
  getTokenImpl=officialVercelOidcToken
}={}){
  const token=await resolveOidcToken({getTokenImpl});
  if(!token){
    return {
      attempted:false,
      ok:false,
      error_code:'VERCEL_OIDC_TOKEN_MISSING',
      business_writes:0,
      google_sheet_writes:0
    };
  }
  if(typeof fetchImpl!=='function'){
    return {
      attempted:false,
      ok:false,
      error_code:'WRITE_CONTROL_FETCH_UNAVAILABLE',
      business_writes:0,
      google_sheet_writes:0
    };
  }

  let response;
  try{
    response=await fetchImpl(endpoint(),{
      method:'POST',
      headers:{
        Authorization:`Bearer ${token}`,
        'Content-Type':'application/json',
        Accept:'application/json'
      },
      body:JSON.stringify(Object.assign({},payload||{},{version:'v1',action})),
      signal:AbortSignal.timeout(CONTROL_TIMEOUT_MS)
    });
  }catch(err){
    return {
      attempted:true,
      ok:false,
      error_code:String(err&&err.name)==='TimeoutError'?'WRITE_CONTROL_TIMEOUT':'WRITE_CONTROL_TRANSPORT_FAILED',
      business_writes:0,
      google_sheet_writes:0
    };
  }

  const body=await parseJsonSafe(response);
  if(!response||response.ok!==true||!Number.isInteger(response.status)||response.status<200||response.status>=300||!body||typeof body!=='object'||Array.isArray(body)){
    // Never let a remote body's success flags overwrite a failed HTTP transport.
    return {attempted:true,ok:false,authenticated:false,remote_status:Number.isInteger(response&&response.status)?response.status:null,error_code:'WRITE_CONTROL_REMOTE_FAILED',business_writes:0,google_sheet_writes:0};
  }
  if(SHARD_ACTIONS.has(action))return shardRemote(action,payload,body,response.status);
  // Machine terminal/claim responses must prove explicit raw counters before
  // the general legacy projection can normalize anything.
  if(['commandClaim','commandComplete'].includes(action)&&(body.ok!==true||body.authenticated!==true||body.business_writes!==0||body.google_sheet_writes!==0||
    (action==='commandClaim'&&(!body.command||body.command.command_id!==payload.command_id))||
    (action==='commandComplete'&&body.completed!==true)))return {attempted:true,ok:false,authenticated:false,remote_status:response.status,error_code:'MACHINE_CONTROL_RECEIPT_INVALID',business_writes:0,google_sheet_writes:0};
  return Object.assign({attempted:true},safeRemote(body,response.status));
}

function shardFailure(code,status=null,attempted=false){return {ok:false,authenticated:false,error_code:code,remote_status:status,attempted,business_writes:0,google_sheet_writes:0};}
function validCommandId(id){return typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);}
function shardRemote(action,payload,body,status){
 const fail=()=>shardFailure('SHARD_REMOTE_RECEIPT_INVALID',status,true);
 if(body.ok!==true||body.authenticated!==true||body.business_writes!==0||body.google_sheet_writes!==0)return fail();
 const common={ok:true,authenticated:true,attempted:true,remote_status:status,business_writes:0,google_sheet_writes:0};
 if(action==='shardCommandInspect'){
  const c=body.command;
  if(!c||c.command_id!==payload.command_id||c.commit!==false||c.command_kind!=='SHARDED_READ_ONLY'||!['PENDING','RUNNING'].includes(c.state)||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(c.month))return fail();
  return {...common,command:{command_id:c.command_id,month:c.month,commit:false,command_kind:c.command_kind,state:c.state}};
 }
 if(body.command_id!==payload.command_id)return fail();
 if(action==='shardReceiptStore'){
  const e=payload.receipt;
  if(!e||!['STORED','IDEMPOTENT_MATCH'].includes(body.status)||body.month!==e.month||body.phase!==e.phase||body.start!==e.start||body.end!==e.end||body.receipt_hash!==e.receipt_hash)return fail();
  return {...common,status:body.status,command_id:body.command_id,month:body.month,phase:body.phase,start:body.start,end:body.end,receipt_hash:body.receipt_hash};
 }
 if(body.read_only!==true||body.phase!==payload.phase||!Array.isArray(body.receipts)||body.receipts.length>20||body.receipts.some(e=>!Shards.validHash(e)||e.phase!==payload.phase||e.production_writes!==0||e.authoritative!==false))return fail();
 // Live v2 lists a maximum of 20 without cursor metadata. Never certify a
 // potentially truncated page as complete; caller must hold until paging is accepted.
 return {...common,command_id:body.command_id,phase:body.phase,read_only:true,receipts:body.receipts,list_complete:body.receipts.length<20};
}
function shardCommandInspect(commandId,options={}){
 if(!validCommandId(commandId))return Promise.resolve(shardFailure('SHARD_COMMAND_ID_INVALID'));
 return call('shardCommandInspect',{request_id:'ultradeep-shard-inspect:'+commandId,command_id:commandId},options);
}
function shardReceiptStore(commandId,receipt,options={}){
 if(!validCommandId(commandId)||!Shards.validHash(receipt)||receipt.version!==Shards.VERSION||receipt.authoritative!==false||receipt.production_writes!==0||!Array.isArray(receipt.records)||!receipt.records.length||receipt.records.some(r=>!r.result||r.result.completed!==true))return Promise.resolve(shardFailure('SHARD_STORE_INPUT_INVALID'));
 // Submit sorted keys because the current live Edge hashes JSON.stringify(unsigned).
 const unsigned=Shards.canonical(Shards.unsignedReceipt(receipt)),wire={...unsigned,receipt_hash:receipt.receipt_hash};
 if(Buffer.byteLength(JSON.stringify(wire),'utf8')>Shards.MAX_BYTES)return Promise.resolve(shardFailure('SHARD_STORE_INPUT_INVALID'));
 return call('shardReceiptStore',{request_id:'ultradeep-shard:'+commandId+':'+wire.phase+':'+wire.start,command_id:commandId,receipt:wire},options);
}
function shardReceiptList(commandId,phase,options={}){
 if(!validCommandId(commandId)||!Shards.PHASES.includes(phase))return Promise.resolve(shardFailure('SHARD_LIST_INPUT_INVALID'));
 return call('shardReceiptList',{request_id:'ultradeep-shards-list:'+commandId+':'+phase,command_id:commandId,phase},options);
}
async function health(options){
  return call('health',{},options);
}

async function acquire(requestId,{leaseSeconds=60,...options}={}){
  return call('acquire',{request_id:text(requestId),lease_seconds:leaseSeconds},options);
}

async function release(requestId,fencingToken,options){
  return call('release',{request_id:text(requestId),fencing_token:fencingToken},options);
}

async function receiptGet(requestId,options){
  return call('receiptGet',{request_id:text(requestId)},options);
}

async function receiptPrepare(requestId,writeAction,payloadHash,fencingToken,options){
  return call('receiptPrepare',{
    request_id:text(requestId),
    write_action:text(writeAction),
    payload_hash:text(payloadHash),
    fencing_token:fencingToken
  },options);
}

async function receiptCommit(requestId,fencingToken,resultHash,resultMeta={},options){
  return call('receiptCommit',{
    request_id:text(requestId),
    fencing_token:fencingToken,
    result_hash:text(resultHash),
    result_meta:resultMeta
  },options);
}

async function receiptFail(requestId,fencingToken,errorCode,options){
  return call('receiptFail',{
    request_id:text(requestId),
    fencing_token:fencingToken,
    error_code:text(errorCode)
  },options);
}

module.exports={
  CONTROL_PROJECT_REF,
  CONTROL_FUNCTION,
  CONTROL_TIMEOUT_MS,
  endpoint,
  officialVercelOidcToken,
  resolveOidcToken,
  call,
  health,
  acquire,
  release,
  receiptGet,
  receiptPrepare,
  receiptCommit,
  receiptFail,
  shardCommandInspect,
  shardReceiptStore,
  shardReceiptList
};
