'use strict';
// Source-only diagnostic checkpoints. No business-write or FULL authority.
// V1 envelope wire format stays compatible with the deployed OIDC edge.
// Canonical sorted JSON survives PostgreSQL jsonb object-key reordering.
const crypto=require('node:crypto');
const Executor=require('./kk-ultra-deep-provider-executor.js');
const VERSION='KK_ULTRA_DEEP_SHARD_CHECKPOINT_V1';
const HASH_FORMAT='SORTED_JSON_V1';
const MAX_BATCH=16,MAX_TASKS=2000,MAX_BYTES=220000;
const PHASES=Object.freeze(['KNOWN_MISS','DISCOVERY','REFERENCE','SOURCE_UNIVERSE']);
const SEARCH=new Set(['LIVENATION_PUBLIC','BING_RSS','DDG_HTML','BING_HTML','SEARXNG','DDGS_TRAFILATURA','CRAWL4AI','EXA']);
const SUCCESS=new Set(['EVIDENCE_FOUND','NO_EVIDENCE']);
function fail(code){throw Object.assign(new Error(code),{code});}
function text(v){return typeof v==='string'?v.trim():'';}
function object(v){return !!v&&typeof v==='object'&&!Array.isArray(v);}
function canonical(value){
 if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return value;
 if(Array.isArray(value))return Array.from(value,canonical);
 if(object(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value)))return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
 fail('SHARD_JSON_VALUE_INVALID');
}
function json(v){return JSON.stringify(canonical(v));}
function digest(v){return crypto.createHash('sha256').update(json(v)).digest('hex');}
function scope(month,phase){if(!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month))fail('SHARD_MONTH_INVALID');if(!PHASES.includes(phase))fail('SHARD_PHASE_INVALID');}
function count(n){return Number.isSafeInteger(n)&&n>=0;}
function https(s){try{const u=new URL(s);return typeof s==='string'&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port;}catch(_){return false;}}
function planTasks(plan,month,phase){
 scope(month,phase);
 const tasks=plan&&plan.gap_tasks;
 if(!Array.isArray(tasks)||!tasks.length||tasks.length>MAX_TASKS||tasks.some(t=>!object(t)||!text(t.source_tier)||!Array.isArray(t.providers)||!t.providers.length||t.providers.some(p=>!Executor.ALLOWED_PROVIDERS.has(p))||!Executor.queryVariants(t).some(Boolean)))fail('SHARD_PLAN_INVALID');
 return tasks;
}
function planFingerprint(plan,month,phase){const tasks=planTasks(plan,month,phase);return digest({version:VERSION,hash_format:HASH_FORMAT,executor_version:Executor.VERSION,month,phase,tasks});}
function selectShard(plan,{month,phase,start=0,limit=MAX_BATCH}={}){
 const tasks=planTasks(plan,month,phase);
 if(!count(start)||start>=tasks.length||!Number.isSafeInteger(limit)||limit<1||limit>MAX_BATCH)fail('SHARD_RANGE_INVALID');
 const end=Math.min(start+limit,tasks.length);
 return {version:VERSION,hash_format:HASH_FORMAT,month,phase,plan_hash:planFingerprint(plan,month,phase),start,end,task_count:tasks.length,tasks:tasks.slice(start,end),production_writes:0,authoritative:false};
}
function acceptableExecution(r,t){
 if(!object(r)||r.production_writes!==0||r.authoritative!==false||r.verifier_required!==true||r.candidate_truncated!==false||r.dropped_unique_candidate_count!==0||r.dropped_uninspected_row_count!==0)return false;
 if(!['EVIDENCE_FOUND','GAP_UNRESOLVED'].includes(r.status)||!Array.isArray(r.attempts)||!Array.isArray(r.candidates))return false;
 if(r.candidates.some(c=>!object(c)||!text(c.title)||!https(c.source_url)))return false;
 const queries=Executor.queryVariants(t).filter(Boolean),providers=new Set(t.providers);
 const successes=r.attempts.filter(a=>object(a)&&SUCCESS.has(a.status));
 if(!successes.length||successes.some(a=>!providers.has(a.provider)||!(a.provider==='OFFICIAL_DIRECT'&&t.direct_url?a.query===text(t.query):queries.includes(a.query))||!count(a.count)||(a.status==='EVIDENCE_FOUND')!==(a.count>0)))return false;
 const searched=successes.filter(a=>SEARCH.has(a.provider));
 if(!searched.length)return false;
 if(t.direct_url&&!successes.some(a=>a.provider==='OFFICIAL_DIRECT'))return false;
 const exhaustive=t.direct_url||t.stop_condition==='EXHAUST_BOUNDED_VARIANTS_AND_RECORD_RECEIPTS'||r.status==='GAP_UNRESOLVED';
 if(exhaustive&&![...providers].filter(p=>SEARCH.has(p)).some(p=>queries.every(q=>searched.some(a=>a.provider===p&&a.query===q))))return false;
 if(r.status==='EVIDENCE_FOUND')return r.candidates.length>0&&successes.some(a=>a.provider===r.provider&&a.status==='EVIDENCE_FOUND')&&r.candidates.length<=successes.reduce((n,a)=>n+a.count,0);
 return r.candidates.length===0&&r.provider===null&&successes.every(a=>a.status==='NO_EVIDENCE');
}
function normalizeResult(r,t){
 if(!object(r)||!Array.isArray(r.attempts)||!Array.isArray(r.candidates))fail('SHARD_RESULT_INVALID');
 // Copy only the public discovery receipt fields; do not retain provider bodies.
 const attempts=r.attempts.map(a=>{
  if(!object(a))fail('SHARD_ATTEMPT_INVALID');
  const out={provider:text(a.provider),status:text(a.status)};
  if(Object.hasOwn(a,'query'))out.query=a.query===null?null:text(a.query);
  if(Object.hasOwn(a,'count'))out.count=a.count;
  if(Object.hasOwn(a,'rejected_count'))out.rejected_count=a.rejected_count;
  if(Object.hasOwn(a,'error_class'))out.error_class=/^[A-Za-z0-9_.:-]{1,96}$/.test(a.error_class)?a.error_class:'PROVIDER_ERROR';
  return out;
 });
 const candidates=r.candidates.map(c=>{
  if(!object(c))fail('SHARD_CANDIDATE_INVALID');
  return {candidate_id:text(c.candidate_id),title:text(c.title)||null,event_date:text(c.event_date)||null,event_time:text(c.event_time)||null,venue:text(c.venue)||null,artist:Array.isArray(c.artist)?c.artist.map(text).filter(Boolean).slice(0,20):[],source_url:https(c.source_url)?c.source_url:null,confidence:typeof c.confidence==='number'&&Number.isFinite(c.confidence)?c.confidence:null};
 });
 const out={version:text(r.version),status:text(r.status),provider:r.provider===null?null:text(r.provider),source_tier:text(r.source_tier),attempts,candidates,candidate_truncated:r.candidate_truncated,dropped_unique_candidate_count:r.dropped_unique_candidate_count,dropped_uninspected_row_count:r.dropped_uninspected_row_count,authoritative:r.authoritative,verifier_required:r.verifier_required,production_writes:r.production_writes};
 // Only the exact current executor contract is accepted; malformed output is never coerced to zero.
 if(out.version!==Executor.VERSION||out.source_tier!==text(t.source_tier).toUpperCase()||typeof out.candidate_truncated!=='boolean'||!count(out.dropped_unique_candidate_count)||!count(out.dropped_uninspected_row_count)||out.authoritative!==false||out.verifier_required!==true||out.production_writes!==0)fail('SHARD_EXECUTOR_CONTRACT_INVALID');
 return canonical({...out,completed:acceptableExecution(out,t)});
}
function unsignedReceipt(receipt){if(!object(receipt))fail('SHARD_RECEIPT_INVALID');const {receipt_hash,...unsigned}=receipt;return unsigned;}
function validHash(receipt){
 try{return /^[a-f0-9]{64}$/.test(receipt.receipt_hash)&&receipt.hash_format===HASH_FORMAT&&receipt.receipt_hash===digest(unsignedReceipt(receipt));}catch(_){return false;}
}
function buildShardReceipt(plan,options,execution){
 const slice=selectShard(plan,options);
 const results=execution&&execution.results;
 if(!execution||execution.authoritative!==false||execution.production_writes!==0||!Array.isArray(results)||results.length!==slice.tasks.length)fail('SHARD_RESULT_COUNT_OR_AUTHORITY_INVALID');
 const records=results.map((r,i)=>({index:slice.start+i,task_hash:digest(slice.tasks[i]),result:normalizeResult(r,slice.tasks[i])}));
 const unsigned=canonical({version:VERSION,hash_format:HASH_FORMAT,month:slice.month,phase:slice.phase,plan_hash:slice.plan_hash,start:slice.start,end:slice.end,task_count:slice.task_count,records,production_writes:0,authoritative:false});
 const receipt={...unsigned,receipt_hash:digest(unsigned)};
 if(Buffer.byteLength(JSON.stringify(receipt),'utf8')>MAX_BYTES)fail('SHARD_PAYLOAD_TOO_LARGE');
 return receipt;
}
async function executeShard(plan,options={}){
 const slice=selectShard(plan,options);
 const execution=await Executor.executeGapPlan({gap_tasks:slice.tasks},{providers:options.providers||{},concurrency:options.concurrency,acceptCandidate:options.acceptCandidate});
 return buildShardReceipt(plan,options,execution);
}
function collect(plan,{month,phase,receipts=[]}={}){
 const tasks=planTasks(plan,month,phase),plan_hash=planFingerprint(plan,month,phase),ordered=new Array(tasks.length).fill(null),rejected=[];
 if(!Array.isArray(receipts)||receipts.length>MAX_TASKS)fail('SHARD_RECEIPT_LIST_INVALID');
 for(const e of receipts){
  if(!object(e)||e.version!==VERSION||e.month!==month||e.phase!==phase||e.plan_hash!==plan_hash||e.task_count!==tasks.length||e.production_writes!==0||e.authoritative!==false){rejected.push('SHARD_MANIFEST_MISMATCH');continue;}
  if(!validHash(e)){rejected.push('SHARD_RECEIPT_HASH_MISMATCH');continue;}
  if(!count(e.start)||!count(e.end)||e.end<=e.start||e.end>tasks.length||e.end-e.start>MAX_BATCH||!Array.isArray(e.records)||e.records.length!==e.end-e.start){rejected.push('SHARD_RANGE_INVALID');continue;}
  for(let offset=0;offset<e.records.length;offset++){
   const rec=e.records[offset],i=e.start+offset;
   if(!object(rec)||rec.index!==i||rec.task_hash!==digest(tasks[i])||ordered[i]!==null){rejected.push('SHARD_TASK_IDENTITY_OR_DUPLICATE');continue;}
   try{const rebuilt=normalizeResult(rec.result,tasks[i]);if(json(rebuilt)!==json(rec.result)){rejected.push('SHARD_RESULT_UNVERIFIED');continue;}ordered[i]=rebuilt;}catch(_){rejected.push('SHARD_RESULT_INVALID');}
  }
 }
 const missing_indexes=[],incomplete_indexes=[];for(let i=0;i<ordered.length;i++){if(!ordered[i])missing_indexes.push(i);else if(!ordered[i].completed)incomplete_indexes.push(i);}
 const assembled=!rejected.length&&!missing_indexes.length&&!incomplete_indexes.length;
 return {version:VERSION,hash_format:HASH_FORMAT,month,phase,plan_hash,task_count:tasks.length,received_count:ordered.filter(Boolean).length,completed_count:ordered.filter(r=>r&&r.completed).length,missing_indexes,incomplete_indexes,rejected,assembled,status:assembled?'CHECKPOINT_ASSEMBLED_NOT_VERIFIED':'CHECKPOINT_INCOMPLETE',results:ordered,full:false,ready_for_verifier:false,production_writes:0,authoritative:false};
}
module.exports={VERSION,HASH_FORMAT,MAX_BATCH,MAX_TASKS,MAX_BYTES,PHASES,canonical,json,digest,planFingerprint,selectShard,acceptableExecution,buildShardReceipt,executeShard,validHash,unsignedReceipt,collect};
