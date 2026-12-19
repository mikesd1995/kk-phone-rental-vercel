'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { getSiteOrigin, getSiteHost, isAllowedSiteHost } = require('../server/site-origin');
const admin = require('../server/admin-session');
const auth = require('../api/kk-customer-auth');
const data = require('../api/kk-data')._test;
const renderer = require('../server/kk-promo-card-renderer');
const qa = require('../server/kk-content-qa-gate');
const batch = require('../server/kk-content-batch-qa');
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const site = 'https://rent.example.test';
const alias = 'old.example.test';
const pin = 'unit-correct-pin';
const invalid = 'unit-wrong-pin';
const ip = '192.0.2.17';
const callback = '/api/kk-customer-auth?action=callback';

function setup(t, extra = {}) {
  const previous = process.env;
  const env = {
    KK_SITE_ORIGIN:site+'/', KK_EXTRA_ALLOWED_HOSTS:alias, KK_ADMIN_PIN:pin,
    KK_ADMIN_SESSION_SECRET:'synthetic-admin-session-secret-1234567890', ...extra
  };
  process.env = env;
  admin._test.attempts.clear();
  t.after(() => { process.env = previous; admin._test.attempts.clear(); });
  return env;
}

function response() {
  return { headers:{}, setHeader(k,v){ this.headers[k.toLowerCase()]=v; },
    end(body){ this.body=body; } };
}

function freshAdmin() {
  const file = require.resolve('../server/admin-session');
  const cached = require.cache[file];
  delete require.cache[file];
  try { return require(file); } finally { require.cache[file] = cached; }
}

async function login(value, mod=admin, extra={}) {
  const res = response();
  await mod.handleGate({method:'POST', headers:{'x-vercel-forwarded-for':ip,...extra}, body:{pin:value}},res,'auth');
  return res;
}

test('default and configured HTTPS origins are canonical and re-evaluated without module reload', t=>{
  const env=setup(t);
  assert.equal(getSiteOrigin({}),'https://kk-phone-rental.vercel.app');
  assert.equal(getSiteHost({}),'kk-phone-rental.vercel.app');
  assert.equal(getSiteOrigin(),site);
  env.KK_SITE_ORIGIN='  HTTPS://NEW.Example.test:443///  ';
  assert.equal(getSiteOrigin(),'https://new.example.test');
  assert.equal(getSiteHost(),'new.example.test');
  assert.equal(isAllowedSiteHost('NEW.Example.Test'),true);
  assert.equal(isAllowedSiteHost('kk-phone-rental.vercel.app'),false);
});

test('origin configuration cannot smuggle a query, credentials, another port, path or markup',()=>{
  for(const value of ['http://a.test','//a.test','https://user@a.test','https://a.test:8443',
    'https://a.test/../','https://a.test?x','https://a.test/#part','https://a.test./',
    'https://a.test\\@bad.test','https://a..test','https://a.test" onload="x',
    'https://127.0.0.1','https://localhost','https://[::1]','https://*.example.test']){
    assert.throws(()=>getSiteOrigin({KK_SITE_ORIGIN:value}),/KK_SITE_ORIGIN_INVALID/);
  }
});

test('extra hosts are exact DNS names with no wildcard, suffix, URL, or implicit original host',t=>{
  setup(t,{KK_EXTRA_ALLOWED_HOSTS:'   OLD.Example.test, help.example.test , *.example.test, , https://bogus.test '});
  for(const host of [alias,'help.example.test','RENT.EXAMPLE.TEST']) assert.ok(isAllowedSiteHost(host));
  for(const host of ['x.'+alias,alias+'.evil.test','rentevil.example.test',alias+'.',alias+':443',
    'https://'+alias,alias+'/','admin@'+alias,alias+' ','bogus.test','',null,[alias]]) {
    assert.equal(isAllowedSiteHost(host),false);
  }
  assert.equal(getSiteHost(),'rent.example.test');
});

test('share, Open Graph, fallback image and sitemap use the same origin, never the request host',t=>{
  setup(t);
  const id='EVT-20271220-TEST';
  const csv='event_id,event_name,action_for_web\n'+id+',Synthetic,show\nEVT-20271221-HIDDEN,Hidden,hide';
  const html=data.renderEventSharePage(id,csv,'en');
  assert.ok(html.includes('rel="canonical" href="'+site+'/?event='+id+'&amp;lang=en"'));
  assert.ok(html.includes('property="og:url" content="'+site+'/event/'+id+'?lang=en"'));
  assert.ok(html.includes(site+'/assets/kk-brand-hero-final-20260920.png'));
  const xml=data.renderSitemapXml(csv);
  assert.ok(xml.includes('<loc>'+site+'/?event='+id+'</loc>'));
  assert.ok(xml.includes('<loc>'+site+'/en/privacy/</loc>'));
  assert.doesNotMatch(xml,/HIDDEN/);
  assert.doesNotMatch(xml+html,/vercel\.app|old\.example\.test/);
});

function customerEnv(host) {
  return {
    KK_CUSTOMER_LOGIN_ENABLED:'true', KK_LINE_LOGIN_PROVIDER_VERIFIED:'true',
    KK_CUSTOMER_AUTH_MIGRATION_VERIFIED:'true', KK_LINE_LOGIN_CHANNEL_ID:'1234567890',
    KK_LINE_LOGIN_PROVIDER_ID:'123456', KK_LINE_LOGIN_CHANNEL_SECRET:'synthetic',
    KK_CUSTOMER_AUTH_SESSION_SECRET:'synthetic-session-'.repeat(3),
    KK_CUSTOMER_AUTH_SUPABASE_URL:'https://fixture.supabase.co',
    KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY:'synthetic-unit-store-placeholder',
    KK_LINE_LOGIN_CALLBACK_URL:'https://'+host+callback
  };
}

test('customer auth requires the allowlist AND the registered callback host, ignoring forwarded host',async t=>{
  const env=setup(t,customerEnv(alias));
  assert.equal(auth._test.runtime(env).origin,'https://'+alias);
  for(const host of ['rent.example.test','attacker.invalid',alias+'.invalid',alias+':8443',[alias]]){
    const res=response();
    await auth({method:'GET',url:'/api/kk-customer-auth?action=start',headers:{host,'x-forwarded-host':alias}},res);
    assert.equal(res.statusCode,403);
    assert.equal(res.headers['set-cookie'],undefined);
  }
  const res=response();
  await auth({method:'GET',url:'/api/kk-customer-auth?action=start',headers:{host:alias}},res);
  assert.equal(res.statusCode,303);
  assert.equal(new URL(res.headers.location).searchParams.get('redirect_uri'),env.KK_LINE_LOGIN_CALLBACK_URL);
  delete env.KK_EXTRA_ALLOWED_HOSTS;
  assert.throws(()=>auth._test.runtime(env),/CALLBACK_INVALID/);
  for(const bad of ['attacker.test','user@rent.example.test','rent.example.test:8443','rent.example.test.evil']){
    assert.throws(()=>auth._test.runtime({...env,...customerEnv(bad)}),/CALLBACK_INVALID/);
  }
});

test('only an active restricted booking trial can pin a separate LINE callback before domain setup',async t=>{
  const env=setup(t,customerEnv('participants.example.test'));
  delete env.KK_SITE_ORIGIN;
  delete env.KK_EXTRA_ALLOWED_HOSTS;
  assert.throws(()=>auth._test.runtime(env),/CALLBACK_INVALID/);
  const owner='U'+'a'.repeat(32);
  Object.assign(env,{
    KK_LINE_BOOKING_TEST_MODE:'true', KK_LINE_BOOKING_TEST_USER_IDS:owner, KK_OWNER_LINE_USER_ID:owner,
    KK_LINE_BOOKING_TEST_ORIGIN:'https://booking-trial.example.test',
    KK_LINE_BOOKING_TEST_SCOPE:'isolated_booking_trial', KK_LINE_BOOKING_TEST_EVENT_IDS:'EVT-TRIAL',
    KK_LINE_BOOKING_TEST_WINDOW_START:new Date(Date.now()-60000).toISOString(),
    KK_LINE_BOOKING_TEST_WINDOW_END:new Date(Date.now()+300000).toISOString(),
    KK_LINE_APPROVAL_SECRET:'a'.repeat(48), KK_LINE_BOOKING_AUTOMATION_ENABLED:'true',
    KK_LINE_INITIAL_OUTBOX_V1_ENABLED:'true', KK_LINE_OWNER_OUTBOX_V1_ENABLED:'true'
  });
  assert.equal(auth._test.runtime(env).host,'participants.example.test');
  assert.equal(isAllowedSiteHost('participants.example.test'),false);
  const request=async host=>{
    const res=response();
    await auth({method:'GET',url:'/api/kk-customer-auth?action=start',headers:{host}},res);
    return res.statusCode;
  };
  assert.equal(await request('participants.example.test'),303);
  assert.equal(await request('booking-trial.example.test'),403);
  assert.equal(await request('other.example.test'),403);
  // A first-party domain or public alias is never a test booking target.
  env.KK_SITE_ORIGIN=site;
  env.KK_EXTRA_ALLOWED_HOSTS=alias;
  const webhook=require('../server/line-booking-webhook')._test;
  let reads=0;
  for(const origin of [site,'https://'+alias,'https://www.'+alias]){
    await assert.rejects(()=>webhook.resolvePoster({},async()=>{ reads++; },{
      ...env,KK_LINE_BOOKING_TEST_ORIGIN:origin
    }),/LINE_BOOKING_TEST_ORIGIN_INVALID/);
  }
  assert.equal(reads,0);
  delete env.KK_SITE_ORIGIN;
  delete env.KK_EXTRA_ALLOWED_HOSTS;
  for(const patch of [{KK_SITE_ORIGIN:site},{KK_EXTRA_ALLOWED_HOSTS:alias},
    {KK_LINE_BOOKING_TEST_MODE:'false'},{KK_LINE_OWNER_OUTBOX_V1_ENABLED:'false'},
    {KK_LINE_BOOKING_TEST_WINDOW_END:new Date(Date.now()-1000).toISOString()}]){
    assert.throws(()=>auth._test.runtime({...env,...patch}));
  }
});

test('poster resolver accepts exact first-party asset hosts without sending them to the image proxy',t=>{
  setup(t);
  const asset='/assets/kk-brand-hero-final-20260920.png';
  const local=renderer.resolveLocalStorefrontAssetPath(asset);
  assert.ok(local);
  for(const base of [site,'https://'+alias]){
    assert.equal(renderer.resolveLocalStorefrontAssetPath(base+asset+'?v=1'),local);
    assert.deepEqual(renderer.buildPosterUrlCandidates(base+asset),[base+asset]);
  }
  for(const base of [site+'.other.test',site+':8443','https://abc@'+alias,'http://'+alias]){
    assert.equal(renderer.resolveLocalStorefrontAssetPath(base+asset),'');
  }
  for(const base of [site,'https://'+alias]){
    for(const suffix of [':8443','.','.:8443']){
      const url=base+suffix+asset+'?v=1';
      assert.equal(renderer.resolveLocalStorefrontAssetPath(url),'');
      assert.equal(renderer.isSafeExternalPosterUrl(url),false);
      assert.deepEqual(renderer.buildPosterUrlCandidates(url),[]);
    }
  }
  assert.equal(renderer.resolveLocalStorefrontAssetPath(site+'/assets/..%2Fprivate.png'),'');
  assert.equal(renderer.isSafeExternalPosterUrl('https://127.0.0.1/p.png'),false);
  for(const svg of [renderer.buildDarkEditorialPromoCardSvg(),renderer.buildWeeklyCalendarSvg({events:[]})]){
    assert.ok(svg.includes(getSiteHost()));
    assert.doesNotMatch(svg,/kk-phone-rental\.vercel\.app/);
  }
});

test('commercial and batch QA distinguish a true booking link from a substring',t=>{
  setup(t);
  const prefix=qa.BRAND_LINE+'\n990 บาท\n👉 จองคิว / เช็กคิวว่าง ';
  const errors=link=>qa.validateBusinessCritical(prefix+link,{price_display:'990 บาท'}).errors;
  for(const ok of [site+'/event/EVT-TEST',getSiteHost(),alias+'/?lang=en']){
    assert.deepEqual(errors(ok),[]);
    assert.deepEqual(batch.hookLines('headline\n'+ok),['headline']);
  }
  assert.deepEqual(errors('\n'+site+'/'),[]);
  for(const mixed of ['https://other.test/\n'+site, 'https://other.test/ '+alias,
    '\nhttps://other.test/\n'+site,site+' https://other.test/',
    site+'\n👉 จองคิว / เช็กคิวว่าง https://other.test/']){
    assert.ok(errors(mixed).includes('BOOKING_CTA_MISSING'));
  }
  for(const bad of ['https://other.test/'+alias,'https://bad.test/?to='+alias,
      alias+'.invalid','not'+alias,'http://'+alias,'https://'+alias+'@bad.test',alias+':8443']){
    assert.ok(errors(bad).includes('BOOKING_CTA_MISSING'));
    assert.equal(qa.hasBookingLink(bad),false);
  }
});

test('LINE feed and poster links follow the active site without sending a message',async t=>{
  setup(t);
  const hook=require('../server/line-booking-webhook')._test;
  const calls=[];
  const csv='event_id,event_name,venue,action_for_web,booking_status_for_web,available_phone_count,poster_image_url\n'+
    'EVT-20271220-TEST,Synthetic,Hall,show,เปิดจอง,1,https://drive.google.com/thumbnail?id=examplePosterOnly123';
  const transport=async url=>{ calls.push(url); return {ok:true,status:200,text:async()=>csv}; };
  const poster=await hook.resolvePoster({event_name:'Synthetic',venue:'Hall'},transport,{});
  assert.equal(calls.length,1);
  assert.ok(calls[0].startsWith(site+'/api/kk-data?sheet=08_Web_Ready&'));
  assert.equal(poster,site+'/api/line-poster?event_id=EVT-20271220-TEST');
});

test('Telegram approval pins a valid domain before acknowledgment, claim, poster mirror or event creation',async t=>{
  const env=setup(t,{KK_SITE_ORIGIN:'https://invalid.example.test/path',KK_OWNER_TELEGRAM_CHAT_ID:'12345678'});
  const bot=require('../server/kk-telegram-growth-bot');
  const calls=[];
  const unexpected=async()=>{calls.push('unexpected');throw new Error('must not run');};
  const callback=verb=>({callback_query:{id:'test',data:'s:'+verb+':queued',
    message:{chat:{id:env.KK_OWNER_TELEGRAM_CHAT_ID}}}});
  const guarded=new Proxy({},{get:()=>unexpected});
  for(const verb of ['approve','force']){
    await assert.rejects(()=>bot.handleTelegramUpdate(callback(verb),{
      env,store:guarded,tg:guarded,createEventFn:unexpected,mirrorPosterFn:unexpected,fetchImpl:unexpected
    }),/KK_SITE_ORIGIN_INVALID/);
  }
  assert.deepEqual(calls,[]);
  env.KK_SITE_ORIGIN=site;
  const item={id:'queued',kind:'scan_event',status:'pending',event_name:'Synthetic',event_date:'2027-12-20',updated_at:'2026-12-18T00:00:00.000Z',queue_revision:null,meta:{}};
  let created=false;
  const claimLock='11111111-1111-4111-8111-111111111111';
  const result=await bot.handleTelegramUpdate(callback('approve'),{
    env,fetchImpl:unexpected,
    readValuesBatchFn:async()=>[[['event_id','event_name','event_date','venue','poster_url','status','is_public'],...(created?[['EVT-TEST-1',item.event_name,item.event_date,'','','open','TRUE']]:[])],[['booking_id','booking_status','event_id']]],
    store:{getPauseState:async()=>({paused:false}),getById:async()=>item,
      ownsClaim:row=>row&&row._claim_lock_id===claimLock,
      claimForExecution:async()=>{item.meta={executing_lock:claimLock};return {...item,_claim_lock_id:claimLock};},
      updateById:async(id,patch)=>{calls.push([id,patch.status]);Object.assign(item,patch);return {...item};}},
    tg:{answerCallbackQuery:async()=>{},sendMessage:async(_,message)=>{calls.push(message);}},
    createEventFn:async()=>{
      env.KK_SITE_ORIGIN='https://changed.example.test/path';
      created=true;
      return {ok:true,event_id:'EVT-TEST-1'};
    }
  });
  assert.equal(result.ok,true);
  assert.deepEqual(calls[0],['queued','published']);
  assert.ok(calls[1].includes(site+'/event/EVT-TEST-1'));
  assert.equal(calls.length,2);
});

test('FAQ, status, owner digest, terms evidence and X copy follow the configured site',t=>{
  const env=setup(t);
  const faq=require('../server/line-booking-faq');
  const lookup=require('../server/line-booking-status-lookup');
  const evidence=require('../server/kk-booking-terms-evidence');
  const publisher=require('../server/kk-x-publisher');
  const digest=require('../server/line-daily-owner-digest');
  assert.ok(faq.matchFaqQuery('pricing').text.includes(site+'/?lang=en'));
  assert.ok(faq.matchFaqQuery('จองยังไง').text.includes(site+'/'));
  assert.ok(faq.formatOpenEventsReply([], 'en').includes(site+'/?lang=en'));
  assert.ok(lookup.buildStatusReplyText([],{lang:'en'}).includes(site+'/?lang=en'));
  assert.ok(lookup.buildStatusReplyText([],{lang:'th'}).includes(site+'/'));
  assert.ok(JSON.stringify(digest.buildDailyDigestFlex({dataset:{
    today_key:'2027-12-20',tomorrow_key:'2027-12-21',month_key:'2027-12',
    today_items:[],tomorrow_items:[],month_items:[]
  }})).includes(site+'/admin/app#today'));
  assert.ok(publisher.buildPromoCaption({event_name:'Synthetic',event_date:'2027-12-20'}).includes(getSiteHost()));
  assert.ok(publisher.buildWeeklyCalendarCaption([]).includes(site));
  const prior=evidence.PRIVACY_LINE;
  assert.ok(prior.endsWith(site+'/privacy/'));
  assert.equal(evidence.extractFromCustomerText(evidence.ACK_LINE+'\n'+prior).matched,true);
  env.KK_SITE_ORIGIN='https://new.example.test';
  assert.equal(evidence.extractFromCustomerText(evidence.ACK_LINE+'\n'+prior).matched,false);
  assert.ok(faq.matchFaqQuery('pricing').text.includes(env.KK_SITE_ORIGIN));
  assert.equal(evidence.extractFromCustomerText(evidence.PRIVACY_LINE).matched,false);
});

test('admin HTML receives canonical metadata through the signed session and updates the cached asset',async t=>{
  const env=setup(t);
  const cookie=admin.COOKIE_NAME+'='+admin._test.issueToken();
  for(const configured of [site,'https://new.example.test']){
    env.KK_SITE_ORIGIN=configured;
    for(const [url,mode] of [['/admin/app','app'],['/admin/operations-dashboard.html','asset']]){
      const res=response();
      await admin.handleGate({method:'GET',url,headers:{cookie,host:'untrusted.invalid'}},res,mode);
      assert.equal(res.statusCode,200);
      const html=String(res.body);
      assert.ok(html.includes('<meta name="kk-site-origin" content="'+configured+'">'));
      assert.equal(html.includes('untrusted.invalid'),false);
      assert.equal(html.includes(pin),false);
    }
  }
  for(const file of ['admin/admin.js','admin/operations-dashboard.js']){
    assert.match(source(file),/meta\[name="kk-site-origin"\]/);
  }
});

test('Thai and English CRM messages use the canonical portal only when a Drive link is ready', t=>{
  const env=setup(t);
  const script=source('admin/admin.js');
  const definition=script.slice(script.indexOf('function crmLineMessage('),script.indexOf('function openBookingEdit('));
  const siteDeclaration=script.match(/const siteOrigin = [^;]+;/)[0];
  for(const origin of [getSiteOrigin({}),getSiteOrigin(env)]){
    const message=vm.runInNewContext(siteDeclaration+'\n'+definition+'\ncrmLineMessage',{
      document:{querySelector:selector=>selector==='meta[name="kk-site-origin"]'?{content:origin}:null},
      location:{origin:'https://preview.example.test'},fmtDate:()=>'',fmtPickupTime:()=>''
    });
    for(const lang of ['th','en']) for(const type of ['upload','close']){
      const ready=message({drive_link:'https://drive.example.test/fixture'},type,lang);
      assert.ok(ready.includes(origin+'/portal/'));
      assert.doesNotMatch(ready,/preview\.example\.test/);
      assert.doesNotMatch(message({},type,lang),/\/portal\//);
    }
  }
});

test('Apps Script keeps its default endpoint pin and disallows public aliases as producer destinations',()=>{
  const script=source('apps-script/kk-agent/OwnerLedgerBridge.gs');
  const bridge=require('../server/make-owner-ledger-bridge');
  const ctx=vm.createContext({
    ScriptApp:{getScriptId:()=>bridge.SCRIPT_PROJECT_ID},
    Utilities:{Charset:{UTF_8:'UTF_8'},DigestAlgorithm:{SHA_256:'SHA_256'},
      computeDigest:(_,value)=>Array.from(crypto.createHash('sha256').update(value).digest())}
  });
  vm.runInContext(script,ctx);
  const path='/api/kk-make-owner-notify';
  const props={KK_SITE_ORIGIN:site+'/',KK_EXTRA_ALLOWED_HOSTS:alias};
  const verify=(base,environment={})=>ctx.ownerLedgerBridgeConfig_({
    ...environment,KK_OWNER_LEDGER_PRODUCER_ENDPOINT:base+path,
    KK_OWNER_LEDGER_PRODUCER_SECRET:'fixture-only'.repeat(4)
  }).endpoint;
  const fallback=getSiteOrigin({});
  assert.equal(verify(fallback),fallback+path);
  assert.equal(verify(site,props),site+path);
  for(const bad of [fallback,'https://'+alias,site+'.evil.test','http://rent.example.test',site+'@bad.test']){
    assert.throws(()=>verify(bad,props),/ENDPOINT_INVALID/);
  }
  assert.throws(()=>verify(site,{KK_SITE_ORIGIN:site+'/path'}),/ENDPOINT_INVALID/);
  assert.throws(()=>verify('https://other.test'),/ENDPOINT_INVALID/);
});

test('host literals appear only in the shared default across the Phase 1B runtime files',()=>{
  const files=[
    'server/admin-session.js','api/kk-data.js','api/kk-customer-auth.js','server/kk-promo-card-renderer.js',
    'server/kk-content-qa-gate.js','server/kk-content-batch-qa.js','server/kk-x-publisher.js',
    'server/kk-telegram-growth-bot.js','server/line-booking-webhook.js','server/line-booking-faq.js',
    'server/line-booking-status-lookup.js','server/line-daily-owner-digest.js',
    'server/kk-booking-terms-evidence.js','admin/admin.js','admin/operations-dashboard.js',
    'apps-script/kk-agent/OwnerLedgerBridge.gs'
  ];
  for(const file of files) assert.doesNotMatch(source(file),/kk-phone-rental\\?\.vercel\\?\.app/i,file);
});

test('admin limiter uses the edge address, validates addresses and normalizes equivalent IP forms',()=>{
  const identify=(headers,peer)=>admin._test.clientIp({headers,socket:{remoteAddress:peer}});
  const other='198.51.100.2';
  const headers={'x-forwarded-for':'203.0.113.55, 203.0.113.3','x-real-ip':other};
  assert.equal(identify({...headers,'x-vercel-forwarded-for':ip+', 203.0.113.1'},'127.0.0.1'),ip);
  assert.equal(identify({...headers,'x-vercel-forwarded-for':'not-an-ip'}),other);
  assert.equal(identify({'x-forwarded-for':'192.0.2.1, 192.0.2.2'}),'192.0.2.2');
  assert.equal(identify({'x-forwarded-for':'192.0.2.1'},ip),ip);
  assert.equal(identify({'x-real-ip':'::ffff:'+ip}),ip);
  assert.equal(identify({'x-real-ip':'2001:0db8:0:0:0:0:0:1'}),'2001:db8::1');
  assert.equal(identify({'x-real-ip':'::1%spoof','x-forwarded-for':['bad']}),'unknown');
});

test('the fifth failure locks the correct PIN too, and changing untrusted headers cannot reset the block',async t=>{
  setup(t);
  for(let n=1;n<=5;n++){
    const res=await login(invalid,admin,{'x-real-ip':'198.51.100.'+n,'x-forwarded-for':'203.0.113.'+n});
    assert.equal(res.statusCode,n===5?429:401);
    assert.equal(res.headers['set-cookie'],undefined);
  }
  const denied=await login(pin);
  assert.equal(denied.statusCode,429);
  assert.equal(denied.headers['set-cookie'],undefined);
  assert.ok(Number(denied.headers['retry-after'])>0);
  const allowed=await login(pin,admin,{'x-vercel-forwarded-for':'192.0.2.18'});
  assert.equal(allowed.statusCode,200);
  assert.ok(allowed.headers['set-cookie']);
  assert.equal((await login(pin)).statusCode,429);
});

test('local failures clear on successful login and legacy PIN checks cannot bypass an active block',async t=>{
  setup(t);
  for(let n=0;n<4;n++) assert.equal((await login(invalid)).statusCode,401);
  assert.equal((await login(pin)).statusCode,200);
  assert.equal(admin._test.attempts.size,0);
  const api=value=>{
    const res=response();
    const accepted=admin.authorizeApi({headers:{'x-real-ip':ip,'x-admin-pin':value}},res);
    return {accepted,status:res.statusCode};
  };
  for(let n=1;n<=5;n++) assert.equal(api(invalid).status,n===5?429:401);
  assert.deepEqual(api(pin),{accepted:false,status:429});
  assert.equal(admin.hasValidLegacyPin({headers:{'x-real-ip':ip,'x-admin-pin':pin}}),false);
  assert.equal(admin._test.rateState({headers:{'x-real-ip':ip}}).allowed,true);
});

test('the standalone legacy PIN check and the API share one failure counter',t=>{
  setup(t);
  const req=value=>({headers:{'x-real-ip':ip,'x-admin-pin':value}});
  for(let i=0;i<4;i++) assert.equal(admin.hasValidLegacyPin(req(invalid)),false);
  const res=response();
  assert.equal(admin.authorizeApi(req(invalid),res),false);
  assert.equal(res.statusCode,429);
  assert.equal(admin.hasValidLegacyPin(req(pin)),false);
  assert.equal(admin._test.attempts.size,1);
});

test('local capacity is a hard ceiling and cannot evict a live lock, including at the expiry boundary',t=>{
  setup(t);
  const {attempts,MAX_ATTEMPT_KEYS,recordFailure,rateState}=admin._test;
  const now=Date.now(), owner={headers:{'x-real-ip':ip}};
  const req=i=>({headers:{'x-real-ip':'2001:db8::'+i.toString(16)}});
  assert.equal(MAX_ATTEMPT_KEYS,5000);
  for(let n=0;n<5;n++) recordFailure(owner,now);
  for(let i=1;i<MAX_ATTEMPT_KEYS;i++) recordFailure(req(i),now);
  assert.equal(attempts.size,MAX_ATTEMPT_KEYS);
  assert.equal(recordFailure(req(MAX_ATTEMPT_KEYS),now).allowed,false);
  assert.equal(attempts.size,MAX_ATTEMPT_KEYS);
  assert.equal(rateState(owner,now+899999).allowed,false);
  assert.equal(recordFailure(owner,now+899999).retryAfter,1);
  assert.equal(rateState(owner,now+900000).allowed,true);
  assert.equal(recordFailure(req(6000),now+900000).allowed,true);
  assert.ok(attempts.size<=MAX_ATTEMPT_KEYS);
});

const storeToken='synthetic-token-for-a-disposable-pin-store';
const storage=mode=>({KK_ADMIN_PIN_RATE_STORE:mode,KK_ADMIN_PIN_RATE_TOKEN:storeToken,
  KK_ADMIN_PIN_RATE_URL:mode==='kv'?'https://mock-only.upstash.io':'https://fixture.supabase.co'});
const reply=payload=>({ok:true,status:200,redirected:false,json:async()=>payload});

// Simulates only the remote transaction boundary. Provider provisioning and
// concurrent native database acceptance remain separate owner cutover checks.
for(const mode of ['kv','supabase']){
  test(mode+' contract keeps a lock across new instances, does not transmit raw PIN or IP and uses a single decision',async t=>{
    const env=setup(t,storage(mode));
    const counts=new Map(), calls=[];
    t.mock.method(globalThis,'fetch',async(url,init)=>{
      const data=JSON.parse(init.body);
      const [key,matched]=mode==='kv'?[data[3],data[4]==='1']:[data.p_key,data.p_matched];
      calls.push({url,init,key,matched,data});
      const current=counts.get(key)||0;
      if(current<5) counts.set(key,matched?0:current+1);
      const retry=counts.get(key)>=5?900:0;
      return reply(mode==='kv'?{result:retry}:retry);
    });
    const failures=await Promise.all(Array.from({length:5},()=>login(invalid,freshAdmin())));
    assert.deepEqual(failures.map(x=>x.statusCode),[401,401,401,401,429]);
    const cold=freshAdmin();
    const blocked=await login(pin,cold);
    assert.equal(blocked.statusCode,429);
    assert.equal(blocked.headers['retry-after'],'900');
    assert.equal(blocked.headers['set-cookie'],undefined);
    assert.equal(cold._test.attempts.size,0);
    assert.equal(counts.size,1);
    assert.equal(calls.length,6);
    assert.equal(calls[5].matched,true);
    for(const {url,init,key,data} of calls){
      assert.match(key,/^kk:admin:pin:v1:[0-9a-f]{64}$/);
      assert.equal(init.method,'POST');
      assert.equal(init.redirect,'error');
      assert.equal(init.cache,'no-store');
      assert.ok(init.signal instanceof AbortSignal);
      for(const secret of [pin,invalid,ip,storeToken,env.KK_ADMIN_SESSION_SECRET]){
        assert.equal((url+init.body).includes(secret),false);
      }
      if(mode==='kv'){
        assert.equal(url,env.KK_ADMIN_PIN_RATE_URL);
        assert.equal(data[0],'EVAL');
        assert.equal(data[2],'1');
        assert.match(data[1],/PTTL/);
        assert.match(data[1],/PEXPIRE/);
        assert.deepEqual(data.slice(5),['5','900000','900000']);
        assert.equal(init.headers.Authorization,'Bearer '+storeToken);
      }else{
        assert.equal(url,env.KK_ADMIN_PIN_RATE_URL+'/rest/v1/rpc/kk_admin_pin_attempt_v1');
        assert.equal(init.headers.apikey,storeToken);
        assert.equal(data.p_limit,5);
        assert.equal(data.p_window_ms,900000);
        assert.equal(data.p_block_ms,900000);
      }
    }
    const nextIp={'x-vercel-forwarded-for':'192.0.2.22'};
    assert.equal((await login(invalid,cold,nextIp)).statusCode,401);
    const allowed=await login(pin,cold,nextIp);
    assert.equal(allowed.statusCode,200);
    assert.ok(allowed.headers['set-cookie']);
    assert.equal(counts.size,2);
    assert.equal(counts.get(calls.at(-1).key),0);
  });
}

test('a configured store never falls back to memory, follows redirects or exposes provider failures',async t=>{
  const env=setup(t,storage('kv'));
  let n=0;
  const failures=[{...reply({result:0}),status:500,ok:false},{...reply({result:0}),redirected:true},
    reply(null),reply({result:false}),reply({result:'0'}),reply({result:0,error:'unexpected'}),
    reply({result:-1}),reply({result:901}),reply({result:1.5}),new Error(storeToken)];
  t.mock.method(globalThis,'fetch',async()=>{
    const result=failures[n++];
    if(result instanceof Error) throw result;
    return result;
  });
  async function denied(){
    const res=await login(pin);
    assert.equal(res.statusCode,503);
    assert.equal(res.headers['set-cookie'],undefined);
    assert.equal(res.body.includes(storeToken),false);
    assert.equal(admin._test.attempts.size,0);
  }
  for(const failure of failures) await denied();
  for(const url of ['https://mock-only.upstash.io.evil.invalid','http://demo.upstash.io',
                    'https://name@demo.upstash.io','https://demo.upstash.io/path','https://demo.supabase.co']){
    env.KK_ADMIN_PIN_RATE_URL=url;
    await denied();
  }
  Object.assign(env,storage('kv'),{KK_ADMIN_PIN_RATE_STORE:'missing-adapter'});
  await denied();
  delete env.KK_ADMIN_PIN_RATE_STORE;
  await denied();
  Object.assign(env,storage('supabase'),{KK_ADMIN_PIN_RATE_TOKEN:''});
  await denied();
  assert.equal(n,failures.length);
});

test('persistent mode preserves signed sessions while raw PIN headers cannot bypass the asynchronous decision',async t=>{
  setup(t,storage('supabase'));
  const request={headers:{'x-real-ip':ip,'x-admin-pin':pin}};
  const res=response();
  assert.equal(admin.hasValidLegacyPin(request),false);
  assert.equal(admin.authorizeApi(request,res),false);
  assert.equal(res.statusCode,401);
  request.headers.cookie=admin.COOKIE_NAME+'='+admin._test.issueToken();
  assert.equal(admin.authorizeApi(request,response()),true);
  assert.equal(admin.isAuthorizedRequest(request),true);
});

test('Node 24 is pinned and the five-platform environment contract contains only key names',()=>{
  assert.equal(source('.nvmrc').trim(),'24');
  const rows=source('config/env-contract.md').trim().split(/\r?\n/).slice(4);
  const owners=new Set(), keys=new Set();
  for(const line of rows){
    const fields=line.split('|').map(s=>s.trim());
    assert.equal(fields.length,4);
    assert.equal(fields[0]+fields[3],'');
    owners.add(fields[1]);
    for(const key of fields[2].split(', ')){
      assert.match(key,/^`(?:[A-Z_][A-Z_0-9]*|connection)`$/);
      keys.add(key.slice(1,-1));
    }
  }
  assert.deepEqual(owners,new Set(['Vercel','GitHub Actions','Supabase','Apps Script','Make.com']));
  for(const k of ['KK_SITE_ORIGIN','KK_EXTRA_ALLOWED_HOSTS','KK_ADMIN_PIN_RATE_STORE',
    'KK_ADMIN_PIN_RATE_URL','KK_ADMIN_PIN_RATE_TOKEN','KK_LINE_LOGIN_CALLBACK_URL']) assert.ok(keys.has(k));
});

test('localized promo footers retain the whole domain and contact details on the 1080px canvas', t=>{
  const env=setup(t);
  const longest=('w'.repeat(63)+'.').repeat(3)+'w'.repeat(61);
  const domains=[getSiteHost({}),getSiteHost(env),'events-and-reservations.storefront.booking.example.test',
    'w'.repeat(63)+'.test',('w'.repeat(63)+'.').repeat(2)+'wwwww',longest];
  for(const host of domains){
    env.KK_SITE_ORIGIN='https://'+host;
    for(const build of [renderer.buildDarkEditorialPromoCardSvg,renderer.buildWeeklyCalendarSvg]){
      for(const lang of ['th','en']){
        const svg=build({lang,events:[],posterDataUri:''});
        const lines=[...svg.matchAll(/<text x="540" y="(\d+)"[^>]+fill="#93C5FD"[^>]+font-size="(\d+)"[^>]*>([^<]+)<\/text>/g)]
          .filter(m=>Number(m[1])>1220);
        const label=lines.map(m=>m[3]).join('');
        assert.ok(label.includes(host));
        assert.ok(label.includes('LINE @827blnmo')&&label.includes('X @KK_PhoneRental'));
        if(host.length<=26) assert.equal(lines.length,1);
        else assert.ok(lines.length>=2 && lines.length<=5);
        const panel=svg.match(/<rect x="64" y="888" width="952" height="(\d+)"/);
        if(build===renderer.buildDarkEditorialPromoCardSvg){
          assert.ok(panel);
          const firstTop=Number(lines[0][1])-Math.ceil(1.1*Number(lines[0][2]));
          assert.ok(firstTop>=888+Number(panel[1])+6,'address must clear the event panel');
        }
        let previous=1210;
        for(const [,baseline,size] of lines){
          assert.ok(Number(baseline)-previous>=Number(size));
          assert.ok(Number(baseline)<=1335 && Number(size)>=14);
          previous=Number(baseline);
        }
      }
    }
  }
});

test('signed CRM keeps event context with both language controls and uses the canonical site link',()=>{
  const script=source('admin/admin.js');
  const link={};
  const document={
    querySelector:sel=>sel==='meta[name="kk-site-origin"]'?{content:site}:sel==='.top-actions a[href="/"]'?link:null
  };
  vm.runInNewContext(script.slice(script.indexOf('const siteOrigin ='),script.indexOf('const KK_ADMIN_UI_VERSION')),{
    document,location:{origin:'https://preview.example.test'}
  });
  assert.equal(link.href,site+'/');
  assert.doesNotMatch(script,/style\.textContent=\s*`/);
  const layout=source('admin/admin.css').split('/* Phase 1B.')[1];
  assert.match(layout,/@media screen/);
  assert.equal(layout.split('{').length,layout.split('}').length);
  assert.match(layout,/min-height:44px/);
  assert.match(layout,/font-size:16px/);
  assert.match(layout,/:focus-visible/);
  assert.match(layout,/prefers-reduced-motion:reduce/);
  assert.match(layout,/@media\(max-width:980px\)[\s\S]+#actionTable,#eventsTable[\s\S]+min-width:0!important/);
  assert.match(layout,/\.line-copy-pair\{display:grid;[^}]*repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(layout,/\.table-more:has\(> button\[hidden\]\)\{display:none!important/);
  assert.match(layout,/#actionToolbar \.mini-btn\[aria-pressed="true"\]\{[^}]*background:var\(--kk-aw-cta-bg\)/);
  assert.doesNotMatch(layout,/#(?:1d4ed8|1e40af|3b82f6)\b/i);
  assert.match(script,/data-action-filter=[^>]+aria-pressed=/);
  const buttons=vm.runInNewContext(script.slice(script.indexOf('function actionButtons('),script.indexOf('function lifecycleTimeline('))+'\nactionButtons',{
    esc:value=>String(value).replaceAll('"','&quot;'),isUnpaidPayment:()=>false
  });
  const row=buttons({booking_status:'returned',type:'upload',row_number:5,title:'Test "concert"'});
  assert.match(row,/role="group" aria-label="คัดลอกข้อความ LINE"/);
  for(const language of ['th','en']){
    assert.ok(row.includes('data-copy-line="upload" data-lang="'+language+'" data-row="5"'));
  }
  assert.equal(row.split('Test &quot;concert&quot;').length,3);
});

test('copy feedback identifies only the latest successful action and never confirms a refused copy',async()=>{
  const script=source('admin/admin.js');
  const notices=[],first=new Set(),second=new Set();
  const button=set=>({isConnected:true,classList:{add:key=>set.add(key),remove:key=>set.delete(key)}});
  let finish, timer;
  const clipboard={writeText:value=>{
    if(value==='pending') return new Promise(resolve=>{finish=resolve;});
    if(value==='blocked') throw new Error('blocked');
    return Promise.resolve();
  }};
  const copy=vm.runInNewContext(script.slice(script.indexOf('let lastCopyButton'),script.indexOf('function showAdminClientRecovery('))+'\ncopyWithFeedback',{
    navigator:{clipboard},showNotice:(...args)=>notices.push(args),
    showManualCopy:(_,value,title)=>notices.push([title,value]),
    setTimeout:fn=>{timer=fn;},clearTimeout:()=>{timer=null;}
  });
  const pending=copy(button(first),'pending','first');
  await copy(button(second),'ready','second');
  finish();
  await pending;
  assert.equal(first.size,0);
  assert.equal(second.has('copy-done'),true);
  assert.deepEqual(notices,[['second']]);
  timer();
  assert.equal(second.size,0);
  await copy(button(first),'blocked','wrong','manual');
  assert.equal(first.size,0);
  assert.deepEqual(notices,[['second'],['manual','blocked']]);
});

test('operations shows Bangkok time across midnight, preserves unknown time and restores focus on close',()=>{
  const {snapshotTime}=require('../admin/operations-dashboard');
  assert.equal(snapshotTime('2026-12-18T20:15:05.000Z'),'19/12/2026 เวลา 03:15 น. (เวลาไทย)');
  for(const value of [null,'','invalid']) assert.equal(snapshotTime(value),'ไม่ทราบเวลาต้นทาง');
  const script=source('admin/operations-dashboard.js');
  const details={hidden:false};
  let focused=0;
  const close=vm.runInNewContext(script.slice(script.indexOf('let detailOpener='),script.indexOf('function openDetails('))+
    '\n(opener,restore)=>{detailOpener=opener;closeDetails(restore);}',{$:()=>details});
  const opener={isConnected:true,focus:()=>{focused++;}};
  close(opener,true);
  assert.equal(details.hidden,true);
  assert.equal(focused,1);
  close(opener,false);
  close({...opener,isConnected:false},true);
  assert.equal(focused,1);
  assert.match(script,/ev\.key==='Escape'[^;]*closeDetails\(true\)/);
  assert.match(script,/setAttribute\('aria-controls',btn\.dataset\.view\+'View'\)/);
});

test('a blocked clipboard leaves the exact selectable text open until dismissal and returns keyboard focus',()=>{
  const script=source('admin/admin.js');
  for(const native of [true,false]){
    const nodes={},events={};
    let focused,selected,removed=false;
    const document={
      createElement(tag){
        const el=nodes[tag]={
          setAttribute(k,v){this[k]=v;},addEventListener(k,fn){events[k]=fn;},
          remove(){removed=true;},focus(){focused=this;},select(){selected=this.value;},append(){}
        };
        if(native&&tag==='dialog') Object.assign(el,{showModal(){this.open=true;},close(){events.close();}});
        return el;
      },body:{appendChild(){}}
    };
    const manual=vm.runInNewContext(script.slice(script.indexOf('function showManualCopy('),script.indexOf('let lastCopyButton'))+'\nshowManualCopy',{document});
    const link={isConnected:true,focus(){focused=this;}};
    const value='ทดสอบ <text>\n'+site+'/event/TEST?lang=en';
    manual(link,value,'คัดลอกข้อความ LINE');
    assert.equal(focused,nodes.textarea);
    assert.equal(selected,value);
    assert.equal(nodes.textarea.readOnly,true);
    assert.equal(nodes.textarea['aria-describedby'],nodes.p.id);
    assert.equal(removed,false);
    if(native) nodes.button.onclick();
    else events.keydown({key:'Escape'});
    assert.equal(removed,true);
    assert.equal(focused,link);
  }
});

test('operations prevents opening stale details during refresh and clears busy state on auth failure',async()=>{
  const script=source('admin/operations-dashboard.js');
  const app={setAttribute(k,v){this[k]=v;}},refresh={},details={hidden:false};
  const state={records:[{id:'OLD'}]},els={app,refresh,details};
  let complete,requests=0;
  const win={fetch:()=>{requests++;return new Promise(resolve=>{complete=resolve;});}};
  const panel=script.slice(script.indexOf('let refreshing='),script.indexOf('function renderTable('));
  const load=script.slice(script.indexOf('async function load('),script.indexOf('const filterIds='));
  const controller=vm.runInNewContext(panel+load+'\n({load,openDetails})',{
    $:id=>els[id],state,win,AUTH:'/local-auth-only',status:()=>{}
  });
  const pending=controller.load();
  assert.equal(details.hidden,true);
  assert.equal(app.inert,true);
  assert.equal(app['aria-busy'],'true');
  controller.openDetails('OLD',{});
  assert.equal(details.hidden,true);
  await controller.load();
  assert.equal(requests,1);
  complete({ok:false,json:async()=>({authenticated:false})});
  await pending;
  assert.equal(app.hidden,true);
  assert.equal(app.inert,false);
  assert.equal(app['aria-busy'],'false');
  assert.equal(refresh.disabled,false);
  assert.equal(state.records.length,0);
});
