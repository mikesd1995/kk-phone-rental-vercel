'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Quote=require('../server/rental-analytics-booked-quote');
const Core=require('../server/rental-dashboard-core')._test;
const Private=require('../server/legacy/kk-rental-dashboard-v5')._test;
const headers=['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price'];
function row(id,event,status,kind,price){
 const cells=Array(24).fill('');
 cells[0]=id;cells[2]=status;cells[3]=event;cells[8]=kind;cells[23]=price;
 return cells;
}
function csv(rows){return rows.map(r=>r.map(x=>'"'+String(x==null?'':x).replace(/"/g,'""')+'"').join(',')).join('\n');}
function parseCsv(text){
 const out=[];for(const line of String(text).split('\n')){
  const fields=[];let val='',quoted=false;for(let i=0;i<line.length;i++){
   const c=line[i];
   if(c==='"'){if(quoted && line[i+1]==='"'){val+='"';i++;}else quoted=!quoted;}
   else if(c===','&&!quoted){fields.push(val);val='';}else val+=c;
  }fields.push(val);out.push(fields);
 }return out;
}
function booking(id,event,status,kind,received=0){
 return {source:'MASTER',booking_id:id,event_id:event,event_date:'2026-10-18',created_at:'',status,package_type:kind,amount_received:received,customer_key:'phone:PRIVATE',event_name:'Demo event',affiliation:'Unknown',affiliation_source:'unknown',month:'2026-10'};
}
const master=(...data)=>csv([headers,...data]);
test('confirmed unpaid O=0 X=1290 contributes 1290 Future in Core and private CRM',()=>{
 const helper=[booking('BK-1','EV-1','confirmed','phone_lens_bundle',0)];
 const verified=Quote.bookedPriceRows(helper,master(row('BK-1','EV-1','confirmed','phone_lens_bundle','1,290')),parseCsv);
 assert.equal(verified[0].package_price,1290);
 for(const aggregator of [Core.aggregate,Private.aggregate]){
  const result=aggregator(verified);
  assert.equal(result.metrics.actual_revenue,0);
  assert.equal(result.metrics.future_revenue,1290);
  assert.equal(result.metrics.forecast_revenue,1290);
  assert.equal(result.monthly[0].future_revenue,1290);
  assert.equal(result.top_events[0].future_revenue,1290);
  assert.equal(result.affiliation_mix[0].future_revenue,1290);
  assert.equal(JSON.stringify(result).includes('PRIVATE'),false);
 }
});
test('completed cash stays actual; returned cash stays active Future exactly once',()=>{
 const helper=[booking('BK-C','EV-C','completed','phone_only',1090),booking('BK-R','EV-R','returned','phone_only',890)];
 const verified=Quote.bookedPriceRows(helper,master(row('BK-C','EV-C','completed','phone_only',1090),row('BK-R','EV-R','returned','phone_only',890)),parseCsv);
 for(const aggregate of [Core.aggregate,Private.aggregate]){
  const value=aggregate(verified).metrics;
  assert.equal(value.actual_revenue,1090);
  assert.equal(value.future_revenue,890);
  assert.equal(value.forecast_revenue,1980);
 }
});
test('reused booking ID on a different event is never cross-joined',()=>{
 const verified=Quote.bookedPriceRows([booking('SAME','EV-B','confirmed','phone_only')],
  master(row('SAME','EV-A','confirmed','phone_only',590),row('SAME','EV-B','confirmed','phone_only',790)),parseCsv);
 assert.equal(verified[0].package_price,790);
});
test('fail closed on missing, duplicate, nonpositive, malformed and package/status mismatches',()=>{
 const expected={code:'MISSING_QUOTE'};
 const b=booking('BK-1','EV-1','confirmed','phone_only',0);
 const attempts=[
  master(),
  master(row('BK-1','EV-1','confirmed','phone_only',0)),
  master(row('BK-1','EV-1','confirmed','phone_only','1,000oops')),
  master(row('BK-1','EV-1','confirmed','phone_only','1,2')),
  master(row('BK-1','EV-1','confirmed','phone_only',790),row('BK-1','EV-1','confirmed','phone_only',790)),
  master(row('BK-1','EV-1','cancelled','phone_only',790)),
  master(row('BK-1','EV-1','confirmed','phone_lens_bundle',790)),
  master(row('BK-1','EV-other','confirmed','phone_only',790))
 ];
 for(const [i,source] of attempts.entries())assert.throws(()=>Quote.bookedPriceRows([b],source,parseCsv),e=>e.code===(i===4?'DUPLICATE_QUOTE':expected.code));
 for(const aggregate of [Core.aggregate,Private.aggregate])
  assert.throws(()=>aggregate([b],{strictQuotes:true}),e=>e.code==='RENTAL_ACTIVE_QUOTE_UNVERIFIED');
});
test('excluded cancelled/no_show/blank never use cash or unverified quotes as Future',()=>{
 const rows=[booking('C','EV-C','cancelled','phone_only',1590),booking('N','EV-N','no_show','phone_only',990),booking('B','EV-B','','phone_only',500)];
 const verified=Quote.bookedPriceRows(rows,master(),parseCsv);
 for(const aggregate of [Core.aggregate,Private.aggregate]){
  const m=aggregate(verified).metrics;
  assert.equal(m.future_revenue,0);
  assert.equal(m.actual_revenue,0);
  assert.equal(m.reportable_bookings,0);
 }
});
test('Master header drift rejects unsafe inferred column offsets',()=>{
 assert.throws(()=>Quote.bookedPriceRows([booking('BK-1','EV-1','confirmed','phone_only')],csv([['booking_id','event_id'],['BK-1','EV-1']]),parseCsv),e=>e.code==='RENTAL_MASTER_QUOTE_SCHEMA_INVALID');
});
test('duplicate active Helper identities fail closed for CSV and strict Map adapters',()=>{
 const one=booking('BK-DUP','EV-X','confirmed','phone_only',0);
 const source=master(row('BK-DUP','EV-X','confirmed','phone_only',890));
 const index=Quote.buildStrictBookingQuoteMap(source,parseCsv);
 // Aggregate deduplication includes mutable metadata, so one Master quote could
 // otherwise be counted twice when the Helper projection differs in these fields.
 for(const duplicate of [
  {...one},
  {...one,created_at:'different'},
  {...one,event_date:'2026-10-19'},
  {...one,customer_key:'different'},
  {...one,status:'prepared'},
  {...one,source:'ARCHIVE'}
 ]){
  for(const input of [source,index])
   assert.throws(()=>Quote.bookedPriceRows([one,duplicate],input,parseCsv),
    e=>e.code==='RENTAL_ACTIVE_HELPER_DUPLICATE');
 }
});
test('same booking ID on different events stays valid; excluded duplicate statuses add no revenue',()=>{
 const a=booking('SHARED','EV-A','confirmed','phone_only',0);
 const b=booking('SHARED','EV-B','confirmed','phone_only',0);
 const cancelled=booking('CANCELLED','EV-C','cancelled','phone_only',500);
 const rows=Quote.bookedPriceRows([a,b,cancelled,{...cancelled}],
  master(row('SHARED','EV-A','confirmed','phone_only',590),row('SHARED','EV-B','confirmed','phone_only',790)),parseCsv);
 assert.deepEqual(rows.map(r=>r.package_price),[590,790,null,null]);
 for(const aggregate of [Core.aggregate,Private.aggregate]){
  const totals=aggregate(rows,{strictQuotes:true}).metrics;
  assert.equal(totals.actual_revenue,0);
  assert.equal(totals.future_revenue,1380);
  assert.equal(totals.forecast_revenue,1380);
 }
});
test('owner internal zero-price stock holds pass strict quote check and stay excluded from KPIs',()=>{
 const hold=booking('BK-20261212-002','EVT-20261212-OWNER-INTERNAL','confirmed','phone_lens_bundle',0);
 const paid=booking('BK-20261212-010','EVT-20261212-CONCERT','confirmed','phone_only',0);
 const verified=Quote.bookedPriceRows([hold,paid],
  master(
   row('BK-20261212-002','EVT-20261212-OWNER-INTERNAL','confirmed','phone_lens_bundle','0'),
   row('BK-20261212-010','EVT-20261212-CONCERT','confirmed','phone_only','890')
  ),parseCsv);
 assert.equal(verified[0].owner_internal_hold,true);
 assert.equal(verified[0].package_price,0);
 assert.equal(verified[1].package_price,890);
 for(const aggregate of [Core.aggregate,Private.aggregate]){
  const result=aggregate(verified,{strictQuotes:true});
  assert.equal(result.metrics.reportable_bookings,1);
  assert.equal(result.metrics.active_bookings,1);
  assert.equal(result.metrics.future_revenue,890);
  assert.equal(result.metrics.forecast_revenue,890);
  assert.deepEqual(result.top_package,{package_type:'phone_only',bookings:1});
 }
 // Blank price, paid cash (including comma-formatted string), or malformed cash on OWNER-INTERNAL still fails closed.
 assert.throws(()=>Quote.bookedPriceRows([hold],
  master(row('BK-20261212-002','EVT-20261212-OWNER-INTERNAL','confirmed','phone_lens_bundle','')),parseCsv),
  e=>e.code==='MISSING_QUOTE');
 for(const paidAmt of [500,'1,000','oops']){
  assert.throws(()=>Quote.bookedPriceRows([{...hold,amount_received:paidAmt}],
   master(row('BK-20261212-002','EVT-20261212-OWNER-INTERNAL','confirmed','phone_lens_bundle','0')),parseCsv),
   e=>e.code==='MISSING_QUOTE');
 }
 // Completed zero-cash OWNER-INTERNAL hold is also excluded from customer/booking KPIs.
 const completedHold=booking('BK-20261212-003','EVT-20261212-OWNER-INTERNAL','completed','phone_only',0);
 const completedVerified=Quote.bookedPriceRows([completedHold,paid],
  master(row('BK-20261212-010','EVT-20261212-CONCERT','confirmed','phone_only','890')),parseCsv);
 assert.equal(completedVerified[0].owner_internal_hold,true);
 for(const aggregate of [Core.aggregate,Private.aggregate]){
  const result=aggregate(completedVerified,{strictQuotes:true});
  assert.equal(result.metrics.completed_bookings,0);
  assert.equal(result.metrics.reportable_bookings,1);
 }
 // Regular customer booking with explicit 0 still fails closed.
 assert.throws(()=>Quote.bookedPriceRows([paid],
  master(row('BK-20261212-010','EVT-20261212-CONCERT','confirmed','phone_only','0')),parseCsv),
  e=>e.code==='MISSING_QUOTE');
});
