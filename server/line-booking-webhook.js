'use strict';

const crypto = require('node:crypto');
const {buildBookingFlex} = require('../server/line-booking-flex');
const {safePosterSource} = require('../server/line-poster');
const InboxTee = require('./kk-line-inbox-tee');
const InboxMedia = require('./kk-inbox-media');
const {createPostgrestStore} = require('./kk-inbox-postgrest-store');
const LineMessaging = require('./kk-line-messaging-api');
const OwnerApproval = require('./line-booking-owner-approval');
const LineIdentity = require('./kk-line-identity');
const TermsEvidence = require('./kk-booking-terms-evidence');
const IdentityReceipt = require('./kk-line-booking-terms-receipt');
const Deadline = require('./line-booking-deadline');
const InitialOutbox = require('./line-initial-durable-outbox');
const TestAdmission = require('./kk-line-booking-test-admission');
const TestTarget = require('./kk-line-booking-test-target');
const NativeConsent = require('./line-booking-native-consent');
const Intake = require('./line-booking-intake');
const StatusLookup = require('./line-booking-status-lookup');
const SmartFaq = require('./line-booking-faq');
const DailyDigest = require('./line-daily-owner-digest');
const FleetSunset = require('./kk-fleet-sunset-guard');

const LINE_REPLY_URL = 'https://api.line.me/v2/bot/message/reply';
const { getSiteOrigin, isAllowedSiteHost } = require('./site-origin');

// Preserve every test-target restriction and keep a newly configured
// canonical site out of the test admission path.
function bookingTarget(env){
  const target=TestTarget.configuration(env);
  if(!target.enabled) return Object.freeze({...target,origin:getSiteOrigin()});
  const host=new URL(target.origin).hostname;
  if(isAllowedSiteHost(host) || (host.startsWith('www.') && isAllowedSiteHost(host.slice(4)))){
    throw new Error('LINE_BOOKING_TEST_ORIGIN_INVALID');
  }
  return target;
}
const WEB_READY_QUERY = '?sheet=08_Web_Ready&range=A4%3AK&showPast=1';
const WEB_PACKAGES_QUERY = '?sheet=09_Web_Packages&range=A4%3AN';

function inboxPersistFn(env=process.env, fetchImpl=fetch){
  const url=String(env.KK_INBOX_SUPABASE_URL||'').trim();
  const key=String(env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY||'').trim();
  if(!url||!key) return null;
  return createPostgrestStore({url,serviceKey:key,fetchImpl}).persistInbound;
}

function rawBody(req) {
  // Prefer the captured wire bytes, never reconstruct a signed body from a
  // parsed object. Do not decode malformed UTF-8 before verifying its HMAC.
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody;
  if (typeof req.rawBody === 'string') return Buffer.from(req.rawBody,'utf8');
  if (req.rawBody!==undefined && req.rawBody!==null) return null;
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body,'utf8');
  return null;
}
function validSignature(body, signature, secret) {
  if ((!Buffer.isBuffer(body)&&typeof body!=='string') || !body.length || typeof signature!=='string' || !/^[A-Za-z0-9+/]{43}=$/.test(signature) || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64');
  const a=Buffer.from(expected), b=Buffer.from(String(signature));
  return a.length===b.length && crypto.timingSafeEqual(a,b);
}
function detectBookingLang(text) {
  const s=String(text||'');
  const hasThaiLabel=/(?:^|\n)[^\p{L}\p{N}\n]*?(?:งาน|วันที่|สถานที่|ชื่อเล่น|เบอร์โทร|รุ่น|เวลาที่สะดวกรับอุปกรณ์|เวลารับอุปกรณ์)[ \t]*:/iu.test(s);
  const hasEnLabel=/(?:^|\n)[^\p{L}\p{N}\n]*?(?:Event|Date|Venue|Model|Package[ \t]*\/[ \t]*model|Nickname|Phone(?:[ \t]+number)?|Preferred[ \t]+equipment[ \t]+pick-?up[ \t]+time|Pick-?up(?:[ \t]+time)?|Pickup)[ \t]*:/iu.test(s);
  return hasEnLabel && !hasThaiLabel ? 'en' : 'th';
}
function parseBookingText(text) {
  const s=String(text||'');
  const line=(label)=>{const m=s.match(new RegExp('(?:^|\\n)[^\\p{L}\\p{N}\\n]*?(?:'+label+')[ \\t]*:[ \\t]*([^\\r\\n]*)','iu')); return m&&m[1]?m[1].trim():'';};
  const interest=s.match(/(?:สนใจเช่า|Interested in renting)\s+([^\n]+)/i);
  const event=line('งาน|Event'), date=line('วันที่|Date'), venue=line('สถานที่|Venue'), price=line('ราคา|Price');
  const nickname=line('ชื่อเล่น|Nickname'), phone=line('เบอร์โทร|Phone(?:[ \\t]+number)?');
  const pickup=line('เวลาที่สะดวกรับอุปกรณ์|เวลารับอุปกรณ์|Preferred[ \\t]+equipment[ \\t]+pick-?up[ \\t]+time|Pick-?up(?:[ \\t]+time)?|Pickup');
  const model=line('รุ่น/แพ็กเกจ|Package[ \\t]*/[ \\t]*model|รุ่น|Model');
  const packageName=model || (interest && interest[1] ? interest[1].trim() : '');
  if(!event || !date || !venue || !packageName) return null;
  const terms=TermsEvidence.extractFromCustomerText(s);
  return {event_name:event,event_date:date,venue,package_name:packageName,price_display:price,nickname,phone,pickup_time:pickup,
    lang:detectBookingLang(s),terms_acknowledged:terms.matched,terms_version:terms.version};
}
function parseCsv(text){
  const rows=[]; let row=[],cell='',q=false; const s=String(text||'').replace(/^\uFEFF/,'');
  for(let i=0;i<s.length;i++){const c=s[i]; if(q){if(c==='"'&&s[i+1]==='"'){cell+='"';i++;}else if(c==='"')q=false;else cell+=c;}else if(c==='"')q=true;else if(c===','){row.push(cell);cell='';}else if(c==='\n'){row.push(cell);rows.push(row);row=[];cell='';}else if(c!=='\r')cell+=c;}
  if(cell!==''||row.length){row.push(cell);rows.push(row);} if(!rows.length)return[];
  const h=rows[0].map(x=>String(x||'').trim());
  return rows.slice(1).map(r=>Object.fromEntries(h.map((k,i)=>[k,r[i]||''])));
}
function isBookableWebReadyEvent(row){
  // Match the canonical public admission contract; package stock alone cannot
  // re-open owner-hidden/full event dates.
  if(!row||norm(row.action_for_web)!=='show'||norm(row.booking_status_for_web)!=='เปิดจอง')return false;
  const n=Number(String(row.available_phone_count===undefined?'':row.available_phone_count).replace(/,/g,'').trim());
  return Number.isInteger(n)&&n>0;
}
async function resolvePoster(booking, fetchImpl=fetch,env={}){
  const target=bookingTarget(env);TestTarget.assertNow(target);
  fetchImpl=TestTarget.guardFetch(fetchImpl,target);
  const base=target.origin+'/api/kk-data';
  const u=base+WEB_READY_QUERY;
  const rows=await Deadline.fetchWithDeadline(fetchImpl,u,TestTarget.readOptions({headers:{'User-Agent':'KK-Line-Webhook/1.0'}},target),
    async r=>r.ok&&TestTarget.validReadResponse(r,target)?parseCsv(await r.text()):[],Deadline.PUBLIC_FEED_DEADLINE_MS);
  const exact=resolveEventRow(rows,booking);
  if(!isBookableWebReadyEvent(exact)||!TestTarget.isCanonicalAllowed(exact,target)||!safePosterSource(exact.poster_image_url,env)) return '';
  const eventId=String(exact.event_id||'').trim();
  return eventId ? target.origin+'/api/line-poster?event_id='+encodeURIComponent(eventId) : '';
}

function norm(value){ return String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase(); }
function canonicalDate(value){
  const s=String(value||'').normalize('NFKC').trim();
  if(!s) return '';
  const date=(y,m,d)=>{
    y=Number(y);m=Number(m);d=Number(d);if(y>2500)y-=543;
    if(!Number.isInteger(y)||y<1900||y>2199||!Number.isInteger(m)||m<1||m>12||!Number.isInteger(d)||d<1||d>31)return '';
    const dt=new Date(Date.UTC(y,m-1,d));
    return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d
      ? [String(y).padStart(4,'0'),String(m).padStart(2,'0'),String(d).padStart(2,'0')].join('-'):'';
  };
  let m=s.match(/^(\d{1,2})([\/-])(\d{1,2})\2(\d{4})$/);
  if(m)return date(m[4],m[3],m[1]);
  m=s.match(/^(\d{4})([\/-])(\d{1,2})\2(\d{1,2})$/);
  if(m)return date(m[1],m[3],m[4]);
  const en={jan:1,january:1,feb:2,february:2,mar:3,march:3,apr:4,april:4,may:5,jun:6,june:6,jul:7,july:7,aug:8,august:8,sep:9,september:9,sept:9,oct:10,october:10,nov:11,november:11,dec:12,december:12};
  m=s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})$/i);
  if(m)return date(m[3],en[m[2].toLowerCase()],m[1]);
  const th={'ม.ค.':1,'มกราคม':1,'ก.พ.':2,'กุมภาพันธ์':2,'มี.ค.':3,'มีนาคม':3,'เม.ย.':4,'เมษายน':4,'พ.ค.':5,'พฤษภาคม':5,'มิ.ย.':6,'มิถุนายน':6,'ก.ค.':7,'กรกฎาคม':7,'ส.ค.':8,'สิงหาคม':8,'ก.ย.':9,'กันยายน':9,'ต.ค.':10,'ตุลาคม':10,'พ.ย.':11,'พฤศจิกายน':11,'ธ.ค.':12,'ธันวาคม':12};
  m=s.match(/^(\d{1,2})\s*([^\d\s]+)\s*(\d{4})$/u);
  return m&&Object.hasOwn(th,m[2])?date(m[3],th[m[2]],m[1]):'';
}
function resolveEventRow(rows,booking){
  const candidates=(rows||[]).filter(x=>
    norm(x.event_name)===norm(booking&&booking.event_name) &&
    norm(x.venue)===norm(booking&&booking.venue)
  );
  const suppliedDate=String(booking&&booking.event_date||'').trim();
  const wantedDate=canonicalDate(suppliedDate);
  if(suppliedDate&&!wantedDate)return null;
  if(wantedDate){
    const dated=candidates.filter(x=>canonicalDate(x.event_date_text||x.event_date)===wantedDate);
    return dated.length===1?dated[0]:null;
  }
  // Legacy/direct helper calls may not carry a date. Preserve them only when
  // name+venue is already unique; multi-day events must fail closed.
  return candidates.length===1?candidates[0]:null;
}
function templateIdFromWebPackageId(packageId,eventId){
  const pkg=String(packageId||'').trim();
  const eid=String(eventId||'').trim();
  if(!pkg) return '';
  const tplPos=pkg.indexOf('TPL-');
  if(tplPos>=0) return pkg.slice(tplPos);
  if(eid && pkg.startsWith(eid+'-')) return pkg.slice(eid.length+1);
  return pkg;
}
function isX500Package(row){
  return norm(row.model_group)==='vivo_x500_pro_max' ||
    norm(row.model_display)==='vivo x500 pro max';
}
function packageLabel(row){
  const type=norm(row.package_type);
  const model=String(row.model_display||'').trim();
  const lens=String(row.lens_display||'').trim();
  if(type==='phone_lens_bundle'){
    const group=norm(row.lens_group);
    // Match the storefront's canonical lens-group labels, never infer lens
    // length from prices, availability, sort order or free-text display.
    if(group==='zeiss_2_35x') return (model||'มือถือ')+' + Lens 200mm';
    if(group==='zeiss_400mm'){
      if(norm(row.model_group)==='vivo_x300_pro'||norm(model)==='vivo x300 pro') return '';
      return (model||'มือถือ')+' + Lens 400mm';
    }
    return isX500Package(row)?'':(model||'มือถือ')+' + Lens';
  }
  if(type==='lens_only') return lens||'Lens';
  return model||'มือถือ';
}
function matchesPackageName(row,wanted){
  const label=packageLabel(row);
  if(!label||!wanted) return false;
  if(norm(label)===wanted) return true;
  // Accept an old generic bundle name only for legacy/non-X500 requests.
  // X500 has two lens variants; a generic request cannot authorize either.
  return norm(row.package_type)==='phone_lens_bundle' && !isX500Package(row) &&
    norm((String(row.model_display||'').trim()||'มือถือ')+' + Lens')===wanted;
}
function formatCanonicalPrice(value){
  const raw=String(value||'').replace(/,/g,'').trim();
  const n=Number(raw);
  return Number.isFinite(n)&&n>0 ? n.toLocaleString('en-US')+' บาท' : '';
}
async function resolveCanonicalPackage(booking, fetchImpl=fetch,env={}){
  const target=bookingTarget(env);TestTarget.assertNow(target);
  fetchImpl=TestTarget.guardFetch(fetchImpl,target);
  const base=target.origin+'/api/kk-data';
  const headers={'User-Agent':'KK-Line-Webhook/1.0'};
  const events=await Deadline.fetchWithDeadline(fetchImpl,base+WEB_READY_QUERY,TestTarget.readOptions({headers},target),
    async r=>r.ok&&TestTarget.validReadResponse(r,target)?parseCsv(await r.text()):[],Deadline.PUBLIC_FEED_DEADLINE_MS);
  const event=resolveEventRow(events,booking);
  if(!isBookableWebReadyEvent(event)||!TestTarget.isCanonicalAllowed(event,target))return null;
  const eventId=String(event.event_id||'').trim();
  if(!eventId) return null;

  const packages=await Deadline.fetchWithDeadline(fetchImpl,base+WEB_PACKAGES_QUERY,TestTarget.readOptions({headers},target),
    async r=>r.ok&&TestTarget.validReadResponse(r,target)?parseCsv(await r.text()):[],Deadline.PUBLIC_FEED_DEADLINE_MS);
  const rows=packages.filter(x=>String(x.event_id||'').trim()===eventId);
  const wanted=norm(booking.package_name);
  // Resolve identity across ALL rows before checking bookability. Filtering
  // stock first can turn two ambiguous identities into one wrong booking.
  const matches=rows.filter(x=>matchesPackageName(x,wanted));
  if(matches.length!==1) return null;
  const row=matches[0];
  const eventDate = event.event_date_text || event.event_date || eventId || booking.event_date || '';
  if(FleetSunset.isPackageRetiredOnDate(row, eventDate)) return null;
  const status=norm(row.package_status);
  const available=Number(String(row.available_count||'').replace(/,/g,''));
  if((status!=='available'&&status!=='open')||!Number.isInteger(available)||available<=0)
    return null;
  // Inquiry-only rows are intentionally not bookable, even if a stale
  // positive price or available status is present in the public projection.
  if(/\[INQUIRY_ONLY\]/i.test(String(row.web_note||''))||
    /(^|\b)INQUIRY_ONLY(\b|$)/i.test(String(row.use_case||''))) return null;
  const price=formatCanonicalPrice(row.price);
  if(!price) return null;
  const packageId=String(row.package_id||'').trim();
  const templateId=templateIdFromWebPackageId(packageId,eventId);
  if(!templateId) return null;
  return {event_id:eventId,package_id:packageId,template_id:templateId,package_name:packageLabel(row),price_display:price};
}
function safeLineReplyDiagnostic(err){
  if(err && err.code==='LINE_BOOKING_REPLY_TRANSPORT_FAILED'){
    return {code:'LINE_BOOKING_REPLY_TRANSPORT_FAILED',provider_http_status:null,provider_category:'TRANSPORT_ERROR'};
  }
  if(err && err.code==='LINE_BOOKING_REPLY_FAILED'){
    const status=Number.isInteger(err.status) && err.status>=100 && err.status<=599 ? err.status : null;
    let category='UNKNOWN_REPLY_FAILURE';
    if(status===400) category='INVALID_REQUEST_OR_REPLY_TOKEN';
    else if(status===401 || status===403) category='PROVIDER_AUTH_OR_PERMISSION';
    else if(status===429) category='PROVIDER_RATE_LIMIT';
    else if(status!==null && status>=500) category='PROVIDER_SERVER_FAILURE';
    else if(status!==null && status>=400) category='PROVIDER_CLIENT_FAILURE';
    return {code:'LINE_BOOKING_REPLY_FAILED',provider_http_status:status,provider_category:category};
  }
  // Preserve only explicitly recognized internal failure codes. Never log
  // arbitrary err.message, err.code, URLs, recipient IDs or provider bodies.
  const SAFE_INTERNAL_FAILURES={
    LINE_BOOKING_AUTOMATION_NOT_READY:'BOOKING_CONFIGURATION',
    LINE_BOOKING_TEST_WRITER_UNVERIFIED:'BOOKING_CONFIGURATION',
    LINE_BOOKING_UPSTREAM_TRANSPORT_FAILED:'BOOKING_UPSTREAM',
    LINE_BOOKING_UPSTREAM_NON_JSON:'BOOKING_UPSTREAM',
    LINE_BOOKING_UPSTREAM_FAILED:'BOOKING_UPSTREAM',
    LINE_CUSTOMER_USER_ID_REQUIRED:'BOOKING_VALIDATION',
    LINE_CUSTOMER_USER_ID_INVALID:'BOOKING_VALIDATION',
    LINE_CUSTOMER_PRIVATE_CHAT_REQUIRED:'BOOKING_VALIDATION',
    LINE_APPROVAL_DATA_INCOMPLETE:'OWNER_APPROVAL',
    LINE_OWNER_DECISION_BOOKING_ID_MISMATCH:'OWNER_APPROVAL',
    LINE_OWNER_DECISION_READBACK_MISMATCH:'OWNER_APPROVAL',
    LINE_OWNER_DECISION_REPLAY_READBACK_REQUIRED:'OWNER_APPROVAL',
    LINE_CUSTOMER_CONTACT_READBACK_REQUIRED:'OWNER_APPROVAL',
    LINE_SEND_FAILED:'LINE_PUSH_OR_REPLY',
    LINE_SEND_TRANSPORT_FAILED:'LINE_PUSH_OR_REPLY',
    LINE_NATIVE_CONSENT_NOT_READY:'NATIVE_CONSENT_CONFIGURATION',
    LINE_NATIVE_CONSENT_TIME_INVALID:'NATIVE_CONSENT_VALIDATION',
    LINE_NATIVE_CONSENT_TOKEN_TOO_LONG:'NATIVE_CONSENT_VALIDATION',
    LINE_NATIVE_CONSENT_READBACK_FAILED:'NATIVE_CONSENT_READBACK',
    LINE_INITIAL_OUTBOX_PREFLIGHT_FAILED:'INITIAL_OUTBOX',
    LINE_INITIAL_OUTBOX_READBACK_REQUIRED:'INITIAL_OUTBOX',
    LINE_INITIAL_OUTBOX_DISPATCH_NOT_READY:'INITIAL_OUTBOX',
    LINE_INITIAL_OUTBOX_VERIFIED_EVENT_REQUIRED:'INITIAL_OUTBOX',
    LINE_INITIAL_OUTBOX_CONTEXT_INVALID:'INITIAL_OUTBOX',
    LINE_INITIAL_OUTBOX_DEPENDENCIES_MISSING:'INITIAL_OUTBOX',
    LINE_OWNER_OUTBOX_READBACK_REQUIRED:'OWNER_OUTBOX',
    LINE_OWNER_OUTBOX_IDENTITY_MISMATCH:'OWNER_OUTBOX',
    LINE_OWNER_OUTBOX_DEPENDENCIES_MISSING:'OWNER_OUTBOX',
    LINE_BOOKING_NETWORK_DEADLINE_EXCEEDED:'BOOKING_UPSTREAM'
  };
  const code=err&&typeof err.code==='string'?err.code:'';
  if(Object.prototype.hasOwnProperty.call(SAFE_INTERNAL_FAILURES,code)){
    // This is not necessarily a Reply API status; do not misattribute it.
    return {code,provider_http_status:null,provider_category:SAFE_INTERNAL_FAILURES[code]};
  }
  return {code:'WEBHOOK_PROCESSING_FAILED',provider_http_status:null,provider_category:'OTHER'};
}

async function replyFlex(replyToken, message, token, fetchImpl=fetch){
  let r;
  try{
    r=await Deadline.fetchWithDeadline(fetchImpl,LINE_REPLY_URL,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({replyToken,messages:[message]})});
  }catch(_){
    const err=new Error('LINE booking reply transport failed');
    err.code='LINE_BOOKING_REPLY_TRANSPORT_FAILED';
    throw err;
  }
  if(!r||r.ok!==true){
    // Never reflect untrusted provider response bytes into webhook error logs.
    const err=new Error('LINE booking reply failed');
    err.code='LINE_BOOKING_REPLY_FAILED';
    if(Number.isInteger(r&&r.status))err.status=r.status;
    throw err;
  }
}
function isDummyVerifyReplyToken(token){
  return /^(?:0{32}|f{32})$/i.test(String(token||'').trim());
}
function isRedeliveryEvent(event){
  return Boolean(event && event.deliveryContext && event.deliveryContext.isRedelivery===true);
}
async function processEvent(event, env=process.env, fetchImpl=fetch, options={}){
  const admission=TestAdmission.configuration(env);
  TestAdmission.assertOwnerAllowed(env,admission);
  if(!TestAdmission.isEventAllowed(event,admission)) return {handled:false};
  const target=bookingTarget(env);
  if(!TestTarget.isEventAllowed(event,target))return {handled:false};
  fetchImpl=TestTarget.guardFetch(fetchImpl,target);
  if(!event || event.type!=='message' || !event.replyToken || !event.message || event.message.type!=='text') return {handled:false};
  if(isDummyVerifyReplyToken(event.replyToken)) return {handled:true,booking_id:'',automation_status:'VERIFY_TOKEN_SKIPPED'};
  const booking=parseBookingText(event.message.text);
  if(!booking){
    if(!target.enabled && !isRedeliveryEvent(event) && OwnerApproval.automationReadiness(env).ready){
      const ownerDigestRes=await DailyDigest.handleOwnerDigestQuery(event,env,{
        signatureVerified:options.signatureVerified===true,
        replyFn:(replyToken,msg)=>replyFlex(replyToken,msg,env.LINE_CHANNEL_ACCESS_TOKEN,fetchImpl)
      });
      if(ownerDigestRes&&ownerDigestRes.handled) return {handled:true,booking_id:'',automation_status:ownerDigestRes.status};
      const statusRes=await StatusLookup.handleStatusQuery(event,env,{
        signatureVerified:options.signatureVerified===true,
        replyFn:(replyToken,msg)=>replyFlex(replyToken,msg,env.LINE_CHANNEL_ACCESS_TOKEN,fetchImpl)
      });
      if(statusRes&&statusRes.handled) return {handled:true,booking_id:'',automation_status:statusRes.status};
      const faqRes=await SmartFaq.handleFaqQuery(event,{
        env,
        signatureVerified:options.signatureVerified===true,
        replyFn:(replyToken,msg)=>replyFlex(replyToken,msg,env.LINE_CHANNEL_ACCESS_TOKEN,fetchImpl)
      });
      if(faqRes&&faqRes.handled) return {handled:true,booking_id:'',automation_status:faqRes.status};
    }
    return {handled:false};
  }
  const earlyReadiness=OwnerApproval.automationReadiness(env);
  if(!earlyReadiness.ready && !NativeConsent.enabled(env) && !InitialOutbox.enabled(env) && isRedeliveryEvent(event)){
    return {handled:true,booking_id:'',automation_status:'REDELIVERY_REPLY_SKIPPED'};
  }
  if(NativeConsent.enabled(env) &&
     (options.signatureVerified!==true || !NativeConsent.ready(env)))
    throw Object.assign(new Error('Signed native consent prerequisites unavailable'),
      {code:'LINE_NATIVE_CONSENT_NOT_READY'});
  TestTarget.assertDurable(env,target);
  TestTarget.scopedEvent(event,target); // Missing original ID cannot gain a derived identity.
  // One event-local WebReady fetch. Do not cache across customer requests.
  // Preserve exact snapshot while poster and canonical price resolve in parallel.
  let webReadySnapshot;
  const publicDataBase=target.origin+'/api/kk-data';
  const sharedFetch=async (url, options)=>{
    if(url!==publicDataBase+WEB_READY_QUERY) return fetchImpl(url,options);
    if(!webReadySnapshot) webReadySnapshot=Promise.resolve().then(()=>
      fetchImpl(url,options)).then(async response=>({
        ok:response.ok,
        status:response.status,redirected:response.redirected,url:response.url,
        text:response.ok ? await response.text() : ''
      }));
    const snapshot=await webReadySnapshot;
    return {...snapshot,text:async()=>snapshot.text};
  };
  const [poster,canonical]=await Promise.all([
    resolvePoster(booking,sharedFetch,env).catch(()=> ''),
    resolveCanonicalPackage(booking,sharedFetch,env).catch(()=> null)
  ]);
  booking.poster_image_url=poster;

  const readiness=OwnerApproval.automationReadiness(env);
  if(NativeConsent.enabled(env)&&!readiness.ready)
    throw Object.assign(new Error('Canonical owner approval bindings unavailable'),
      {code:'LINE_NATIVE_CONSENT_NOT_READY'});
  if(InitialOutbox.enabled(env)&&options.signatureVerified!==true){
    throw Object.assign(new Error('Verified initial notification event required'),
      {code:'LINE_INITIAL_OUTBOX_VERIFIED_EVENT_REQUIRED'});
  }
  if(InitialOutbox.enabled(env)&&!readiness.ready){
    throw Object.assign(new Error('Initial notification automation unavailable'),
      {code:'LINE_INITIAL_OUTBOX_DISPATCH_NOT_READY'});
  }
  if(InitialOutbox.enabled(env)&&!canonical){
    // Redelivery may already have a SENT or uncertain initial leg. A changed
    // public snapshot must not escape the ledger through the legacy reply.
    console.warn('[line-booking-automation]',JSON.stringify({
      status:'CANONICAL_REVIEW_REQUIRED',
      reason:'PUBLIC_EVENT_NOT_BOOKABLE_OR_CANONICAL_UNVERIFIED',
      requires_manual_delivery_review:true
    }));
    return {handled:true,booking_id:'',automation_status:'CANONICAL_REVIEW_REQUIRED',
      requires_manual_delivery_review:true,owner_notifications:0,customer_notifications:0};
  }
  // Validate canonical bookability FIRST. A hidden/invalid event retains the
  // existing fail-closed warning even if the customer also omitted a field.
  // For admitted events, always require a nickname, even in REPLY_ONLY mode:
  // otherwise the generic Flex would falsely imply a viable booking request.
  // Owner-only sender identity checks stay guarded by automation readiness.
  const senderUserId=event.source&&event.source.userId;
  const missingSender=!senderUserId;
  const invalidSender=readiness.ready && !LineIdentity.isUserId(senderUserId);
  const nonPrivateSender=readiness.ready && (!event.source || event.source.type!=='user');
  if(canonical && (!booking.nickname || invalidSender || nonPrivateSender)){
    const missingName=!booking.nickname;
    const isEn=booking.lang==='en';
    await replyFlex(event.replyToken,{
      type:'text',
      text:missingName
        ? (isEn
          ? 'Please include your nickname in the booking message and send it again so we can check availability.'
          : 'กรุณาระบุชื่อเล่นในข้อความจอง แล้วส่งใหม่อีกครั้งเพื่อให้ร้านตรวจสอบคิวค่ะ')
        : missingSender||nonPrivateSender
          ? (isEn
            ? 'Please send your booking request from a 1-on-1 chat with our LINE OA so we can check availability.'
            : 'กรุณาส่งคำขอจองจากแชทส่วนตัวกับ LINE OA เพื่อให้ร้านตรวจสอบได้ค่ะ')
          : (isEn
            ? 'We could not verify your LINE account for booking. Please send a new request from a 1-on-1 chat with our LINE OA.'
            : 'ยังไม่สามารถตรวจสอบบัญชี LINE สำหรับจองได้ค่ะ กรุณาส่งคำขอใหม่จากแชทส่วนตัวกับ LINE OA')
    },env.LINE_CHANNEL_ACCESS_TOKEN,fetchImpl);
    // A signed but malformed sender cannot reach private consent lookup,
    // Pending writer or owner Push. Acknowledge safely without provider retry.
    return {handled:true,booking_id:'',
      automation_status:invalidSender&&!missingSender&&!missingName&&!nonPrivateSender
        ? 'CUSTOMER_IDENTITY_INVALID' : 'CUSTOMER_DETAILS_REQUIRED'};
  }

  if(NativeConsent.enabled(env) && readiness.ready && canonical){
    // Validate timestamp, signed identity and canonical event ID BEFORE any
    // Pending/outbox write. Consent issuance after mutation must never discover
    // an expired or malformed event and strand a private owner notification.
    NativeConsent.issue({bookingId:'BK-NATIVE-PREFLIGHT',
      requestId:Intake.requestIdFromLineEvent(event),
      userId:senderUserId,timestamp:event.timestamp},env);
    // A Preview flag cannot enable native consent against an old GAS version.
    // Fail BEFORE createLineBookingPending and its private delivery intents.
    await NativeConsent.preflightGas(env,fetchImpl,OwnerApproval.appsScriptCall);
  }

  let pending=null;
  let automationStatus=readiness.ready?'CANONICAL_REQUIRED':'REPLY_ONLY';
  if(readiness.ready && canonical){
    // Only a signature-verified webhook identity may unlock a backend Terms
    // receipt. In authenticated mode, old text/Cookies cannot bypass this gate.
    let termsStatus=booking.terms_acknowledged===true ? 'LINE_MESSAGE_CONFIRMED' : 'NOT_CONFIRMED';
    if(env.KK_CUSTOMER_LOGIN_ENABLED==='true'){
      const receipt=await IdentityReceipt.lookupSignedLineAcceptance(
        event,env,fetchImpl,{signatureVerified:options.signatureVerified===true}
      );
      termsStatus=receipt.status;
      if(receipt.accepted===true) {
        booking.terms_version=TermsEvidence.VERSION;
        booking.terms_identity_verified=true;
      }
    }
    if(env.KK_CUSTOMER_LOGIN_ENABLED==='true' &&
       termsStatus!=='VERIFIED_LINE_IDENTITY_TERMS_ACCEPTED'){
      if(InitialOutbox.enabled(env)){
        // Receipt availability may have changed after this same event created
        // Pending. Do not assert absence or escape the initial ledger via Reply.
        return {handled:true,booking_id:'',automation_status:'TERMS_EVIDENCE_REVIEW_REQUIRED',
          requires_manual_delivery_review:true,owner_notifications:0,customer_notifications:0};
      }
      // Do not create Pending or send an owner approval card for a LINE user
      // without a current authenticated receipt. Still acknowledge safely.
      automationStatus='TERMS_EVIDENCE_REQUIRED';
      // Do not send the generic "received booking" Flex when the signed LINE
      // identity has no current server-side consent evidence or the private
      // evidence store is unavailable. No Pending/Owner notification happened.
      await replyFlex(event.replyToken,{
        type:'text',
        text:'ยังไม่ได้บันทึกคำขอจองค่ะ\nระบบยังตรวจสอบหลักฐานการยอมรับเงื่อนไขจากบัญชี LINE นี้ไม่ได้ กรุณาเปิด '+target.origin+'/ เชื่อม LINE และยอมรับเงื่อนไข แล้วส่งคำขอใหม่อีกครั้ง หรือแจ้งร้านให้ช่วยตรวจสอบค่ะ'
      },env.LINE_CHANNEL_ACCESS_TOKEN,fetchImpl);
      return {handled:true,booking_id:'',automation_status:automationStatus};
    }else{
      const initialContext=InitialOutbox.enabled(env)?InitialOutbox.contextJson(booking,canonical,termsStatus):undefined;
      pending=await OwnerApproval.createPendingBooking(event,booking,canonical,env,fetchImpl,{initialContext});
      if(InitialOutbox.enabled(env)){
        const frozen=InitialOutbox.parseContext(pending.initial_outbox.context_json,pending.initial_outbox.context_hash);
        const customerCard=buildBookingFlex({event:frozen,package:frozen,
          customer:frozen,booking:{booking_id:pending.booking_id},lang:booking.lang});
        if(NativeConsent.enabled(env) && frozen.terms_status!=='VERIFIED_LINE_IDENTITY_TERMS_ACCEPTED'){
          customerCard.contents.footer=NativeConsent.consentFooter(NativeConsent.issue({
            bookingId:pending.booking_id,requestId:pending.initial_outbox.request_id,
            userId:senderUserId,timestamp:event.timestamp
          },env),env);
        }
        return InitialOutbox.deliver({envelope:pending.initial_outbox,replyToken:event.replyToken,
          expected:{bookingId:pending.booking_id,requestId:pending.request_id,
            contextHash:InitialOutbox.hash(initialContext),ownerTarget:OwnerApproval.ownerTargetId(env),customer:senderUserId},
          messages:{
            OWNER_APPROVAL_PUSH:OwnerApproval.ownerApprovalMessage({...frozen,booking_id:pending.booking_id,
              request_id:pending.initial_outbox.request_id},env),
            CUSTOMER_PENDING_REPLY:customerCard
          }
        },{appsScriptCall:p=>OwnerApproval.appsScriptCall(p,env,fetchImpl),
          lineToken:env.LINE_CHANNEL_ACCESS_TOKEN,dispatchSecret:InitialOutbox.configuration(env),fetchImpl});
      }
      // A canonical row replay does not prove either initial notification was
      // delivered. Do not repeat the owner push or reuse a reply token; retain
      // explicit delivery-review evidence until canonical receipts exist.
      // Unknown/stringified replay metadata is never evidence of a fresh row.
      if(pending.idempotent_replay!==false){
        console.warn('[line-booking-automation]',JSON.stringify({
          status:'PENDING_DELIVERY_REVIEW_REQUIRED',
          reason:pending.idempotent_replay===true?'CANONICAL_BOOKING_REPLAY':'CANONICAL_REPLAY_UNVERIFIED',
          requires_manual_delivery_review:true
        }));
        return {handled:true,booking_id:pending.booking_id,
          automation_status:'PENDING_DELIVERY_REVIEW_REQUIRED',
          requires_manual_delivery_review:true};
      }
      await OwnerApproval.notifyOwner({
        booking_id:pending.booking_id,
        event_name:booking.event_name,
        event_date:booking.event_date,
        package_name:canonical.package_name,
        price_display:canonical.price_display,
        nickname:booking.nickname,
        phone:booking.phone,
        pickup_time:booking.pickup_time,
        terms_status:termsStatus,
        terms_version:booking.terms_version||''
      },env,fetchImpl);
      automationStatus='PENDING_OWNER_APPROVAL';
    }
  }else if(readiness.ready && !canonical){
    console.warn('[line-booking-automation]',JSON.stringify({
      status:'FAIL_CLOSED_CANONICAL_REQUIRED',
      reason:'PUBLIC_EVENT_NOT_BOOKABLE_OR_CANONICAL_UNVERIFIED'
    }));
  }

  const safePackage=canonical || {package_name:booking.package_name,price_display:booking.lang==='en'?'Price to be confirmed':'รอร้านตรวจสอบราคา'};
  const flex=buildBookingFlex({
    event:booking,
    package:safePackage,
    customer:{nickname:booking.nickname,pickup_time:booking.pickup_time},
    booking:pending?{booking_id:pending.booking_id}:{},
    lang:booking.lang
  });
  await replyFlex(event.replyToken,flex,env.LINE_CHANNEL_ACCESS_TOKEN,fetchImpl);
  return {handled:true,booking_id:pending&&pending.booking_id||'',automation_status:automationStatus};
}
module.exports=async function handler(req,res){
  try{
    const parsedUrl=new URL(String(req&&req.url||'/'),'https://kk-local.invalid');
    if(parsedUrl.searchParams.get('bot')==='agent'){
      return DailyDigest.handleAgentWebhook(req,res,{env:process.env,fetchImpl:fetch});
    }
  }catch(_){}
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='POST'){res.statusCode=405; return res.end('Method Not Allowed');}
  const secret=String(process.env.LINE_CHANNEL_SECRET||'').trim();
  const token=String(process.env.LINE_CHANNEL_ACCESS_TOKEN||'').trim();
  if(!secret || !token){res.statusCode=503; return res.end('LINE Messaging API is not configured');}
  const body=rawBody(req);
  const sig=req.headers && (req.headers['x-line-signature']||req.headers['X-Line-Signature']);
  if(!validSignature(body,sig,secret)){res.statusCode=401; return res.end('Invalid signature');}
  let payload;
  try{
    payload=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body));
    if(!payload||typeof payload!=='object'||Array.isArray(payload)||!Array.isArray(payload.events))throw new Error('Invalid envelope');
  }catch(_){res.statusCode=400;return res.end('Invalid JSON');}
  let admission,target;
  try{
    admission=TestAdmission.configuration(process.env);
    TestAdmission.assertOwnerAllowed(process.env,admission);
    target=bookingTarget(process.env);
    TestTarget.assertHost(req,target);
    TestTarget.assertDurable(process.env,target);
  }catch(_){res.statusCode=503;return res.end('LINE booking test configuration unavailable');}
  const events=(Array.isArray(payload.events)?payload.events:[])
    .filter(event=>TestAdmission.isEventAllowed(event,admission)&&TestTarget.isEventAllowed(event,target));
  const transport=TestTarget.guardFetch(fetch,target);
  const nativeTest=target.enabled && NativeConsent.enabled(process.env);
  if(nativeTest){
    const botId=process.env.KK_LINE_BOOKING_TEST_BOT_ID;
    if(!LineIdentity.isUserId(botId)||botId.trim()!==botId){
      res.statusCode=503;return res.end('LINE test bot is not configured');
    }
    if(payload.destination!==botId){
      res.statusCode=403;return res.end('LINE test destination refused');
    }
    if(events.length && await LineMessaging.getBotUserId(token,transport)!==botId){
      res.statusCode=503;return res.end('LINE test token is not verified');
    }
  }
  // Native staging accepts only the isolated booking and delivery flow.
  const inboxStore=nativeTest ? null : inboxPersistFn(process.env,transport);
  // Persist only verified events; Inbox failure remains isolated from the existing booking reply path.
  const inboxPromise=InboxTee.persistVerifiedEvents(events,inboxStore,{
    profileFn:async userId=>LineMessaging.getProfile(userId,token,transport),
    mediaFn:async (event,message)=>InboxMedia.capture(event,message,{
      token,fetchImpl:transport
    })
  }).then(receipt=>{
    if(receipt.media_errors&&receipt.media_errors.length)console.warn('[line-inbox-media]',JSON.stringify({count:receipt.media_errors.length,codes:receipt.media_errors.map(x=>x.code)}));
    return receipt;
  }).catch(err=>({status:'FAILED_ISOLATED',error:err&&err.message?err.message:'inbox failed'}));
  try{
    for(const event of events){
      // The owner handler consumes unrecognized staging postbacks.
      const nativeConsent=await NativeConsent.processPostback(event,process.env,transport,{
        signatureVerified:true,appsScriptCall:OwnerApproval.appsScriptCall,
        reply:OwnerApproval.replyMessage
      });
      if(nativeConsent.handled) continue;
      const ownerDecision=await OwnerApproval.processOwnerPostback(event,process.env,transport);
      if(ownerDecision.handled) continue;
      try{
        await processEvent(event,process.env,transport,{signatureVerified:true});
      }catch(eventErr){
        // LINE Reply API HTTP 400 (expired/used replyToken) is non-retryable.
        // Returning 500 causes LINE webhook redelivery loops and can drop remaining
        // batch events or inbox persistence; log redacted diagnostic and continue.
        if(eventErr && eventErr.code==='LINE_BOOKING_REPLY_FAILED' && eventErr.status===400){
          console.warn('[line-webhook]',JSON.stringify(safeLineReplyDiagnostic(eventErr)));
          continue;
        }
        throw eventErr;
      }
    }
    await inboxPromise;
    res.statusCode=200;
    return res.end('OK');
  }
  catch(err){
    await inboxPromise.catch(()=>{});
    console.error('[line-webhook]',JSON.stringify(safeLineReplyDiagnostic(err)));
    res.statusCode=500;
    return res.end('Processing failed');
  }
};
module.exports._test={isDummyVerifyReplyToken,isRedeliveryEvent,safeLineReplyDiagnostic,inboxPersistFn,rawBody,validSignature,parseBookingText,parseCsv,norm,canonicalDate,resolveEventRow,resolvePoster,resolveCanonicalPackage,templateIdFromWebPackageId,packageLabel,formatCanonicalPrice,replyFlex,processEvent,OwnerApproval};
