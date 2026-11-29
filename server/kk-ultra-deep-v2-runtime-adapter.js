'use strict';
const Production=require('./kk-ultra-deep-production-runtime.js');
const Pricing=require('./kk-ultra-deep-competitor-price-scanner.js');
const PriceReview=require('./kk-ultra-deep-owner-price-review.js');
const VisibilityGuard=require('./event-visibility-owner-guard.js');
const MAX_QUOTE_READ_AGE_MS=24*60*60*1000;
const Rent=require('./kk-ultra-deep-rentability-score.js');
const V2=require('./kk-ultra-deep-full-loop-v2.js');
const Requal=require('./kk-ultra-deep-storefront-requalification.js');
const VERSION='KK_ULTRA_DEEP_V2_RUNTIME_ADAPTER_V3';
function text(v){return String(v==null?'':v).trim();}
function statusActive(v){return !['cancelled','canceled','no_show'].includes(text(v).toLowerCase());}
function bookingCountForEvent(snapshot,eventId){return (snapshot.bookings||[]).filter(b=>statusActive(b.booking_status)&&text(b.event_id)===text(eventId)).length;}
function availableOnDate(snapshot,eventDate){
 const cap=Production.phoneInventoryCapacity(snapshot);const counts=Production.bookingCountByDate(snapshot);return Math.max(0,cap-Number(counts.get(String(eventDate||'').slice(0,10))||0));
}
function matchForV2(candidate,events=[]){
 const requested=Production.candidateCanonicalId(candidate);
 if(requested){
  const rows=events.filter(e=>text(e.event_id)===requested);
  if(rows.length!==1)return {match:null,ambiguous:true,candidates:[],reason:'CANONICAL_ID_MISSING_OR_DUPLICATE'};
  const e=rows[0];
  const sameDay=Production.date(e.event_date)===Production.date(candidate.event_date);
  const sameTitle=Production.norm(e.event_name)===Production.norm(candidate.title);
  if(!sameTitle||(!sameDay&&candidate.date_change_verified!==true))return {match:null,ambiguous:true,candidates:[],reason:'CANONICAL_IDENTITY_CONFLICT'};
  return {match:{event:e,score:1,reason:'EXPLICIT_CANONICAL_ID'},ambiguous:false,candidates:[]};
 }
 const direct=Production.matchExisting(candidate,events);
 if(direct.ambiguous)return direct;
 if(direct.match){
  if(direct.match.reason==='DATE_VENUE_TITLE_OVERLAP')return {...direct,match:null,ambiguous:true,reason:'FUZZY_IDENTITY_REVIEW_REQUIRED'};
  return direct;
 }
 const sameTitle=events.filter(e=>Production.norm(e.event_name)===Production.norm(candidate.title));
 if(sameTitle.length)return {match:null,ambiguous:true,reason:'SAME_TITLE_OTHER_DATE_REVIEW_REQUIRED',candidates:sameTitle.slice(0,3).map(event=>({event,score:.9,reason:'EXACT_NAME_AMBIGUOUS_DATE'}))};
 return direct;
}
function commercialByKey(commercial={}){return new Map((commercial.candidates||[]).map(x=>[text(x.event_key),x]));}
function posterFor(row={}){const p=row.poster&&row.poster.selected;return p&&p.verified===true?p:null;}
function competitorPrices(row={}){return row.pricing&&Array.isArray(row.pricing.evidence)?row.pricing.evidence:[];}
function signalValue(candidate,key,fallback=null){const v=candidate&&candidate[key];if(typeof v!=='number'&&!(typeof v==='string'&&v.trim()))return fallback;const n=Number(v);return Number.isFinite(n)?n:fallback;}
function averagePresent(values=[]){const xs=values.filter(v=>v!==null&&v!==undefined&&Number.isFinite(Number(v))).map(Number);return xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;}
function competitorActivity(count){const n=Math.max(0,Number(count)||0);return n>=4?100:n===3?90:n===2?75:n===1?45:null;}
function canonicalPackageType(v){
 const t=text(v).toUpperCase();
 return ['PHONE_LENS','PHONE_LENS_BUNDLE','BUNDLE'].includes(t)?'PHONE_LENS_BUNDLE':t==='PHONE'?'PHONE_ONLY':t;
}
function verifiedScopeRows(candidate={},target={},rows=[]){
 const key=text(candidate.event_key||candidate.candidate_id),day=text(candidate.event_date),id=text(target.template_id||Production.packageTemplateId(target.package_id));
 const type=canonicalPackageType(target.package_type);
 if(!key||!day||!id||!['PHONE_ONLY','PHONE_LENS_BUNDLE'].includes(type))return [];
 const shops=new Map();
 for(const row of rows){
  if(!row||row.exact_event!==true||text(row.event_key)!==key||text(row.event_date)!==day||text(row.template_id)!==id||canonicalPackageType(row.package_type)!==type)continue;
  const shop=text(row.competitor_id).toLowerCase();
  const price=(typeof row.price==='number'||(typeof row.price==='string'&&row.price.trim()))?Number(row.price):NaN;
  const post=Pricing.postIdentity(row.source_url);
  const age=Date.now()-Date.parse(row.observed_at);
  if(!shop||!Number.isFinite(price)||price<=0||!post||post.shop!==shop||post.id!==text(row.source_post_id)||row.source_verified!==true||row.source_kind!=='X_POST_METADATA'||!/^([a-f0-9]{64})$/.test(text(row.source_body_sha256))||!Number.isFinite(age)||age<0||age>MAX_QUOTE_READ_AGE_MS)continue;
  if(!shops.has(shop))shops.set(shop,{row,price,conflict:false});
  else if(shops.get(shop).price!==price)shops.get(shop).conflict=true;
 }
 return [...shops.values()].filter(x=>!x.conflict).map(x=>x.row);
}
function scopedPriceEvidence(candidate={},target={},rows=[]){const valid=verifiedScopeRows(candidate,target,rows);return valid.length>=3?valid:[];}
function normalizeCandidate(candidate,snapshot,commercialRow={},approvedPriceQuote=null){
 const events=Production.snapshotEvents(snapshot),match=matchForV2(candidate,events),existing=match.match&&match.match.event||null;
 const available=availableOnDate(snapshot,candidate.event_date);
 const dateBookings=Production.bookingCountByDate(snapshot);
 const priceLocked=Number(dateBookings.get(Production.date(candidate.event_date))||0)>0||!!(existing&&Number(dateBookings.get(Production.date(existing.event_date))||0)>0);
 const exact=competitorPrices(commercialRow);
 const history=!existing?VisibilityGuard.evaluateCreateAgainstHistory(snapshot,{event_name:candidate.title,event_date:candidate.event_date,venue:candidate.venue}):{ok:true};
 const hidden=existing?(existing.active_on_web===false||existing.tombstone_locked===true||text(existing.history_state).toUpperCase()==='LOCKED'):history.ok!==true;
 const verifiedRowsByTemplate=Object.fromEntries(PriceReview.VISIBLE_TEMPLATES.map(template_id=>[template_id,verifiedScopeRows(candidate,{template_id,package_type:template_id.endsWith('-PHONE')?'phone_only':'phone_lens_bundle'},exact)]));
 const pricingReview=PriceReview.buildReview({candidate,snapshot,existing,verifiedRowsByTemplate,priceLocked,hidden,identityHold:match.ambiguous===true});
 const competitorCount=new Set(Object.values(verifiedRowsByTemplate).flat().map(x=>text(x.competitor_id).toLowerCase()).filter(Boolean)).size;
 const legacyRental=signalValue(candidate,'rental_intent',signalValue(candidate,'rental_fit_score',null));
 const normalizedLegacyRental=legacyRental===null?null:(legacyRental<=10?legacyRental*10:legacyRental);
 const fandom=signalValue(candidate,'fandom_strength',null);
 const scoring={
   competitor_rental_activity:signalValue(candidate,'competitor_rental_activity',competitorActivity(competitorCount)),
   social_engagement:signalValue(candidate,'social_engagement',signalValue(candidate,'social_demand',null)),
   ticket_demand:signalValue(candidate,'ticket_demand',candidate.sold_out_or_added_round===true?100:null),
   fandom_photo_intent:signalValue(candidate,'fandom_photo_intent',averagePresent([fandom,normalizedLegacyRental])),
   venue_capture_value:signalValue(candidate,'venue_capture_value',signalValue(candidate,'event_quality',null)),
   historical_market_rental:signalValue(candidate,'historical_market_rental',signalValue(candidate,'historical_rental_activity',null)),
   available_inventory:available,
   expected_rental_price:commercialRow.pricing&&commercialRow.pricing.proposal&&commercialRow.pricing.proposal.proposed_reference_price||0,
   market_conversion_probability:signalValue(candidate,'market_conversion_probability',0),

   // Explicitly carried only so the scorer can prove they are ignored.
   booking_count:existing?bookingCountForEvent(snapshot,existing.event_id):0,
   kk_booking_count:signalValue(candidate,'kk_booking_count',null),
   kk_waitlist_count:signalValue(candidate,'kk_waitlist_count',null),
   kk_inquiry_count:signalValue(candidate,'kk_inquiry_count',null),
   kk_revenue:signalValue(candidate,'kk_revenue',null)
 };
 const qualification=existing?{decision:'EXISTING_CANONICAL_MAINTENANCE',production_writes:0,internal_business_signals_affect_score:false}:Rent.qualify(scoring);
 const requalification=existing?Requal.requalify({
   external_scoring:scoring,
   active_booking_count:bookingCountForEvent(snapshot,existing.event_id),
   available_inventory:available,
   owner_keep:candidate.owner_keep===true||existing.owner_keep===true||text(existing.history_reason).toUpperCase().startsWith('OWNER_KEEP'),
   owner_hidden:existing.owner_hidden===true,
   tombstone_locked:existing.tombstone_locked===true,
   history_state:text(existing.history_state),
   active_on_web:existing.active_on_web!==false,
   owner_monthly_reconciliation_apply:candidate.owner_monthly_reconciliation_apply===true,
   visibility_lock_reason:'OWNER_MONTHLY_DEMAND_PRUNE'
 }):null;
 const poster=posterFor(commercialRow);
 const proposal=commercialRow.pricing&&commercialRow.pricing.proposal||{};
 const priceTargets=existing?(existing.packages||[]).filter(p=>p.active_override===true&&['available','full'].includes(text(p.package_status).toLowerCase())).map(p=>({package_type:text(p.package_type).toUpperCase(),template_id:text(p.template_id||Production.packageTemplateId(p.package_id)),current_price:Number(p.price)||null,competitor_prices:scopedPriceEvidence(candidate,p,exact)})):[];
 return {
  event_key:text(candidate.event_key||candidate.candidate_id),title:text(candidate.title),event_date:text(candidate.event_date),verified_venue:text(candidate.venue),
  exists_in_canonical:!!existing,canonical_event_id:existing&&text(existing.event_id)||null,
  owner_hidden:hidden,owner_history_reason:history.ok===false?history.code:null,tombstone_locked:existing&&existing.tombstone_locked===true,history_state:existing&&text(existing.history_state)||'',
  booking_count:existing?bookingCountForEvent(snapshot,existing.event_id):0,
  price_locked_by_date:priceLocked,owner_price_review_only:true,pricing_review:pricingReview,identity_hold:match.ambiguous===true,identity_hold_reason:match.reason||'AMBIGUOUS_CANONICAL_IDENTITY',
  current_price:existing&&existing.packages&&existing.packages.length===1?Number(existing.packages[0].price)||null:null,
  price_targets:priceTargets,competitor_prices:existing?[]:exact,requires_package_quotes:(snapshot.packages||[]).filter(p=>p&&p.active!==false).length>3,approved_package_quotes:null,caller_quote_requires_native_receipt:!!approvedPriceQuote,current_date:existing&&text(existing.event_date)||'',verified_date:text(candidate.event_date),date_change_verified:!!existing&&text(existing.event_date)!==text(candidate.event_date),
  current_venue:existing&&text(existing.venue)||'',verified_venue:text(candidate.venue),venue_change_verified:!!existing&&!!text(candidate.venue)&&text(existing.venue)!==text(candidate.venue),
  current_poster_url:existing&&text(existing.poster_image_url)||'',latest_official_poster_url:poster&&text(poster.image_url)||'',latest_official_poster_verified:!!poster,
  exact_event_verified:true,governed_fallback_price:proposal.proposal_available?Number(proposal.proposed_reference_price)||null:null,
  rentability:qualification,storefront_requalification:requalification,external_scoring:scoring,available_inventory:available
 };
}
function buildReadOnlyPlan({month,candidates=[],snapshot={},commercial={},approvedPackageQuotes=[]}={}){
 const byKey=commercialByKey(commercial);
 const normalized=candidates.map(c=>{
  const key=text(c.event_key||c.candidate_id),matches=(Array.isArray(approvedPackageQuotes)?approvedPackageQuotes:[]).filter(q=>q&&text(q.event_key)===key&&text(q.event_date)===text(c.event_date));
  return normalizeCandidate(c,snapshot,byKey.get(key)||{},matches.length===1?matches[0]:null);
 });
 // Existing canonical events remain eligible for maintenance. New candidates must pass the external-demand publish gate.
 const selected=normalized.filter(c=>c.identity_hold||c.owner_hidden||c.price_locked_by_date||c.exists_in_canonical||c.rentability.decision==='FULL_LOOP');
 const excluded=normalized.filter(c=>!selected.includes(c)).map(c=>({
   event_key:c.event_key,title:c.title,decision:c.rentability.decision,
   score:c.rentability.rentability&&c.rentability.rentability.total,
   tier:c.rentability.rentability&&c.rentability.rentability.tier,
   signal_coverage:c.rentability.signal_coverage||null
 }));
 const plan=V2.buildPlan({month,candidates:selected});
 const unresolved=excluded.filter(x=>x.decision==='VERIFY_MORE');
 if(unresolved.length){plan.status='HOLD';plan.blockers=['EXTERNAL_DEMAND_EVIDENCE_INCOMPLETE'];}
 return {
   version:VERSION,status:plan.status,normalized_count:normalized.length,selected_count:selected.length,excluded_count:excluded.length,
   external_demand_publish_gate:{publish_threshold:Rent.DEFAULT_THRESHOLDS.publish,priority_threshold:Rent.DEFAULT_THRESHOLDS.priority,watch_threshold:Rent.DEFAULT_THRESHOLDS.watch,internal_business_signals_affect_score:false},
   excluded,unresolved_candidate_count:unresolved.length,
   pricing_reviews:normalized.map(c=>c.pricing_review),
   storefront_requalification:Requal.report(normalized.filter(c=>c.exists_in_canonical)),
   plan,production_writes:0
 };
}
module.exports={VERSION,statusActive,bookingCountForEvent,availableOnDate,matchForV2,canonicalPackageType,verifiedScopeRows,scopedPriceEvidence,normalizeCandidate,buildReadOnlyPlan};
