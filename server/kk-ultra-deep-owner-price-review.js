'use strict';
// Owner pricing review is intentionally read-only. Reference presets are not an approval receipt.
const VERSION='KK_ULTRA_DEEP_OWNER_PRICE_REVIEW_V1';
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
function buildReview({candidate={},snapshot={},existing=null,verifiedRowsByTemplate={},priceLocked=false,hidden=false,identityHold=false}={}){
 const profiles=dayProfiles(candidate.event_date);
 const templates=Array.isArray(snapshot.packages)?snapshot.packages:[];
 const current=existing&&Array.isArray(existing.packages)?existing.packages:[];
 const rows=VISIBLE_TEMPLATES.map((template_id,i)=>{
  const catalogue=templates.filter(p=>p&&p.active===true&&text(p.template_id)===template_id);
  const matches=current.filter(p=>p&&text(p.template_id)===template_id);
  const currentRow=matches.length===1?matches[0]:null;
  const allowedCatalogue=catalogue.length===1;
  const market=(Array.isArray(verifiedRowsByTemplate[template_id])?verifiedRowsByTemplate[template_id]:[]).filter(p=>p&&money(p.price));
  const prices=market.map(p=>Number(p.price)).sort((a,b)=>a-b);
  const certified=prices.length>=3;
  const references=profiles.map(profile=>({profile,price:REFERENCE_PRESETS[profile][i],net:net(REFERENCE_PRESETS[profile][i]),authority:'REFERENCE_ONLY'}));
  const recommendation=certified?net(median(prices)):null;
  const status=identityHold?'IDENTITY_REVIEW_REQUIRED':hidden?'OWNER_HIDDEN_PROTECTED':priceLocked?'BOOKED_DATE_PRICE_LOCKED':!allowedCatalogue?'CATALOGUE_IDENTITY_UNVERIFIED':existing&&(!currentRow||currentRow.active_override!==true||!['available','full'].includes(text(currentRow.package_status).toLowerCase()))?'PACKAGE_NOT_ACTIVE':certified?'MARKET_REVIEW_REQUIRED':prices.length?'LIMITED_SAMPLE_REVIEW_REQUIRED':'NO_VERIFIED_COMPARABLE_QUOTE';
  return {template_id,status,current:net(currentRow&&currentRow.price),independent_competitors:prices.length,
   observed_min:prices[0]??null,observed_max:prices.at(-1)??null,market_median:certified?median(prices):null,
   recommendation,reference_presets:references,evidence:market.map(p=>({competitor_id:text(p.competitor_id),source_url:text(p.source_url),observed_at:text(p.observed_at),posted_price:Number(p.price)})),
   owner_approval_required:true,write_allowed:false};
 });
 return {version:VERSION,event_key:text(candidate.event_key||candidate.candidate_id),event_date:text(candidate.event_date),canonical_event_id:text(existing&&existing.event_id),
  status:'OWNER_PRICE_REVIEW_ONLY',comparison_basis:'COMPETITOR_POSTED_PRICE_VS_KK_POSTED_AND_NET',discounts:DISCOUNTS,
  preset_authority:'REFERENCE_ONLY_REQUIRES_CURRENT_OWNER_APPROVAL',rows,production_writes:0};
}
module.exports={VERSION,VISIBLE_TEMPLATES,REFERENCE_PRESETS,DISCOUNTS,dayProfiles,net,buildReview};
