'use strict';
// This is a routing and admission contract, not a new authorization mechanism.
// Admin authentication remains mandatory. Native acceptance is deliberately off by default.
const VERSION='KK_SCANNER_NATIVE_METADATA_FENCE_V1';
function text(v){return String(v==null?'':v).trim();}
function marked(payload={},headers={}){
 return Object.hasOwn(payload,'scanner_write_fence')||/ULTRA_DEEP|Verifier-approved discovery promotion/i.test(text(payload.note)+' '+text(payload.override_note))||
 Object.keys(headers||{}).some(k=>['x-kk-ultra-deep-runtime','x-kk-promotion-executor'].includes(k.toLowerCase()));
}
function validate(payload={}){
 const f=payload.scanner_write_fence;
 if(payload.action!=='updateEvent'||!f||f.version!==VERSION||!['venue','poster_url'].includes(f.field))return false;
 if(typeof payload.event_id!=='string'||!text(payload.event_id)||typeof f.expected_title!=='string'||!text(f.expected_title)||typeof f.expected_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(f.expected_date)||typeof f.expected_value!=='string')return false;
 const allowed=new Set(['action','event_id','note','request_id','correlation_id','scanner_write_fence',f.field]);
 if(Object.keys(payload).some(k=>!allowed.has(k))||typeof payload[f.field]!=='string'||!text(payload[f.field])||text(payload[f.field])===text(f.expected_value))return false;
 if(f.field==='poster_url'&&!/^https:\/\//i.test(payload.poster_url))return false;
 return true;
}
function localAdmission(payload,headers,env={},directActions=[]){
 if(!marked(payload,headers))return {scanner:false,ok:true};
 if(!validate(payload))return {scanner:true,ok:false,code:'SCANNER_NATIVE_METADATA_ONLY'};
 if(env.KK_SCANNER_NATIVE_METADATA_FENCE_ACCEPTED!==VERSION)return {scanner:true,ok:false,code:'SCANNER_NATIVE_FENCE_NOT_ACCEPTED'};
 if(directActions.length)return {scanner:true,ok:false,code:'SCANNER_SPLIT_WRITER_FENCE_REQUIRED'};
 return {scanner:true,ok:true};
}
function nativeReady(body,sheetId){
 const d=body&&body.data;
 return !!(body&&body.ok===true&&d&&d.scanner_native_metadata_fence_version===VERSION&&d.scanner_native_metadata_fence_enabled===true&&d.frontend_backend_same_sheet===true&&d.spreadsheet_id===sheetId);
}
// Only the proxy's explicit pre-dispatch rejection contract can prove that
// no business write was attempted; generic errors remain unknown outcomes.
function definitelyRejected(body,status){
 const codes=new Set(['SCANNER_NATIVE_METADATA_ONLY','SCANNER_NATIVE_FENCE_NOT_ACCEPTED','SCANNER_SPLIT_WRITER_FENCE_REQUIRED','SCANNER_NATIVE_FENCE_UNAVAILABLE']);
 return !!(body&&body.ok===false&&[409,503].includes(Number(status))&&codes.has(body.error_code)&&body.mutation_outcome==='rejected-before-dispatch'&&body.mutation_may_have_committed===false);
}
module.exports={VERSION,marked,validate,localAdmission,nativeReady,definitelyRejected};
