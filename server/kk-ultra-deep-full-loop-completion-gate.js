'use strict';

const VERSION='KK_ULTRA_DEEP_FULL_LOOP_COMPLETION_GATE_V4';
const REQUIRED_STAGES=Object.freeze([
  'discovery','verification_dedup','commercial_pricing','poster',
  'storefront_comparison','governed_publish','production_readback','final_report'
]);
const SAFE_TERMINAL_DISPOSITIONS=Object.freeze(new Set(['SKIPPED_BOOKING_DATE','SKIPPED_FULL_BOOKING_DATE','SKIPPED_EVENT_HISTORY','SKIPPED_OWNER_HIDDEN']));

function text(v){return String(v==null?'':v).trim();}
function ok(v){return v===true || ['PASS','PASSED','COMPLETE','COMPLETED','VERIFIED','PUBLISHED','READY'].includes(text(v).toUpperCase());}
function positivePrice(v){return (typeof v==='number'||(typeof v==='string'&&v.trim()!==''))&&Number.isFinite(Number(v))&&Number(v)>0;}
function candidateId(c,i){return text(c.candidate_id||c.event_key||c.event_id||c.title)||('candidate_'+i);}

function evaluateCandidate(candidate={},index=0){
  if(!candidate||typeof candidate!=='object'||Array.isArray(candidate)) return {candidate_id:'candidate_'+index,complete:false,blockers:['CANDIDATE_MALFORMED']};
  const blockers=[];
  const id=candidateId(candidate,index);
  if(!ok(candidate.verified) && !ok(candidate.verification_status)) blockers.push('EVENT_NOT_VERIFIED');
  if(!ok(candidate.deduplicated) && !ok(candidate.dedup_status)) blockers.push('DEDUP_NOT_PROVEN');

  const pricing=candidate.pricing||{};
  const hasCompetitor=Array.isArray(pricing.competitor_evidence)&&pricing.competitor_evidence.length>0;
  const hasFallback=ok(pricing.fallback_applied)||text(pricing.proposal_source).includes('FALLBACK')||text(pricing.proposal_source).includes('COMPARABLE');
  if(!hasCompetitor&&!hasFallback) blockers.push('PRICING_EVIDENCE_OR_FALLBACK_MISSING');
  if(!positivePrice(pricing.final_price)) blockers.push('FINAL_KK_PRICE_MISSING');

  const poster=candidate.poster||{};
  if(!ok(poster.verified)||!/^https:\/\//i.test(text(poster.image_url))) blockers.push('VERIFIED_POSTER_MISSING');

  if(!ok(candidate.storefront_compared)) blockers.push('STOREFRONT_COMPARISON_MISSING');
  if(!ok(candidate.publish_required) && text(candidate.publish_decision).toUpperCase()!=='SKIP') blockers.push('PUBLISH_DECISION_MISSING');

  const shouldPublish=ok(candidate.publish_required);
  if(shouldPublish&&!ok(candidate.governed_publish)) blockers.push('GOVERNED_PUBLISH_NOT_PROVEN');
  if(shouldPublish&&!ok(candidate.production_readback)) blockers.push('PRODUCTION_READBACK_NOT_PROVEN');

  return {candidate_id:id,complete:blockers.length===0,blockers};
}


/* A verified dated identity must be accounted for before any full-loop write.
 * This is an offline input contract; caller must obtain authoritative readback. */
function auditIdentity(row){
  if(!row||typeof row!=='object'||Array.isArray(row)) return {id:'',date:'',title:''};
  const id=text(row.event_id||row.event_key||row.candidate_id).toLowerCase();
  const date=text(row.event_date||row.date);
  const title=text(row.title||row.event_name||row.name).toLowerCase().replace(/\s+/g,' ');
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(date)&&!Number.isNaN(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;
  return {id,date:validDate?date:'',title};
}
function auditQueueReconciliation(input={}){
  const supplied=input.audit_discovery_leads;
  const leads=Array.isArray(supplied)?supplied:[];
  const required=input.discovery?.audit_required===true||leads.length>0||(supplied!=null&&!Array.isArray(supplied));
  const readback=input.candidate_queue_readback_verified===true;
  const terminalVerified=input.terminal_dispositions_verified===true;
  const queue=Array.isArray(input.candidate_queue_readback)?input.candidate_queue_readback:[];
  const terminals=Array.isArray(input.terminal_dispositions)?input.terminal_dispositions:[];
  const unresolved=[],accounted=[];
  const match=(row,key)=>{
    const actual=auditIdentity(row);
    return actual.date===key.date&&(key.id?actual.id===key.id:!!key.title&&actual.title===key.title);
  };
  if(required&&!leads.length) unresolved.push({reason:'AUDIT_LEADS_MISSING_OR_MALFORMED'});
  for(const lead of leads){
    const key=auditIdentity(lead);
    const fail=(reason,extra={})=>unresolved.push({event_id:key.id,event_date:key.date,reason,...extra});
    if(!key.date||(!key.id&&!key.title)){fail('AUDIT_LEAD_IDENTITY_INSUFFICIENT');continue;}
    const variants=lead.required_access_variants;
    if(variants!=null&&(!Array.isArray(variants)||variants.some(v=>typeof v!=='string'||!v.trim()))){fail('ACCESS_VARIANT_REQUIREMENTS_INVALID');continue;}
    const matched=readback?queue.filter(row=>match(row,key)):[];
    const closed=terminalVerified?terminals.filter(row=>match(row,key)):[];
    if(matched.length>1||closed.length>1||(matched.length&&closed.length)){fail('AUDIT_IDENTITY_AMBIGUOUS');continue;}
    if(closed.length===1&&SAFE_TERMINAL_DISPOSITIONS.has(text(closed[0].status).toUpperCase())){
      accounted.push({event_id:key.id,event_date:key.date,disposition:'VERIFIED_SAFE_TERMINAL_DISPOSITION'});continue;
    }
    if(matched.length!==1){fail(readback?'AUDIT_LEAD_NOT_IN_CANDIDATE_QUEUE':'CANDIDATE_QUEUE_READBACK_NOT_VERIFIED');continue;}
    const actual=Array.isArray(matched[0].access_variants)?matched[0].access_variants:[];
    const missing=(variants||[]).filter(v=>!actual.includes(v));
    if(missing.length){fail('ACCESS_VARIANT_COVERAGE_INCOMPLETE',{missing_access_variants:missing});continue;}
    accounted.push({event_id:key.id,event_date:key.date,disposition:'CANDIDATE_QUEUE_READBACK'});
  }
  return {required,complete:!required||unresolved.length===0,lead_count:leads.length,readback_verified:readback,terminal_verified:terminalVerified,accounted_count:accounted.length,missing_count:unresolved.length,unresolved,accounted};
}

function evaluate(input={}){
  const blockers=[];
  const discovery=input.discovery||{};
  const audit_reconciliation=auditQueueReconciliation(input);
  if(!audit_reconciliation.complete) blockers.push('AUDIT_LEAD_TO_CANDIDATE_RECONCILIATION_INCOMPLETE');
  if(!ok(discovery.full)||text(discovery.status).toUpperCase()!=='READY_FOR_VERIFIER') blockers.push('DISCOVERY_COVERAGE_NOT_FULL');

  const candidates=Array.isArray(input.candidates)?input.candidates:[];
  const terminal=Array.isArray(input.terminal_dispositions)?input.terminal_dispositions:[];
  const verifiedCandidateCount=Number.isInteger(Number(input.verified_candidate_count))?Number(input.verified_candidate_count):null;
  let completionMode='CANDIDATE_EVIDENCE';

  if(!candidates.length){
    if(verifiedCandidateCount>0 && terminal.length===verifiedCandidateCount){
      const unsafe=terminal.filter(row=>!SAFE_TERMINAL_DISPOSITIONS.has(text(row&&row.status).toUpperCase()));
      const identities=terminal.map(row=>text(row&&(row.event_key||row.event_id||row.candidate_id)).toLowerCase());
      if(unsafe.length) blockers.push('UNSAFE_TERMINAL_DISPOSITION');
      if(identities.some(id=>!id)||new Set(identities).size!==identities.length) blockers.push('TERMINAL_IDENTITY_MISSING_OR_DUPLICATE');
      if(!unsafe.length&&identities.every(Boolean)&&new Set(identities).size===identities.length) completionMode='SAFE_NOOP_TERMINAL_DISPOSITIONS';
    }else if(verifiedCandidateCount>0 && terminal.length!==verifiedCandidateCount){
      blockers.push('TERMINAL_DISPOSITION_COVERAGE_MISMATCH');
    }else{
      blockers.push('NO_VERIFIED_CANDIDATES');
    }
  }

  const rows=candidates.map(evaluateCandidate);
  if(rows.some(r=>!r.complete)) blockers.push('CANDIDATE_FULL_LOOP_INCOMPLETE');

  if(!ok(input.final_report_ready)) blockers.push('FINAL_REPORT_NOT_READY');

  const complete=blockers.length===0;
  return {
    version:VERSION,
    status:complete?'COMPLETE':'BLOCKED_INCOMPLETE_FULL_LOOP',
    complete,
    completion_mode:completionMode,
    blockers:[...new Set(blockers)],
    required_stages:[...REQUIRED_STAGES],
    audit_reconciliation,
    verified_candidate_count:verifiedCandidateCount,
    terminal_disposition_count:terminal.length,
    terminal_dispositions:terminal.map(row=>({event_key:text(row&&row.event_key),status:text(row&&row.status).toUpperCase()})),
    candidates:rows,
    production_completion_claim_allowed:complete
  };
}

module.exports={VERSION,REQUIRED_STAGES,SAFE_TERMINAL_DISPOSITIONS,auditIdentity,auditQueueReconciliation,evaluateCandidate,evaluate};
