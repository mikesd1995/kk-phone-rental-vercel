'use strict';
// Alternate free-tier transport. An owner-deployed bound Apps Script handles
// authenticated, strictly allowlisted, bounded read-only Core ranges.
// Disabled by default. No public GViz, no Script credentials in browser.
const ALLOWED_HOST='script.google.com';
function scriptState(env=process.env){
  const raw=String(env.KK_ADMIN_SCRIPT_URL||'').trim();
  let url=null;
  try{url=new URL(raw);}catch(_){}
  const allowed=!!(url&&url.protocol==='https:'&&url.hostname===ALLOWED_HOST&&!url.port&&!url.username&&!url.password&&
    /^\/macros\/s\/[A-Za-z0-9_-]+\/exec\/?$/.test(url.pathname)&&!url.search&&!url.hash);
  const rawReaderKey=String(env.KK_CORE_PRIVATE_READ_KEY||'');
  const readerKey=rawReaderKey.trim();
  const adminKey=String(env.KK_ADMIN_API_KEY||'').trim();
  // Match the owner-local generator's base64url key contract exactly. A pasted
  // whitespace/special-character value must fail configuration preflight rather
  // than silently become a different credential at the Apps Script boundary.
  const keyFormatOk=readerKey===rawReaderKey&&/^[A-Za-z0-9_-]{32,}$/.test(readerKey);
  // A read credential must not also permit booking/admin mutations.
  const independent=keyFormatOk&&readerKey!==adminKey;
  return {configured:!!(allowed&&independent),validUrl:allowed,independentReadKey:independent};
}
// Only errors constructed locally may retain diagnostic codes. Upstream fetch
// exceptions must never be trusted even when they forge a matching prefix.
const ownedErrors=new WeakSet();
function err(code){const x=new Error(code);x.code=code;ownedErrors.add(x);return x;}
// Bound the actual HTTP response before parsing, not merely its row count.
const MAX_PRIVATE_JSON_BYTES=8*1024*1024;
async function readBoundedJson(response){
  const length=Number(response.headers&&response.headers.get&&response.headers.get('content-length'));
  if(Number.isFinite(length)&&length>MAX_PRIVATE_JSON_BYTES){
    if(response.body&&typeof response.body.cancel==='function')
      Promise.resolve(response.body.cancel()).catch(()=>{});
    throw err('CORE_APPS_SCRIPT_RESPONSE_INVALID');
  }
  const stream=response.body;
  // Synthetic injected adapters may expose only json(); actual Node fetch has a stream.
  if(!stream||typeof stream.getReader!=='function'){
    const object=await response.json();
    if(Buffer.byteLength(JSON.stringify(object),'utf8')>MAX_PRIVATE_JSON_BYTES)
      throw err('CORE_APPS_SCRIPT_RESPONSE_INVALID');
    return object;
  }
  const reader=stream.getReader();
  let bytes=0;
  const chunks=[];
  try{
    while(true){
      const part=await reader.read();
      if(part.done)break;
      if(!(part.value instanceof Uint8Array)||part.value.byteLength>MAX_PRIVATE_JSON_BYTES-bytes){
        Promise.resolve(reader.cancel()).catch(()=>{});
        throw err('CORE_APPS_SCRIPT_RESPONSE_INVALID');
      }
      bytes+=part.value.byteLength;
      chunks.push(Buffer.from(part.value));
    }
  }finally{reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));
}
async function readValues({sheetId,sheet,range,env=process.env,fetchImpl=global.fetch}={}){
  const state=scriptState(env);
  if(!state.configured)throw err('CORE_APPS_SCRIPT_NOT_CONFIGURED');
  const canonical=String(env.GOOGLE_SHEET_ID||'').trim();
  if(!canonical||String(sheetId||'').trim()!==canonical)throw err('CORE_APPS_SCRIPT_ID_MISMATCH');
  if(typeof fetchImpl!=='function')throw err('CORE_APPS_SCRIPT_FETCH_UNAVAILABLE');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),25000);
  try{
    let response=await fetchImpl(String(env.KK_ADMIN_SCRIPT_URL).trim(),{
      method:'POST',redirect:'manual',
      headers:{'Content-Type':'text/plain; charset=utf-8'},
      body:JSON.stringify({
        action:'privateCoreRead',readKey:String(env.KK_CORE_PRIVATE_READ_KEY),
        coreSheetId:canonical,sheet:String(sheet),range:String(range)
      }),signal:controller.signal
    });
    // ContentService redirects the response to Google's content host. Validate
    // BEFORE following, and forward NO API key, body or auth header to the host.
    if(response.status>=300&&response.status<400){
      const location=String(response.headers&&response.headers.get('location')||'');
      let target;try{target=new URL(location)}catch(_){throw err('CORE_APPS_SCRIPT_BAD_REDIRECT')}
      if(target.protocol!=='https:'||target.hostname!=='script.googleusercontent.com'||
        target.port||target.username||target.password)
        throw err('CORE_APPS_SCRIPT_BAD_REDIRECT');
      response=await fetchImpl(location,{method:'GET',redirect:'error',signal:controller.signal});
    }
    const finalUrl=String(response.url||'');
    if(finalUrl){
      let parsed;try{parsed=new URL(finalUrl)}catch(_){throw err('CORE_APPS_SCRIPT_BAD_REDIRECT')}
      if(parsed.protocol!=='https:'||parsed.port||parsed.username||parsed.password||
        !['script.google.com','script.googleusercontent.com'].includes(parsed.hostname))
          throw err('CORE_APPS_SCRIPT_BAD_REDIRECT');
    }
    if(!response.ok)throw err('CORE_APPS_SCRIPT_HTTP_FAILURE');
    const body=await readBoundedJson(response).catch(e=>{
      if(ownedErrors.has(e)||e&&e.name==='AbortError')throw e;
      return null;
    });
    const p=body&&body.data;
    if(!body||body.ok!==true||!p||String(p.spreadsheet_id||'')!==canonical||
        String(p.sheet||'')!==String(sheet)||String(p.range||'')!==String(range)||
        !Array.isArray(p.values)||p.values.length>4000||
        p.values.some(row=>!Array.isArray(row)||row.length>60||
          // Apps Script uses getDisplayValues(): every cell MUST be a string.
          // Reject nested JSON or non-display-value data at the trust boundary.
          row.some(cell=>typeof cell!=='string'))){
      throw err('CORE_APPS_SCRIPT_RESPONSE_INVALID');
    }
    return p.values;
  }catch(e){
    if(e&&e.name==='AbortError')throw err('CORE_APPS_SCRIPT_TIMEOUT');
    if(e&&ownedErrors.has(e))throw e;
    throw err('CORE_APPS_SCRIPT_UNAVAILABLE');
  }finally{clearTimeout(timer)}
}
async function readValuesBatch({sheetId,items,env=process.env,fetchImpl=global.fetch}={}){
  const state=scriptState(env);
  if(!state.configured)throw err('CORE_APPS_SCRIPT_NOT_CONFIGURED');
  const canonical=String(env.GOOGLE_SHEET_ID||'').trim();
  if(!canonical||String(sheetId||'').trim()!==canonical)throw err('CORE_APPS_SCRIPT_ID_MISMATCH');
  if(!Array.isArray(items)||!items.length||items.length>15)throw err('CORE_APPS_SCRIPT_BATCH_INVALID');
  if(typeof fetchImpl!=='function')throw err('CORE_APPS_SCRIPT_FETCH_UNAVAILABLE');
  const normalized=items.map(it=>({sheet:String(it&&it.sheet||''),range:String(it&&it.range||'')}));
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),25000);
  try{
    let response=await fetchImpl(String(env.KK_ADMIN_SCRIPT_URL).trim(),{
      method:'POST',redirect:'manual',
      headers:{'Content-Type':'text/plain; charset=utf-8'},
      body:JSON.stringify({
        action:'privateCoreReadBatch',readKey:String(env.KK_CORE_PRIVATE_READ_KEY),
        coreSheetId:canonical,items:normalized
      }),signal:controller.signal
    });
    if(response.status>=300&&response.status<400){
      const location=String(response.headers&&response.headers.get('location')||'');
      let target;try{target=new URL(location)}catch(_){throw err('CORE_APPS_SCRIPT_BAD_REDIRECT')}
      if(target.protocol!=='https:'||target.hostname!=='script.googleusercontent.com'||
        target.port||target.username||target.password)
        throw err('CORE_APPS_SCRIPT_BAD_REDIRECT');
      response=await fetchImpl(location,{method:'GET',redirect:'error',signal:controller.signal});
    }
    const finalUrl=String(response.url||'');
    if(finalUrl){
      let parsed;try{parsed=new URL(finalUrl)}catch(_){throw err('CORE_APPS_SCRIPT_BAD_REDIRECT')}
      if(parsed.protocol!=='https:'||parsed.port||parsed.username||parsed.password||
        !['script.google.com','script.googleusercontent.com'].includes(parsed.hostname))
          throw err('CORE_APPS_SCRIPT_BAD_REDIRECT');
    }
    if(!response.ok)throw err('CORE_APPS_SCRIPT_HTTP_FAILURE');
    const body=await readBoundedJson(response).catch(e=>{
      if(ownedErrors.has(e)||e&&e.name==='AbortError')throw e;
      return null;
    });
    const p=body&&body.data;
    if(!body||body.ok!==true||!p||String(p.spreadsheet_id||'')!==canonical||
        !Array.isArray(p.items)||p.items.length!==normalized.length){
      throw err('CORE_APPS_SCRIPT_RESPONSE_INVALID');
    }
    return p.items.map((item,i)=>{
      const req=normalized[i];
      if(!item||String(item.spreadsheet_id||'')!==canonical||
          String(item.sheet||'')!==req.sheet||String(item.range||'')!==req.range||
          !Array.isArray(item.values)||item.values.length>4000||
          item.values.some(row=>!Array.isArray(row)||row.length>60||row.some(cell=>typeof cell!=='string'))){
        throw err('CORE_APPS_SCRIPT_RESPONSE_INVALID');
      }
      return item.values;
    });
  }catch(e){
    if(e&&e.name==='AbortError')throw err('CORE_APPS_SCRIPT_TIMEOUT');
    if(e&&ownedErrors.has(e))throw e;
    throw err('CORE_APPS_SCRIPT_UNAVAILABLE');
  }finally{clearTimeout(timer)}
}
module.exports={scriptState,readValues,readValuesBatch};
