'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compactStorefrontFeed, parseCsvRows, serializeCsvRows } = require('../api/kk-data')._test;
const webHeader = ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'];
const pkgHeader = ['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'];
function web(id, action) { return [id,'Event','2027-01-01','Venue','https://example.org/poster.png','',1,1,'',action,'']; }
function pkg(id,event,status) { return [id,event,'phone_only','phone','Phone','NONE','',690,1,status,1,'',1,'']; }
test('compact event projection respects last authoritative tombstones and restores',()=>{
  const rows=[webHeader,web('a','show'),web('b','hide'),web('c','show_full'),web('a','hide'),web('b','show'),web('d','unknown')];
  const result=compactStorefrontFeed('08_Web_Ready',serializeCsvRows(rows));
  assert.deepEqual(parseCsvRows(result.text),parseCsvRows(serializeCsvRows([webHeader,web('c','show_full'),web('b','show')])));
  assert.equal(result.dropped,4);
});
test('compact packages keep every visible row and one all-hidden marker per event',()=>{
  const rows=[pkgHeader,pkg('a1','a','hidden'),pkg('a2','a','available'),pkg('a3','a','full'),pkg('b1','b','hidden'),pkg('b2','b','hidden'),pkg('a2','a','available')];
  const result=compactStorefrontFeed('09_Web_Packages',serializeCsvRows(rows));
  assert.deepEqual(parseCsvRows(result.text),parseCsvRows(serializeCsvRows([pkgHeader,rows[2],rows[3],rows[4],rows[6]])));
  assert.equal(result.dropped,2);
});
test('empty catalog retains schema and malformed input is not reinterpreted',()=>{
  assert.deepEqual(parseCsvRows(compactStorefrontFeed('08_Web_Ready',serializeCsvRows([webHeader,web('a','hide')])).text),[webHeader]);
  assert.deepEqual(compactStorefrontFeed('08_Web_Ready','bad,header'),{text:'bad,header',dropped:0});
});
