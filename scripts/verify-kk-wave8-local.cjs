'use strict';

// Run only in a local clean checkout. Load a pre-existing browser and Playwright.
// No credentials, network server, installs, outbound calls, clicks to LINE, or cloud ledger.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.KK_LOCAL_PLAYWRIGHT || 'playwright');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const sha = git('rev-parse', 'HEAD');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const preview = process.argv.includes('--draft');
const pre = process.argv.includes('--before');
if (!process.env.KK_QA_DIR || !path.isAbsolute(process.env.KK_QA_DIR)) throw Error('Set KK_QA_DIR to an external local directory');
const folder = path.resolve(process.env.KK_QA_DIR, preview ? 'draft' : '', sha.slice(0, 12));
if (!path.relative(process.cwd(), folder).startsWith('..' + path.sep)) throw Error('Keep evidence outside the repository');
function checkTree() {
  if (git('rev-parse', 'HEAD') !== sha || (!preview && git('status', '--porcelain'))) throw Error('Source drift');
}
checkTree();
const host = 'booking.example.test';
const origin = 'https://' + host;
for (const key of Object.keys(process.env)) {
  if (/^(?:KK_(?!QA_DIR$|LOCAL_CHROME$|LOCAL_PLAYWRIGHT$)|GOOGLE_|SUPABASE_|VERCEL_|LINE_|TELEGRAM_|ADMIN_|MAKE_|X_)/.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  KK_SITE_ORIGIN: origin, KK_ADMIN_PIN: crypto.randomUUID(), KK_ADMIN_SESSION_SECRET: crypto.randomUUID()
});
const source = file => require(path.resolve('server', file));
const gateway = source('kk-agent-gateway');
const admin = source('admin-session');
const health = require(path.resolve('admin/snapshot-health'));
const share = require(path.resolve('api/kk-data'))._test;
const cookie = admin.COOKIE_NAME + '=' + admin._test.issueToken();
const { acceptance_viewports: widths } = source('kk-storefront-ux-reviewer').loadPolicy();
const heightFor = { 320:568, 375:812, 390:844, 430:932, 480:900, 768:1024, 1024:768, 1440:900 };
const eventId = 'EVT-20991220-TEST', bookingId = 'BK-20991220-001';
const events = ['Studio Night · รอบทดสอบ', 'A Long Event Name — การทดสอบข้อความสองภาษา',
  'Summer Field Live', 'Evening in the Studio'].map((name, i) => ({
  event_id: 'EVT-2099122' + i + '-TEST', event_name:name, event_date:'2099-12-2' + i, event_date_text:'2099-12-2' + i,
  venue:'Studio Test Hall', poster_image_url:'/assets/kk-hero-studio-dark-20261218.jpg',
  available_phone_count:i === 3 ? 0 : 2, available_lens_count:1, action_for_web:i === 3 ? 'show_full' : 'show',
  booking_status_for_web:i===3?'เต็มแล้ว':'เปิดจอง', web_note:'', event_status:'active', publish_to_web:true
}));
const packages = events.flatMap((e, i) => (i===2 ? [] : ['', 'Telephoto']).map((lens, j) => ({
  package_id:'PKG-S25-' + (1+i) + '-' + (1+j), event_id:e.event_id,
  package_type:j ? 'phone_lens_bundle' : 'phone_only', model_group:'S25U', model_display:'Samsung Galaxy S25 Ultra',
  lens_group:j ? 'LENS' : '', lens_display:lens, price:j ? 1250 : 999, available_count:i === 3 ? 0 : 1,
  package_status:i===3?'full':'available', sort_order:j+1, web_note:'', raw_available_count:i === 3 ? 0 : 1, use_case:''
})));
const booking = { ...events[0], row_number:5, booking_id:bookingId, booking_status:'pending', customer_name:'บัญชีทดสอบ',
  nickname:'Test', booking_date:'2099-12-01', package_id:packages[0].package_id,
  package_type:packages[0].package_type, package_price:packages[0].price,
  package_display:packages[0].model_display, payment_status:'unpaid', price:999 };
const data = { admin_api_version:health.BACKEND, generated_at:new Date().toISOString(), events, web_ready:events,
  web_packages:packages, bookings:[booking], packages, customers:[], current_bookings:[booking],
  assets:[], inventory:[], settings:[], devices:[], lenses:[] };
const ops = { projection_version:'kk-admin-ops-projection-v1', snapshot_source:'private-service-account',
  fallback_reader:'private-service-account', events, web_ready:events, web_packages:packages,
  bookings:[{ booking_id:bookingId, event_id:eventId, booking_status:'pending' }],
  visibility_locks:events.map(e => ({ event_id:e.event_id, lock_state:'SEEN_CORE' })), generated_at:data.generated_at };
const csv = rows => [Object.keys(rows[0]).join(','), ...rows.map(r => Object.values(r).join(','))].join('\n');
const boundaries = ['stale','hidden','ask','fullshare','race','list'];
const paths = { race:'/', list:'/', stale:'/', hidden:'/', ask:'/', fullshare:'/event/'+eventId, home:'/', grid:'/', faq:'/', lens:'/', waitlist:'/', ready:'/', agreement:'/', modal:'/',
  inquiry:'/', edit:'/admin/app', studio:'/admin/app', detail:'/admin/operations-dashboard.html',
  owner:'/owner-preview', customer:'/customer-preview', admin:'/admin/app', ops:'/admin/operations-dashboard.html',
  login:'/admin-login.html', portal:'/portal/', guest:'/portal/', past:'/portal/', event:'/event/'+eventId,
  terms:'/terms/', privacy:'/privacy/', offline:'/offline.html' };
const assets = new Set(git('ls-files').split('\n').filter(f =>
  /^(?:(?:assets|en|privacy|terms|portal|img|images|icons)\/[^.][\w./-]*|(?:index|style[s]?|script|config|admin-login|offline|favicon|manifest|kk-[\w-]+))\.(?:html|css|js|svg|png|webp|ttf|jpg|jpeg|ico|webmanifest)$/i.test(f)));
const mime = { html:'text/html', css:'text/css', js:'text/javascript', svg:'image/svg+xml', png:'image/png',
  jpg:'image/jpeg', webp:'image/webp', ttf:'font/ttf' };

async function signedAsset(url) {
  const res = { headers:{}, setHeader(k,v) { this.headers[k.toLowerCase()] = String(v); }, end(body) { this.body = body; } };
  await admin.handleGate({ method:'GET', url, headers:{ cookie, host } }, res, url === '/admin/app' ? 'app' : 'asset');
  if (res.statusCode !== 200) throw Error('Admin fixture rejected ' + url);
  return { status:200, headers:{ 'content-type':res.headers['content-type'] }, body:res.body };
}

// Flex hierarchy preview only. Native rendering and delivery need separate evidence.
function flexPreview(key, lang) {
  const env = { KK_LINE_NATIVE_CONSENT_V1_ENABLED:'true', KK_LINE_APPROVAL_SECRET:crypto.randomBytes(32).toString('hex') };
  const fields = { booking_id:bookingId, event_name:events[0].event_name, event_date:'20/12/2099',
    package_name:packages[0].model_display, price_display:'999 บาท', nickname:'บัญชีทดสอบ', phone:'', pickup_time:'16:00' };
  const card = key === 'owner' ? source('line-booking-owner-approval').ownerApprovalMessage(fields, env) :
    source('line-booking-flex').buildBookingFlex({ event:events[0], package:fields, customer:fields, booking:fields, lang });
  const contents = card.contents;
  if (key === 'customer') contents.footer = source('line-booking-native-consent').consentFooter('demo-only', env);
  const esc = v => String(v || '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  function render(b) {
    if (!b) return '';
    if (b.type === 'separator') return '<hr>';
    if (b.type === 'box') return '<div class="' + (b.layout === 'horizontal' ? 'row' : 'stack') +
      '" style="background:' + (b.backgroundColor || 'transparent') + '">' + b.contents.map(render).join('') + '</div>';
    if (b.type === 'button') return '<button class="' + b.style + '" style="background:' + (b.color || '') + '">' + esc(b.action.label) + '</button>';
    if (b.type === 'text') return '<div style="font-size:' + ({ xxs:12, xs:13, sm:14, md:16, lg:19, xl:21 }[b.size] || 16) +
      'px;font-weight:' + (b.weight === 'bold' ? 700 : 400) + ';color:' + (b.color || '#151719') + '">' + esc(b.text) + '</div>';
    throw Error('Unsupported preview object ' + b.type);
  }
  return '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    '*{box-sizing:border-box}body{background:#e6e7eb;margin:0;padding:14px;font:15px/1.5 system-ui,sans-serif}' +
    'article{max-width:320px;border-radius:18px;margin:auto;background:white;overflow:hidden}' +
    '.stack,.row{display:flex;gap:8px;flex-direction:column;overflow-wrap:anywhere}.row{flex-direction:row}' +
    'article>div{padding:15px 17px}article>div+div{border-top:1px solid #eee}hr{width:100%;border:0;border-top:1px solid #ddd}' +
    'button{font:inherit;font-weight:600;min-height:48px;flex:1;background:#f2f2f2;color:#222;border:0;border-radius:8px}' +
    '.link{color:#2f5380;background:white}.primary{background:#06a048;color:white}footer{text-align:center;font-size:12px;color:#525766;margin:auto;padding:12px}' +
    '</style><article>' + [contents.header,contents.body,contents.footer].map(render).join('') +
    '</article><footer>ตัวอย่างจากข้อมูลทดสอบ · Flex layout preview</footer></html>';
}

async function visit(browser, config) {
  const [key, width, theme, lang] = config, height = heightFor[width];
  if (!Object.hasOwn(paths, key) || !height || !['dark','light'].includes(theme) || !['th','en'].includes(lang)) throw Error('Invalid case');
  const ctx = await browser.newContext({ locale:lang === 'th' ? 'th-TH' : 'en-US', timezoneId:'Asia/Bangkok',
    viewport:{width,height}, deviceScaleFactor:1, colorScheme:theme, hasTouch:width <= 768, isMobile:width <= 768,
    reducedMotion:'reduce', serviceWorkers:'block', offline:true });
  const page = await ctx.newPage(), errors = [], calls = [], blocked = new Set();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message.slice(0,130)));
  await ctx.addInitScript(({key,lang,theme}) => {
    // Never touch the user's real clipboard.
    Object.defineProperty(navigator,'clipboard',{value:Object.freeze({writeText:async value=>{window.__localCopy=value;}})});
    localStorage.setItem('kk_public_theme',theme);
    localStorage.setItem('kk_public_language',lang);
    localStorage.setItem('kk_admin_theme',theme);
    localStorage.setItem('kk_admin_theme_v1',theme);
    if (!['agreement','ready'].includes(key)) localStorage.setItem('kk_booking_terms_prompt_version','KK-TERMS-2026-11-06');
  }, {key,lang,theme});
  let raceReads = 0, startRace;
  const reading = new Promise(resolve => { startRace = resolve; });
  let holdRefresh = false, removeEvent = false, cachedBooking = false, release, loads = 0;
  const pending = new Promise(done => { release = done; });
  await ctx.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = decodeURIComponent(u.pathname);
    const json = (value,status=200) => route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
    const html = body => route.fulfill({status:200,contentType:'text/html; charset=utf-8',body});
    try {
      if (u.hostname === 'fonts.googleapis.com') {
        const font = ['IBM Plex Sans Thai','Plus Jakarta Sans','Noto Sans Thai','Noto Sans','Inter'].flatMap(name =>
          [400,700].map(weight => '@font-face{font-family:"' + name + '";src:url(' + origin + '/assets/fonts/NotoSans' +
            (name.includes('Thai') ? 'Thai' : '') + '-' + (weight === 400 ? 'Regular' : 'Bold') + '.ttf);font-weight:' + weight + ';font-display:swap;}')).join('');
        return route.fulfill({status:200,contentType:'text/css',body:font});
      }
      if (u.origin !== origin) { blocked.add(u.hostname); return route.abort(); }
      if (p === '/owner-preview' || p === '/customer-preview') return html(flexPreview(key, lang));
      if (p === '/api/kk-data') {
        if (key === 'race' && u.searchParams.get('sheet') === '08_Web_Ready') {
          raceReads++;
          startRace();
          if (raceReads === 1) await pending;
        }
        if (removeEvent) await pending;
        const sheet = u.searchParams.get('sheet');
        let items;
        if (sheet === '09_Web_Packages') {
          items = packages;
          if (key==='ask') items = [{...packages[0],web_note:'[INQUIRY_ONLY] UPDATE_MARKER'}];
          if (key==='hidden') items = [packages[0],{...packages[0],package_status:'hidden'}];
        } else if (sheet === '08_Web_Ready') {
          const fields = ['event_id','event_name','event_date_text','venue','poster_image_url','event_note',
            'available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'];
          items = (removeEvent ? events.slice(1) : events).map(row => Object.fromEntries(fields.map(k=>[k,row[k] ?? ''])));
        } else throw Error('Unexpected public sheet');
        const projection = share.projectPublicFeedSinglePass(sheet,csv(items));
        if (!projection.ok) throw Error('Invalid fixture projection');
        const text = u.searchParams.get('compact') === '1' ? share.compactStorefrontFeed(sheet,projection.text).text : projection.text;
        if (/UPDATE_MARKER|INQUIRY_ONLY/i.test(text)) throw Error('Public feed leaked private marker');
        return route.fulfill({status:200,contentType:'text/csv',body:text});
      }
      if (p.startsWith('/api/')) {
        let body = {};
        try { body = req.postDataJSON() || {}; } catch { /* query action */ }
        const action = u.searchParams.get('action') || body.action || '';
        calls.push(p.split('/').pop() + '/' + action);
        if (p === '/api/kk-customer-auth') {
          if (action === 'session') return json({ok:true,authenticated:['portal','past'].includes(key),csrf:'synthetic',skip_agreement:true});
          if (action === 'logout') return json({ok:true});
          if (action === 'bookings') {
            loads++;
            if (holdRefresh) await pending;
            return json({ok:true,active_bookings:key === 'past' ? [] : [{...booking,status:'pending'}],
              summary:{total_count:key === 'past' ? 1 : 2,active_count:key === 'past' ? 0 : 1,completed_count:1,files_ready_count:0},
              past_bookings:[{...booking,booking_id:'BK-20251221-002',booking_status:'completed',
                return_status:'complete',file_transfer_status:'uploaded',status:'completed',event_date:'2025-12-21'}]});
          }
        }
        if (p === '/api/kk-telegram-growth' && key === 'studio') {
          if (action === 'studioBootstrap') return json({ok:true,status:{paused:false,supabase_configured:true,supabase_reachable:true},
            counts:{total:1,pending:1},events:[],queue:[{review_revision:'a'.repeat(64),id:'00000000-0000-4000-8000-000000000001',
              kind:'promo_x',event_id:eventId,event_name:events[0].event_name,event_date:events[0].event_date,
              status:'pending',caption_text:'ข้อความทดสอบในเครื่อง',lang:'th',template_style:'canva',
              can_schedule:true,can_edit:true,can_approve_publish:true,can_reject:true,audit_trail:[]} ]});
          if (action === 'studioUpdateDraft') return json({ok:false,error_code:'QUEUE_ITEM_CHANGED',error:'ข้อมูลเปลี่ยนแล้ว กรุณาโหลดรายการล่าสุด'},409);
          throw Error('Unexpected studio action');
        }
        if (p === '/api/kk-admin-auth') return key === 'login' ? json({ok:false,authenticated:false},401) : json({ok:true,authenticated:true});
        if (p === '/api/kk-admin' && ['snapshot','customerHistory','operationsSnapshot'].includes(action)) {
          return json({ok:true,data:action === 'snapshot' ? data : action === 'customerHistory' ? {master:[booking],archive:[]} : ops});
        }
        return json({ok:false},404);
      }
      if (p.startsWith('/admin/')) return route.fulfill(await signedAsset(p));
      // Freeze just the redirect timer so the actual share page can be inspected.
      if (p === '/event/'+eventId) return html(share.renderEventSharePage(eventId,csv(key==='fullshare' ? [{...events[0],action_for_web:'show_full'}] : events),lang).replace(/<meta http-equiv="refresh"[^>]+>/i,''));
      let file = p.slice(1);
      if (!file || file.endsWith('/')) file += 'index.html';
      if (!assets.has(file)) throw Error('Unexpected local asset ' + p);
      return route.fulfill({status:200,contentType:mime[file.split('.').pop()] || 'application/octet-stream',body:fs.readFileSync(file)});
    } catch (e) {
      errors.push(e.message.slice(0,120));
      return route.abort().catch(() => {});
    }
  });
  const locator = sel => page.locator(sel).first();
  const visible = sel => locator(sel).waitFor({state:'visible'});
  const ensure = (condition, message) => { if (!condition) throw Error(message); };
  try {
    const url = origin + (lang === 'en' && ['terms','privacy'].includes(key) ? '/en' : '') + paths[key] + (lang === 'en' ? '?lang=en' : '');
    await page.goto(url, {waitUntil:'load',timeout:24000});
    if (['home','grid','modal','waitlist','lens'].includes(key)) await visible('.concert-card[data-event-id]');
    if (['modal','lens','hidden','ask'].includes(key)) await locator('.concert-card').click();
    if (key === 'stale') {
      await visible('.concert-card');
      removeEvent = true;
      const again = new URL(url);
      again.searchParams.set('event',eventId);
      await page.goto(again.href,{waitUntil:'load',timeout:24000});
      await visible('#overlay.active');
      cachedBooking = await locator('[data-pkg-idx]').isVisible();
      release();
      await page.waitForFunction(()=>document.querySelectorAll('.concert-card').length===3);
      await page.waitForTimeout(180);
    }
    if (key === 'grid') await locator('.concert-card').evaluate(el => el.scrollIntoView({block:'center'}));
    if (key === 'waitlist') await page.locator('.concert-card').last().click();
    if (key === 'inquiry') await page.locator('.concert-card').nth(2).click();
    if (key === 'detail') {
      await visible('#rows button');
      await locator('#search').fill('Studio Night');
      await page.waitForFunction(()=>document.querySelectorAll('#rows button').length===1);
      await locator('#rows button').click();
      await visible('#details');
    }
    if (key === 'edit') {
      await locator('.nav[data-tab="edit-booking"]').click();
      const select='#bookingEditForm [name="row_number"]';
      await page.waitForFunction(sel=>document.querySelector(sel)?.querySelector('option[value="5"]'),select);
      await locator(select).selectOption('5');
      await locator('#bookingEditForm').evaluate(el=>el.scrollIntoView({block:'start'}));
    }
    if (key === 'studio') {
      await locator('.nav[data-tab="growth-studio"]').click();
      await page.waitForFunction(()=>document.querySelector('#growthCaptionInput')?.value==='ข้อความทดสอบในเครื่อง');
      await locator('#growthCaptionInput').fill('ร่างที่ยังไม่ได้บันทึก');
      await locator('#growthCaptionInput').evaluate(el=>el.scrollIntoView({block:'center'}));
    }
    if (key === 'ready') await locator('#kk-booking-terms-check').check();
    const faqEntry=page.locator('#faq-open-btn:visible,[data-open-faq]:visible').first();
    if (key === 'faq') await faqEntry.click();
    if (key === 'lens') {
      await page.locator('.kk-lens-chip').last().click();
      await locator('#kk-lens-guide-summary').click();
      await locator('#kk-lens-guide-summary').evaluate(el => el.scrollIntoView({block:'start'}));
    }
    if (['portal','past'].includes(key)) {
      await visible('.booking-card');
      if (key === 'past') await locator('.portal-tabs').evaluate(el => el.scrollIntoView({block:'start'}));
    }
    if (key === 'race') {
      await Promise.race([reading, page.waitForTimeout(5000)]);
      ensure(raceReads > 0, 'Initial feed request missing');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForTimeout(400);
      release();
      await visible('.concert-card');
    }
    if (key === 'list') {
      await visible('.concert-card');
      await locator('#kk-view-toggle [data-view=list]').click();
      await visible('#content[data-view=list] .concert-card');
      await locator('.concert-card').evaluate(el=>el.scrollIntoView({block:'center'}));
    }
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
    const measured = await measure(page,key);
    const issue = (code,evidence) => measured.observations.push({code,severity:'P1',evidence,
      recommended_action:'Use current public availability for each customer action.'});
    if (key==='hidden' && (!await locator('.waitlist-line-btn').isVisible() || await locator('[data-pkg-idx]').isVisible()))
      issue('HIDDEN_BOOKING','A hidden package still offers a booking link after compaction.');
    if (key==='ask') {
      const a = locator('#phone-list a');
      const query = decodeURIComponent(new URL(await a.getAttribute('href')).search);
      if (!query.includes('Studio Night') || /📞|📱|💰/.test(query)) issue('QUOTE_AS_BOOKING','An inquiry has a booking draft.');
      if (await locator('#kk-modal-phone').isVisible()) issue('UNUSED_CONTACT','Inquiry displays a personal data input.');
    }
    if (key==='stale') {
      if (cachedBooking) issue('STALE_BOOKING','Unverified stock offers a reservation before refresh.');
      if (await locator('#overlay').isVisible() || new URL(page.url()).searchParams.has('event'))
        issue('HIDDEN_MODAL','Removed event remains open after refresh.');
    }
    if (key==='fullshare' && (await locator('.ev-status.is-open').isVisible() || (await page.content()).includes('schema.org/InStock')))
      issue('WAITLIST_SHARE','A full event still advertises availability.');
    if (key==='fullshare' && !/waitlist|คิวหลุด/i.test(await locator('.ev-cta').innerText()))
      issue('WAITLIST_CTA','The primary action does not reflect the waitlist.');
    const screen = await page.screenshot({type:'jpeg',quality:85,animations:'disabled'});
    const file = config.join('-') + '.jpg';
    fs.writeFileSync(path.join(folder,file),screen);
    if (key === 'race' && raceReads !== 1) issue('OVERLAP', 'Requested the feed '+raceReads+' times before the first response');
    const proof = [];
    if (!pre && boundaries.includes(key) && !measured.observations.length) proof.push('current-feed-'+key);
    if (!pre) {
      if (key === 'faq') {
        await visible('#faqOverlay.active');
        ensure(await locator('#faqOverlay').evaluate(el => el.contains(document.activeElement)), 'FAQ did not take focus');
        const items = page.locator('#faqOverlay .faq-item');
        const lastQuestion = items.last().locator('.faq-q');
        await lastQuestion.click();
        await items.last().locator('.faq-a').scrollIntoViewIfNeeded();
        ensure(await lastQuestion.getAttribute('aria-expanded') === 'true', 'FAQ did not expand');
        ensure(await items.last().evaluate(el => el.scrollHeight<=el.clientHeight+1 && el.closest('.faq-list').getBoundingClientRect().bottom >= el.querySelector('.faq-a').getBoundingClientRect().bottom-1), 'Clipped FAQ answer');
        proof.push('last-answer-readable');
        await page.keyboard.press('Escape');
        await locator('#faqOverlay').waitFor({state:'hidden'});
        ensure(await faqEntry.evaluate(el=>document.activeElement===el), 'FAQ did not restore focus');
        proof.push('faq-escape-and-focus');
      }
      if (key === 'detail') {
        ensure(await locator('#detailBody').evaluate((el,id)=>el.innerText.includes(id)&&el.innerText.includes('HOLD'),eventId),'Incorrect event details');
        ensure(await page.evaluate(()=>document.activeElement.id==='closeDetails'),'Detail did not get focus');
        await page.keyboard.press('Escape');
        await locator('#details').waitFor({state:'hidden'});
        ensure(await page.evaluate(()=>document.activeElement.matches('#rows button')),'Details did not restore focus');
        await locator('#resetFilters').click();
        ensure(await page.locator('#rows button').count()===events.length,'Filter reset lost data');
        proof.push('ops-filter','details-hold','details-escape-and-focus');
      }
      if (key === 'edit') {
        const form=locator('#bookingEditForm');
        const info=await form.evaluate(f=>['row_number','booking_status','customer_name','payment_status'].map(n=>f.elements[n].value));
        ensure(JSON.stringify(info)===JSON.stringify(['5','pending',booking.customer_name,'unpaid']),'Booking selection inconsistent '+JSON.stringify(info));
        ensure(!calls.some(c=>c.endsWith('/updateBooking')),'Unexpected booking write');
        proof.push('booking-form-readback');
      }
      if (key === 'studio') {
        const blocked=()=>page.evaluate(()=>['Prime','Custom'].every(n=>document.querySelector('#growthSchedule'+n+'Btn').disabled));
        ensure(await blocked(),'Unsaved draft could be scheduled');
        await locator('#growthSaveCaptionBtn').click();
        await page.waitForFunction(()=>document.querySelector('#growthSaveCaptionBtn')?.disabled===false);
        ensure(calls.includes('kk-telegram-growth/studioUpdateDraft') && await blocked(),'Stale schedule after conflict');
        ensure(await locator('#growthCaptionInput').inputValue()==='ร่างที่ยังไม่ได้บันทึก','Draft lost after conflict');
        proof.push('studio-draft-conflict','schedule-blocked');
      }
      if (key === 'inquiry') {
        const link=locator('.inquiry-line-btn');
        await visible('.inquiry-line-btn');
        const target=new URL(await link.getAttribute('href'));
        const query=decodeURIComponent(target.search);
        ensure(target.origin==='https://line.me' && await link.evaluate(el=>el.relList.contains('noopener')),'Unsafe inquiry link');
        ensure(!await locator('#kk-modal-nickname').isVisible() && !await locator('#kk-lens-guide').isVisible(),'Unneeded customer or lens controls');
        ensure(!await page.locator('#phone-list :is([data-pkg-idx],.waitlist-line-btn)').count(),'Wrong inquiry action');
        ensure(query.includes('Summer Field') && !/📱|📞|💰/.test(query),'Inquiry included booking fields');
        proof.push('inquiry-only');
      }
      if (key === 'grid') {
        const filter=async (value,count) => {
          await locator('[data-filter="'+value+'"]').click();
          await page.waitForFunction(n=>document.querySelectorAll('.concert-card').length===n,count);
        };
        await filter('available',2);
        await filter('full',1);
        await filter('all',4);
        await locator('#event-search').fill('Summer Field');
        await page.waitForFunction(()=>document.querySelectorAll('.concert-card').length===1);
        const only=locator('.concert-card');
        ensure(await only.getAttribute('data-event-id')===events[2].event_id,'Wrong inquiry event');
        await only.click();
        const link=locator('.inquiry-line-btn');
        await visible('.inquiry-line-btn');
        ensure(!await locator('#kk-modal-nickname').isVisible() && !await locator('#kk-modal-phone').isVisible(),'Unused customer inputs');
        const query=decodeURIComponent(new URL(await link.getAttribute('href')).search);
        ensure(query.includes('Summer Field') && !/PrivateName|📱|📞|💰/.test(query),'Missing package became a booking');
        await page.keyboard.press('Escape');
        await locator('#overlay').waitFor({state:'hidden'});
        await locator('#event-search').fill('');
        await page.waitForFunction(()=>document.querySelectorAll('.concert-card').length===4);
        await locator('.concert-card').click();
        await visible('#kk-modal-nickname');
        await visible('#kk-lens-guide');
        ensure(!await page.locator('.inquiry-line-btn').count(),'Inquiry remained in booking');
        proof.push('availability-filters','search','inquiry-only','booking-fields-restored');
      }
      if (key === 'ready') {
        ensure(await locator('#kk-booking-terms-continue').isEnabled(), 'Consent action unavailable');
        await locator('#kk-booking-terms-continue').click();
        await locator('#kk-booking-agreement').waitFor({state:'hidden'});
        ensure(!await locator('#kk-booking-terms-check').isChecked(), 'Checkbox still checked');
        proof.push('browser-prompt-only');
      }
      if (key === 'agreement') {
        ensure(await locator('#kk-booking-terms-continue').isDisabled(), 'Consent auto-enabled');
        await page.keyboard.press('Shift+Tab');
        ensure(await locator('#kk-booking-agreement-dialog').evaluate(el => el.contains(document.activeElement)), 'Agreement focus escaped');
        proof.push('consent-unchecked','focus-trap');
      }
      if (key === 'modal' || key === 'lens') {
        const link = locator('[data-pkg-idx]');
        await locator('#kk-modal-nickname').fill('TestBooking');
        await locator('#kk-modal-phone').fill('0800000000');
        const target = new URL(await link.getAttribute('href'));
        const message = decodeURIComponent(target.search.slice(1));
        ensure(target.origin === 'https://line.me' && target.pathname.startsWith('/R/oaMessage/'), 'Wrong LINE entry');
        ensure(message.includes('TestBooking') && message.includes('0800000000') && message.includes(events[0].event_name), 'Missing customer or event');
        ensure(!/กดยอมรับเงื่อนไข|TERMS_ACK|TERMS_AT/.test(message), 'Prompt leaked into booking');
        ensure((key === 'lens' ? /1,?250/ : /999/).test(message), 'Wrong selected package');
        ensure(await link.evaluate(el => el.relList.contains('noopener')), 'Opener allowed');
        // Exercise the real click listener while blocking navigation into LINE.
        await link.evaluate(el => el.addEventListener('click', e => e.preventDefault(), {capture:true,once:true}));
        await link.click();
        ensure(ctx.pages().length === 1 && page.url().startsWith(origin + '/'), 'Left fixture');
        await page.keyboard.press('Escape');
        await locator('#overlay').waitFor({state:'hidden'});
        ensure(await page.evaluate(() => document.activeElement.matches('.concert-card')), 'Focus did not return to selected event');
        proof.push('web-to-line-link','customer-data','no-navigation','escape-and-focus');
      }
      if (key === 'waitlist') {
        await visible('.waitlist-line-btn');
        ensure(!await page.locator('#phone-list [data-pkg-idx]').count(), 'Waitlist has booking link');
        proof.push('waitlist-only');
      }
      if (key === 'portal' || key === 'past') {
        await locator('.booking-copy-id-btn').click();
        ensure(await page.evaluate(()=>window.__localCopy)===(key==='past'?'BK-20251221-002':bookingId),'Wrong copied booking ID');
        proof.push('copy-id-to-fixture');
        const selected = key === 'past' ? 'past' : 'active';
        ensure(await locator('#tab-' + selected).getAttribute('aria-selected') === 'true', 'Wrong initial portal tab');
        if (key === 'portal') {
          await locator('#tab-past').click();
          await visible('.booking-card');
          ensure(await locator('.booking-card').evaluate(el => el.innerText.includes('BK-20251221-002')), 'Wrong history');
          holdRefresh = true;
          const load = page.waitForRequest(req => req.url().includes('action=bookings'));
          await locator('#portal-refresh-btn').click();
          await load;
          await locator('#portal-header-logout-btn').click();
          await visible('#state-guest');
          release();
          await page.waitForTimeout(350);
          ensure(loads >= 2 && !await page.locator('.booking-card').count(), 'Stale data after sign-out');
          ensure(await locator('#kpi-active').textContent() === '0', 'Stale count after sign-out');
          proof.push('ignore-late-response');
        }
        proof.push('portal-' + selected);
      }
    }
    if (errors.length) throw Error(errors.join(' / '));
    return {config,height,file,sha,shotHash:digest(screen),calls,blocked:[...blocked],proof,...measured};
  } finally {
    release();
    await ctx.close();
  }
}

async function measure(page,key) {
  return page.evaluate(key => {
    const d = document, root = d.documentElement;
    const css = el => getComputedStyle(el), box = el => el.getBoundingClientRect();
    const name = el => el.id || String(el.className || el.tagName).trim().split(/\s+/).slice(0,2).join('.');
    const visible = el => el.getClientRects().length && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && box(el).width && box(el).height;
    const all = (sel,base=d) => [...base.querySelectorAll(sel)].filter(visible);
    const surface = all('[role=dialog],dialog').at(-1) || d.body;
    const targets = all('button,a[href],[role=button],input:not([type=hidden]),select,textarea,summary,[role=tab]',surface)
      .filter(el => !el.disabled && el.tabIndex >= 0).map(el => {
        const b = box(el.labels?.[0]?.contains(el) ? el.labels[0] : el);
        return {id:name(el),width:Math.round(b.width*10)/10,height:Math.round(b.height*10)/10};
      });
    const fonts = all('input:not([type=hidden],[type=checkbox],[type=radio]),textarea,select',surface).map(el => parseFloat(css(el).fontSize));
    const sticky = all('*',surface).filter(el => css(el).position === 'sticky' && box(el).top <= 2 && box(el).width > innerWidth/2);
    const keys = surface.innerText.match(/\b(?:card|modal|line|filter|booking|calendar)_[a-z_]{3,}\b/g) || [];
    const metrics = {document_scroll_width_px:root.scrollWidth,min_form_control_font_px:fonts.length ? Math.min(...fonts) : 0,
      sticky_controls_height_px:Math.round(Math.max(0,...sticky.map(el => box(el).height))),raw_i18n_key_count:keys.length,tap_targets:targets};
    const observations = [];
    const report = (code,evidence,action) => observations.push({code,severity:'P1',evidence,recommended_action:action});
    if (key === 'home' || key === 'grid') {
      const fixed = all('a.sticky-line').find(el => css(el).position === 'fixed');
      if (fixed) {
        metrics.bottom_cta_fixed = true;
        metrics.bottom_cta_height_px = Math.round(box(fixed).height);
        const rules = [...d.styleSheets].flatMap(sheet => {
          try { return [...sheet.cssRules].map(r => r.cssText); } catch { return []; }
        }).join(' ');
        metrics.safe_area_bottom_applied = /sticky-line[^{}]*\{[^{}]*safe-area-inset-bottom/.test(rules) && css(fixed).bottom !== 'auto';
      }
      const filters = all('.status-filter-bar .filter-btn,.status-filter-bar .month-select');
      metrics.filter_rows = new Set(filters.map(el => Math.round((box(el).top + box(el).height/2)/5))).size;
      for (const el of filters) {
        if (el.scrollWidth > el.clientWidth+1) report('CLIPPED_FILTER',name(el)+' clips its label','Keep filters fully legible.');
      }
      const cards = all('.concert-card');
      metrics.card_columns = cards.filter(c => Math.abs(box(c).top-box(cards[0]).top)<2).length;
      metrics.card_min_width_px = Math.floor(Math.min(...cards.map(c => box(c).width)));
      metrics.visible_event_cards_above_fold = cards.filter(c => box(c).top < innerHeight && box(c).bottom > 0).length;
    }
    if (key === 'faq') {
      for (const el of all('.faq-item',surface)) {
        if (el.scrollHeight > el.clientHeight+1) report('CLIPPED_FAQ',name(el)+' loses '+(el.scrollHeight-el.clientHeight)+'px','Let the answer expand and scroll the list.');
      }
    }
    if (key === 'home') {
      for (const el of all('.v3-hero-copy>p,.event-search-count')) {
        if (el.scrollHeight > el.clientHeight+1 || el.scrollWidth > el.clientWidth+1) report('CLIPPED_COPY',name(el)+' text clipped','Keep the label and description visible.');
      }
    }
    for (const el of all('#bookingEditForm,#tab-growth-studio,#overlay :is(.book-pill,.inquiry-line-btn,.waitlist-line-btn)')) {
      if (el.scrollWidth > el.clientWidth+1 || box(el).right > innerWidth+1 || box(el).left < -1)
        report('CLIPPED_ACTION',name(el)+' needs '+el.scrollWidth+'px inside '+el.clientWidth+'px','Reflow form content or shorten the action.');
    }
    const luminance = color => {
      const rgb = (color.match(/[.\d]+/g)||[]).map(Number);
      if (rgb.length < 3 || rgb[3] === 0) return null;
      // Worst case underneath the translucent dark poster badge is white.
      const base = rgb.slice(0,3).map(c => (c*(rgb[3] ?? 1) + 255*(1-(rgb[3] ?? 1)))/255);
      return base.reduce((v,c,i) => v + [0.2126,0.7152,0.0722][i]*(c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4),0);
    };
    const actions = all('[data-pkg-idx],.inquiry-line-btn,.waitlist-line-btn,#kk-booking-terms-continue,.status-badge,.v3-primary,.portal-btn-primary,#line-login-btn,#loginBtn,#submitBtn,.primary',surface)
      .map(el => {
        const {webkitTextFillColor:color,backgroundColor:bg,backgroundImage} = css(el);
        const a = luminance(color), b = luminance(bg);
        const ratio = a == null || b == null || backgroundImage !== 'none' ? null :
          Math.round(100*(Math.max(a,b)+.05)/(Math.min(a,b)+.05))/100;
        if (ratio !== null && ratio < 4.5) report('CTA_CONTRAST',name(el)+' contrast '+ratio,'Reach 4.5:1 text contrast.');
        return {id:name(el),color,bg,ratio};
      });
    return {metrics,observations,actions,theme:root.dataset.adminTheme || root.dataset.theme || null,
      reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches, surface:name(surface)};
  },key);
}

async function record(row) {
  const {config:[key,width,theme,lang],height,metrics,observations,shotHash} = row;
  if (digest(fs.readFileSync(path.join(folder,row.file))) !== shotHash) throw Error('Screenshot readback');
  const kind = pre ? 'storefront_ux_review' : 'storefront_visual_qa';
  const input = {viewport:{width,height},platform:width <= 900 ? 'iOS-sized Chrome emulation' : 'Desktop Chrome',
    source:'Local Chrome ' + sha + ' ' + row.file + ' sha256 ' + shotHash,metrics,screenshot_observations:observations};
  const request = {task_type:kind,input,correlation_id:['p0p2',sha.slice(0,14),key,width,theme,lang].join('-')};
  const result = await gateway.executeAgentRequest(request, {
    env:{},projectMemoryListFn:async () => ({events:[]}),
    ledgerFn:async rec => {
      if (!/^agi_[a-f0-9]{40}$/.test(rec.invocation_id) || rec.production_writes !== 0 || rec.publishes !== 0 ||
          rec.gate_status !== 'RECORDED') throw Error('Invalid review evidence');
      const line = JSON.stringify({scope:'LOCAL_ARTIFACT',task_type:kind,source_commit_sha:sha,viewport_width:width,
        invocation_id:rec.invocation_id,input_sha256:digest(JSON.stringify(input)),request_hash:rec.request_hash,
        truth_hash:rec.truth_hash,production_writes:0,publishes:0,input}) + '\n';
      const file = path.join(folder,rec.invocation_id+'.json');
      fs.writeFileSync(file,line);
      if (fs.readFileSync(file,'utf8') !== line) throw Error('Review readback');
      return {ok:true,persistent:true,readback_verified:true,mode:'LOCAL_ARTIFACT',source_commit_sha:sha,
        invocation_id:rec.invocation_id,digest:digest(line)};
    }
  });
  if (result.status !== 'RECORDED') throw Error('Gateway ' + result.status + ' ' + result.blocker);
  const review = result.result.review || result.result;
  return {id:result.ledger.invocation_id,digest:result.ledger.digest,status:result.result.status,
    findings:review.findings.map(f => f.severity+' '+f.code+' '+f.evidence)};
}

function plan() {
  const rows = [];
  for (const key of Object.keys(paths)) {
    if (boundaries.includes(key)) {
      rows.push([key,320,'light','en'],[key,390,'dark','th'],[key,1440,'light','th']);
      continue;
    }
    const adminOnly = ['admin','ops','edit','detail','studio','login','offline','owner'].includes(key);
    for (const width of widths) {
      if (pre && ![320,390].includes(width)) continue;
      const theme = [320,375,430,1024].includes(width) ? 'light' : 'dark';
      rows.push([key,width,theme,adminOnly || theme === 'dark' ? 'th' : 'en']);
      if (!pre && key !== 'owner') rows.push([key,width,theme === 'dark' ? 'light' : 'dark',adminOnly || theme === 'light' ? 'th' : 'en']);
      if (!pre && !adminOnly && [320,390].includes(width)) {
        rows.push([key,width,'light','th'],[key,width,'dark','en']);
      }
    }
  }
  return rows;
}

async function main() {
  fs.mkdirSync(folder,{recursive:true});
  const browser = await chromium.launch({executablePath:process.env.KK_LOCAL_CHROME,headless:true,
    args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-default-apps',
      '--no-first-run','--no-default-browser-check','--host-resolver-rules=MAP * ~NOTFOUND','--disable-domain-reliability','--disable-features=MediaRouter']});
  const rows = [], jobs = plan();
  const report = path.join(folder,pre ? 'before.json' : 'visual.json');
  try {
    while (jobs.length) {
      const batch = await Promise.all(jobs.splice(0,5).map(async config => {
        try {
          const row = await visit(browser,config);
          if (!preview) row.review = await record(row);
          return row;
        } catch (err) { return {config,error:err.message.slice(0,200)}; }
      }));
      checkTree();
      rows.push(...batch);
      fs.writeFileSync(report,JSON.stringify(rows,null,2) + '\n');
    }
  } finally { await browser.close(); }
  const failed = rows.filter(r => r.error || (!pre && (r.review ? r.review.status !== 'PASS' : r.observations.length)));
  console.log(JSON.stringify({sha,cases:rows.length,failed:failed.length,issues:failed.slice(0,8).map(r => [r.config,r.error || r.review?.findings || r.observations])}));
  if (failed.length) process.exitCode = 1;
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
