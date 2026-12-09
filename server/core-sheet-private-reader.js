'use strict';

// Security cutover building block. No production mutation or permission update.
// Opt-in only: KK_CORE_SHEET_REQUIRE_PRIVATE=1 after strict owner acceptance.
const privateSheets=require('../api/lib/private-google-sheets.js');
const AppsScriptReader=require('./core-sheet-apps-script-reader.js');
const {RANGE_SPECS,schemaResult}=require('./core-private-range-contract.js');
const FLAG='KK_CORE_SHEET_REQUIRE_PRIVATE';
// Exact allowed Core read pairs, shared with owner-bound Apps Script acceptance.
// Syntactically valid but out-of-contract ranges (especially extra Booking/PII
// columns) must never reach ANY provider, including legacy service accounts.
const CORE_READ_RANGE_ALLOWLIST=new Set(RANGE_SPECS.map(s=>s.sheet+'!'+s.range));

function enabled(env=process.env){
  return ['1','true','yes','on'].includes(String(env[FLAG]||'').trim().toLowerCase());
}
function state(env=process.env){
  const id=String(env.GOOGLE_SHEET_ID||'').trim();
  const credentialsReady=!!privateSheets.credentialsFromEnv(env);
  // Never infer service-account from missing config. Owner selected Apps Script;
  // explicitly selected service-account remains legacy compatibility only.
  // Unknown configuration is untrusted and must never appear in diagnostics.
  const candidate=String(env.KK_CORE_PRIVATE_TRANSPORT||'none').trim();
  const transport=['none','apps-script','service-account'].includes(candidate)?candidate:'invalid';
  const appsScriptReady=transport==='apps-script'&&AppsScriptReader.scriptState(env).configured;
  const transportReady=transport==='apps-script'?appsScriptReady:transport==='service-account'?credentialsReady:false;
  return {
    strict:enabled(env),sheetId:id,explicitSheetId:!!id,credentialsReady,
    transport,transportReady,configured:!!(id&&transportReady),
    authMode:transport==='apps-script'?'apps_script_key':transport==='service-account'&&credentialsReady?'service_account':'none'
  };
}
function fail(code){
  const err=new Error(code);err.code=code;return err;
}
function requireExplicitPrivateSource(sheetId,env=process.env){
  const s=state(env);
  if(!s.strict)throw fail('CORE_PRIVATE_CUTOVER_NOT_ENABLED');
  if(!s.explicitSheetId)throw fail('CORE_PRIVATE_SHEET_ID_NOT_CONFIGURED');
  if(String(sheetId||'').trim()!==s.sheetId)throw fail('CORE_PRIVATE_SHEET_ID_MISMATCH');
  if(!s.transportReady)throw fail(s.transport==='none'?'CORE_PRIVATE_TRANSPORT_NOT_CONFIGURED':s.transport==='invalid'?'CORE_PRIVATE_TRANSPORT_INVALID':s.transport==='apps-script'?'CORE_APPS_SCRIPT_NOT_CONFIGURED':'CORE_PRIVATE_CREDENTIALS_NOT_CONFIGURED');
  return s.sheetId;
}
function verifiedRange(sheet,range){
  const tab=String(sheet||'').trim();
  const a1=String(range||'').trim();
  if(!/^[A-Za-z0-9_]+$/.test(tab)||!/^[A-Z]+[1-9]\d*:[A-Z]+\d*$|^[A-Z]+[1-9]\d*:[A-Z]+$|^[A-Z]+:[A-Z]+\d*$|^[A-Z]+:[A-Z]+$/.test(a1)){
    throw fail('CORE_PRIVATE_RANGE_INVALID');
  }
  const exactPair=tab+'!'+a1;
  if(!CORE_READ_RANGE_ALLOWLIST.has(exactPair))throw fail('CORE_PRIVATE_RANGE_INVALID');
  return exactPair;
}
// Validate schema for every authenticated read, not only the one-time owner
// preflight. Otherwise a later Booking/contact column swap could silently feed
// positional downstream consumers with corrupted semantics.
async function readPrivateValidatedValues({sheetId,sheet,range,env=process.env}={}){
  const sid=requireExplicitPrivateSource(sheetId,env);
  const a1=verifiedRange(sheet,range); // exact owner-approved 19-pair allowlist
  const spec=RANGE_SPECS.find(s=>s.sheet===String(sheet).trim()&&s.range===String(range).trim());
  if(!spec)throw fail('CORE_PRIVATE_RANGE_INVALID');
  const values=state(env).transport==='apps-script'
    ? await AppsScriptReader.readValues({sheetId:sid,sheet,range,env})
    : await privateSheets.readValues({sheetId:sid,range:a1,env});
  // Fail closed and expose only fixed error code; raw cells/PII never in errors.
  if(!schemaResult(values,spec).ok)throw fail('CORE_PRIVATE_SCHEMA_INVALID');
  return values;
}
async function readCsv(options={}){
  // Both transports use the same Google display values and CSV serializer.
  // Service-account readValuesCsv was simply valuesToCsv(readValues), so this
  // does not change CSV formatting or customer-facing projection semantics.
  return privateSheets.valuesToCsv(await readPrivateValidatedValues(options));
}
async function readValues(options={}){
  return readPrivateValidatedValues(options);
}
async function readValuesBatch({sheetId,items,env=process.env,fetchImpl}={}){
  const sid=requireExplicitPrivateSource(sheetId,env);
  if(state(env).transport!=='apps-script')throw fail('CORE_PRIVATE_BATCH_TRANSPORT_UNSUPPORTED');
  if(!Array.isArray(items)||!items.length||items.length>15)throw fail('CORE_PRIVATE_RANGE_INVALID');
  const specs=items.map(it=>{
    verifiedRange(it&&it.sheet,it&&it.range);
    const spec=RANGE_SPECS.find(s=>s.sheet===String(it.sheet).trim()&&s.range===String(it.range).trim());
    if(!spec)throw fail('CORE_PRIVATE_RANGE_INVALID');
    return spec;
  });
  const list=await AppsScriptReader.readValuesBatch({
    sheetId:sid,
    items:specs.map(s=>({sheet:s.sheet,range:s.range})),
    env,
    ...(fetchImpl?{fetchImpl}:{})
  });
  if(!Array.isArray(list)||list.length!==specs.length)throw fail('CORE_PRIVATE_SCHEMA_INVALID');
  return list.map((values,i)=>{
    if(!schemaResult(values,specs[i]).ok)throw fail('CORE_PRIVATE_SCHEMA_INVALID');
    return values;
  });
}
async function readCsvBatch(options={}){
  return (await readValuesBatch(options)).map(v=>privateSheets.valuesToCsv(v));
}
module.exports={FLAG,enabled,state,requireExplicitPrivateSource,verifiedRange,readCsv,readCsvBatch,readValues,readValuesBatch,_defaultReadValues:readValues};
