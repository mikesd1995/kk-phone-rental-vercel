'use strict';

const PublicWeb=require('./kk-ultra-deep-public-web-adapters.js');
const {createHash}=require('node:crypto');

const VERSION='KK_ULTRA_DEEP_COMPETITOR_PRICE_SCANNER_V3';
const COMPETITORS=Object.freeze([
 'minibestt','fundaybuddy','thisisyour3','fejay4rent','by_minnymicky',
 'npforrent','mcjmgoods','winkwink_rent','khaw4rent_2nd'
]);

function text(v){return String(v==null?'':v).trim();}
function norm(v){return text(v).toLowerCase().replace(/[^a-z0-9ก-๙]+/g,' ').replace(/\s+/g,' ').trim();}
function tokens(v){return norm(v).split(' ').filter(x=>x.length>=3);}
function titleOverlap(candidateTitle,evidenceText){
 const wanted=tokens(candidateTitle);
 if(!wanted.length)return 0;
 const hay=new Set(tokens(evidenceText));
 const hits=wanted.filter(x=>hay.has(x)).length;
 return hits/wanted.length;
}
function postIdentity(url){
 try{
  const u=new URL(text(url));
  if(u.protocol!=='https:'||u.username||u.password||u.port||!['x.com','www.x.com','twitter.com','www.twitter.com','mobile.twitter.com'].includes(u.hostname))return null;
  const m=u.pathname.match(/^\/([A-Za-z0-9_]+)\/status\/(\d{1,22})\/?$/);
  if(!m||!COMPETITORS.includes(m[1].toLowerCase()))return null;
  return {shop:m[1].toLowerCase(),id:m[2],url:'https://x.com/'+m[1].toLowerCase()+'/status/'+m[2]};
 }catch(_){return null;}
}
function competitorFromUrl(url){return postIdentity(url)?.shop||'';}
function priceAmounts(value){
 const s=text(value).replace(/,/g,'');
 const patterns=[
  /฿\s*(\d{3,4})(?!\d)/gi,
  /(\d{3,4})\s*(?:บาท|thb|฿|\.-)/gi,
  /(?:ราคา|price)\s*[:=]?\s*(\d{3,4})(?!\d)/gi
 ];
 const vals=[];
 for(const re of patterns){
  for(const m of s.matchAll(re)){
   const n=Number(m[1]);
   if(Number.isFinite(n)&&n>=300&&n<=2500)vals.push(n);
  }
 }
 return [...new Set(vals)];
}
function parsePrice(value){const vals=priceAmounts(value);return vals.length?Math.min(...vals):null;}
function packageType(value){
 const raw=text(value);
 const s=norm(raw);
 const hasLens=/(lens|เลนส์|2\.35|zeiss)/i.test(s);
 const hasPhone=/(phone|มือถือ|x300|vivo|เครื่อง)/i.test(s);
 const lensAddon=/(?:lens|เลนส์|zeiss)[^0-9]{0,16}\+\s*\d{2,3}/i.test(raw);
 if(hasLens&&hasPhone&&lensAddon)return 'PHONE_ONLY';
 if(hasLens&&hasPhone)return 'PHONE_LENS';
 if(hasLens)return 'LENS_ONLY';
 return 'PHONE_ONLY';
}
function shortenTitle(title){
 return text(title).replace(/[|•].*$/,'').replace(/\s+/g,' ').slice(0,110);
}
function buildQueries(candidate={}){
 const title=shortenTitle(candidate.title);
 const generic=[
  `"${title}" เช่ามือถือ vivo X300 Pro`,
  `"${title}" เช่ามือถือ vivo X500 Pro Max 200mm 400mm`,
  `"${title}" เช่าโทรศัพท์ lens ราคา`,
  `"${title}" phone rental bangkok`
 ];
 const perCompetitor=COMPETITORS.map(handle=>`site:x.com/${handle} "${title}" เช่า`);
 return [...generic,...perCompetitor];
}
function rowToEvidence(row,candidate={}){
 const post=postIdentity(row&& (row.source_url||row.href||row.url));
 if(!post)return null;
 const evidence=[row.title,row.body,row.snippet].filter(Boolean).join(' ');
 if(titleOverlap(candidate.title,evidence)<0.34)return null;
 return {competitor_id:post.shop,event_key:text(candidate.event_key||candidate.candidate_id),
  package_type:packageType(evidence),price:parsePrice(evidence),source_url:post.url,
  exact_event:false,source_verified:false,source_kind:'SEARCH_LEAD_ONLY'};
}
function postMetadata(body){
 const values=new Map();
 for(const tag of String(body||'').match(/<meta\b[^>]*>/gi)||[]){
  const attrs={};
  for(const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))attrs[m[1].toLowerCase()]=PublicWeb.decodeHtmlEntities(m[2]===undefined?m[3]:m[2]);
  const key=text(attrs.property||attrs.name).toLowerCase();
  if(!['og:url','og:description'].includes(key))continue;
  if(values.has(key)&&values.get(key)!==text(attrs.content))return null;
  values.set(key,text(attrs.content));
 }
 return {url:values.get('og:url')||'',description:values.get('og:description')||''};
}
function scopedTemplate(value){
 const raw=text(value).normalize('NFKC'),s=norm(raw);
 const x300=/\bx\s*300\s*pro\b/.test(s),x500=/\bx\s*500\s*pro\s*max\b/.test(s);
 if(x300===x500||/\b(?:ultra|x\s*200|x\s*400)\b/.test(s)||/\bx\s*300\s*pro\s*max\b/.test(s))return null;
 const lens=/(?:lens|เลนส์|zeiss|(?:200|400)\s*mm)/i.test(raw);
 const phoneOnly=/(?:เครื่องเปล่า|ไม่รวมเลนส์|phone\s*only|without\s*lens)/i.test(raw);
 const bundle=/(?:พร้อม\s*(?:เลนส์|lens)|รวม\s*(?:เลนส์|lens)|\+\s*(?:เลนส์|lens)|with\s+lens)/i.test(raw);
 if(phoneOnly&&bundle)return null;
 if(phoneOnly&&!/(?:200|400)\s*mm/i.test(raw)&&!/(?:\+|เพิ่ม)\s*(?:เลนส์|lens)/i.test(raw))return {template_id:x300?'TPL-VIVO-X300-PRO-PHONE':'TPL-VIVO-X500-PRO-MAX-PHONE',package_type:'PHONE_ONLY'};
 if(!bundle||!lens||phoneOnly)return null;
 const lens200=/\b200\s*mm\b/i.test(raw),lens400=/\b400\s*mm\b/i.test(raw);
 if(x300&&!lens400)return {template_id:'TPL-VIVO-X300-PRO-BUNDLE',package_type:'PHONE_LENS'};
 if(x500&&lens200!==lens400)return {template_id:lens200?'TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM':'TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM',package_type:'PHONE_LENS'};
 return null;
}
function scopedPostEvidence(lead,candidate,body){
 const meta=postMetadata(body),expected=postIdentity(lead&&lead.source_url);
 const actual=postIdentity(meta&&meta.url);
 if(!expected||!actual||expected.shop!==actual.shop||expected.id!==actual.id)return null;
 const description=text(meta.description),title=norm(candidate.title),day=text(candidate.event_date),key=text(candidate.event_key||candidate.candidate_id);
 if(!key||!title||title.length<5||!description||!(' '+norm(description)+' ').includes(' '+title+' '))return null;
 if(/(?:…|\.{3}|มัดจำ|ประกัน|ส่วนลด|ลดราคา|ราคาเริ่ม|starting|deposit|discount|ticket|บัตร|จองคิวหลุด|ขายต่อ|ขายเครื่อง|ต่อชั่วโมง|\/ชม\.|per hour)/i.test(description))return null;
 if(!/(?:เช่า|rental|rent\b)/i.test(description))return null;
 const dates=PublicWeb.inferSearchEventDates(description);
 if(dates.length!==1||dates[0]!==day)return null;
 const amounts=priceAmounts(description),scope=scopedTemplate(description);
 // Every currency-marked amount must be the same single quote; do not select a minimum from a multi-price post.
 const allAmounts=[...description.replace(/,/g,'').matchAll(/(?:฿\s*(\d+)|(\d+)\s*(?:บาท|thb|฿|\.-))/gi)].map(m=>Number(m[1]||m[2]));
 if(!scope||amounts.length!==1||!allAmounts.length||allAmounts.some(v=>v!==amounts[0]))return null;
 return {...scope,competitor_id:expected.shop,event_key:key,event_date:day,price:amounts[0],source_url:expected.url,
  observed_at:new Date().toISOString(),exact_event:true,source_verified:true,source_kind:'X_POST_METADATA',source_post_id:expected.id,source_body_sha256:createHash('sha256').update(body).digest('hex')};
}
async function scanCandidate(candidate={},options={}){
 const runner=typeof options.ddgs_runner==='function'?options.ddgs_runner:PublicWeb.runDdgsSearch;
 const leads=new Map();
 for(const query of buildQueries(candidate)){
  let rows=[];
  try{rows=await runner({query,max_results:Number(options.max_results||20),region:'th-th',backend:text(options.backend||'auto')},options);}catch(_){continue;}
  for(const row of Array.isArray(rows)?rows:[]){
   const e=rowToEvidence(row,candidate);if(!e)continue;
   if(!leads.has(e.source_url))leads.set(e.source_url,e);
  }
 }
 const out=[],unverified=[];
 const limit=Math.max(0,Math.min(24,Number.isSafeInteger(options.max_post_reads)?options.max_post_reads:12));
 // Round-robin shops so one prolific account cannot exhaust the bounded source-read budget.
 const grouped=new Map();
 for(const lead of leads.values()){if(!grouped.has(lead.competitor_id))grouped.set(lead.competitor_id,[]);grouped.get(lead.competitor_id).push(lead);}
 const ordered=[];while([...grouped.values()].some(rows=>rows.length)){for(const rows of grouped.values())if(rows.length)ordered.push(rows.shift());}
 for(const [i,lead] of ordered.entries()){
  if(i>=limit){unverified.push({...lead,reason:'POST_READ_BUDGET'});continue;}
  const id=postIdentity(lead.source_url);
  const guard=value=>{const p=postIdentity(value);return !!p&&p.shop===id.shop&&p.id===id.id;};
  try{
   const body=await PublicWeb.fetchPage(lead.source_url,{fetchFn:options.fetchFn||options.fetchImpl,timeout_ms:Math.min(8000,Number(options.timeout_ms)||8000),require_status:200,require_html:true,redirect_guard:guard,max_redirects:2});
   const scoped=scopedPostEvidence(lead,candidate,body);
   if(scoped){out.push(scoped);continue;}
   unverified.push({...lead,reason:'POST_SCOPE_UNVERIFIED'});
  }catch(_){unverified.push({...lead,reason:'POST_READ_UNAVAILABLE'});}
 }
 return {evidence:out,leads:unverified,post_reads:Math.min(ordered.length,limit)};
}
async function scanBatch(candidates=[],options={}){
 const rows=Array.isArray(candidates)?candidates:[];
 const results=[];let next=0;
 const concurrency=Math.max(1,Math.min(Number(options.concurrency||3)||3,4));
 async function worker(){
  while(true){
   const i=next++;if(i>=rows.length)return;
   const result=await scanCandidate(rows[i],options);
   results[i]={event_key:text(rows[i].event_key||rows[i].candidate_id),...result};
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,rows.length||1)},()=>worker()));
 const evidence=results.flatMap(x=>x&&x.evidence||[]);
 const leads=results.flatMap(x=>x&&x.leads||[]);
 return {
  version:VERSION,
  candidate_count:rows.length,
  competitor_universe:[...COMPETITORS],
  competitor_universe_count:COMPETITORS.length,
  query_strategy:'GENERIC_PLUS_PER_COMPETITOR_X',
  evidence_count:evidence.length,
  competitor_count:new Set(evidence.map(x=>x.competitor_id)).size,
  evidence,
  unverified_lead_count:leads.length,
  unverified_leads:leads,
  post_reads:results.reduce((n,x)=>n+(x?.post_reads||0),0),
  production_writes:0
 };
}

module.exports={VERSION,COMPETITORS,text,norm,tokens,titleOverlap,postIdentity,competitorFromUrl,parsePrice,packageType,shortenTitle,buildQueries,rowToEvidence,postMetadata,scopedTemplate,scopedPostEvidence,scanCandidate,scanBatch};
