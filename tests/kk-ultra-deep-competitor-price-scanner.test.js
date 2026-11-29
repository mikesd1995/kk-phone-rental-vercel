'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const P=require('../server/kk-ultra-deep-competitor-price-scanner.js');

test('extracts only known competitor X URLs',()=>{
 assert.equal(P.competitorFromUrl('https://x.com/minibestt/status/123'),'minibestt');
 assert.equal(P.competitorFromUrl('https://twitter.com/fundaybuddy/status/9'),'fundaybuddy');
 assert.equal(P.competitorFromUrl('https://x.com/randomshop/status/1'),'');
 assert.equal(P.competitorFromUrl('https://example.com/minibestt'),'');
});

test('parses bounded rental prices without accepting ticket-scale values',()=>{
 assert.equal(P.parsePrice('เช่า vivo X300 590฿ + lens 200'),590);
 assert.equal(P.parsePrice('ราคา: 690 บาท'),690);
 assert.equal(P.parsePrice('ticket 6500 บาท'),null);
});

test('requires title overlap for exact-event evidence',()=>{
 const candidate={event_key:'E1',title:'LYKN REFLEXION CONCERT'};
 const good=P.rowToEvidence({
  href:'https://x.com/minibestt/status/123',
  title:'LYKN REFLEXION CONCERT เช่า vivo X300 790฿'
 },candidate);
 assert.ok(good);
 assert.equal(good.price,790);
 assert.equal(good.exact_event,false);
 assert.equal(good.source_verified,false);

 const bad=P.rowToEvidence({
  href:'https://x.com/minibestt/status/456',
  title:'NCT concert เช่า vivo X300 790฿'
 },candidate);
 assert.equal(bad,null);
});

test('scan batch remains zero-write and dedupes evidence',async()=>{
 const runner=async()=>[
  {href:'https://x.com/minibestt/status/1',title:'LYKN REFLEXION CONCERT vivo X300 790฿'},
  {href:'https://x.com/minibestt/status/1',title:'LYKN REFLEXION CONCERT vivo X300 790฿'},
  {href:'https://x.com/fundaybuddy/status/2',title:'LYKN REFLEXION CONCERT phone rental 890 บาท'}
 ];
 const out=await P.scanBatch([{event_key:'E1',title:'LYKN REFLEXION CONCERT'}],{ddgs_runner:runner,max_post_reads:0});
 assert.equal(out.production_writes,0);
 assert.equal(out.evidence.length,0);
 assert.equal(out.unverified_lead_count,2);
 assert.equal(out.competitor_count,0);
});


test('phone base plus lens add-on is not misclassified as bundle price',()=>{
 assert.equal(P.packageType('vivo X300 เครื่อง 690฿ + Lens +200'),'PHONE_ONLY');
 assert.equal(P.packageType('vivo X300 พร้อม Lens 890฿'),'PHONE_LENS');
});


test('query plan explicitly covers all locked competitor accounts',()=>{
 const q=P.buildQueries({title:'LYKN REFLEXION CONCERT'});
 assert.ok(q.length>=3+P.COMPETITORS.length);
 for(const handle of P.COMPETITORS){
  assert.ok(q.some(x=>x.includes('site:x.com/'+handle)));
 }
});

test('scan batch reports competitor universe even when exact evidence is absent',async()=>{
 const out=await P.scanBatch([{event_key:'E1',title:'Unknown Event'}],{ddgs_runner:async()=>[]});
 assert.equal(out.evidence_count,0);
 assert.equal(out.competitor_universe_count,P.COMPETITORS.length);
 assert.deepEqual(out.competitor_universe,P.COMPETITORS);
 assert.equal(out.query_strategy,'GENERIC_PLUS_PER_COMPETITOR_X');
});

const event={event_key:'E1',title:'LYKN REFLEXION CONCERT',event_date:'2026-12-07'};
const post='https://x.com/minibestt/status/123';
const meta=(description,url=post)=>'<meta property="og:url" content="'+url+'"><meta property="og:description" content="'+description+'">';
const lead={source_url:post};
test('post identity rejects profile, non-HTTPS, credentials and lookalike host',()=>{
 for(const url of ['https://x.com/minibestt','http://x.com/minibestt/status/123','https://user@x.com/minibestt/status/123','https://evil.x.com/minibestt/status/123','https://x.com:444/minibestt/status/123','https://x.com/minibestt/status/123/photo/1'])assert.equal(P.postIdentity(url),null);
});
test('source metadata binds exact event, date, model, focal length and single price',()=>{
 for(const [scope,id] of [['vivo X300 Pro เครื่องเปล่า','TPL-VIVO-X300-PRO-PHONE'],['vivo X300 Pro พร้อมเลนส์','TPL-VIVO-X300-PRO-BUNDLE'],['vivo X500 Pro Max เครื่องเปล่า','TPL-VIVO-X500-PRO-MAX-PHONE'],['vivo X500 Pro Max พร้อมเลนส์ 200mm','TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM'],['vivo X500 Pro Max พร้อมเลนส์ 400mm','TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM']]){
  const result=P.scopedPostEvidence(lead,event,meta('LYKN REFLEXION CONCERT 7 ธันวาคม 2569 เช่า '+scope+' 1090 บาท'));
  assert.equal(result?.template_id,id,scope);assert.equal(result.event_date,event.event_date);assert.equal(result.price,1090);assert.equal(result.source_verified,true);
 }
});
test('no exact quote from wrong post, wrong day, ambiguous model/lens, ticket or multiple amounts',()=>{
 const prefix='LYKN REFLEXION CONCERT 2026-12-07 เช่า ';
 const good=prefix+'vivo X500 Pro Max พร้อมเลนส์ 400mm 1490 บาท';
 assert.equal(P.scopedPostEvidence(lead,event,meta(good,'https://x.com/minibestt/status/999')),null);
 for(const desc of [good.replace('2026-12-07','2026-12-06'),good+' 2026-12-08',good+' 790 บาท',good+' มัดจำ 100 บาท',good+' บัตร 1590 บาท',good.replace('400mm','200mm 400mm'),good.replace('X500 Pro Max','X500 Pro'),good+' X300 Pro',good+' …',good.replace('LYKN REFLEXION CONCERT','LYKN CONCERT')])assert.equal(P.scopedPostEvidence(lead,event,meta(desc)),null,desc);
});
test('scanner fetches source once per post, traverses every shop, keeps unverified leads separate',async()=>{
 let queries=0,reads=0;
 const out=await P.scanBatch([event],{ddgs_runner:async()=>{queries++;return [{href:post,title:'LYKN REFLEXION CONCERT rental 1090 บาท'}]},fetchFn:async(url,init)=>{
  reads++;assert.equal(url,post);assert.equal(init.redirect,'manual');
  return {ok:true,status:200,headers:{get:k=>k==='content-type'?'text/html':null},text:async()=>meta('LYKN REFLEXION CONCERT 2026-12-07 เช่า vivo X500 Pro Max เครื่องเปล่า 1090 บาท')};
 }});
 assert.equal(queries,P.buildQueries(event).length);assert.equal(reads,1);assert.equal(out.evidence_count,1);assert.equal(out.unverified_lead_count,0);assert.equal(out.production_writes,0);
 const blocked=await P.scanBatch([event],{ddgs_runner:async()=>[{href:post,title:'LYKN REFLEXION CONCERT 1090 บาท'}],fetchFn:async()=>{throw Error('blocked')}});
 assert.equal(blocked.evidence_count,0);assert.equal(blocked.unverified_leads[0].reason,'POST_READ_UNAVAILABLE');
});
