'use strict';

const crypto=require('node:crypto');
const PublicWeb=require('./kk-ultra-deep-public-web-adapters.js');

const VERSION='KK_ULTRA_DEEP_CANDIDATE_VERIFIER_V5';
const DEFAULT_CONCURRENCY=4;
const MAX_CONCURRENCY=6;

const EVENT_SIGNAL=/(concert|fan\s*-?\s*meet(?:ing)?|fanmeet|fancon|fansign|showcase|festival|world\s+tour|live\s+in|live\s+tour|awards?|premiere|birthday\s+event|final\s+ep|special\s+event|คอนเสิร์ต|แฟนมีต|แฟนคอน|แฟนไซน์|โชว์เคส|เฟสติวัล|เทศกาลดนตรี|งานรางวัล|รอบปฐมทัศน์|งานวันเกิด|ไฟนอล\s*อีพี)/i;
const HIGH_FIT_SIGNAL=/(fan\s*-?\s*meet(?:ing)?|fanmeet|fancon|fansign|showcase|final\s+ep|birthday\s+event|แฟนมีต|แฟนคอน|แฟนไซน์|โชว์เคส|ไฟนอล\s*อีพี|งานวันเกิด)/i;
const CONCERT_SIGNAL=/(concert|world\s+tour|live\s+in|live\s+tour|คอนเสิร์ต)/i;
const MID_FIT_SIGNAL=/(festival|awards?|premiere|เฟสติวัล|เทศกาลดนตรี|งานรางวัล|รอบปฐมทัศน์)/i;
const LOW_FIT_SIGNAL=/(pool\s+party|exhibition|expo|trade\s+show|workshop|webinar|orchestra|symphony|conference|oktoberfest|codes?\b|roblox|นิทรรศการ|เวิร์กช็อป|สัมมนา)/i;
const GENERIC_TITLE=/^(home|homepage|google|ticketmaster|events?|concerts?\s+in\s+bangkok|bangkok\s+concerts?|thailand\s+events?)\b/i;
const AGGREGATED_RESULT_SIGNAL=/(facebook\b.*(?:on\s+x|twitter)|(?:on\s+x|twitter)\b.*facebook|bangkok\s+post|youtube|google\s+search|search\s+results?|teetee\s+philippines\s+on\s+x)/i;
const SOCIAL_OR_SEARCH_HOST=/(^|\.)(facebook\.com|x\.com|twitter\.com|instagram\.com|youtube\.com|youtu\.be|google\.com|bing\.com|duckduckgo\.com)$/i;
const MAX_VERIFIED_TITLE_LENGTH=180;

const TRUSTED_EVENT_HOSTS=new Set([
 'www.thaiticketmajor.com','thaiticketmajor.com',
 'www.eventpop.me','eventpop.me',
 'www.ticketmelon.com','ticketmelon.com',
 'www.livenationtero.co.th','livenationtero.co.th',
 'www.allticket.com','allticket.com',
 'www.zipeventapp.com','zipeventapp.com',
 'www.paragonhall.com','paragonhall.com',
 'www.impact.co.th','impact.co.th',
 'www.impactarena.asia','impactarena.asia'
]);
// Exact domains already listed in the source registry; structured event evidence
// is still required on these organizer/agency sites. Aggregators are leads only.
const Registry=require('./kk-ultra-deep-source-registry.js');
const OFFICIAL_STRUCTURED_HOSTS=new Set(Registry.allSources().filter(s=>['TICKETING','VENUE','ARTIST_AGENCY','BRAND_SPONSOR'].includes(s.source_tier)&&s.domain&&!SOCIAL_OR_SEARCH_HOST.test(s.domain)).flatMap(s=>[s.domain,'www.'+s.domain]));

const KNOWN_VENUES=[
 'IMPACT Arena','IMPACT Challenger','Thunder Dome','Thunderdome',
 'Union Hall','Paragon Hall','ICONSIAM Hall','TRUE ICON HALL',
 'Rajamangala National Stadium','BITEC','QSNCC','Queen Sirikit National Convention Center',
 'CentralWorld Live','CentralwOrld Pulse','MCC Hall','Siam Pavalai Royal Grand Theatre',
 'Lido Connect','Sphere Hall','UOB LIVE','One Bangkok Forum','The Street Hall'
];

function text(v){return String(v==null?'':v).trim();}
function https(v){try{const u=new URL(text(v));return u.protocol==='https:'&&!u.username&&!u.password&&!u.port?u.toString():'';}catch(_){return '';}}
function isoDate(v){
 const raw=text(v);if(!raw)return '';
 const m=raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
 if(m){const value=m[1]+'-'+m[2]+'-'+m[3];const d=new Date(value+'T00:00:00Z');return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===value?value:'';}
 // Reject malformed ISO-like values instead of letting Date roll them over.
 if(/^\d{4}-/.test(raw))return '';
 const d=new Date(raw);return Number.isNaN(d.getTime())?'':d.toISOString().slice(0,10);
}
function identityTitle(v){return text(v).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').replace(/\s+/g,' ').trim();}
function eventKey(row={}){
 const base=[text(row.title||row.event_name).toLowerCase().replace(/[^a-z0-9฀-๿]+/g,' ').replace(/\s+/g,' ').trim(),isoDate(row.event_date)].join('|');
 return 'UD-'+crypto.createHash('sha1').update(base).digest('hex').slice(0,16);
}
function host(url){try{return new URL(text(url)).hostname.toLowerCase();}catch(_){return '';}}
function eventSpecificUrl(url){
 try{
  const u=new URL(text(url));const h=u.hostname.toLowerCase();const p=u.pathname.toLowerCase();
  if(/eventpop\.me$/.test(h)) return /^\/e\//.test(p);
  if(/thaiticketmajor\.com$/.test(h)) return /^\/(concert|performance|event)\//.test(p);
  if(/livenationtero\.co\.th$/.test(h)) return /^\/show\//.test(p)||p.includes('/event/');
  if(/zipeventapp\.com$/.test(h)) return /^\/e\//.test(p);
  if(/songkick\.com$/.test(h)) return p.includes('/concerts/');
  if(/ticketmelon\.com$/.test(h)) return p.split('/').filter(Boolean).length>=2;
  if(/allticket\.com$/.test(h)) return p!=='/'&&p.split('/').filter(Boolean).length>=1;
  if(TRUSTED_EVENT_HOSTS.has(h)) return p!=='/'&&p.length>1;
  return false;
 }catch(_){return false;}
}
function monthMatches(date,month){return /^\d{4}-\d{2}$/.test(text(month))&&isoDate(date).startsWith(text(month)+'-');}
function titleQuality(title=''){
 const value=text(title);const reasons=[];
 if(!value||GENERIC_TITLE.test(value))reasons.push('GENERIC_OR_MISSING_TITLE');
 if(value.length>MAX_VERIFIED_TITLE_LENGTH)reasons.push('EVENT_TITLE_TOO_LONG');
 if(AGGREGATED_RESULT_SIGNAL.test(value))reasons.push('AGGREGATED_SEARCH_RESULT_TITLE');
 if((value.match(/\|/g)||[]).length>=2)reasons.push('AGGREGATED_SEARCH_RESULT_TITLE');
 return {ok:reasons.length===0,reasons:[...new Set(reasons)]};
}
function authoritativeEventSource(url='',picked=null,verified={}){
 const h=host(url);const trustedDetail=TRUSTED_EVENT_HOSTS.has(h)&&eventSpecificUrl(url);
 const socialOrSearch=SOCIAL_OR_SEARCH_HOST.test(h);
 const structuredExact=!!(picked&&picked.d===verified.date&&text(picked.e&&picked.e.name)&&locationName(picked.e.location)&&imageUrl(picked.e.image));
 const registeredOfficial=OFFICIAL_STRUCTURED_HOSTS.has(h)&&!socialOrSearch;
 return {ok:trustedDetail||(registeredOfficial&&structuredExact),trusted_detail:trustedDetail,structured_exact:structuredExact,registered_official:registeredOfficial,social_or_search:socialOrSearch};
}
function prefilter(candidate={},month=''){
 if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))return {eligible:false,reasons:['CANDIDATE_MALFORMED'],event_date:'',event_specific_url:false};
 const title=text(candidate.title);
 const date=isoDate(candidate.event_date);
 const url=https(candidate.source_url);
 const reasons=[];
 if(!url)reasons.push('HTTPS_SOURCE_REQUIRED');
 if(!date)reasons.push('EVENT_DATE_REQUIRED');
 else if(month&&!monthMatches(date,month))reasons.push('OUTSIDE_TARGET_MONTH');
 const quality=titleQuality(title);reasons.push(...quality.reasons);
 if(LOW_FIT_SIGNAL.test(title))reasons.push('NON_RENTAL_EVENT_SIGNAL');
 const explicit=EVENT_SIGNAL.test(title);
 if(!explicit&&!eventSpecificUrl(url))reasons.push('EVENT_IDENTITY_NOT_STRONG_ENOUGH');
 return {eligible:reasons.length===0,reasons,event_date:date,event_specific_url:eventSpecificUrl(url)};
}
function flattenJsonLd(value,out=[]){
 if(Array.isArray(value)){for(const x of value)flattenJsonLd(x,out);return out;}
 if(!value||typeof value!=='object')return out;
 if(Array.isArray(value['@graph']))flattenJsonLd(value['@graph'],out);
 const t=value['@type'];
 const types=Array.isArray(t)?t.map(text):[text(t)];
 if(types.some(x=>/Event$/i.test(x)||['MusicEvent','Festival','TheaterEvent'].includes(x)))out.push(value);
 return out;
}
function parseJsonLd(body=''){
 const out=[];
 for(const m of String(body).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
  try{flattenJsonLd(JSON.parse(m[1]),out);}catch(_){}
 }
 return out;
}
function metaValue(body,key){
 const esc=key.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
 const patterns=[
  new RegExp("<meta[^>]+(?:property|name)=[\\\"']"+esc+"[\\\"'][^>]+content=[\\\"']([^\\\"']+)[\\\"'][^>]*>",'i'),
  new RegExp("<meta[^>]+content=[\\\"']([^\\\"']+)[\\\"'][^>]+(?:property|name)=[\\\"']"+esc+"[\\\"'][^>]*>",'i')
 ];
 for(const p of patterns){const m=String(body).match(p);if(m)return PublicWeb.decodeHtmlEntities(m[1]);}
 return '';
}
function locationName(v){
 if(!v)return '';
 if(Array.isArray(v)){for(const x of v){const n=locationName(x);if(n)return n;}return '';}
 if(typeof v==='string')return text(v);
 const direct=text(v.name);if(direct)return direct;
 const a=v.address;
 if(typeof a==='string')return text(a);
 if(a&&typeof a==='object')return [a.streetAddress,a.addressLocality,a.addressRegion].map(text).filter(Boolean).join(', ');
 return '';
}
function imageUrl(v){
 const one=Array.isArray(v)?v[0]:v;
 if(typeof one==='string')return https(one);
 if(one&&typeof one==='object')return https(one.url||one.contentUrl);
 return '';
}
function findKnownVenue(body,title=''){
 const hay=(text(title)+' '+PublicWeb.cleanHtml(String(body).slice(0,800000))).toLowerCase();
 for(const venue of KNOWN_VENUES){if(hay.includes(venue.toLowerCase()))return venue;}
 return '';
}
function rentalFitScore(title=''){
 const t=text(title);
 if(LOW_FIT_SIGNAL.test(t))return 4.5;
 if(HIGH_FIT_SIGNAL.test(t))return 9.0;
 if(CONCERT_SIGNAL.test(t))return 8.2;
 if(MID_FIT_SIGNAL.test(t))return 7.5;
 if(EVENT_SIGNAL.test(t))return 7.0;
 return 5.0;
}
function sourceTier(url){
 const h=host(url);
 if(/thaiticketmajor|eventpop|ticketmelon|allticket/.test(h))return 'TICKETING';
 if(/livenationtero/.test(h))return 'PROMOTER';
 if(/impact|paragonhall/.test(h))return 'VENUE';
 return 'PUBLIC_WEB';
}
function chooseJsonLdEvent(events=[],candidate={},month=''){
 const wanted=isoDate(candidate.event_date),name=identityTitle(candidate.title);
 if(!wanted||!name||month&&!wanted.startsWith(month+'-'))return null;
 const matches=(events||[]).filter(e=>e&&isoDate(e.startDate||e.start_date)===wanted&&identityTitle(e.name)===name);
 const byIdentity=new Map();
 for(const e of matches){
  const key=JSON.stringify([text(e.startDate||e.start_date),text(e.endDate||e.end_date),locationName(e.location),imageUrl(e.image),text(e.eventStatus)]);
  byIdentity.set(key,e);
 }
 return byIdentity.size===1?{e:[...byIdentity.values()][0],d:wanted,score:10}:null;
}
function exactUnstructuredIdentity(body,candidate={}){
 const title=identityTitle(candidate.title),day=isoDate(candidate.event_date);
 const sourceTitle=identityTitle(metaValue(body,'og:title')||PublicWeb.cleanHtml((String(body).match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]||''));
 const sourceDates=PublicWeb.inferSearchEventDates(PublicWeb.cleanHtml(String(body).slice(0,800000)));
 return !!title&&sourceTitle===title&&sourceDates.length===1&&sourceDates[0]===day;
}
function sourceReadGuard(expected){
 const original=https(expected);if(!original)return ()=>false;
 const u=new URL(original),key=x=>x.pathname.replace(/\/$/,'')||'/';
 return value=>{const safe=https(value);if(!safe)return false;const v=new URL(safe);return v.origin===u.origin&&key(v)===key(u)&&v.search===u.search;};
}
function verifyHtmlCandidate(candidate={},body='',context={}){
 const month=text(context.month);
 const pre=prefilter(candidate,month);
 if(!pre.eligible)return {status:'HOLD_VERIFIER',verified:false,blockers:pre.reasons,candidate};
 const events=parseJsonLd(body);
 const picked=chooseJsonLdEvent(events,candidate,month);
 const identityVerified=events.length>0?!!picked:exactUnstructuredIdentity(body,candidate);
 const title=text(picked&&picked.e&&picked.e.name)||text(candidate.title)||metaValue(body,'og:title');
 const date=isoDate(picked&&picked.d)||pre.event_date;
 const venue=locationName(picked&&picked.e&&picked.e.location)||findKnownVenue(body,title);
 const poster=imageUrl(picked&&picked.e&&picked.e.image)||https(metaValue(body,'og:image'));
 const url=https(candidate.source_url);
 const blockers=[];
 if(!identityVerified)blockers.push(events.length?'VERIFIED_STRUCTURED_IDENTITY_MISMATCH':'VERIFIED_PAGE_IDENTITY_REQUIRED');
 if(picked&&/(?:cancelled|canceled|postponed|rescheduled)$/i.test(text(picked.e.eventStatus)))blockers.push('EVENT_STATUS_REQUIRES_REVIEW');
 const quality=titleQuality(title);blockers.push(...quality.reasons);
 if(!date||!monthMatches(date,month))blockers.push('VERIFIED_TARGET_MONTH_DATE_REQUIRED');
 if(!venue)blockers.push('VERIFIED_VENUE_REQUIRED');
 if(!EVENT_SIGNAL.test(title)&&!eventSpecificUrl(url))blockers.push('VERIFIED_EVENT_IDENTITY_REQUIRED');
 if(!poster)blockers.push('VERIFIED_POSTER_REQUIRED');
 const authority=authoritativeEventSource(url,picked,{date,venue,poster,title});
 if(!authority.ok)blockers.push('AUTHORITATIVE_EVENT_SOURCE_REQUIRED');
 const fit=rentalFitScore(title);
 if(fit<7)blockers.push('RENTAL_FIT_BELOW_PUBLISH_THRESHOLD');
 const key=eventKey({title,event_date:date});
 const verified=blockers.length===0;
 return {
  version:VERSION,
  status:verified?'VERIFIED_FOR_COMMERCIAL':'HOLD_VERIFIER',
  verified,
  blockers,
  candidate:{
   candidate_id:text(candidate.candidate_id)||key,
   event_key:key,title,event_date:date,event_time:text(candidate.event_time)||null,venue,
   artist:Array.isArray(candidate.artist)?candidate.artist.map(text).filter(Boolean):[],
   source_url:url,confidence:verified?0.9:0.4,rental_fit_score:fit,
   publish_eligibility:{status:fit>=7?'ELIGIBLE':'REJECTED_LOW_RENTAL_FIT',eligible:fit>=7,rental_fit_score:fit,minimum_publish_score:7}
  },
  poster:poster?{event_key:key,source_tier:sourceTier(url),source_url:url,image_url:poster,official:TRUSTED_EVENT_HOSTS.has(host(url)),verified:authority.ok}:null,
  evidence:{jsonld_event_count:events.length,event_specific_url:eventSpecificUrl(url),source_tier:sourceTier(url),authoritative_event_source:authority.ok,authority}
 };
}
async function verifyCandidate(candidate={},context={},options={}){
 const pre=prefilter(candidate,context.month);
 if(!pre.eligible)return {status:'HOLD_VERIFIER',verified:false,blockers:pre.reasons,candidate};
 try{
  const body=await PublicWeb.fetchPage(candidate.source_url,{fetchFn:options.fetchFn||options.fetchImpl,timeout_ms:Number(options.timeout_ms||10000),require_status:200,require_html:true,redirect_guard:sourceReadGuard(candidate.source_url),max_redirects:2});
  return verifyHtmlCandidate(candidate,body,context);
 }catch(err){
  return {status:'HOLD_VERIFIER',verified:false,blockers:['SOURCE_FETCH_FAILED'],candidate,error_class:text(err&&(err.code||err.name))||'ERROR'};
 }
}
function concurrency(options={}){
 const raw=Number(options.concurrency||DEFAULT_CONCURRENCY);
 return Number.isFinite(raw)?Math.max(1,Math.min(Math.floor(raw),MAX_CONCURRENCY)):DEFAULT_CONCURRENCY;
}
// Preserve one disposition per input row; only byte-equivalent source keys may
// share a fetch. Unknown authority, conflicts and failed fetches remain reviewable.
async function verifyBatch(candidates=[],context={},options={}){
 const rows=Array.isArray(candidates)?candidates:[];
 const selected=[],results=[],seen=new Map(),ledger=new Array(rows.length);
 for(let i=0;i<rows.length;i++){
  const c=rows[i],pre=prefilter(c,context.month);
  if(!pre.eligible){ledger[i]={input_index:i,disposition:'PREFILTER_HOLD',candidate:c,blockers:pre.reasons};continue;}
  const key=[identityTitle(c.title),isoDate(c.event_date),https(c.source_url)].join('|');
  if(seen.has(key)){ledger[i]={input_index:i,disposition:'DUPLICATE_SOURCE',duplicate_of:seen.get(key),candidate:c,blockers:[]};continue;}
  seen.set(key,i);selected.push({index:i,c});
 }
 let next=0;
 async function worker(){while(true){const i=next++;if(i>=selected.length)return;const x=selected[i];results[i]=await verifyCandidate(x.c,context,options);ledger[x.index]={input_index:x.index,disposition:results[i].verified?'VERIFIED_SOURCE':'SOURCE_HOLD',candidate:x.c,blockers:results[i].blockers||[]};}}
 await Promise.all(Array.from({length:Math.min(concurrency(options),selected.length||1)},()=>worker()));
 const groups=new Map();
 for(let i=0;i<results.length;i++){
  const result=results[i];if(!result||!result.verified)continue;
  const key=result.candidate.event_key;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push({result,index:selected[i].index});
 }
 const verified=[],posters=[];
 for(const group of groups.values()){
  const sig=x=>JSON.stringify([identityTitle(x.result.candidate.title),x.result.candidate.event_date,identityTitle(x.result.candidate.venue),x.result.poster&&x.result.poster.image_url]);
  if(new Set(group.map(sig)).size!==1){
   for(const x of group){ledger[x.index].disposition='CONFLICTING_VERIFIED_SOURCES';ledger[x.index].blockers=['VERIFIED_SOURCE_METADATA_CONFLICT'];}
   continue;
  }
  const first=group[0].result;
  verified.push({...first.candidate,verified_source_urls:group.map(x=>x.result.candidate.source_url)});
  if(first.poster)posters.push(first.poster);
  for(const x of group.slice(1)){ledger[x.index].disposition='CORROBORATING_SOURCE';ledger[x.index].duplicate_of=group[0].index;}
 }
 const held=ledger.filter(x=>['PREFILTER_HOLD','SOURCE_HOLD','CONFLICTING_VERIFIED_SOURCES'].includes(x.disposition));
 const unresolved=ledger.filter(x=>['SOURCE_HOLD','CONFLICTING_VERIFIED_SOURCES'].includes(x.disposition)||(x.disposition==='PREFILTER_HOLD'&&!x.blockers.some(b=>['OUTSIDE_TARGET_MONTH','GENERIC_OR_MISSING_TITLE','NON_RENTAL_EVENT_SIGNAL'].includes(b))));
 const counts=ledger.reduce((acc,x)=>{acc[x.disposition]=(acc[x.disposition]||0)+1;return acc;},{});
 const histogram={};for(const x of held)for(const reason of new Set(x.blockers))histogram[reason]=(histogram[reason]||0)+1;
 const compact=x=>({input_index:x.input_index,disposition:x.disposition,duplicate_of:x.duplicate_of??null,title:text(x.candidate&&x.candidate.title)||null,event_date:isoDate(x.candidate&&x.candidate.event_date)||null,source_url:https(x.candidate&&x.candidate.source_url)||null,blockers:x.blockers});
 return {
  version:VERSION,status:verified.length?'VERIFIER_EVIDENCE_READY':'HOLD_NO_VERIFIED_CANDIDATES',
  input_count:rows.length,fetched_count:selected.length,verified_count:verified.length,hold_count:held.length,
  verification_coverage:{input_count:rows.length,accounted_count:ledger.length,complete:ledger.length===rows.length&&unresolved.length===0,unresolved_count:unresolved.length,dispositions:counts,blocker_histogram:histogram},
  verified_candidates:verified,posters,holds:held.slice(0,200).map(compact),hold_sample_truncated:held.length>200,
  dispositions:ledger.map(compact),production_writes:0,authoritative:false,verifier_required:true
 };
}

module.exports={
 VERSION,TRUSTED_EVENT_HOSTS,OFFICIAL_STRUCTURED_HOSTS,KNOWN_VENUES,EVENT_SIGNAL,HIGH_FIT_SIGNAL,CONCERT_SIGNAL,MID_FIT_SIGNAL,LOW_FIT_SIGNAL,AGGREGATED_RESULT_SIGNAL,SOCIAL_OR_SEARCH_HOST,MAX_VERIFIED_TITLE_LENGTH,
 text,https,isoDate,eventKey,host,eventSpecificUrl,monthMatches,titleQuality,authoritativeEventSource,prefilter,flattenJsonLd,parseJsonLd,metaValue,locationName,imageUrl,
 findKnownVenue,rentalFitScore,sourceTier,identityTitle,chooseJsonLdEvent,exactUnstructuredIdentity,sourceReadGuard,verifyHtmlCandidate,verifyCandidate,verifyBatch,concurrency
};
