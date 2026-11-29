'use strict';
const Production=require('./kk-ultra-deep-production-runtime.js');
const Promotion=require('./kk-verifier-storefront-promotion.js');
const Executor=require('./kk-governed-storefront-executor.js');
const ScannerFence=require('./kk-scanner-native-fence.js');
const VERSION='KK_ULTRA_DEEP_V2_GOVERNED_WRITER_V2';
function text(v){return String(v==null?'':v).trim();}
function positivePrice(v){return (typeof v==='number'||(typeof v==='string'&&v.trim()!==''))&&Number.isFinite(Number(v))&&Number(v)>0;}
function mapMutation(m={},decision={}){
 const eventId=text(decision.canonical_event_id);
 if(m.type==='UPDATE_PRICE'){
  if(decision.price_locked===true) throw Object.assign(new Error('booked price locked'),{code:'V2_BOOKED_PRICE_LOCK'});
  if(decision.price_review_required===true)throw Object.assign(new Error('owner price approval required'),{code:'V2_OWNER_PRICE_APPROVAL_REQUIRED'});
  if(!eventId||!text(m.package_type)||!text(m.template_id)||!positivePrice(m.to)) throw Object.assign(new Error('price target identity missing'),{code:'V2_PRICE_TARGET_MISSING'});
  return {action:'upsertEventOverride',event_id:eventId,template_id:text(m.template_id),override_price:Number(m.to),active_override:true,override_note:'ULTRA_DEEP_V2_MARKET_ALIGNMENT'};
 }
 if(m.type==='UPDATE_VISIBILITY'){
  if(!eventId||typeof m.to!=='boolean') throw Object.assign(new Error('event identity or visibility missing'),{code:'V2_EVENT_ID_MISSING'});
  return {action:'updateEvent',event_id:eventId,active_on_web:m.to===true,visibility_lock_reason:text(m.visibility_lock_reason||'OWNER_MONTHLY_DEMAND_PRUNE'),visibility_changed_by:'OWNER_MONTHLY_RECONCILIATION',visibility_source_evidence:'ULTRA_DEEP_EXTERNAL_DEMAND_REQUALIFICATION',note:'ULTRA_DEEP_V2_EXTERNAL_DEMAND_REQUALIFICATION'};
 }
 if(['UPDATE_DATE','UPDATE_VENUE','UPDATE_POSTER'].includes(m.type)){
  if(!eventId) throw Object.assign(new Error('event identity missing'),{code:'V2_EVENT_ID_MISSING'});
  const a={action:'updateEvent',event_id:eventId,note:'ULTRA_DEEP_V2_VERIFIED_METADATA'};
  if(m.type==='UPDATE_DATE')a.event_date=text(m.to);
  if(m.type==='UPDATE_VENUE')a.venue=text(m.to);
  if(m.type==='UPDATE_POSTER')a.poster_url=text(m.to);
  if(m.type==='UPDATE_VENUE'||m.type==='UPDATE_POSTER')a.scanner_write_fence={version:ScannerFence.VERSION,field:m.type==='UPDATE_VENUE'?'venue':'poster_url',expected_title:text(decision.title),expected_date:text(decision.event_date),expected_value:text(m.from)};
  return a;
 }
 if(m.type==='CREATE_EVENT') return {action:'createEvent',event_name:text(decision.title),event_date:text(decision.event_date),venue:text(decision.verified_venue||decision.venue),poster_url:text(m.poster_url),active_on_web:true,__v2_create_price:Number(m.price)};
 throw Object.assign(new Error('unsupported V2 mutation '+text(m.type)),{code:'V2_MUTATION_UNSUPPORTED'});
}
function compile(plan={}){
 const byKey=new Map((plan.decisions||[]).map(d=>[text(d.event_key),d]));const actions=[];
 for(const m of plan.mutations||[]){const d=byKey.get(text(m.event_key));if(!d)throw Object.assign(new Error('decision missing'),{code:'V2_DECISION_MISSING'});actions.push({event_key:text(m.event_key),mutation:m,decision:d,admin:mapMutation(m,d)});}
 return {version:VERSION,status:'COMPILED',action_count:actions.length,actions,production_writes:0};
}
function exactMatch(action,rb={}){
 const e=rb.event||{},a=action.admin||{},m=action.mutation||{};
 if(m.type!=='CREATE_EVENT'&&(!text(a.event_id)||text(e.event_id)!==text(a.event_id)))return false;
 if(m.type==='UPDATE_DATE')return !!Production.date(a.event_date)&&Production.date(e.event_date)===Production.date(a.event_date);
 if(m.type==='UPDATE_VENUE')return !!Production.norm(a.venue)&&Production.norm(e.venue)===Production.norm(a.venue);
 if(m.type==='UPDATE_POSTER')return !!text(a.poster_url)&&text(e.poster_image_url||e.poster_url)===text(a.poster_url);
 if(m.type==='UPDATE_VISIBILITY')return typeof e.active_on_web==='boolean'&&typeof a.active_on_web==='boolean'&&e.active_on_web===a.active_on_web;
 if(m.type==='UPDATE_PRICE'){
  if(!text(a.template_id)||!text(m.package_type)||!positivePrice(a.override_price)||!Array.isArray(rb.packages))return false;
  const rows=rb.packages.filter(p=>p&&text(p.event_id)===text(a.event_id)&&Production.packageTemplateId(p.package_id)===text(a.template_id));
  if(rows.length!==1)return false;
  const row=rows[0];
  return (!text(row.template_id)||text(row.template_id)===text(a.template_id))&&text(row.package_type).toUpperCase()===text(m.package_type).toUpperCase()&&positivePrice(row.price)&&Number(row.price)===Number(a.override_price);
 }
 if(m.type==='CREATE_EVENT')return !!text(e.event_id)&&Production.norm(e.event_name)===Production.norm(a.event_name)&&Production.date(e.event_date)===Production.date(a.event_date)&&text(e.poster_image_url||e.poster_url)===text(a.poster_url);
 return false;
}
async function execute(plan={},options={}){
 let compiled;
 const zero={production_writes:0,verified_writes:0,attempted_writes:0,unknown_write_outcomes:0};
 try{compiled=compile(plan);}catch(err){throw Object.assign(new Error('invalid governed V2 plan'),{code:err&&err.code||'V2_COMPILE_FAILED',write_footprint:zero});}
 if(options.executeWrites!==true)return {...compiled,status:'READ_ONLY_COMPILED'};
 // Validate the entire writer batch before the first dispatch. Scanner price updates
 // have no authenticated owner price receipt yet; they must stay review-only.
 if(compiled.actions.some(x=>x.mutation.type==='CREATE_EVENT'))throw Object.assign(new Error('V2 create requires separate package-aware plan'),{code:'V2_CREATE_PLAN_REQUIRED',write_footprint:zero});
 if(compiled.actions.some(x=>x.mutation.type==='UPDATE_PRICE'))throw Object.assign(new Error('scanner price update requires native owner approval receipt'),{code:'V2_OWNER_PRICE_APPROVAL_REQUIRED',write_footprint:zero});
 const env=options.env||process.env,fetchImpl=options.fetchImpl||global.fetch,receipts=[];let writes=0,verified=0,attempted=0;
 const result=(status,blockers=[])=>({version:VERSION,status,production_writes:writes,verified_writes:verified,attempted_writes:attempted,unknown_write_outcomes:attempted-writes,receipts,blockers});
 for(const x of compiled.actions){
  let accepted=false;
  try{
   const response=await Production.postAdmin(x.admin,{env,fetchImpl:(...args)=>{attempted++;return fetchImpl(...args);}});
   if(response.ok!==true)throw new Error('admin write receipt missing');
   writes++;accepted=true;
   let rb={event:{},packages:[]};
   for(let i=0;i<5;i++){const snap=await Production.freshSnapshot(env,fetchImpl);rb=Production.readbackForEvent(snap,x.admin.event_id,x.decision.title,x.decision.event_date);if(exactMatch(x,rb))break;if(i<4)await new Promise(r=>setTimeout(r,650));}
   const ok=exactMatch(x,rb);receipts.push({event_key:x.event_key,type:x.mutation.type,ok,readback:rb});if(!ok)return result('READBACK_FAILED',['EXACT_READBACK_MISMATCH']);
   verified++;
  }catch(err){
   if(!accepted&&ScannerFence.definitelyRejected(err&&err.body,err&&err.httpStatus)){
    attempted--;
    receipts.push({event_key:x.event_key,type:x.mutation.type,ok:false,error_code:err.body.error_code,mutation_outcome:'rejected-before-dispatch'});
    return result('WRITE_BLOCKED',[err.body.error_code]);
   }
   // Acceptance and dispatch counts survive readback/transport failures. Do not
   // propagate provider bodies or continue with later protected writes.
   const error_code=accepted?'V2_READBACK_FAILED':'V2_ADMIN_WRITE_FAILED';
   receipts.push({event_key:x.event_key,type:x.mutation.type,ok:false,error_code});
   return result(accepted?'READBACK_FAILED':'WRITE_FAILED',[error_code]);
  }
 }
 return result('COMPLETE');
}
const KK_CATALOG=Object.freeze({
 'TPL-VIVO-X300-PRO-PHONE':['VIVO_X300_PRO','phone_only','NONE'],
 'TPL-ZEISS-2-35X-LENS':['NONE','lens_only','ZEISS_2_35X'],
 'TPL-VIVO-X300-PRO-BUNDLE':['VIVO_X300_PRO','phone_lens_bundle','ZEISS_2_35X'],
 'TPL-VIVO-X500-PRO-MAX-PHONE':['VIVO_X500_PRO_MAX','phone_only','NONE'],
 'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM':['VIVO_X500_PRO_MAX','phone_lens_bundle','ZEISS_2_35X'],
 'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM':['VIVO_X500_PRO_MAX','phone_lens_bundle','ZEISS_400MM']
});
function exactCatalogQuotes(decision,mutation,active){
 const fail=()=>{throw Object.assign(new Error('complete approved event-scoped package quotes required'),{code:'V2_CREATE_PACKAGE_IDENTITY_REQUIRED'});};
 const q=mutation.package_quotes;
 if(!q||q.approved!==true||mutation.price_basis!=='OWNER_APPROVED_PACKAGE_QUOTES'||!text(decision.event_key)||text(q.event_key)!==text(decision.event_key)||text(q.event_date)!==text(decision.event_date)||!Array.isArray(q.prices))fail();
 const ids=Object.keys(KK_CATALOG),seen=new Set();
 if(active.length!==ids.length)fail();
 for(const row of active){
  const id=text(row.template_id||row.package_id),spec=KK_CATALOG[id];
  if(row.active!==true||!spec||seen.has(id)||text(row.model_group)!==spec[0]||text(row.package_type).toLowerCase()!==spec[1]||text(row.lens_group)!==spec[2])fail();
  seen.add(id);
 }
 const visible=ids.filter(id=>KK_CATALOG[id][1]!=='lens_only'),quotes=new Map();
 if(q.prices.length!==visible.length)fail();
 for(const row of q.prices){
  if(!row||!visible.includes(text(row.template_id))||quotes.has(text(row.template_id))||!positivePrice(row.price))fail();
  quotes.set(text(row.template_id),Number(row.price));
 }
 const lens=active.find(row=>text(row.template_id)==='TPL-ZEISS-2-35X-LENS');
 if(!lens||!positivePrice(lens.standard_price))fail();
 return ids.map(id=>({template_id:id,override_price:quotes.has(id)?quotes.get(id):Number(lens.standard_price),active_override:quotes.has(id),override_note:quotes.has(id)?'OWNER_APPROVED_EVENT_PACKAGE_QUOTE':'LENS_ONLY_HIDDEN_STORE_BASELINE'}));
}
function createPlan(decision={},mutation={},packageTemplates=[]){
 const active=(Array.isArray(packageTemplates)?packageTemplates:[]).filter(p=>p&&p.active!==false);
 if(active.length>3||mutation.package_quotes!==undefined){
  const prices=exactCatalogQuotes(decision,mutation,active);
  return {status:'READY_FOR_GOVERNED_ADMIN_CREATE',admin_action:'createEvent',admin_payload:{action:'createEvent',event_name:text(decision.title),event_date:text(decision.event_date),venue:text(decision.verified_venue),poster_url:text(mutation.poster_url),status:'open',active_on_web:true,note:'ULTRA_DEEP_V2_OWNER_APPROVED_PACKAGE_CREATE',event_price_overrides:prices},duplicate_guard_required:true,exact_storefront_readback_required:true,pricing_status:mutation.price_basis,needs_price_recheck:false};
 }
 const groups={phone:active.filter(p=>text(p.package_type).toLowerCase()==='phone_only'),lens:active.filter(p=>text(p.package_type).toLowerCase()==='lens_only'),bundle:active.filter(p=>text(p.package_type).toLowerCase()==='phone_lens_bundle')};
 const ids=Object.fromEntries(Object.entries(groups).map(([key,rows])=>[key,rows.length===1?text(rows[0].template_id||rows[0].package_id):'']));
 // Legacy 3-template create cannot safely infer per-model/lens quotes in a multi-template catalogue.
 if(active.length!==3||Object.values(groups).some(rows=>rows.length!==1)||Object.values(ids).some(id=>!id)||new Set(Object.values(ids)).size!==3||!positivePrice(mutation.price)||!positivePrice(groups.lens[0]?.standard_price))throw Object.assign(new Error('package template/price unavailable or ambiguous'),{code:'V2_CREATE_PACKAGE_IDENTITY_REQUIRED'});
 const price=Number(mutation.price),lens=Number(groups.lens[0].standard_price);
 const payload={action:'createEvent',event_name:text(decision.title),event_date:text(decision.event_date),venue:text(decision.verified_venue),poster_url:text(mutation.poster_url),status:'open',active_on_web:true,note:'ULTRA_DEEP_V2_VERIFIED_CREATE',event_price_overrides:[
  {template_id:ids.phone,override_price:price,active_override:true,override_note:'ULTRA_DEEP_V2_APPROVED_PRICE'},
  {template_id:ids.lens,override_price:lens,active_override:false,override_note:'LENS_ONLY_HIDDEN_STORE_BASELINE'},
  {template_id:ids.bundle,override_price:price+lens,active_override:true,override_note:'ULTRA_DEEP_V2_APPROVED_PRICE_PLUS_LENS'}]};
 const plan={status:'READY_FOR_GOVERNED_ADMIN_CREATE',admin_action:'createEvent',admin_payload:payload,duplicate_guard_required:true,exact_storefront_readback_required:true,pricing_status:text(mutation.price_basis),needs_price_recheck:false};
 Promotion.assertReady?Promotion.assertReady(plan):null;return plan;
}
async function executeCreate(decision,mutation,options={}){
 const env=options.env||process.env,fetchImpl=options.fetchImpl||global.fetch;
 let plan;
 try{plan=createPlan(decision,mutation,options.packageTemplates||[]);}
 catch(err){err.write_footprint={production_writes:0,verified_writes:0,attempted_writes:0,unknown_write_outcomes:0};throw err;}
 return Executor.execute(plan,{env,fetchImpl,correlationId:text(options.correlationId),readbackFn:args=>Production.storefrontReadback({...args,env,fetchImpl})});
}
module.exports={VERSION,mapMutation,compile,exactMatch,createPlan,executeCreate,execute};
