'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const V=require('../server/kk-ultra-deep-candidate-verifier.js');

test('prefilter rejects generic/noise rows before any fetch',()=>{
  const generic=V.prefilter({title:'Google',event_date:'2026-10-12',source_url:'https://google.com/'},'2026-10');
  assert.equal(generic.eligible,false);
  assert.ok(generic.reasons.includes('GENERIC_OR_MISSING_TITLE'));
  const noise=V.prefilter({title:'Bangkok Oktoberfest workshop',event_date:'2026-10-12',source_url:'https://example.com/event'},'2026-10');
  assert.equal(noise.eligible,false);
  assert.ok(noise.reasons.includes('NON_RENTAL_EVENT_SIGNAL'));
});

test('JSON-LD event verifies date venue poster and rental fit',()=>{
  const body=`<!doctype html><html><head>
  <meta property="og:image" content="https://cdn.example/poster.jpg">
  <script type="application/ld+json">
  {"@context":"https://schema.org","@type":"MusicEvent","name":"LYKN REFLEXION CONCERT","startDate":"2026-10-23T19:00:00+07:00","location":{"@type":"Place","name":"IMPACT Arena"},"image":"https://cdn.example/lykn.jpg"}
  </script></head><body></body></html>`;
  const out=V.verifyHtmlCandidate({
    title:'LYKN REFLEXION CONCERT',
    event_date:'2026-10-23',
    source_url:'https://www.thaiticketmajor.com/concert/lykn-reflexion.html'
  },body,{month:'2026-10'});
  assert.equal(out.verified,true);
  assert.equal(out.candidate.venue,'IMPACT Arena');
  assert.equal(out.candidate.event_date,'2026-10-23');
  assert.equal(out.candidate.rental_fit_score,8.2);
  assert.equal(out.poster.image_url,'https://cdn.example/lykn.jpg');
  assert.equal(out.poster.verified,true);
});

test('event page without venue or poster remains HOLD',()=>{
  const body='<html><head><title>Example Concert</title></head><body>Example Concert October 10 2026</body></html>';
  const out=V.verifyHtmlCandidate({
    title:'Example Concert',
    event_date:'2026-10-10',
    source_url:'https://www.eventpop.me/e/example'
  },body,{month:'2026-10'});
  assert.equal(out.verified,false);
  assert.ok(out.blockers.includes('VERIFIED_VENUE_REQUIRED'));
  assert.ok(out.blockers.includes('VERIFIED_POSTER_REQUIRED'));
});

test('known venue in body can satisfy venue when JSON-LD omits location',()=>{
  const body=`<html><head><meta property="og:image" content="https://cdn.example/a.jpg">
  <script type="application/ld+json">{"@type":"MusicEvent","name":"Artist Fan Meeting","startDate":"2026-10-18"}</script>
  </head><body>See you at Union Hall, Bangkok.</body></html>`;
  const out=V.verifyHtmlCandidate({
    title:'Artist Fan Meeting',
    event_date:'2026-10-18',
    source_url:'https://www.eventpop.me/e/artist-fanmeeting'
  },body,{month:'2026-10'});
  assert.equal(out.verified,true);
  assert.equal(out.candidate.venue,'Union Hall');
  assert.equal(out.candidate.rental_fit_score,9);
});

test('batch never upgrades failed source fetch to verified',async()=>{
  const out=await V.verifyBatch([{
    title:'Artist Concert',
    event_date:'2026-10-19',
    source_url:'https://www.thaiticketmajor.com/concert/example.html'
  }],{month:'2026-10'},{fetchFn:async()=>{throw Object.assign(new Error('no'),{code:'OFFLINE'})}});
  assert.equal(out.verified_count,0);
  assert.equal(out.hold_count,1);
  assert.deepEqual(out.holds[0].blockers,['SOURCE_FETCH_FAILED']);
  assert.equal(out.production_writes,0);
});


test('rejects aggregated search-result titles that previously leaked into storefront',()=>{
  const title='The Mall Lifestore Bangkapi | Bangkok - FacebookTEETEE PHILIPPINES on X: TEETEE_SCHEDULE THE MALL Bangkok Post';
  const pre=V.prefilter({
    title,
    event_date:'2026-10-18',
    source_url:'https://www.facebook.com/themalllifestorebangkapi'
  },'2026-10');
  assert.equal(pre.eligible,false);
  assert.ok(pre.reasons.includes('AGGREGATED_SEARCH_RESULT_TITLE'));
});

test('social page with event words venue and poster cannot authorize auto publish',()=>{
  const body='<html><head><meta property="og:image" content="https://cdn.example/poster.jpg"></head><body>Artist Concert at MCC Hall</body></html>';
  const out=V.verifyHtmlCandidate({
    title:'Artist Concert',
    event_date:'2026-10-18',
    source_url:'https://www.facebook.com/example/posts/123'
  },body,{month:'2026-10'});
  assert.equal(out.verified,false);
  assert.ok(out.blockers.includes('AUTHORITATIVE_EVENT_SOURCE_REQUIRED'));
});

test('structured exact event on registered official page can authorize verification; arbitrary JSON-LD cannot',()=>{
  const body=`<html><head>
  <script type="application/ld+json">
  {"@type":"MusicEvent","name":"Artist Bangkok Concert","startDate":"2026-10-20","location":{"@type":"Place","name":"Union Hall"},"image":"https://official.example/poster.jpg"}
  </script></head></html>`;
  const out=V.verifyHtmlCandidate({
    title:'Artist Bangkok Concert',
    event_date:'2026-10-20',
    source_url:'https://www.gmmtv.com/events/bangkok-concert'
  },body,{month:'2026-10'});
  assert.equal(out.verified,true);
  assert.equal(out.evidence.authoritative_event_source,true);
  for(const source_url of ['https://artist-official.example/events/bangkok-concert','https://www.songkick.com/concerts/123','https://gmmtv.com.attacker.example/events/bangkok-concert']){
   const rejected=V.verifyHtmlCandidate({title:'Artist Bangkok Concert',event_date:'2026-10-20',source_url},body,{month:'2026-10'});
   assert.equal(rejected.verified,false);assert.ok(rejected.blockers.includes('AUTHORITATIVE_EVENT_SOURCE_REQUIRED'));
  }
});


test('Live Nation Tero /show/ URL is event-specific and eligible for verifier prefilter',()=>{
  const url='https://www.livenationtero.co.th/show/1672772/the-weeknd-after-hours-til-dawn-tour/bangkok/2026-10-11/en';
  assert.equal(V.eventSpecificUrl(url),true);
  const pre=V.prefilter({title:'The Weeknd: After Hours Til Dawn Tour',event_date:'2026-10-11',source_url:url},'2026-10');
  assert.equal(pre.eligible,true);
  assert.deepEqual(pre.reasons,[]);
});

const sameDay={title:'Artist Fan Meeting',event_date:'2026-12-07',source_url:'https://www.eventpop.me/e/artist-fanmeet'};
const details={ '@type':'MusicEvent',name:sameDay.title,startDate:sameDay.event_date,location:{name:'Union Hall'},image:'https://official.example/poster.jpg'};
const page=events=>'<script type="application/ld+json">'+JSON.stringify(events)+'</script>';
test('verifier never substitutes another show or day from the same trusted event page',()=>{
 for(const events of [[{...details,startDate:'2026-12-06'}],[{...details,name:'Unrelated Fan Meeting'}],[details,{...details,location:{name:'BITEC'}}]]){
  const out=V.verifyHtmlCandidate(sameDay,page(events),{month:'2026-12'});
  assert.equal(out.verified,false);assert.ok(out.blockers.includes('VERIFIED_STRUCTURED_IDENTITY_MISMATCH'));
 }
 const out=V.verifyHtmlCandidate(sameDay,page([{...details,startDate:'2026-12-06'},details]),{month:'2026-12'});
 assert.equal(out.verified,true);assert.equal(out.candidate.event_date,'2026-12-07');
});
test('trusted unstructured detail page must independently prove one exact title and date',()=>{
 const body='<title>Artist Fan Meeting</title><meta property="og:image" content="https://official.example/poster.jpg"><p>Union Hall 7 December 2026</p>';
 assert.equal(V.verifyHtmlCandidate(sameDay,body,{month:'2026-12'}).verified,true);
 for(const bad of [body.replace('7 December','6 December'),body+'<p>8 December 2026</p>',body.replace('<title>Artist Fan Meeting','<title>Other Fan Meeting')]){
  assert.equal(V.verifyHtmlCandidate(sameDay,bad,{month:'2026-12'}).verified,false);
 }
});
test('verifier rejects invalid rollover dates and cancelled event records',()=>{
 assert.equal(V.isoDate('2026-02-30'),'');assert.equal(V.prefilter({...sameDay,event_date:'2026-12-32'},'2026-12').eligible,false);
 const out=V.verifyHtmlCandidate(sameDay,page({...details,eventStatus:'https://schema.org/EventCancelled'}),{month:'2026-12'});
 assert.equal(out.verified,false);assert.ok(out.blockers.includes('EVENT_STATUS_REQUIRES_REVIEW'));
});
test('verifier honors injected fetchImpl and rejects redirects to different path or host',async()=>{
 let count=0;const out=await V.verifyCandidate(sameDay,{month:'2026-12'},{fetchImpl:async(url,init)=>{
  count++;assert.equal(url,sameDay.source_url);assert.equal(init.redirect,'manual');
  return {ok:true,status:302,headers:{get:k=>k==='location'?'https://example.invalid/other':null}};
 }});
 assert.equal(count,1);assert.equal(out.verified,false);assert.ok(out.blockers.includes('SOURCE_FETCH_FAILED'));
});

test('batch accounts for every input including duplicates, malformed rows and unresolved sources',async()=>{
 const inputs=[sameDay,{...sameDay},null,{...sameDay,source_url:'https://www.eventpop.me/e/unavailable'}];
 const out=await V.verifyBatch(inputs,{month:'2026-12'},{fetchImpl:async(url)=>{if(url.includes('unavailable'))throw new Error('offline');return {ok:true,status:200,headers:{get:()=> 'text/html'},text:async()=>page(details)};}});
 assert.equal(out.input_count,4);assert.equal(out.verified_count,1);assert.equal(out.hold_count,2);
 assert.equal(out.verification_coverage.accounted_count,4);assert.equal(out.verification_coverage.complete,false);
 assert.equal(out.verification_coverage.unresolved_count,2);
 assert.deepEqual(out.dispositions.map(x=>x.disposition),['VERIFIED_SOURCE','DUPLICATE_SOURCE','PREFILTER_HOLD','SOURCE_HOLD']);
});
test('multiple authoritative sources coalesce only when venue and artwork agree',async()=>{
 const other={...sameDay,source_url:'https://www.thaiticketmajor.com/concert/artist.html'};
 const run=conflict=>V.verifyBatch([sameDay,other],{month:'2026-12'},{fetchImpl:async(url)=>({ok:true,status:200,headers:{get:()=> 'text/html'},text:async()=>page({...details,location:{name:conflict&&url.includes('thaiticketmajor')?'BITEC':'Union Hall'}})})});
 const good=await run(false);assert.equal(good.verified_count,1);assert.equal(good.verification_coverage.complete,true);assert.equal(good.verified_candidates[0].verified_source_urls.length,2);
 const bad=await run(true);assert.equal(bad.verified_count,0);assert.equal(bad.verification_coverage.unresolved_count,2);assert.ok(bad.dispositions.every(x=>x.blockers.includes('VERIFIED_SOURCE_METADATA_CONFLICT')));
});
test('full hold histogram is not truncated with the diagnostic sample',async()=>{
 const rows=Array.from({length:205},(_,i)=>({title:'Google '+i,event_date:'2026-12-07',source_url:'https://google.com/'}));
 const out=await V.verifyBatch(rows,{month:'2026-12'});
 assert.equal(out.hold_count,205);assert.equal(out.holds.length,200);assert.equal(out.hold_sample_truncated,true);
 assert.equal(out.verification_coverage.blocker_histogram.GENERIC_OR_MISSING_TITLE,205);assert.equal(out.dispositions.length,205);
});
