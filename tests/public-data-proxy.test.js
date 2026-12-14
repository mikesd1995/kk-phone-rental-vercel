'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/kk-data');

function fakeRes({rejectNonAsciiHeaders = false} = {}) {
  let body = '';
  const headers = {};
  return {
    statusCode: 200,
    headers,
    setHeader(key, value) {
      const text = String(value);
      if (rejectNonAsciiHeaders && /[^\x20-\x7E]/.test(text)) {
        throw new TypeError('invalid header content');
      }
      headers[String(key).toLowerCase()] = text;
    },
    end(value) { body = String(value == null ? '' : value); },
    get body() { return body; },
  };
}

function withEnv(patch, fn) {
  const before = {};
  for (const key of Object.keys(patch)) {
    before[key] = process.env[key];
    const value = patch[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return Promise.resolve().then(fn).finally(() => {
    for (const key of Object.keys(patch)) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
}

function withoutPrivateCredentials(extra = {}) {
  return Object.assign({
    GOOGLE_SERVICE_ACCOUNT_EMAIL: undefined,
    GOOGLE_CLIENT_EMAIL: undefined,
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: undefined,
    GOOGLE_PRIVATE_KEY: undefined,
    GOOGLE_SERVICE_ACCOUNT_JSON: undefined,
  }, extra);
}

test('public-data proxy emits HTTP-safe ASCII headers and no Sheet ID header', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => 'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template\nE1,Concert,14/10/2026,Venue,https://example.test/p.jpg,,2,2,available,show,จอง',
  });
  try {
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID: 'sheet-test-123',
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE: undefined,
    }), async () => {
      const req = {method: 'GET', query: {sheet: '08_Web_Ready', range: 'A4:K'}};
      const res = fakeRes({rejectNonAsciiHeaders: true});
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['x-kk-sheet-id'], undefined);
      assert.equal(res.headers['x-kk-sheet-source'], 'public-gviz-fallback');
      assert.match(res.body, /event_id/);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test('strict private mode fails closed before attempting public GViz when credentials are missing', async () => {
  const originalFetch = global.fetch;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls++;
    throw new Error('public fallback must not run');
  };
  try {
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID: 'sheet-test-123',
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE: '1',
    }), async () => {
      const req = {method: 'GET', query: {sheet: '08_Web_Ready', range: 'A4:K'}};
      const res = fakeRes({rejectNonAsciiHeaders: true});
      await handler(req, res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.headers['x-kk-sheet-source'], 'private-not-configured');
      assert.equal(fetchCalls, 0);
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test('allowlist rejects unexpected Sheet ranges', async () => {
  await withEnv(withoutPrivateCredentials({GOOGLE_SHEET_ID: 'sheet-test-123'}), async () => {
    const req = {method: 'GET', query: {sheet: '00_Master_Booking', range: 'A:Z'}};
    const res = fakeRes({rejectNonAsciiHeaders: true});
    await handler(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body, 'Sheet/range not allowed');
  });
});


test('public-data allowlist blocks internal package templates and event override tables', async () => {
  await withEnv(withoutPrivateCredentials({GOOGLE_SHEET_ID: 'sheet-test-123'}), async () => {
    for (const query of [
      {sheet: '03_Packages', range: 'A4:J'},
      {sheet: '04_Event_Overrides', range: 'A4:G'},
    ]) {
      const res = fakeRes({rejectNonAsciiHeaders: true});
      await handler({method: 'GET', query}, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body, 'Sheet/range not allowed');
    }
  });
});

test('public package feed drops rows that have prices but no package identity', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => [
      'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,package_note,raw_available_count,use_case',
      'PKG-1,EVT-1,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,890,2,available,10,,2,',
      ',,,,,,,1290,,,,,,',
    ].join('\n'),
  });
  try {
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID: 'sheet-test-123',
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE: undefined,
    }), async () => {
      const req = {method: 'GET', query: {sheet: '09_Web_Packages', range: 'A4:N'}};
      const res = fakeRes({rejectNonAsciiHeaders: true});
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['x-kk-public-rows-dropped'], '1');
      assert.match(res.body, /PKG-1,EVT-1,phone_only/);
      assert.doesNotMatch(res.body, /1290/);
    });
  } finally {
    global.fetch = originalFetch;
  }
});


test('public text boundary strips operational tokens from package and event notes', () => {
  const samples = [
    'WEEKDAY_FALLBACK_HIGH_FANDOM_2026-09-28',
    'OWNER_PRICE_ADJUST_2026-09-28_BIG_EVENT_COLLISION',
    'EXACT_EVENT_COMPETITOR_690_2026-09-28',
    'PROVISIONAL_MARKET_BENCHMARK_2026-09-28',
    'PROVISIONAL_BIG_EVENT_COLLISION_2026-09-28',
    'WEEKDAY_FANDOM_TIER_2026-09-28',
  ];

  const packageCsv = [
    'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
    ...samples.map((token, index) => `PKG-${index},EVT-1,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,790,2,available,${index + 1},${token},2,`),
    'PKG-SAFE,EVT-1,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,790,2,available,99,เหมาะกับถ่ายเวทีไกล ซูมชัด,2,เก็บช็อตศิลปินชัดขึ้น',
  ].join('\n');

  const cleanedPackages = handler._test.sanitizePublicCsv('09_Web_Packages', packageCsv);
  assert.equal(cleanedPackages.redacted, samples.length);
  for (const token of samples) assert.doesNotMatch(cleanedPackages.text, new RegExp(token));
  assert.match(cleanedPackages.text, /เหมาะกับถ่ายเวทีไกล ซูมชัด/);
  assert.match(cleanedPackages.text, /เก็บช็อตศิลปินชัดขึ้น/);

  const eventCsv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-1,Event,04/10/2026,Siam Paragon,,OWNER_PRICE_ADJUST_2026-09-28_BIG_EVENT_COLLISION,2,2,เปิดจอง,show,ข้อความจองสำหรับลูกค้า',
  ].join('\n');
  const cleanedEvents = handler._test.sanitizePublicCsv('08_Web_Ready', eventCsv);
  assert.equal(cleanedEvents.redacted, 1);
  assert.doesNotMatch(cleanedEvents.text, /OWNER_PRICE_ADJUST/);
  assert.match(cleanedEvents.text, /ข้อความจองสำหรับลูกค้า/);
});

test('public-data response reports redacted customer-facing fields', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => [
      'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
      'PKG-1,EVT-1,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,790,2,available,10,OWNER_PRICE_ADJUST_2026-09-28_BIG_EVENT_COLLISION,2,',
    ].join('\n'),
  });
  try {
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID: 'sheet-test-123',
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE: undefined,
    }), async () => {
      const res = fakeRes({rejectNonAsciiHeaders: true});
      await handler({method: 'GET', query: {sheet: '09_Web_Packages', range: 'A4:N'}}, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['x-kk-public-fields-redacted'], '1');
      assert.doesNotMatch(res.body, /OWNER_PRICE_ADJUST/);
      assert.match(res.body, /PKG-1,EVT-1,phone_only/);
    });
  } finally {
    global.fetch = originalFetch;
  }
});


test('Vercel edge config does not cache live public inventory/pricing feed', () => {
  const fs = require('node:fs');
  const config = JSON.parse(fs.readFileSync(require.resolve('../vercel.json'), 'utf8'));
  const route = config.headers.find(item => item.source === '/api/kk-data');
  assert.ok(route, 'missing /api/kk-data cache policy');
  const cache = route.headers.find(item => String(item.key).toLowerCase() === 'cache-control');
  assert.ok(cache, 'missing Cache-Control for /api/kk-data');
  assert.match(cache.value, /no-store/i);
  assert.doesNotMatch(cache.value, /s-maxage|stale-while-revalidate/i);
});


test('public text boundary strips pipe-delimited operational annotations', () => {
  const packageCsv = [
    'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
    'PKG-PIPE,EVT-PIPE,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,890,2,available,10,OWNER_APPROVED_RENTAL_FIT_FALLBACK|PROVISIONAL_NEEDS_PRICE_RECHECK|NOVEMBER_V4_20260929,2,',
  ].join('\n');

  const cleaned = handler._test.sanitizePublicCsv('09_Web_Packages', packageCsv);
  assert.equal(cleaned.redacted, 1);
  assert.doesNotMatch(cleaned.text, /OWNER_APPROVED_RENTAL_FIT_FALLBACK/);
  assert.doesNotMatch(cleaned.text, /PROVISIONAL_NEEDS_PRICE_RECHECK/);
  assert.doesNotMatch(cleaned.text, /NOVEMBER_V4_20260929/);
  assert.match(cleaned.text, /PKG-PIPE,EVT-PIPE,phone_only/);
});


test('public data fails closed when public and private reader Sheet IDs conflict', async () => {
  await withEnv(withoutPrivateCredentials({
    GOOGLE_SHEET_ID:'sheet-public',
    KK_CRM_SHEET_ID:'sheet-private',
    KK_PUBLIC_SHEET_REQUIRE_PRIVATE:undefined,
  }), async () => {
    const res=fakeRes({rejectNonAsciiHeaders:true});
    await handler({method:'GET',query:{sheet:'08_Web_Ready',range:'A4:K'}},res);
    assert.equal(res.statusCode,503);
    assert.equal(res.headers['x-kk-sheet-source'],'sheet-id-config-conflict');
    assert.match(res.body,/configuration conflicts/i);
  });
});


test('public data exposes only non-secret Private Reader readiness classifications', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ok:true,status:200,text:async()=>[
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-1,Event,04/10/2026,Siam Paragon,,,2,2,เปิดจอง,show,จอง',
  ].join('\n')});
  try {
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID:'sheet-public',
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE:undefined,
    }), async () => {
      const res=fakeRes({rejectNonAsciiHeaders:true});
      await handler({method:'GET',query:{sheet:'08_Web_Ready',range:'A4:K'}},res);
      assert.equal(res.statusCode,200);
      assert.equal(res.headers['x-kk-private-reader-configured'],'0');
      assert.equal(res.headers['x-kk-private-reader-auth'],'none');
      assert.equal(res.headers['x-kk-private-reader-sheet-state'],'CRM_SHEET_ID_RESOLVED');
      assert.equal(res.headers['x-kk-private-reader-strict'],'0');
      const headerDump=JSON.stringify(res.headers);
      assert.doesNotMatch(headerDump,/BEGIN PRIVATE KEY|reader@|sheet-public/);
    });
  } finally {
    global.fetch=originalFetch;
  }
});


test('public package feed drops malformed generated status/sort rows fail-closed', async () => {
  const originalFetch=global.fetch;
  global.fetch=async()=>({ok:true,status:200,text:async()=>[
    'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
    'PKG-GOOD,EVT-1,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,690,1,available,10,,1,',
    'PKG-BAD-STATUS,EVT-1,lens_only,NONE,,ZEISS_2_35X,Lens Vivo,390,1,1,hidden,,1,',
    'PKG-BAD-COUNT,EVT-1,phone_only,VIVO_X300_PRO,Vivo X300 Pro,NONE,,690,-1,available,10,,1,'
  ].join('\n')});
  try{
    await withEnv(withoutPrivateCredentials({GOOGLE_SHEET_ID:'sheet-test-123'}),async()=>{
      const res=fakeRes({rejectNonAsciiHeaders:true});
      await handler({method:'GET',query:{sheet:'09_Web_Packages',range:'A4:N'}},res);
      assert.equal(res.statusCode,200);
      assert.match(res.body,/PKG-GOOD/);
      assert.doesNotMatch(res.body,/PKG-BAD-STATUS/);
      assert.doesNotMatch(res.body,/PKG-BAD-COUNT/);
      assert.equal(res.headers['x-kk-public-rows-dropped'],'2');
    });
  }finally{global.fetch=originalFetch;}
});


test('public event CSV removes short operational tokens without changing visibility or customer copy',()=>{
 const csv=[
  'event_id,event_name,event_note,action_for_web,line_message_template',
  'HIDDEN,Hidden event,OWNER_HIDDEN 2026-09-29 | owner instruction: hide event,hide,สนใจจองผ่าน LINE',
  'VISIBLE,Visible event,ฟรีประกันเครื่อง ไม่มีมัดจำ,show,จอง vivo X300 Pro + Lens',
  'PIPE,Pipe event,คำแนะนำ|PRICE_LOCKED,show,USB-C พร้อมใช้งาน'
 ].join('\n');
 const out=handler._test.sanitizePublicCsv('08_Web_Ready',csv);
 const rows=handler._test.parseCsvRows(out.text);
 assert.equal(out.redacted,2);
 assert.equal(rows[1][2],'');assert.equal(rows[1][3],'hide');
 assert.equal(rows[2][2],'ฟรีประกันเครื่อง ไม่มีมัดจำ');
 assert.equal(rows[2][4],'จอง vivo X300 Pro + Lens');
 assert.equal(rows[3][2],'');assert.equal(rows[3][4],'USB-C พร้อมใช้งาน');
 assert.doesNotMatch(out.text,/OWNER_HIDDEN|owner instruction|PRICE_LOCKED/);
});


test('HTTP public projection rejects unapproved/shifted column and never echoes sensitive payload',async()=>{
 const prev=global.fetch;
 for(const feed of [
   ['08_Web_Ready','A4:K','event_id,event_name,customer_phone,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template'],
   ['09_Web_Packages','A4:N','package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,customer_phone,use_case'],
   ['08_Web_Ready','A4:K','event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template,private_extra']
 ]){
   global.fetch=async()=>({ok:true,status:200,text:async()=>feed[2]+'\nTEST,PRIVATE_FIXTURE_EMAIL,9999999999'});
   try{await withEnv(withoutPrivateCredentials({GOOGLE_SHEET_ID:'sheet-test-123',KK_CRM_SHEET_ID:undefined,KK_CORE_SHEET_REQUIRE_PRIVATE:undefined}),async()=>{
     const response=fakeRes();await handler({method:'GET',query:{sheet:feed[0],range:feed[1]}},response);
     assert.equal(response.statusCode,502);
     assert.doesNotMatch(response.body,/PRIVATE_FIXTURE_EMAIL|9999999999|customer_phone/);
     assert.equal(response.headers['x-kk-sheet-source'],'public-gviz-fallback');
   });}finally{global.fetch=prev;}
 }
});
test('public projection rejects row-width overflow, preserves current production safe column shapes',()=>{
 const header='event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template';
 const good=header+'\nEVT-1,Event,14/10/2026,Venue,,,2,2,available,show,book';
 const unsafe=good+',SECRET_PRIVATE_PHONE';
 assert.ok(handler._test.validatedPublicFeedRows('08_Web_Ready',good));
 assert.equal(handler._test.validatedPublicFeedRows('08_Web_Ready',unsafe),null);
});


test('public advertising notes redact synthetic contact indicators without affecting event/date/price copy',()=>{
 const csv=[
  'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
  'EVT-SAFE,Event,14/10/2026,Venue,,คอนเสิร์ต 2026 ราคา 890 บาท,2,1,available,show,จองทาง LINE',
  'EVT-MOBILE,Event,14/10/2026,Venue,,ติดต่อ 0999999999,2,1,available,show,จอง',
  'EVT-EMAIL,Event,14/10/2026,Venue,,อีเมล dummy@example.invalid,2,1,available,show,จอง'
 ].join('\n');
 const result=handler._test.sanitizePublicCsv('08_Web_Ready',csv);
 const parsed=handler._test.parseCsvRows(result.text);
 assert.equal(result.redacted,2);
 assert.match(parsed[1][5],/ราคา 890/);
 assert.equal(parsed[2][5],'');
 assert.equal(parsed[3][5],'');
 assert.doesNotMatch(result.text,/0999999999|dummy@example.invalid/);
});


test('private-only public feed rejects EMPTY authenticated read with zero GViz fallback for events/packages/share',async()=>{
  const reader=require('../server/lib/private-google-sheets.js');
  const originalRead=reader.readValuesCsv, originalFetch=global.fetch;
  let privateCalls=0, publicCalls=0;
  reader.readValuesCsv=async()=>{privateCalls++;return '';};
  global.fetch=async()=>{publicCalls++;throw Error('Public GViz must never execute in strict mode');};
  try{
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID:'synthetic-core-sheet-id',
      KK_CRM_SHEET_ID:undefined,
      KK_CORE_SHEET_REQUIRE_PRIVATE:undefined,
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE:'1',
      GOOGLE_SERVICE_ACCOUNT_EMAIL:'synthetic-reader@example.invalid',
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY:'synthetic-non-real-private-key'
    }),async()=>{
      const queries=[
        {sheet:'08_Web_Ready',range:'A4:K'},
        {sheet:'09_Web_Packages',range:'A4:N'},
        {eventShare:'EVT-20261218-SYNTHETIC'}
      ];
      for(const query of queries){
        const response=fakeRes();
        await handler({method:'GET',query},response);
        assert.equal(response.statusCode,503);
        assert.equal(response.headers['x-kk-sheet-source'],'private-empty');
        assert.equal(response.headers['x-kk-private-reader-strict'],'1');
        assert.doesNotMatch(response.body,/synthetic-core-sheet-id|synthetic-reader/);
      }
    });
    assert.equal(privateCalls,3,'each allowed request should use the private reader once');
    assert.equal(publicCalls,0,'no public Google Sheets fallback is permitted under either strict flag');
  }finally{reader.readValuesCsv=originalRead;global.fetch=originalFetch;}
});

test('non-strict transitional mode still uses GViz after an empty private reader result',async()=>{
  const reader=require('../server/lib/private-google-sheets.js');
  const originalRead=reader.readValuesCsv,originalFetch=global.fetch;
  let privateCalls=0,publicCalls=0;
  reader.readValuesCsv=async()=>{privateCalls++;return '';};
  global.fetch=async()=>{publicCalls++;return {
    ok:true,status:200,text:async()=>[
      'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
      'EVT-20261218-SYNTHETIC,Public Event,18/12/2026,Test Hall,,,1,1,เปิดจอง,show,จอง'
    ].join('\n')
  };};
  try{
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID:'synthetic-core-sheet-id',
      KK_CRM_SHEET_ID:undefined,
      KK_CORE_SHEET_REQUIRE_PRIVATE:undefined,
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE:undefined,
      GOOGLE_SERVICE_ACCOUNT_EMAIL:'synthetic-reader@example.invalid',
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY:'synthetic-non-real-private-key'
    }),async()=>{
      const response=fakeRes();
      await handler({method:'GET',query:{sheet:'08_Web_Ready',range:'A4:K'}},response);
      assert.equal(response.statusCode,200);
      assert.equal(response.headers['x-kk-sheet-source'],'public-gviz-fallback');
      assert.match(response.body,/EVT-20261218-SYNTHETIC/);
    });
    assert.equal(privateCalls,1);
    assert.equal(publicCalls,1);
  }finally{reader.readValuesCsv=originalRead;global.fetch=originalFetch;}
});

test('strict Apps Script storefront cold load coalesces concurrent 08_Web_Ready + 09_Web_Packages into 1 readCsvBatch RPC and falls back cleanly on error', async () => {
  const CorePrivacy = require('../server/core-sheet-private-reader.js');
  const origBatch = CorePrivacy.readCsvBatch;
  const origSingle = CorePrivacy.readCsv;
  let batchCalls = 0;
  let singleCalls = 0;

  let eventsCsv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-20270120-BATCH,Future Batch Concert,20/01/2027,IMPACT Arena,,,2,2,open,show,จองทาง LINE'
  ].join('\n');
  let packagesCsv = [
    'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
    'PKG-B1,EVT-20270120-BATCH,phone_only,VIVO_X500_PRO_MAX,Vivo X500 Pro Max,NONE,,1290,2,available,10,,2,'
  ].join('\n');

  CorePrivacy.readCsvBatch = async ({ items }) => {
    batchCalls++;
    await new Promise(r => setTimeout(r, 15));
    assert.equal(items.length, 2);
    return [eventsCsv, packagesCsv];
  };
  CorePrivacy.readCsv = async ({ sheet }) => {
    singleCalls++;
    return sheet === '08_Web_Ready' ? eventsCsv : packagesCsv;
  };

  try {
    handler._test.clearFeedCache();
    await withEnv(withoutPrivateCredentials({
      GOOGLE_SHEET_ID: 'synthetic-batch-sheet',
      KK_CRM_SHEET_ID: undefined,
      KK_CORE_SHEET_REQUIRE_PRIVATE: '1',
      KK_PUBLIC_SHEET_REQUIRE_PRIVATE: '1',
      KK_CORE_PRIVATE_TRANSPORT: 'apps-script',
      KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/synthetic-batch/exec',
      KK_CORE_PRIVATE_READ_KEY: 'SyntheticIndependentPrivateReadKey_1234567890',
      KK_ADMIN_API_KEY: 'synthetic-key'
    }), async () => {
      const resReady = fakeRes();
      const resPkgs = fakeRes();
      await Promise.all([
        handler({ method: 'GET', query: { sheet: '08_Web_Ready', range: 'A4:K', compact: '1' } }, resReady),
        handler({ method: 'GET', query: { sheet: '09_Web_Packages', range: 'A4:N', compact: '1' } }, resPkgs)
      ]);
      assert.equal(resReady.statusCode, 200);
      assert.equal(resPkgs.statusCode, 200);
      assert.equal(batchCalls, 1, 'Concurrent cold 08_Web_Ready + 09_Web_Packages must coalesce into 1 GAS batch read');
      assert.equal(singleCalls, 0);
      assert.equal(resReady.headers['x-kk-sheet-source'], 'private-owner-apps-script');
      assert.equal(resPkgs.headers['x-kk-sheet-source'], 'private-owner-apps-script');
      assert.match(resReady.headers['cache-control'], /no-store/i);
      assert.match(resPkgs.headers['cache-control'], /no-store/i);
      assert.match(resReady.body, /EVT-20270120-BATCH/);
      assert.match(resPkgs.body, /PKG-B1,EVT-20270120-BATCH/);

      // Warm cache hit check
      const resWarm = fakeRes();
      await handler({ method: 'GET', query: { sheet: '09_Web_Packages', range: 'A4:N', compact: '1' } }, resWarm);
      assert.equal(resWarm.statusCode, 200);
      assert.equal(resWarm.headers['x-kk-feed-cache'], 'hit');
      assert.equal(batchCalls, 1);

      // A booking cancellation updates the upstream formula results. After the
      // short fresh window, do not serve the old stock while refreshing.
      eventsCsv = eventsCsv.replace(',,,2,2,open', ',,,3,3,open');
      packagesCsv = packagesCsv.replace(',1290,2,available,10,,2,', ',1290,3,available,10,,3,');
      const realNow = Date.now;
      try {
        const afterExpiry = realNow() + 31000;
        Date.now = () => afterExpiry;
        const resFresh = fakeRes();
        await handler({ method: 'GET', query: { sheet: '08_Web_Ready', range: 'A4:K', compact: '1' } }, resFresh);
        assert.equal(resFresh.statusCode, 200);
        assert.equal(resFresh.headers['x-kk-feed-cache'], 'miss');
        assert.match(resFresh.body, /,,,3,3,open,show/);
        assert.equal(batchCalls, 2);
        const resFreshPkgs = fakeRes();
        await handler({ method: 'GET', query: { sheet: '09_Web_Packages', range: 'A4:N', compact: '1' } }, resFreshPkgs);
        assert.match(resFreshPkgs.body, /,1290,3,available,10,,3,/);
        assert.equal(batchCalls, 2, 'both feeds share the refreshed snapshot');
      } finally { Date.now = realNow; }

      // Fallback check when readCsvBatch fails on cold cache
      handler._test.clearFeedCache();
      CorePrivacy.readCsvBatch = async () => { throw new Error('BATCH_RPC_TIMEOUT'); };
      const resFallback = fakeRes();
      await handler({ method: 'GET', query: { sheet: '08_Web_Ready', range: 'A4:K', compact: '1' } }, resFallback);
      assert.equal(resFallback.statusCode, 200);
      assert.equal(singleCalls, 1, 'Must fall back cleanly to single-tab CorePrivacy.readCsv when readCsvBatch throws');
      assert.match(resFallback.body, /EVT-20270120-BATCH/);
    });
  } finally {
    handler._test.clearFeedCache();
    CorePrivacy.readCsvBatch = origBatch;
    CorePrivacy.readCsv = origSingle;
  }
});
