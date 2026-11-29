'use strict';
// Owner pricing review is intentionally read-only. Reference presets are not an approval receipt.
const {createHash}=require('node:crypto');
const Pricing=require('./kk-ultra-deep-competitor-price-scanner.js');
const VERSION='KK_ULTRA_DEEP_OWNER_PRICE_REVIEW_V2';
const VISIBLE_TEMPLATES=Object.freeze([
 'TPL-VIVO-X300-PRO-PHONE','TPL-VIVO-X300-PRO-BUNDLE',
 'TPL-VIVO-X500-PRO-MAX-PHONE','TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM','TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM'
]);
const REFERENCE_PRESETS=Object.freeze({
 WEEKDAY_SHORT:Object.freeze([490,590,690,890,1090]),
 WEEKDAY_LONG:Object.freeze([590,690,890,1090,1290]),
 WEEKEND_FRI_SAT_SUN:Object.freeze([890,1090,1090,1290,1490]),
 WEEKDAY_CINEMA:Object.freeze([490,590,690,790,null])
});
const DISCOUNTS=Object.freeze({new_customer:40,eligible_returning_with_review:100});
function text(v){return String(v==null?'':v).trim();}
function money(v){return (typeof v==='number'||typeof v==='string'&&v.trim())&&Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;}
function net(price){
 const p=money(price);
 return p===null?null:{posted:p,new_customer:Math.max(0,p-DISCOUNTS.new_customer),eligible_returning_with_review:Math.max(0,p-DISCOUNTS.eligible_returning_with_review)};
}
function dayProfiles(value){
 const day=text(value);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return [];
 const date=new Date(day+'T00:00:00Z');if(Number.isNaN(date.getTime())||date.toISOString().slice(0,10)!==day)return [];
 return [0,5,6].includes(date.getUTCDay())?['WEEKEND_FRI_SAT_SUN']:['WEEKDAY_SHORT','WEEKDAY_LONG','WEEKDAY_CINEMA'];
}
function median(xs){const i=Math.floor(xs.length/2);return xs.length?(xs.length%2?xs[i]:(xs[i-1]+xs[i])/2):null;}
const PRICE_EVIDENCE_AGE=24*60*60*1000;
function exactTemplate(row,id){
 const expectedModel=id.includes('X300')?'VIVO_X300_PRO':'VIVO_X500_PRO_MAX';
 const phone=id.endsWith('-PHONE');
 const lens=phone?'NONE':id.endsWith('-400MM')?'ZEISS_400MM':'ZEISS_2_35X';
 return row&&row.active===true&&text(row.template_id)===id&&text(row.model_group)===expectedModel&&text(row.package_type).toLowerCase()===(phone?'phone_only':'phone_lens_bundle')&&text(row.lens_group)===lens;
}
function scopedEvidence(rows,candidate,id,now){
 const sellers=new Map(),conflict=new Set();
 for(const row of Array.isArray(rows)?rows:[]){
  if(!row||!money(row.price)||row.source_verified!==true||row.source_kind!=='X_POST_METADATA'||row.exact_event!==true||
    text(row.event_key)!==text(candidate.event_key||candidate.candidate_id)||text(row.event_date)!==text(candidate.event_date)||text(row.template_id)!==id)continue;
  const type=text(row.package_type).toUpperCase();
  if(id.endsWith('-PHONE')?!['PHONE_ONLY','PHONE'].includes(type):!['PHONE_LENS','PHONE_LENS_BUNDLE','BUNDLE'].includes(type))continue;
  const post=Pricing.postIdentity(row.source_url),age=now-Date.parse(row.observed_at);
  if(!post||post.shop!==text(row.competitor_id).toLowerCase()||post.id!==text(row.source_post_id)||!(/^[a-f0-9]{64}$/).test(text(row.source_body_sha256))||!Number.isFinite(age)||age<0||age>PRICE_EVIDENCE_AGE)continue;
  if(sellers.has(post.shop)&&Number(sellers.get(post.shop).price)!==Number(row.price))conflict.add(post.shop);
  // Prefer newest evidence for an unchanged quote; deterministic tie-break.
  const prior=sellers.get(post.shop);
  if(!prior||Date.parse(row.observed_at)>Date.parse(prior.observed_at)||(row.observed_at===prior.observed_at&&text(row.source_url)<text(prior.source_url)))sellers.set(post.shop,row);
 }
 return [...sellers.entries()].filter(([shop])=>!conflict.has(shop)).sort((a,b)=>a[0].localeCompare(b[0])).map(([,row])=>row);
}
function draftApproval(candidate,existing,rows){
 const event_key=text(candidate.event_key||candidate.candidate_id),event_date=text(candidate.event_date),title=text(candidate.title),venue=text(candidate.venue);
 if(!event_key||!dayProfiles(event_date).length||!title||!venue)return null;
 const event_id=text(existing&&existing.event_id);
 if(existing&&(!event_id||text(existing.event_date)!==event_date))return null;
 const eligible=rows.filter(row=>row.status==='MARKET_REVIEW_REQUIRED'&&row.recommendation&&(!existing||row.current&&row.current.posted!==row.recommendation.posted));
 // A new event needs every visible package. Existing X300 changes are not
 // included in this review-only proposal without a separate explicit scope.
 const selected=existing?eligible.filter(row=>row.template_id.includes('X500')):eligible;
 if(!selected.length||(!existing&&selected.length!==VISIBLE_TEMPLATES.length))return null;
 const prices=selected.map(row=>({template_id:row.template_id,expected_current_price:row.current?.posted??null,proposed_price:row.recommendation.posted,evidence:row.evidence}));
 const expiry=Math.min(...prices.flatMap(row=>row.evidence.map(e=>Date.parse(e.observed_at)+PRICE_EVIDENCE_AGE)));
 if(!Number.isFinite(expiry))return null;
 const payload={version:'KK_OWNER_PRICE_APPROVAL_DRAFT_V1',operation:existing?'REVIEW_EXISTING_X500_QUOTES':'REVIEW_NEW_EVENT_ALL_VISIBLE_QUOTES',event_key,event_id,event_date,title,venue,discounts:DISCOUNTS,prices,expires_at:new Date(expiry).toISOString()};
 return {...payload,request_digest:createHash('sha256').update(JSON.stringify(payload)).digest('hex'),status:'PENDING_OWNER_REVIEW',native_approval_verified:false,write_allowed:false};
}
function buildReview({candidate={},snapshot={},existing=null,verifiedRowsByTemplate={},priceLocked=false,hidden=false,identityHold=false,now=Date.now()}={}){
 const profiles=dayProfiles(candidate.event_date);
 const templates=Array.isArray(snapshot.packages)?snapshot.packages:[];
 const current=existing&&Array.isArray(existing.packages)?existing.packages:[];
 const rows=VISIBLE_TEMPLATES.map((template_id,i)=>{
  const catalogue=templates.filter(p=>p&&p.active===true&&text(p.template_id)===template_id);
  const matches=current.filter(p=>p&&text(p.template_id)===template_id);
  const currentRow=matches.length===1&&text(matches[0].package_id)===text(existing&&existing.event_id)+'-'+template_id?matches[0]:null;
  const allowedCatalogue=catalogue.length===1&&exactTemplate(catalogue[0],template_id);
  const market=scopedEvidence(verifiedRowsByTemplate[template_id],candidate,template_id,now);
  const prices=market.map(p=>Number(p.price)).sort((a,b)=>a-b);
  const certified=prices.length>=3;
  const references=profiles.map(profile=>({profile,price:REFERENCE_PRESETS[profile][i],net:net(REFERENCE_PRESETS[profile][i]),authority:'REFERENCE_ONLY'}));
  const status=identityHold?'IDENTITY_REVIEW_REQUIRED':hidden?'OWNER_HIDDEN_PROTECTED':priceLocked?'BOOKED_DATE_PRICE_LOCKED':!allowedCatalogue?'CATALOGUE_IDENTITY_UNVERIFIED':existing&&(!currentRow||currentRow.active_override!==true||!['available','full'].includes(text(currentRow.package_status).toLowerCase()))?'PACKAGE_NOT_ACTIVE':certified?'MARKET_REVIEW_REQUIRED':prices.length?'LIMITED_SAMPLE_REVIEW_REQUIRED':'NO_VERIFIED_COMPARABLE_QUOTE';
  const recommendation=status==='MARKET_REVIEW_REQUIRED'?net(median(prices)):null;
  return {template_id,status,current:net(currentRow&&currentRow.price),independent_competitors:prices.length,
   observed_min:prices[0]??null,observed_max:prices.at(-1)??null,market_median:certified?median(prices):null,
   recommendation,reference_presets:references,evidence:market.map(p=>({competitor_id:text(p.competitor_id).toLowerCase(),source_url:Pricing.postIdentity(p.source_url).url,source_post_id:text(p.source_post_id),source_body_sha256:text(p.source_body_sha256),observed_at:text(p.observed_at),posted_price:Number(p.price)})),
   owner_approval_required:true,write_allowed:false};
 });
 return {version:VERSION,event_key:text(candidate.event_key||candidate.candidate_id),event_date:text(candidate.event_date),canonical_event_id:text(existing&&existing.event_id),
  status:'OWNER_PRICE_REVIEW_ONLY',comparison_basis:'COMPETITOR_POSTED_PRICE_VS_KK_POSTED_AND_NET',discounts:DISCOUNTS,
  preset_authority:'REFERENCE_ONLY_REQUIRES_CURRENT_OWNER_APPROVAL',rows,approval_draft:draftApproval(candidate,existing,rows),production_writes:0};
}
module.exports={VERSION,VISIBLE_TEMPLATES,REFERENCE_PRESETS,DISCOUNTS,dayProfiles,net,exactTemplate,scopedEvidence,draftApproval,buildReview};
