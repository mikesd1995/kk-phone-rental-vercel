'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');

test('storefront day logic is pinned to Asia/Bangkok instead of browser local midnight', () => {
  assert.match(source, /timeZone:"Asia\/Bangkok"/);
  assert.match(source, /var TODAY_TS = bangkokMidnightTs\(bangkokDayKey\(new Date\(\)\)\)/);
  assert.match(source, /function concertTs\(c\)\{ var key=eventDateKey/);
});

test('storefront freshness label describes check time rather than claiming source update time', () => {
  assert.match(source, /updated_prefix:"ตรวจสอบข้อมูลเมื่อ"/);
  assert.match(source, /updated_prefix:"Data checked at"/);
  assert.match(source, /\(Bangkok\)/);
});

test('booking and waitlist LINE messages include event venue', () => {
  assert.match(source, /"📍 "\+tr\("line_venue"\)\+": "\+lineVal\(c&&c\.venue\)/);
  assert.match(source, /tr\("line_venue"\)\+" : "\+lineVal\(c&&c\.venue\)/);
});

test('source event notes stay available for internal processing but are never displayed in the public event modal', () => {
  assert.ok(source.includes('String(r.event_note||r.web_note||"").trim()'));
  const modal = source.slice(source.indexOf('function showModal(c,options){'), source.indexOf('var PACKAGE_CLOSE_SELECTOR'));
  assert.doesNotMatch(modal, /webNote|modal-event-note|sanitizePublicText|publicSubtitle|packageSpecForLanguage/);
});

test('month and availability filter choices can be reflected in the URL', () => {
  assert.match(source, /function syncBrowseUrl\(\)/);
  assert.match(source, /searchParams\.set\("filter",currentFilter\)/);
  assert.match(source, /searchParams\.set\("month",currentMonth\)/);
  assert.match(source, /setFilter\(b\.getAttribute\("data-filter"\)\|\|"all",\{updateUrl:true\}\)/);
});


test('verified promotion can expose inquiry-only events without inventing a price', () => {
  assert.match(source, /\[INQUIRY_ONLY\]/);
  assert.match(source, /if\(inquiryOnly\)\{ price=0; \}/);
  assert.match(source, /if\(price<=0 && !inquiryOnly\) avail = false;/);
  assert.match(source, /badge_inquiry:"สอบถามราคา"/);
  assert.match(source, /inquiry_available:"เช็กคิว \/ สอบถามราคากับร้าน"/);
  assert.match(source, /p\.inquiryOnly\?tr\("ask_this"\):tr\("book_this"\)/);
  assert.match(source, /\(p&&p\.inquiryOnly\)\?tr\("ask_price"\):fmtPriceLine/);
});


test('internal package notes never reach the customer modal', () => {
  assert.match(source, /function looksInternalPublicText\(raw\)/);
  assert.match(source, /capacity\\s\*\(\?:tight\|blocked\|readback\)/);
  assert.match(source, /function sanitizePublicText\(raw\)/);
  assert.doesNotMatch(source, /var publicSubtitle=packagePublicSubtitle\(p\)/);
  assert.doesNotMatch(source, /if\(p\.useCase\)\{var uEl=.*p\.useCase/);
  assert.doesNotMatch(source, /if\(p\.note\)\{var nEl=.*p\.note/);
});

test('modal package rows render only model, price and booking action', () => {
  const modal = source.slice(source.indexOf('function showModal(c,options){'), source.indexOf('var PACKAGE_CLOSE_SELECTOR'));
  assert.match(modal, /className="ph-model"/);
  assert.match(modal, /className="ph-price"/);
  assert.ok(modal.includes('bookBtn.href=getBookingUrl(c,p)'));
  assert.doesNotMatch(modal, /className="ph-note"|className="ph-spec"/);
});

test('event modal contains only name, date, venue, and availability-based packages', () => {
  const modal = source.slice(source.indexOf('function showModal(c,options){'), source.indexOf('var PACKAGE_CLOSE_SELECTOR'));
  assert.ok(modal.includes('getElementById("modal-title")'));
  assert.ok(modal.includes('getElementById("modal-date")'));
  assert.ok(modal.includes('getElementById("modal-venue")'));
  assert.ok(modal.includes('availPkgs(c)'));
  assert.doesNotMatch(modal, /eventNoteEl|publicEventNote/);
  assert.ok(modal.includes('fullBox.textContent=tr("full_title")'));
  assert.doesNotMatch(modal, /full_body/);
});


test('all explicitly hidden package rows keep the event online as waitlist', () => {
  assert.match(source, /var pkgMap=\{\}, pkgPresence=\{\};/);
  assert.match(source, /pkgPresence\[id\]=true;/);
  assert.match(source, /var hasPkgSheet = !!pkgPresence\[eventId\];/);
  assert.match(source, /Package visibility and event visibility are separate concerns/);
  assert.doesNotMatch(source, /hiddenByPackages/);
  assert.match(source, /if\(currentFilter==="full"\)\s+return vis\.filter\(function\(c\)\{return !c\.inquiryOnly && availCnt\(c\)===0;\}\);/);
  assert.match(source, /if\(!avail\) track\("waitlist_card_open"/);
  assert.match(source, /showModal\(c\);/);
  assert.doesNotMatch(source, /waitlist_card_click/);
});


test('browser sanitizer blocks observed machine tokens while preserving customer copy', () => {
  const start = source.indexOf('function looksInternalPublicText(raw){');
  const end = source.indexOf('function packagePublicSubtitle(p){', start);
  assert.ok(start >= 0 && end > start);
  const sanitizer = Function(source.slice(start, end) + '; return sanitizePublicText;')();

  for (const token of [
    'WEEKDAY_FALLBACK_HIGH_FANDOM_2026-09-28',
    'OWNER_PRICE_ADJUST_2026-09-28_BIG_EVENT_COLLISION',
    'EXACT_EVENT_COMPETITOR_690_2026-09-28',
    'PROVISIONAL_MARKET_BENCHMARK_2026-09-28',
    'PROVISIONAL_BIG_EVENT_COLLISION_2026-09-28',
    'WEEKDAY_FANDOM_TIER_2026-09-28',
  ]) {
    assert.equal(sanitizer(token), '');
  }
  assert.equal(sanitizer('เหมาะกับถ่ายเวทีไกล ซูมชัด'), 'เหมาะกับถ่ายเวทีไกล ซูมชัด');
});

test('event card, filters and LINE URL agree on contact-only, waitlist and bookable states', async () => {
  const section=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i+1);assert.ok(i>=0&&j>i,a);return source.slice(i,j);};
  const row={event_id:'EVT-20991220-SAFE',event_name:'Test',action_for_web:'show',booking_status_for_web:'เปิดจอง',
    available_phone_count:'2',available_lens_count:'1',event_date_text:'20/12/2099'};
  const offer={event_id:row.event_id,package_id:'PKG-1',pkg_type:'phone_only',package_status:'available',
    model_display:'Phone',available_count:'1',price:'900'};
  let event,offers;
  const ctx={currentLang:'en',LINE_OA:'https://line.invalid/?',currentMonth:'all',currentSearch:'',
    fetchWebRows:async()=>[event],fetchPkgRows:async()=>{if(!offers)throw Error('network');return offers;},
    isFuture:()=>true,isSoon:()=>false,isToday:()=>false,storefrontPosterOverride:()=>'',getImgCandidates:()=>[],
    sanitizePublicText:v=>String(v||''),fmtDate:String,lineVal:String,toNum:v=>Number(v)||0,hasVal:v=>v!==''&&v!=null,
    tr:k=>k,isPkgVisible:p=>p.package_status!=='hidden'};
  require('node:vm').runInNewContext([
    section('function compactKey(', 'function isPkgVisible('),
    section('function dedupePackageRows(', '// ─── Concert logic'),
    section('function availPkgs(', 'function hasBrowseFilters('),
    section('function filtered(', 'function emptyMsg('),
    section('function buildEventInquiryMsg(', 'function renderEmpty('),
    section('function getBadgeText(', '\nfunction '),
    section('function getBookingUrl(', 'function buildWaitlistMsg(')
  ].join('\n'),ctx);
  async function load(delta,items) {
    event={...row,...delta};offers=items;
    return (await ctx.loadData())[0];
  }
  const count=(item,filter)=>{ctx.currentFilter=filter;return ctx.filtered([item]).length;};
  for(const items of [null,[],[{...offer,use_case:'INQUIRY_ONLY'}]]) {
    const c=await load(items===null?{phone_price:900}:{},items);
    assert.equal(ctx.availCnt(c),0);
    assert.equal(count(c,'all'),1);
    assert.equal(count(c,'available'),0);
    assert.equal(count(c,'full'),0);
    assert.equal(ctx.getBadgeText(c),'badge_inquiry');
    assert.equal(ctx.cardPriceText(c),'card_price_ask');
    const choices=ctx.availPkgs(c);
    assert.equal(choices.length,1);
    assert.equal(choices[0].inquiryOnly,true);
    assert.match(decodeURIComponent(ctx.getBookingUrl(c,choices[0])),/Could you help/);
  }
  for(const delta of [{action_for_web:'show_full'},{booking_status_for_web:'เต็มแล้ว'},
    {available_phone_count:'0'},{available_phone_count:'0.5'},{available_phone_count:'bad2'}]){
    for(const items of [[offer],null]){
      const c=await load(delta,items);
      assert.equal(ctx.availPkgs(c).length,0);
      assert.equal(ctx.getBadgeText(c),'badge_full');
      assert.equal(count(c,'full'),1);
      assert.equal(count(c,'available'),0);
    }
  }
  const hidden=await load({},[offer,{...offer,package_status:'hidden'}]);
  assert.equal(ctx.availPkgs(hidden).length,0);
  const good=await load({},[offer]);
  assert.equal(ctx.availCnt(good),2);
  assert.equal(count(good,'available'),1);
  assert.equal(ctx.getBadgeText(good),'badge_available');

  const api=require('../api/kk-data')._test;
  const header='package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case'.split(',');
  const base=[row.event_id+'-TPL-A',row.event_id,'phone_only','MODEL','Phone','NONE','',900,1,'available',1,'',1,''];
  async function projected(items){
    const csv=api.serializeCsvRows([header,...items]);
    const result=api.projectPublicFeedSinglePass('09_Web_Packages',csv);
    assert.equal(result.ok,true);
    assert.equal(result.text,api.sanitizePublicCsv('09_Web_Packages',csv).text);
    const compact=api.compactStorefrontFeed('09_Web_Packages',result.text).text;
    const entries=api.parseCsvRows(compact).slice(1).map(cells=>
      ctx.normalizePkgRow(Object.fromEntries(header.map((k,i)=>[k,cells[i]]))));
    return {entries,event:await load({},entries),text:result.text};
  }
  const removed=Object.assign(base.slice(),{9:'hidden'});
  const none=await projected([base,removed]);
  assert.equal(none.entries.length,1);
  assert.equal(none.entries[0].package_status,'hidden');
  assert.equal(ctx.availPkgs(none.event).length,0);
  const sibling=Object.assign(base.slice(),{0:row.event_id+'-TPL-B',4:'Other'});
  const mixed=await projected([base,sibling,removed]);
  assert.deepEqual(Array.from(ctx.availPkgs(mixed.event),p=>p.model),['Other']);
  const restored=await projected([removed,base]);
  assert.equal(ctx.availCnt(restored.event),2);
  for(const delta of [{11:'[INQUIRY_ONLY] ถามร้าน'},{13:'INQUIRY_ONLY'},{13:'inquiry_only'},{11:'[INQUIRY_ONLY] OWNER_PRICE_ADJUST'}]){
    const contact=await projected([Object.assign(base.slice(),delta)]);
    assert.doesNotMatch(contact.text,/INQUIRY_ONLY|OWNER_PRICE_ADJUST|,900,/i);
    assert.equal(contact.entries[0].package_status,'inquiry');
    assert.equal(ctx.availCnt(contact.event),0);
    assert.equal(ctx.getBadgeText(contact.event),'badge_inquiry');
    assert.match(decodeURIComponent(ctx.getBookingUrl(contact.event,ctx.availPkgs(contact.event)[0])),/Could you help/);
  }
  for(const status of ['hidden','full']){
    const item=await projected([Object.assign(base.slice(),{9:status,11:'[INQUIRY_ONLY]'})]);
    assert.equal(item.entries[0].package_status,status);
    assert.equal(ctx.availPkgs(item.event).length,0);
  }
});

test('a fresh empty or changed feed supersedes the cached booking modal and both caches', () => {
  const from=source.indexOf('function applyCurrentStorefront(');
  const end=source.indexOf('async function refreshStorefrontData(',from);
  assert.ok(from>0&&end>from);
  const seen=[],active={id:'A',name:'old'},card={dataset:{eventId:'A'}},list={replaceChildren:()=>seen.push('cleared')};
  const ctx={activeModalEvent:active,DEBUG_MODE:false,SWR_KEY:'fixture',
    document:{querySelectorAll:()=>[card],getElementById:id=>id==='phone-list'?list:{}},
    closeModal:()=>{ctx.activeModalEvent=null;seen.push('closed');},
    showModal:(target,opts)=>{ctx.activeModalEvent=target;seen.push(['updated',target.name,opts.skipTrack]);},
    renderConcerts:()=>{},localSwrSet:(_,data)=>seen.push(['local',data.length]),cacheSet:(_,data)=>seen.push(['session',data.length])};
  require('node:vm').runInNewContext(source.slice(from,end),ctx);
  ctx.applyCurrentStorefront([{id:'A',name:'fresh'}]);
  assert.deepEqual(seen,[['local',1],['session',1],['updated','fresh',true]]);
  assert.equal(ctx.packageFocusReturn,card);
  seen.length=0;
  ctx.applyCurrentStorefront([]);
  assert.deepEqual(seen,[['local',0],['session',0],'closed','cleared']);
  assert.equal(ctx.activeModalEvent,null);
});
