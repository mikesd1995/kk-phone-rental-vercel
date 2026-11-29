'use strict';

const VisibilityGuard=require('./event-visibility-owner-guard.js');
const VERSION='KK_VERIFIER_STOREFRONT_PROMOTION_V6_EXACT_MARKET';
const OWNER_REOPEN_INTENT='explicit_owner_reopen';

function text(v){return String(v==null?'':v).trim();}
function isIsoDate(v){const s=text(v);return /^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;}
function https(v){try{const u=new URL(text(v));return u.protocol==='https:'?u.toString():'';}catch(_){return '';}}
function isLensOnlyPriceRow(p={}){
  const type=text(p.package_type).toLowerCase();
  const id=text(p.template_id).toUpperCase();
  return type==='lens_only'||id==='TPL-ZEISS-2-35X-LENS';
}
function isWeekendDate(v){
  if(!isIsoDate(v)) return false;
  const d=new Date(text(v)+'T00:00:00Z').getUTCDay();
  return d===0||d===5||d===6;
}
function publishEligibility(candidate={}){
  const supplied=candidate.publish_eligibility&&typeof candidate.publish_eligibility==='object'?candidate.publish_eligibility:{};
  if(supplied.eligible===true) return Object.assign({status:'ELIGIBLE'},supplied);
  if(supplied.eligible===false) return Object.assign({status:'REJECTED_LOW_RENTAL_FIT'},supplied);
  const n=Number(candidate.rental_fit_score);
  if(Number.isFinite(n)){
    return {
      status:n>=7?'ELIGIBLE':'REJECTED_LOW_RENTAL_FIT',
      eligible:n>=7,
      rental_fit_score:n,
      minimum_publish_score:7
    };
  }
  return {status:'UNSCORED',eligible:null,rental_fit_score:null,minimum_publish_score:7};
}

function preparePromotion(input={}){
  const c=input.candidate||{};
  const blockers=[];
  if(text(c.status)!=='READY_FOR_FINAL_VERIFIER') blockers.push('COMMERCIAL_EVIDENCE_NOT_READY');
  if(!text(c.title)) blockers.push('EVENT_TITLE_REQUIRED');
  if(!isIsoDate(c.event_date)) blockers.push('EVENT_DATE_INVALID');
  if(!text(c.venue)) blockers.push('EVENT_VENUE_REQUIRED');

  const poster=https(c.poster&&c.poster.selected&&c.poster.selected.image_url);
  if(!poster) blockers.push('VERIFIED_POSTER_REQUIRED');

  const eligibility=publishEligibility(c);
  if(eligibility.eligible===false) blockers.push('RENTAL_FIT_BELOW_PUBLISH_THRESHOLD');

  const pricing=c.pricing||{};
  const proposal=pricing.proposal||{};
  const policy=input.final_pricing_policy||{};
  const policyApproved=policy.policy_approved===true&&[
    'KK_APPROVED_BASELINE',
    'KK_ACTIVE_STANDARD_PACKAGE_SOT',
    'KK_RENTAL_FIT_SCORE_FALLBACK',
    'EXACT_EVENT_COMPETITOR_MEDIAN'
  ].includes(text(policy.source));

  const proposalReady=proposal.proposal_available===true&&Number.isFinite(Number(proposal.proposed_reference_price));
  const scoreBridgeAllowed=eligibility.eligible===true&&policyApproved;
  if(!proposalReady&&!scoreBridgeAllowed) blockers.push('PRICING_REFERENCE_REQUIRED');
  if(proposal.auto_final_price===true) blockers.push('AUTO_FINAL_PRICE_PROHIBITED');

  const finalPrices=Array.isArray(input.final_prices)&&input.final_prices.length
    ? input.final_prices
    : (policyApproved&&Array.isArray(policy.final_prices)?policy.final_prices:[]);
  if(!finalPrices.length) blockers.push('FINAL_KK_PRICE_REQUIRED');

  const zeroExactCompetitor=Number(pricing.independent_competitors||0)===0;
  const needsPriceRecheck=policy.needs_price_recheck===true||(isWeekendDate(c.event_date)&&zeroExactCompetitor&&eligibility.eligible===true);
  const pricingStatus=text(policy.pricing_status)||(needsPriceRecheck?'PROVISIONAL_NEEDS_PRICE_RECHECK':'FINAL_PRICE_APPROVED');
  const priceConfidence=text(policy.price_confidence)||(needsPriceRecheck?'PROVISIONAL':'APPROVED');

  const cleanPrices=finalPrices.map(p=>{
    const lensOnly=isLensOnlyPriceRow(p);
    const rawNote=text(p.override_note||'VERIFIER_APPROVED');
    const note=rawNote+(needsPriceRecheck&&!rawNote.includes('PROVISIONAL_NEEDS_PRICE_RECHECK')?'|PROVISIONAL_NEEDS_PRICE_RECHECK':'');
    return {
      template_id:text(p.template_id),
      override_price:Number(p.override_price),
      active_override:lensOnly?false:(p.active_override===false?false:true),
      override_note:note
    };
  });
  if(cleanPrices.some(p=>!p.template_id||!Number.isFinite(p.override_price)||p.override_price<=0)||new Set(cleanPrices.map(p=>p.template_id)).size!==cleanPrices.length) blockers.push('FINAL_KK_PRICE_INVALID');

  if(input.verifier_approved!==true) blockers.push('FINAL_VERIFIER_APPROVAL_REQUIRED');
  const ownerPublishAllowed=input.owner_publish_allowed===true||policyApproved;
  if(!ownerPublishAllowed) blockers.push('OWNER_PUBLISH_POLICY_REQUIRED');

  const existing=input.existing_event||{};
  if(text(existing.event_id)){
    if(existing.active_on_web===false){
      if(text(input.visibility_owner_intent)===OWNER_REOPEN_INTENT) blockers.push('OWNER_REOPEN_REQUIRES_EXISTING_EVENT_UPDATE');
      else blockers.push('OWNER_HIDDEN_REOPEN_PROHIBITED');
    }else{
      blockers.push('EXISTING_EVENT_RECONCILE_REQUIRED');
    }
  }

  const historyRows=Array.isArray(input.visibility_locks)?input.visibility_locks:
    (Array.isArray(input.visibility_history)?input.visibility_history:[]);
  const historyCheck=VisibilityGuard.evaluateCreateAgainstHistory({visibility_locks:historyRows},{
    event_name:text(c.title),event_date:text(c.event_date),venue:text(c.venue)
  });
  if(!historyCheck.ok){
    if(historyCheck.code==='EVENT_VISIBILITY_TOMBSTONE_LOCKED') blockers.push('OWNER_HIDDEN_RECREATE_PROHIBITED');
    else blockers.push('HISTORICAL_EVENT_RECREATE_PROHIBITED');
  }

  const baseNote=text(input.note||'Verifier-approved discovery promotion');
  const pricingNote=needsPriceRecheck?'PRICING=PROVISIONAL_NEEDS_PRICE_RECHECK':'PRICING='+pricingStatus;
  const payload=blockers.length?null:{
    action:'createEvent',
    event_name:text(c.title),
    event_date:text(c.event_date),
    venue:text(c.venue),
    poster_url:poster,
    status:'open',
    active_on_web:true,
    note:[baseNote,pricingNote].filter(Boolean).join(' | '),
    event_price_overrides:cleanPrices
  };

  return {
    schema_version:VERSION,
    status:blockers.length?'HOLD_FOR_FINAL_PROMOTION':'READY_FOR_GOVERNED_ADMIN_CREATE',
    blockers,
    admin_action:'createEvent',
    admin_payload:payload,
    publish_eligibility:eligibility,
    pricing_status:pricingStatus,
    price_confidence:priceConfidence,
    needs_price_recheck:needsPriceRecheck,
    competitor_evidence_count:Number(pricing.independent_competitors||0),
    duplicate_guard_required:true,
    exact_storefront_readback_required:true,
    production_writes:0,
    publishes:0
  };
}

function verifyStorefrontReadback(plan={},readback={}){
  const payload=plan.admin_payload||{};
  const event=readback.event||{};
  const packages=Array.isArray(readback.packages)?readback.packages:[];
  const expected=Array.isArray(payload.event_price_overrides)?payload.event_price_overrides:[];
  const blockers=[];
  const eventId=text(event.event_id);
  if(!eventId) blockers.push('EVENT_ID_MISSING');
  if(!text(payload.event_name)||text(event.event_name)!==text(payload.event_name)) blockers.push('EVENT_NAME_MISMATCH');
  if(!isIsoDate(payload.event_date)||text(event.event_date)!==text(payload.event_date)) blockers.push('EVENT_DATE_MISMATCH');
  if(!text(payload.venue)||text(event.venue)!==text(payload.venue)) blockers.push('EVENT_VENUE_MISMATCH');
  if(event.active_on_web!==true) blockers.push('EVENT_NOT_ACTIVE_ON_WEB');
  const actualPoster=https(event.poster_image_url||event.poster_url);
  if(!actualPoster) blockers.push('POSTER_READBACK_MISSING');
  else if(!https(payload.poster_url)||actualPoster!==https(payload.poster_url))blockers.push('POSTER_READBACK_MISMATCH');
  const ids=expected.map(p=>text(p&&p.template_id));
  if(!ids.length||ids.some(id=>!id)||new Set(ids).size!==ids.length)blockers.push('EXPECTED_PACKAGE_IDENTITY_INVALID');
  for(const p of expected){
    if(!p)continue;
    const id=text(p.template_id);
    const rows=packages.filter(x=>x&&text(x.event_id)===eventId&&
      (text(x.package_id)===eventId+'-'+id||(!text(x.package_id)&&text(x.template_id)===id))&&
      (!text(x.template_id)||text(x.template_id)===id));
    // Some native readers return template_id and package_id as the same explicit template ID.
    const direct=packages.filter(x=>x&&text(x.event_id)===eventId&&text(x.template_id)===id&&text(x.package_id)===id);
    const matches=[...rows,...direct];
    const row=matches.length===1?matches[0]:null;
    if(!row||!Number.isFinite(Number(p.override_price))||Number(p.override_price)<=0||Number(row.price)!==Number(p.override_price)) blockers.push('PACKAGE_PRICE_READBACK_MISMATCH:'+id);
    if(row){
      const status=text(row.package_status||row.status).toLowerCase();
      if(isLensOnlyPriceRow(p)&&status!=='hidden') blockers.push('LENS_ONLY_VISIBLE_ON_CREATE:'+id);
      else if(p.active_override===false&&status!=='hidden')blockers.push('PACKAGE_VISIBILITY_READBACK_MISMATCH:'+id);
      else if(!isLensOnlyPriceRow(p)&&p.active_override!==false&&!['available','full'].includes(status))blockers.push('PACKAGE_VISIBILITY_READBACK_MISMATCH:'+id);
    }
  }

  return {
    schema_version:VERSION,
    status:blockers.length?'PROMOTION_READBACK_FAILED':'STOREFRONT_PROMOTION_VERIFIED',
    blockers,
    event_id:text(event.event_id),
    pricing_status:text(plan.pricing_status),
    needs_price_recheck:plan.needs_price_recheck===true,
    verified:blockers.length===0
  };
}

module.exports={
  VERSION,
  OWNER_REOPEN_INTENT,
  VisibilityGuard,
  isLensOnlyPriceRow,
  isWeekendDate,
  publishEligibility,
  preparePromotion,
  verifyStorefrontReadback
};
