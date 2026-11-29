'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const P=require('../server/kk-ultra-deep-full-loop-v2-policy.js');
const V2=require('../server/kk-ultra-deep-full-loop-v2.js');
const Learn=require('../server/kk-ultra-deep-v2-learning-agent.js');
const Query=require('../server/kk-monthly-deep-scan-query-plan.js');
test('booking locks price but allows verified date venue poster updates',()=>{const x=P.plan({exists_in_canonical:true,booking_count:1,current_price:1290,competitor_prices:[690,890],current_date:'2026-10-14',verified_date:'2026-10-15',date_change_verified:true,current_venue:'A',verified_venue:'B',venue_change_verified:true,current_poster_url:'https://old/x.jpg',latest_official_poster_url:'https://official/x.jpg',latest_official_poster_verified:true});assert.equal(x.price_locked,true);assert.equal(x.mutations.some(m=>m.type==='UPDATE_PRICE'),false);assert.deepEqual(x.mutations.map(m=>m.type),['UPDATE_DATE','UPDATE_VENUE','UPDATE_POSTER']);});
test('hidden tombstone wins over all updates',()=>{const x=P.plan({exists_in_canonical:true,tombstone_locked:true,booking_count:1,date_change_verified:true,current_date:'a',verified_date:'b'});assert.equal(x.decision,'SKIP_HIDDEN');assert.equal(x.mutations.length,0);});
test('unbooked existing event aligns to exact competitor median',()=>{const x=P.plan({exists_in_canonical:true,current_price:690,competitor_prices:[790,890,990]});assert.equal(x.mutations[0].to,890);});
test('competitor poster is lead only and does not bypass verification',()=>{const x=P.plan({exists_in_canonical:false,exact_event_verified:true,competitor_prices:[690],competitor_poster_leads:['https://competitor/poster.jpg']});assert.equal(x.decision,'HOLD');assert.ok(x.holds.includes('VERIFIED_POSTER_REQUIRED'));assert.equal(x.poster_leads.length,1);});
test('new verified event creates with median',()=>{const x=P.plan({exists_in_canonical:false,exact_event_verified:true,latest_official_poster_verified:true,latest_official_poster_url:'https://official/p.jpg',competitor_prices:[690,890]});assert.equal(x.decision,'CREATE');assert.equal(x.mutations[0].price,790);});
test('COMPLETE requires exact readback',()=>{const plan=V2.buildPlan({month:'2026-10',candidates:[{exists_in_canonical:true,current_price:690,competitor_prices:[890]}]});assert.equal(V2.acceptance(plan,{status:'COMPLETE',production_writes:1},{exact_match:true}).status,'COMPLETE');assert.equal(V2.acceptance(plan,{status:'COMPLETE',production_writes:1},{exact_match:false}).status,'INCOMPLETE');});
test('learning agent may adapt discovery but cannot alter protected policy',()=>{const x=Learn.learn({missed_events:[{query_terms:['บวงสรวง ศิลปิน'],source:'mall'}],false_positives:[{patterns:['generic homepage']}],holds:[{holds:['VERIFIED_POSTER_REQUIRED']}]});assert.equal(x.authority.auto_apply_search_strategy,true);assert.equal(x.authority.may_change_protected_policy,false);assert.ok(x.recommendations.includes('EXPAND_POSTER_DISCOVERY_LEADS_FROM_EXACT_EVENT_COMPETITORS'));});
test('query plan covers long-tail rental-opportunity source classes',()=>{const x=Query.build({month:'2026-10',hot_fandom_terms:['William Est']});for(const tier of ['FAN_EVENT','CEREMONY','AWARD_RED_CARPET','PRESS_BRAND','MALL_COMMUNITY','COMPETITOR','ANNOUNCEMENT_CHANGE'])assert.ok(x.required_tiers.includes(tier));assert.match(x.location,/Bangkok Metropolitan Region/);assert.equal(x.hot_fandom_query_count,1);assert.ok(x.gap_tasks.some(t=>t.source_tier==='FANDOM_GRAPH'&&/William Est/.test(t.query)));});

const Rent=require('../server/kk-ultra-deep-rentability-score.js');
test('external demand score publishes strong external-market events',()=>{const x=Rent.qualify({competitor_rental_activity:90,social_engagement:85,ticket_demand:90,fandom_photo_intent:90,venue_capture_value:75,historical_market_rental:80,available_inventory:1,expected_rental_price:890});assert.equal(x.decision,'FULL_LOOP');assert.ok(x.rentability.total>=60);assert.equal(x.rentability.score_basis,'EXTERNAL_MARKET_ONLY');});
test('zero inventory blocks commercial execution',()=>{const x=Rent.qualify({competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100,available_inventory:0});assert.equal(x.decision,'NO_CAPACITY');});
test('low external score cannot be bypassed by a commercial override flag',()=>{const base={competitor_rental_activity:10,social_engagement:10,ticket_demand:10,fandom_photo_intent:10,venue_capture_value:10,historical_market_rental:10,available_inventory:1};assert.equal(Rent.qualify(base).decision,'REJECT');assert.equal(Rent.qualify({...base,verified_competitor_rental:true,strong_commercial_signal:true}).decision,'REJECT');});
test('KK booking outcomes affect discovery priority but never external demand score',()=>{const x=Learn.learn({booking_outcomes:[{booked:true,revenue:890,fandom:['William','Est']}],waitlist_signals:[{fandom:['WilliamEst']}],inquiry_signals:[{artist:['William']} ]});assert.ok(x.recommendations.includes('BOOST_ADJACENT_FANDOM_DISCOVERY_PRIORITY_ONLY'));assert.equal(x.scoring_learning.internal_outcomes_affect_external_score,false);assert.equal(x.authority.may_change_external_score_from_kk_internal_outcomes,false);assert.ok(x.scoring_learning.change_control.includes('ROLLBACK_AVAILABLE'));});

const Adapter=require('../server/kk-ultra-deep-v2-runtime-adapter.js');
test('booked existing event keeps package prices but can update metadata',()=>{const x=P.plan({exists_in_canonical:true,booking_count:1,price_targets:[{package_type:'PHONE_ONLY',current_price:690,competitor_prices:[890]}],current_venue:'A',verified_venue:'B',venue_change_verified:true});assert.equal(x.mutations.some(m=>m.type==='UPDATE_PRICE'),false);assert.equal(x.mutations.some(m=>m.type==='UPDATE_VENUE'),true);});
test('package scoped repricing never mixes package types',()=>{const x=P.plan({exists_in_canonical:true,booking_count:0,price_targets:[{package_type:'PHONE_ONLY',current_price:690,competitor_prices:[790,890,990]},{package_type:'PHONE_LENS',current_price:990,competitor_prices:[1090,1190,1290]}]});const prices=x.mutations.filter(m=>m.type==='UPDATE_PRICE');assert.equal(prices.length,2);assert.ok(prices.some(m=>m.package_type==='PHONE_ONLY'&&m.to===890));assert.ok(prices.some(m=>m.package_type==='PHONE_LENS'&&m.to===1190));});
test('V2 matcher requires canonical ID and explicit verified date move rather than assuming another show is rescheduled',()=>{const events=[{event_id:'E1',event_name:'Artist Fanmeet',event_date:'2026-10-10'}];const c={title:'Artist Fanmeet',event_date:'2026-10-11'};assert.equal(Adapter.matchForV2(c,events).ambiguous,true);assert.equal(Adapter.matchForV2({...c,canonical_event_id:'E1'},events).ambiguous,true);const m=Adapter.matchForV2({...c,canonical_event_id:'E1',date_change_verified:true},events);assert.equal(m.match.event.event_id,'E1');assert.equal(m.match.reason,'EXPLICIT_CANONICAL_ID');});
test('V2 read-only adapter excludes low-rentability new events but retains canonical maintenance',()=>{const snapshot={assets:[{asset_type:'phone',status:'ready'}],bookings:[],events:[{event_id:'E1',event_name:'Existing',event_date:'2026-10-10',venue:'A'}],web_ready:[],web_packages:[],visibility_locks:[]};const commercial={candidates:[]};const out=Adapter.buildReadOnlyPlan({month:'2026-10',snapshot,commercial,candidates:[{event_key:'new',title:'Tiny generic event',event_date:'2026-10-12',venue:'B'},{event_key:'old',title:'Existing',event_date:'2026-10-10',venue:'A'}]});assert.equal(out.excluded.some(x=>x.event_key==='new'),true);assert.equal(out.plan.decisions.some(x=>x.event_key==='old'),true);assert.equal(out.production_writes,0);});


test('external score ignores KK booking waitlist inquiry and revenue fields',()=>{const base={competitor_rental_activity:70,social_engagement:70,ticket_demand:70,fandom_photo_intent:70,venue_capture_value:70,historical_market_rental:70,available_inventory:1};const a=Rent.qualify(base),b=Rent.qualify({...base,booking_count:99,kk_booking_count:99,kk_waitlist_count:99,kk_inquiry_count:99,kk_revenue:999999});assert.equal(a.rentability.total,b.rentability.total);assert.equal(b.internal_business_signals_affect_score,false);assert.ok(b.rentability.ignored_internal_signals.includes('kk_waitlist_count'));});
test('publish threshold is 60 and watch threshold is 45',()=>{const p=Rent.qualify({competitor_rental_activity:60,social_engagement:60,ticket_demand:60,fandom_photo_intent:60,venue_capture_value:60,historical_market_rental:60,available_inventory:1});const w=Rent.qualify({competitor_rental_activity:50,social_engagement:50,ticket_demand:50,fandom_photo_intent:50,venue_capture_value:50,historical_market_rental:50,available_inventory:1});assert.equal(p.decision,'FULL_LOOP');assert.equal(p.rentability.tier,'PUBLISH');assert.equal(w.decision,'WATCH');});
test('VERIFY_MORE new event never reaches V2 create planning',()=>{const snapshot={assets:[{asset_type:'phone',status:'ready'}],bookings:[],events:[],web_ready:[],web_packages:[],visibility_locks:[]};const out=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot,commercial:{candidates:[]},candidates:[{event_key:'sparse',title:'Sparse external evidence',event_date:'2026-12-12',venue:'Hall',fandom_strength:90}]});assert.equal(out.selected_count,0);assert.equal(out.excluded[0].decision,'VERIFY_MORE');assert.equal(out.plan.planned_mutation_count,0);});

test('missing rentability evidence routes to VERIFY_MORE instead of false-negative WATCH',()=>{const q=Rent.qualify({available_inventory:1});assert.equal(q.decision,'VERIFY_MORE');assert.equal(q.signal_coverage.present,0);});
test('zero capacity remains NO_CAPACITY even with missing scoring signals',()=>{const q=Rent.qualify({available_inventory:0});assert.equal(q.decision,'NO_CAPACITY');});

const Writer=require('../server/kk-ultra-deep-v2-governed-writer.js');
test('V2 writer refuses booked price mutation',()=>{assert.throws(()=>Writer.mapMutation({type:'UPDATE_PRICE',package_type:'PHONE_ONLY',to:890},{canonical_event_id:'E1',price_locked:true}),/booked price locked/);});
test('V2 writer maps verified date venue poster to governed updateEvent',()=>{assert.equal(Writer.mapMutation({type:'UPDATE_DATE',to:'2026-10-15'},{canonical_event_id:'E1'}).event_date,'2026-10-15');assert.equal(Writer.mapMutation({type:'UPDATE_VENUE',to:'Hall B'},{canonical_event_id:'E1'}).venue,'Hall B');assert.equal(Writer.mapMutation({type:'UPDATE_POSTER',to:'https://x/p.jpg'},{canonical_event_id:'E1'}).poster_url,'https://x/p.jpg');});
test('V2 exact readback validates date and venue fields and exact event identity',()=>{const a={mutation:{type:'UPDATE_DATE'},admin:{event_id:'E1',event_date:'2026-10-15'}};assert.equal(Writer.exactMatch(a,{event:{event_id:'E1',event_date:'2026-10-15'}}),true);assert.equal(Writer.exactMatch(a,{event:{event_id:'E2',event_date:'2026-10-15'}}),false);assert.equal(Writer.exactMatch(a,{event:{event_date:'2026-10-15'}}),false);assert.equal(Writer.exactMatch({mutation:{type:'UPDATE_VENUE'},admin:{event_id:'E1',venue:'Hall B'}},{event:{event_id:'E1',venue:'Hall A'}}),false);});
test('generic V2 update executor refuses CREATE_EVENT so create must use atomic path',async()=>{await assert.rejects(()=>Writer.execute({decisions:[{event_key:'n',title:'New',event_date:'2026-10-20'}],mutations:[{event_key:'n',type:'CREATE_EVENT',price:890,poster_url:'https://x/p.jpg'}]},{executeWrites:true}),e=>e.code==='V2_CREATE_PLAN_REQUIRED');});

test('V2 create plan contains event plus phone lens and bundle prices atomically',()=>{const d={title:'Fanmeet',event_date:'2026-10-20',verified_venue:'Hall'};const m={type:'CREATE_EVENT',price:890,poster_url:'https://x/p.jpg',price_basis:'GOVERNED_FALLBACK'};const p=Writer.createPlan(d,m,[{template_id:'P',package_type:'phone_only',standard_price:690},{template_id:'L',package_type:'lens_only',standard_price:200},{template_id:'B',package_type:'phone_lens_bundle',standard_price:890}]);assert.equal(p.admin_payload.event_price_overrides.length,3);assert.equal(p.admin_payload.event_price_overrides.find(x=>x.template_id==='P').override_price,890);assert.equal(p.admin_payload.event_price_overrides.find(x=>x.template_id==='B').override_price,1090);assert.equal(p.admin_payload.event_price_overrides.find(x=>x.template_id==='L').active_override,false);});
test('V2 create plan fails closed without canonical package identities',()=>{assert.throws(()=>Writer.createPlan({title:'X',event_date:'2026-10-20',verified_venue:'Hall'},{type:'CREATE_EVENT',price:890,poster_url:'https://x/p.jpg'},[]),e=>e.code==='V2_CREATE_PACKAGE_IDENTITY_REQUIRED');});

const Requal=require('../server/kk-ultra-deep-storefront-requalification.js');
test('existing storefront low external score becomes REMOVE only with owner monthly apply',()=>{const external={competitor_rental_activity:10,social_engagement:10,ticket_demand:10,fandom_photo_intent:10,venue_capture_value:10,historical_market_rental:10};const rec=Requal.requalify({external_scoring:external,active_on_web:true});assert.equal(rec.decision,'REMOVE_RECOMMENDED');assert.equal(rec.apply_visibility_change,false);const applied=Requal.requalify({external_scoring:external,active_on_web:true,owner_monthly_reconciliation_apply:true});assert.equal(applied.decision,'REMOVE');assert.equal(applied.apply_visibility_change,true);});
test('active booking protects existing card but never changes external score',()=>{const external={competitor_rental_activity:10,social_engagement:10,ticket_demand:10,fandom_photo_intent:10,venue_capture_value:10,historical_market_rental:10};const r=Requal.requalify({external_scoring:external,active_booking_count:2,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'KEEP_PROTECTED_ACTIVE_BOOKING');assert.equal(r.score.total,10);assert.equal(r.internal_business_signals_affect_score,false);});
test('owner keep protects low score card',()=>{const external={competitor_rental_activity:5,social_engagement:5,ticket_demand:5,fandom_photo_intent:5,venue_capture_value:5,historical_market_rental:5};const r=Requal.requalify({external_scoring:external,owner_keep:true,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'OWNER_KEEP');assert.equal(r.apply_visibility_change,false);});
test('watch band keeps existing storefront card to avoid threshold churn',()=>{const external={competitor_rental_activity:50,social_engagement:50,ticket_demand:50,fandom_photo_intent:50,venue_capture_value:50,historical_market_rental:50};const r=Requal.requalify({external_scoring:external,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'WATCH_KEEP');});
test('governed writer maps monthly demand prune to event hide with lock metadata',()=>{const a=Writer.mapMutation({type:'UPDATE_VISIBILITY',to:false,visibility_lock_reason:'OWNER_MONTHLY_DEMAND_PRUNE'},{canonical_event_id:'E1'});assert.equal(a.action,'updateEvent');assert.equal(a.active_on_web,false);assert.equal(a.visibility_lock_reason,'OWNER_MONTHLY_DEMAND_PRUNE');});

test('explicit REOPENED history protects current visible card from monthly demand prune',()=>{const external={competitor_rental_activity:5,social_engagement:5,ticket_demand:5,fandom_photo_intent:5,venue_capture_value:5,historical_market_rental:5};const r=Requal.requalify({external_scoring:external,history_state:'REOPENED',active_on_web:true,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'OWNER_KEEP');assert.equal(r.apply_visibility_change,false);});
test('REOPENED history restores hidden core when monthly owner apply is active',()=>{const external={competitor_rental_activity:5,social_engagement:5,ticket_demand:5,fandom_photo_intent:5,venue_capture_value:5,historical_market_rental:5};const r=Requal.requalify({external_scoring:external,history_state:'REOPENED',active_on_web:false,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'RESTORE_OWNER_REOPEN');assert.equal(r.apply_visibility_change,true);assert.equal(r.visibility_mutation.to,true);});
test('non-locked hidden SEEN_CORE may reactivate only after external demand gate and capacity pass',()=>{const external={competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100};const r=Requal.requalify({external_scoring:external,history_state:'SEEN_CORE',active_on_web:false,available_inventory:1,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'REACTIVATE');assert.equal(r.apply_visibility_change,true);assert.equal(r.visibility_mutation.to,true);});
test('hidden event with zero capacity stays hidden even with perfect external demand',()=>{const external={competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100};const r=Requal.requalify({external_scoring:external,history_state:'SEEN_CORE',active_on_web:false,available_inventory:0,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'HIDDEN_NO_CAPACITY');assert.equal(r.apply_visibility_change,false);});
test('LOCKED tombstone beats score and restore intent',()=>{const external={competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100};const r=Requal.requalify({external_scoring:external,history_state:'LOCKED',active_on_web:false,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'OWNER_HIDDEN');assert.equal(r.apply_visibility_change,false);});

test('monthly diff reports added removed and kept storefront event ids',()=>{const d=Requal.monthlyDiff({before_visible_event_ids:['A','B'],after_visible_event_ids:['B','C'],event_details:[{event_id:'A',reason:'low demand'},{event_id:'C',reason:'new qualified'}]});assert.equal(d.added_count,1);assert.equal(d.removed_count,1);assert.equal(d.kept_count,1);assert.equal(d.added[0].event_id,'C');assert.equal(d.removed[0].event_id,'A');});

const Subevent=require('../server/kk-ultra-deep-fandom-subevent.js');
test('same-date same-venue fandom subevent attaches to visible parent instead of duplicating storefront card',()=>{const x=Subevent.classify({event_date:'2026-10-09',venue:'Union Hall 2, Union Mall'},{event_id:'FANIVAL-09',event_date:'2026-10-09',venue:'Union Hall, Union Mall',active_on_web:true});assert.equal(x.decision,'ATTACH_TO_PARENT');});
test('high-demand child never auto reopens hidden parent',()=>{const x=Subevent.classify({event_date:'2026-10-11',venue:'Union Hall 2, Union Mall'},{event_id:'FANIVAL-11',event_date:'2026-10-11',venue:'Union Hall, Union Mall',active_on_web:false});assert.equal(x.decision,'ATTACH_EVIDENCE_ONLY');assert.equal(x.may_reopen_parent,false);});
test('distinct operational subevent remains separate candidate',()=>{const x=Subevent.classify({event_date:'2026-10-09',venue:'Union Hall 2, Union Mall',separate_admission:true},{event_id:'FANIVAL-09',event_date:'2026-10-09',venue:'Union Hall, Union Mall',active_on_web:true});assert.equal(x.decision,'SEPARATE_CANDIDATE');});
test('child external evidence may strengthen parent external score but never internal outcomes',()=>{const x=Subevent.aggregate({social_engagement:55},[{external_scoring:{social_engagement:90,fandom_photo_intent:95,kk_booking_count:99}}]);assert.equal(x.external_scoring.social_engagement,90);assert.equal(x.external_scoring.fandom_photo_intent,95);assert.equal(x.external_scoring.kk_booking_count,undefined);assert.equal(x.internal_business_signals_affect_score,false);});

test('durable OWNER_KEEP history reason protects monthly requalification',()=>{const r=Requal.requalify({external_scoring:{competitor_rental_activity:5,social_engagement:5,ticket_demand:5,fandom_photo_intent:5,venue_capture_value:5,historical_market_rental:5},owner_keep:true,active_on_web:true,owner_monthly_reconciliation_apply:true});assert.equal(r.decision,'OWNER_KEEP');assert.equal(r.apply_visibility_change,false);});

const sixCatalog=[
 ['TPL-VIVO-X300-PRO-PHONE','VIVO_X300_PRO','phone_only','NONE',590],
 ['TPL-ZEISS-2-35X-LENS','NONE','lens_only','ZEISS_2_35X',390],
 ['TPL-VIVO-X300-PRO-BUNDLE','VIVO_X300_PRO','phone_lens_bundle','ZEISS_2_35X',690],
 ['TPL-VIVO-X500-PRO-MAX-PHONE','VIVO_X500_PRO_MAX','phone_only','NONE',890],
 ['TPL-VIVO-X500-PRO-MAX-BUNDLE-200MM','VIVO_X500_PRO_MAX','phone_lens_bundle','ZEISS_2_35X',1090],
 ['TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM','VIVO_X500_PRO_MAX','phone_lens_bundle','ZEISS_400MM',1390]
].map(([template_id,model_group,package_type,lens_group,standard_price])=>({template_id,model_group,package_type,lens_group,standard_price,active:true}));
test('scoped price evidence requires exact day and template, three distinct consistent shops',()=>{
 const c={event_key:'E1',event_date:'2026-12-07'},p={template_id:'TPL-X500',package_type:'phone_only'};
 const row=(shop,price,extra={})=>({competitor_id:shop,event_key:'E1',event_date:'2026-12-07',template_id:'TPL-X500',package_type:'PHONE_ONLY',price,source_url:'https://x.com/'+shop+'/status/123',source_post_id:'123',source_body_sha256:'a'.repeat(64),source_verified:true,source_kind:'X_POST_METADATA',observed_at:new Date().toISOString(),exact_event:true,...extra});
 const rows=[row('minibestt',990),row('fundaybuddy',1090),row('thisisyour3',1190),row('minibestt',990),row('fejay4rent',490,{template_id:'TPL-X300'}),row('by_minnymicky',490,{event_date:'2026-12-06'}),row('npforrent',490,{template_id:''})];
 assert.equal(Adapter.scopedPriceEvidence(c,p,rows).length,3);
 assert.deepEqual(Adapter.scopedPriceEvidence(c,p,[...rows,row('minibestt',790)]),[]);
 assert.deepEqual(Adapter.scopedPriceEvidence(c,p,rows.slice(0,2)),[]);
});
test('commercial normalization preserves scoped per-template quotes and conflicting seller evidence',()=>{
 const Prep=require('../server/kk-discovery-commercial-prep.js');
 const c={event_key:'E1',event_date:'2026-12-07'};
 const q={competitor_id:'shop',event_key:'E1',event_date:c.event_date,template_id:'TPL-X500',package_type:'PHONE_ONLY',price:1090,source_url:'https://example.test/quote',exact_event:true};
 const ev=Prep.priceEvidence(c,[q,{...q,template_id:'TPL-X300',price:590},{...q,price:1190}]).evidence;
 assert.equal(ev.length,3);assert.equal(ev[0].event_date,c.event_date);assert.equal(ev[0].template_id,'TPL-X500');
});
test('six-template create requires event-bound approved prices for all five visible packages and hides lens only',()=>{
 const d={event_key:'E1',event_date:'2026-12-07',title:'Fixture',verified_venue:'Hall'};
 const q={approved:true,event_key:d.event_key,event_date:d.event_date,prices:sixCatalog.filter(x=>x.package_type!=='lens_only').map((x,i)=>({template_id:x.template_id,price:600+i*200}))};
 const m={type:'CREATE_EVENT',price_basis:'OWNER_APPROVED_PACKAGE_QUOTES',package_quotes:q,poster_url:'https://example.test/p.jpg'};
 const result=Writer.createPlan(d,m,sixCatalog).admin_payload.event_price_overrides;
 assert.equal(result.length,6);assert.equal(result.filter(x=>x.active_override).length,5);
 for(const row of q.prices)assert.equal(result.find(x=>x.template_id===row.template_id).override_price,row.price);
 assert.deepEqual(result.find(x=>x.template_id==='TPL-ZEISS-2-35X-LENS'),{template_id:'TPL-ZEISS-2-35X-LENS',override_price:390,active_override:false,override_note:'LENS_ONLY_HIDDEN_STORE_BASELINE'});
 for(const bad of [{...q,approved:false},{...q,event_date:'2026-12-06'},{...q,prices:q.prices.slice(1)},{...q,prices:[q.prices[0],...q.prices.slice(0,4)]}]){
  assert.throws(()=>Writer.createPlan(d,{...m,package_quotes:bad},sixCatalog),e=>e.code==='V2_CREATE_PACKAGE_IDENTITY_REQUIRED');
 }
 assert.throws(()=>Writer.createPlan(d,m,sixCatalog.map((x,i)=>i===4?{...x,lens_group:'WRONG'}:x)),e=>e.code==='V2_CREATE_PACKAGE_IDENTITY_REQUIRED');
});
test('multi-template policy never converts pooled scalar price into five approved package quotes',()=>{
 const base={event_key:'E1',event_date:'2026-12-07',exact_event_verified:true,latest_official_poster_verified:true,latest_official_poster_url:'https://example.test/p.jpg',requires_package_quotes:true,competitor_prices:[690,890],governed_fallback_price:890};
 const blocked=P.plan(base);assert.equal(blocked.decision,'HOLD');assert.ok(blocked.holds.includes('APPROVED_PACKAGE_QUOTES_REQUIRED'));
 const q={approved:true,event_key:'E1',event_date:'2026-12-07',prices:sixCatalog.filter(x=>x.package_type!=='lens_only').map(x=>({template_id:x.template_id,price:x.standard_price}))};
 const good=P.plan({...base,approved_package_quotes:q});assert.equal(good.decision,'CREATE');assert.deepEqual(good.mutations[0].package_quotes,q);assert.equal(good.mutations[0].price_basis,'OWNER_APPROVED_PACKAGE_QUOTES');
});

test('ambiguous canonical matching stays HOLD even for high demand and never becomes a new create',()=>{
 const snapshot={assets:[{asset_type:'phone',status:'ready'}],bookings:[],events:[{event_id:'E1',event_name:'Artist Fanmeet',event_date:'2026-12-06',venue:'Hall'}],web_ready:[],web_packages:[],visibility_locks:[]};
 const c={event_key:'E2',title:'Artist Fanmeet',event_date:'2026-12-07',venue:'Hall',competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100};
 const result=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot,candidates:[c]});
 assert.equal(result.status,'HOLD');assert.equal(result.plan.planned_mutation_count,0);assert.ok(result.plan.decisions[0].holds.includes('SAME_TITLE_OTHER_DATE_REVIEW_REQUIRED'));
 assert.equal(Adapter.matchForV2({...c,canonical_event_id:'MISSING'},snapshot.events).ambiguous,true);
 assert.equal(Adapter.matchForV2({...c,canonical_event_id:'E1',title:'Unrelated',date_change_verified:true},snapshot.events).ambiguous,true);
});
test('a booking on the same date for another event protects prices on all events on that date',()=>{
 const input={exists_in_canonical:true,current_price:890,competitor_prices:[1090],price_locked_by_date:true,current_venue:'A',verified_venue:'B',venue_change_verified:true};
 const plan=P.plan(input);assert.equal(plan.price_locked,true);assert.deepEqual(plan.mutations.map(x=>x.type),['UPDATE_VENUE']);
 const snapshot={events:[{event_id:'E1',event_name:'Fixture',event_date:'2026-12-07',venue:'Hall'}],bookings:[{booking_id:'B1',event_id:'OTHER',event_date:'2026-12-07',booking_status:'confirmed'}],assets:[],web_ready:[],web_packages:[]};
 const candidate=Adapter.normalizeCandidate({event_key:'E1',title:'Fixture',event_date:'2026-12-07',venue:'Hall'},snapshot);
 assert.equal(candidate.price_locked_by_date,true);assert.equal(candidate.booking_count,0);
});
test('missing numeric demand fields stay missing rather than coerced zero',()=>{
 const c=Adapter.normalizeCandidate({event_key:'E1',title:'Fixture',event_date:'2026-12-07',venue:'Hall',social_engagement:null,ticket_demand:false,fandom_strength:''},{events:[],bookings:[],assets:[]});
 assert.equal(c.external_scoring.social_engagement,null);assert.equal(c.external_scoring.ticket_demand,null);assert.equal(c.external_scoring.fandom_photo_intent,null);
});

test('price admission requires retained source proof, correct shop and recent source observation',()=>{
 const c={event_key:'E1',event_date:'2026-12-07'},p={template_id:'TPL-X500',package_type:'phone_only'};
 const rows=['minibestt','fundaybuddy','thisisyour3'].map((shop,i)=>({competitor_id:shop,event_key:'E1',event_date:c.event_date,template_id:p.template_id,package_type:'PHONE_ONLY',price:990+i*100,source_url:'https://x.com/'+shop+'/status/123',source_post_id:'123',source_body_sha256:'a'.repeat(64),source_verified:true,source_kind:'X_POST_METADATA',observed_at:new Date().toISOString(),exact_event:true}));
 const Prep=require('../server/kk-discovery-commercial-prep.js');
 const evidence=Prep.priceEvidence(c,rows).evidence;
 assert.equal(Adapter.scopedPriceEvidence(c,p,evidence).length,3);
 for(const patch of [{source_verified:false},{source_body_sha256:''},{source_post_id:'999'},{observed_at:'2020-01-01T00:00:00Z'},{observed_at:'2099-01-01T00:00:00Z'},{source_url:'https://x.com/minibestt/status/123'}]){
  const bad=[rows[0],rows[1],{...rows[2],...patch}];assert.equal(Adapter.scopedPriceEvidence(c,p,Prep.priceEvidence(c,bad).evidence).length,0);
 }
});
test('commercial summaries never pool distinct model or lens scopes into one median',()=>{
 const Prep=require('../server/kk-discovery-commercial-prep.js');
 const c={event_key:'E1',event_date:'2026-12-07'};
 const q=(shop,id,price)=>({competitor_id:shop,event_key:'E1',event_date:c.event_date,template_id:id,package_type:'PHONE_ONLY',price,source_url:'https://example.test/'+shop,exact_event:true});
 const rows=[q('a','X300',590),q('b','X300',690),q('c','X300',790),q('a','X500',1090),q('b','X500',1190),q('c','X500',1290)];
 const result=Prep.priceEvidence(c,rows);
 assert.equal(result.market_median,null);assert.equal(result.complete,false);assert.deepEqual(result.market_by_scope.map(x=>x.market_median),[690,1190]);
 assert.equal(Prep.proposalEvidence(c,{},result).proposal_available,false);
});
test('hidden package rows cannot be repriced into active overrides',()=>{
 const snapshot={events:[{event_id:'E1',event_name:'Fixture',event_date:'2026-12-07',venue:'Hall'}],bookings:[],assets:[],web_ready:[],web_packages:[{event_id:'E1',package_id:'E1-TPL-X500',package_type:'phone_only',price:890,package_status:'hidden'}]};
 const c=Adapter.normalizeCandidate({event_key:'E1',title:'Fixture',event_date:'2026-12-07',venue:'Hall'},snapshot);
 assert.deepEqual(c.price_targets,[]);
});

test('owner pricing review computes posted and net by exact template without automatic repricing',()=>{
 const snapshot={packages:sixCatalog,events:[{event_id:'E1',event_name:'Fixture Fanmeet',event_date:'2026-12-07',venue:'Hall',active_on_web:true}],bookings:[],assets:[],web_ready:[],web_packages:[{event_id:'E1',package_id:'E1-TPL-VIVO-X500-PRO-MAX-PHONE',package_type:'phone_only',price:890,package_status:'available'}]};
 const candidate={event_key:'E1',title:'Fixture Fanmeet',event_date:'2026-12-07',venue:'Hall'};
 const evidence=['minibestt','fundaybuddy','thisisyour3'].map((shop,i)=>({competitor_id:shop,event_key:'E1',event_date:candidate.event_date,template_id:'TPL-VIVO-X500-PRO-MAX-PHONE',package_type:'PHONE_ONLY',price:990+i*100,source_url:'https://x.com/'+shop+'/status/123',source_post_id:'123',source_body_sha256:'a'.repeat(64),source_verified:true,source_kind:'X_POST_METADATA',observed_at:new Date().toISOString(),exact_event:true}));
 const out=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot,candidates:[candidate],commercial:{candidates:[{event_key:'E1',pricing:{evidence}}]}});
 assert.equal(out.plan.planned_mutation_count,0);
 const row=out.pricing_reviews[0].rows.find(p=>p.template_id==='TPL-VIVO-X500-PRO-MAX-PHONE');
 assert.equal(row.market_median,1090);assert.deepEqual(row.recommendation,{posted:1090,new_customer:1050,eligible_returning_with_review:990});
 assert.deepEqual(row.current,{posted:890,new_customer:850,eligible_returning_with_review:790});
 assert.equal(row.write_allowed,false);assert.equal(row.owner_approval_required,true);
});
test('pricing references distinguish Fri-Sun from unknown weekday duration and never invent cinema 400mm',()=>{
 const Review=require('../server/kk-ultra-deep-owner-price-review.js');
 const weekend=Review.buildReview({candidate:{event_date:'2026-12-06'},snapshot:{packages:sixCatalog}});
 assert.equal(weekend.rows.length,5);assert.equal(weekend.rows[4].reference_presets[0].price,1490);assert.equal(weekend.rows[4].recommendation,null);
 const weekday=Review.buildReview({candidate:{event_date:'2026-12-07'},snapshot:{packages:sixCatalog}});
 assert.equal(weekday.rows[4].reference_presets.length,3);assert.equal(weekday.rows[4].reference_presets.find(p=>p.profile==='WEEKDAY_CINEMA').price,null);
 assert.equal(weekday.rows.every(p=>p.write_allowed===false),true);assert.equal(weekday.production_writes,0);
});
test('new work on a booked date and historical owner lock stay zero-write even with approved quotes',()=>{
 const base={event_key:'E1',event_date:'2026-12-07',title:'Fixture Fanmeet',venue:'Hall',competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100};
 const snapshot={packages:sixCatalog,events:[],bookings:[{booking_id:'B1',event_date:base.event_date,booking_status:'confirmed'}],assets:[{asset_type:'phone',status:'ready'},{asset_type:'phone',status:'ready'}],visibility_locks:[]};
 const out=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot,candidates:[base]});
 assert.equal(out.plan.planned_mutation_count,0);assert.equal(out.plan.decisions[0].reason,'OWNER_BOOKED_DATE_NO_NEW_EVENT');
 const locked=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot:{...snapshot,bookings:[],visibility_locks:[{event_id:'OLD',event_name:base.title,event_date:base.event_date,venue:base.venue,lock_state:'LOCKED'}]},candidates:[base]});
 assert.equal(locked.plan.decisions[0].decision,'SKIP_HIDDEN');assert.equal(locked.plan.planned_mutation_count,0);
});
test('unknown demand is not a completed zero-write plan',()=>{
 const out=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot:{events:[],bookings:[],assets:[{asset_type:'phone',status:'ready'}]},candidates:[{event_key:'E1',title:'Fixture Fanmeet',event_date:'2026-12-07'}]});
 assert.equal(out.status,'HOLD');assert.equal(out.unresolved_candidate_count,1);assert.equal(out.plan.planned_mutation_count,0);
});

test('owner approval draft is event-scoped, source-bound and review-only; protected prices have no recommendation',()=>{
 const Review=require('../server/kk-ultra-deep-owner-price-review.js');
 const id='TPL-VIVO-X500-PRO-MAX-PHONE',candidate={event_key:'E1',event_date:'2026-12-07',title:'Fixture Fanmeet',venue:'Hall'};
 const now=Date.parse('2026-11-29T12:00:00Z'),observed_at=new Date(now-1000).toISOString();
 const quotes=['minibestt','fundaybuddy','thisisyour3'].map((shop,i)=>({competitor_id:shop,event_key:'E1',event_date:candidate.event_date,template_id:id,package_type:'PHONE_ONLY',price:990+i*100,source_url:'https://x.com/'+shop+'/status/'+(123+i),source_post_id:String(123+i),source_body_sha256:'a'.repeat(64),source_verified:true,source_kind:'X_POST_METADATA',observed_at,exact_event:true}));
 const existing={event_id:'EVT1',event_date:candidate.event_date,packages:[{template_id:id,package_id:'EVT1-'+id,price:890,package_status:'available',active_override:true}]};
 const input={candidate,snapshot:{packages:sixCatalog},existing,verifiedRowsByTemplate:{[id]:quotes},now};
 const out=Review.buildReview(input),draft=out.approval_draft;
 assert.equal(draft.status,'PENDING_OWNER_REVIEW');assert.equal(draft.native_approval_verified,false);assert.equal(draft.write_allowed,false);
 assert.equal(draft.prices[0].expected_current_price,890);assert.equal(draft.prices[0].proposed_price,1090);
 assert.equal(draft.prices[0].evidence[0].source_body_sha256,'a'.repeat(64));assert.equal(draft.request_digest.length,64);
 assert.equal(Review.buildReview({...input,verifiedRowsByTemplate:{[id]:[...quotes].reverse()}}).approval_draft.request_digest,draft.request_digest);
 assert.notEqual(Review.buildReview({...input,existing:{...existing,packages:[{...existing.packages[0],price:990}]}}).approval_draft.request_digest,draft.request_digest);
 for(const patch of [{priceLocked:true},{hidden:true},{identityHold:true},{now:now+86400001},{snapshot:{packages:sixCatalog.map(x=>x.template_id===id?{...x,lens_group:'WRONG'}:x)}},{verifiedRowsByTemplate:{[id]:[quotes[0],quotes[0],quotes[0]]}},{verifiedRowsByTemplate:{[id]:quotes.map(q=>({...q,package_type:'PHONE_LENS_BUNDLE'}))}},{existing:{...existing,packages:[{...existing.packages[0],package_id:'OTHER-'+id}]}}]){
  const blocked=Review.buildReview({...input,...patch});assert.equal(blocked.approval_draft,null);assert.equal(blocked.rows.find(x=>x.template_id===id).recommendation,null);
 }
 assert.equal(Review.buildReview({...input,existing:null}).approval_draft,null,'new event requires all five verified package quotes');
});
test('caller-supplied approved flag cannot turn a multi-template runtime quote into native approval',()=>{
 const c={event_key:'E1',event_date:'2026-12-07',title:'Fixture Fanmeet',venue:'Hall',competitor_rental_activity:100,social_engagement:100,ticket_demand:100,fandom_photo_intent:100,venue_capture_value:100,historical_market_rental:100};
 const snapshot={events:[],bookings:[],assets:[{asset_type:'phone',status:'ready'}],packages:sixCatalog,visibility_locks:[]};
 const q={approved:true,event_key:c.event_key,event_date:c.event_date,prices:sixCatalog.filter(x=>x.package_type!=='lens_only').map(x=>({template_id:x.template_id,price:x.standard_price}))};
 const normalized=Adapter.normalizeCandidate(c,snapshot,{},q);
 assert.equal(normalized.approved_package_quotes,null);assert.equal(normalized.caller_quote_requires_native_receipt,true);
 const result=Adapter.buildReadOnlyPlan({month:'2026-12',snapshot,candidates:[c],approvedPackageQuotes:[q]});
 assert.equal(result.status,'HOLD');assert.ok(result.plan.decisions[0].holds.includes('APPROVED_PACKAGE_QUOTES_REQUIRED'));assert.equal(result.plan.planned_mutation_count,0);
});
