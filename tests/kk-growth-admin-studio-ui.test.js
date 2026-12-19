'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const XPublisher = require('../server/kk-x-publisher');
const AdminSecurity = require('../server/admin-session');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'admin/index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'admin/growth-studio.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'admin/growth-studio.css'), 'utf8');

function makeElement(id, tag = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    hidden: false,
    open: false,
    href: '',
    title: '',
    dataset: {},
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      contains: c => classes.has(c)
    },
    get className() { return Array.from(classes).join(' '); },
    set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      const list = listeners.get(type) || [];
      for (const fn of list) fn(Object.assign({ target: el, currentTarget: el, preventDefault() {} }, ev));
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    showModal() { el.open = true; },
    close() { el.open = false; }
  };
  return el;
}

function createStudioDom(fetchImpl) {
  const ids = [
    'tab-growth-studio', 'growthFeedback', 'growthStatusBar', 'growthSupabaseChip', 'growthXChip',
    'growthPauseChip', 'growthPauseToggleBtn', 'growthRefreshBtn', 'growthStats', 'growthEventSelect',
    'growthCreateLang', 'growthCreateTemplate', 'growthCreateVariant', 'growthCreateDraftBtn',
    'growthKindFilter', 'growthStatusFilter', 'growthSearch', 'growthQueueCount', 'growthQueueList',
    'growthEditorEmpty', 'growthEditorDetail', 'growthDetailStatusBadge', 'growthDetailTitle',
    'growthDetailMeta', 'growthPublishedLinkWrap', 'growthPublishedLink', 'growthItemAlert',
    'growthCardPreviewWrap', 'growthCardPreviewImg', 'growthCardPlaceholder', 'growthCardFullLink',
    'growthEditLang', 'growthEditTemplate', 'growthRegenBtn', 'growthCaptionInput', 'growthCharCounter',
    'growthSaveCaptionBtn', 'growthScheduleBox', 'growthScheduleInput', 'growthSchedulePrimeBtn',
    'growthScheduleCustomBtn', 'growthApproveBtn', 'growthRetryBtn', 'growthRejectReason',
    'growthRejectBtn', 'growthAuditList', 'growthApproveDialog', 'growthApproveCancel',
    'growthApproveCancelBottom', 'growthApproveConfirmBtn', 'growthDialogEventName',
    'growthDialogMeta', 'growthDialogCaption', 'refreshBtn',
    'growthCalendarCard', 'growthCalendarCount', 'growthCalendarList',
    'growthHashtagPreview', 'growthCopyCaptionBtn'
  ];
  const map = new Map();
  for (const id of ids) map.set(id, makeElement(id));
  const navBtn = makeElement('nav-growth', 'button');

  const document = {
    readyState: 'complete',
    documentElement: { dataset: {} },
    querySelector(sel) {
      if (sel && sel.startsWith('#')) return map.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (String(sel).includes('growth-studio')) return [navBtn];
      return [];
    },
    addEventListener() {}
  };

  const sandbox = {
    window: {},
    document,
    fetch: fetchImpl,
    sessionStorage: { getItem: () => '__SESSION__' },
    URL,
    Intl,
    Date,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Error,
    Math,
    JSON,
    setTimeout: fn => { fn(); return 1; },
    clearTimeout: () => {}
  };
  sandbox.window = sandbox;
  vm.runInNewContext(js, sandbox, { filename: 'admin/growth-studio.js' });
  return { sandbox, map, navBtn };
}

test('AG-06 Admin HTML integrates Growth Studio tab cleanly while preserving CSP & admin-session bootstrap markers', () => {
  assert.match(html, /data-tab="growth-studio"/);
  assert.match(html, /id="tab-growth-studio"/);
  assert.match(html, /id="growthApproveDialog"/);
  assert.match(html, /\/admin\/growth-studio\.css\?v=/);
  assert.match(html, /\/admin\/growth-studio\.js\?v=/);
  // Preserve admin-session.js markers untouched
  assert.match(html, /<script src="\/admin\/snapshot-health\.js\?v=resilience-1"><\/script>/);
  assert.match(html, /<section id="loginPanel" class="card login-card">/);
  // Extract growth-studio section & dialog and verify zero inline event handlers (CSP script-src 'self')
  const startIdx = html.indexOf('id="tab-growth-studio"');
  const endIdx = html.indexOf('id="tab-today"');
  assert.ok(startIdx > 0 && endIdx > startIdx);
  const studioSlice = html.slice(startIdx, endIdx);
  assert.doesNotMatch(studioSlice, /\son[a-z]+\s*=/i, 'Zero inline event handlers allowed in Growth Studio HTML');
  assert.doesNotMatch(studioSlice, /<script/i, 'Zero inline script tags allowed in Growth Studio HTML');
  // Verify dark mode tokens, [hidden] override, and 44px touch targets in CSS
  assert.match(css, /:root\[data-admin-theme="dark"\]/);
  assert.match(css, /#tab-growth-studio \[hidden\]/);
  assert.match(css, /#growthApproveDialog \.btn/);
  assert.match(css, /min-height:\s*44px/);
  // Verify AdminSecurity resolves new static files cleanly inside ADMIN_ROOT
  assert.ok(AdminSecurity._test.resolveAdminFile('growth-studio.js'));
  assert.ok(AdminSecurity._test.resolveAdminFile('growth-studio.css'));
});

test('AG-06 frontend estimateXWeightedLength matches server XPublisher across Thai, EN, emoji, and URLs', () => {
  const { sandbox } = createStudioDom(async () => ({ ok: true, json: async () => ({ ok: true }) }));
  const samples = [
    '',
    'เช่ามือถือซูมคอนเสิร์ต vivo X500 Pro Max เริ่ม 990฿',
    'Concert zoom rental 🔥📸 https://kk-phone-rental.vercel.app/event/EVT-20270214-TEST-LONG-EVENT-ID-12345',
    '🎤✨ ภาษาไทย + English + 漢字 + 한국어 https://example.com/a/b/c'
  ];
  for (const s of samples) {
    assert.equal(
      sandbox.window.KKGrowthStudio.estimateXWeightedLength(s),
      XPublisher.estimateXWeightedLength(s),
      `Mismatch on sample: ${s}`
    );
  }
  assert.equal(sandbox.window.KKGrowthStudio.autoPublish, false);
});

test('AG-06 UI enforces two-step explicit approval dialog (zero auto-publish bypass) and disables actions over 280 chars', async () => {
  const calls = [];
  const sampleItem = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'promo_x',
    status: 'pending',
    event_id: 'EVT-20270214-TEST',
    event_name: 'TEST SHOW 2027',
    event_date: '2027-02-14',
    event_date_display: '14 ก.พ. 2027',
    venue: 'IMPACT ARENA',
    min_price: 990,
    lang: 'th',
    variant_index: 0,
    template_style: 'canva',
    caption_text: 'ซูมชัดทุกโซน เริ่ม 990฿ #KKPhoneRental',
    weighted_length: 37,
    x_char_limit: 1024,
    card_preview_url: '/api/kk-telegram-growth?mode=card&event_id=EVT-20270214-TEST&lang=th&template=canva',
    can_edit: true,
    can_schedule: true,
    can_approve_publish: true,
    can_reject: true,
    can_retry: false,
    audit_trail: [{ at: '2026-12-15T07:00:00.000Z', event: 'ADMIN_STUDIO_DRAFT_CREATED', actor: 'admin_web_studio' }]
  };

  const { sandbox, map } = createStudioDom(async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    if (body.action === 'studioBootstrap') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          status: { supabase_configured: true, supabase_reachable: true, x_oauth_configured: true, x_durable_tokens_stored: true, x_username: 'KK_PhoneRental', paused: false },
          counts: { total: 1, pending: 1, scheduled: 0, published: 0, failed: 0, skipped: 0 },
          queue: [sampleItem],
          events: [{ event_id: 'EVT-20270214-TEST', event_name: 'TEST SHOW 2027', event_date: '2027-02-14', event_date_display: '14 ก.พ. 2027', min_price: 990, available_phones: 3, available_lenses: 2 }],
          next_prime_slot: { iso: '2026-12-15T12:30:00.000Z', label: '19:30 น.' }
        })
      };
    }
    if (body.action === 'studioApprovePublish') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          post_id: '987654321',
          post_url: 'https://x.com/KK_PhoneRental/status/987654321',
          media_attached: true,
          item: Object.assign({}, sampleItem, {
            status: 'published',
            x_post_id: '987654321',
            x_post_url: 'https://x.com/KK_PhoneRental/status/987654321',
            can_edit: false,
            can_schedule: false,
            can_approve_publish: false,
            can_reject: false
          })
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });

  await sandbox.window.KKGrowthStudio.reload();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.action, 'studioBootstrap');
  assert.equal(map.get('growthDetailTitle').textContent, 'TEST SHOW 2027');
  assert.equal(map.get('growthApproveBtn').disabled, false);

  // Typing over 1024 weighted chars (emojis count as 2 -> 520 * 2 = 1040) disables Save & Approve buttons
  map.get('growthCaptionInput').value = '🔥'.repeat(520);
  map.get('growthCaptionInput').dispatch('input');
  assert.equal(map.get('growthCharCounter').dataset.state, 'over');
  assert.equal(map.get('growthSaveCaptionBtn').disabled, true);
  assert.equal(map.get('growthApproveBtn').disabled, true);

  // Restore saved caption
  map.get('growthCaptionInput').value = sampleItem.caption_text;
  map.get('growthCaptionInput').dispatch('input');
  assert.equal(map.get('growthApproveBtn').disabled, false);

  // Step 1 click on Approve opens dialog ONLY — ZERO network calls to studioApprovePublish!
  map.get('growthApproveBtn').dispatch('click');
  assert.equal(map.get('growthApproveDialog').open, true);
  assert.equal(calls.filter(c => c.body.action === 'studioApprovePublish').length, 0);

  // Step 2 click on Confirm inside dialog sends explicit confirm_publish: true
  map.get('growthApproveConfirmBtn').dispatch('click');
  await new Promise(r => setImmediate(r));
  const pubCalls = calls.filter(c => c.body.action === 'studioApprovePublish');
  assert.equal(pubCalls.length, 1);
  assert.equal(pubCalls[0].body.confirm_publish, true);
  assert.equal(pubCalls[0].body.id, sampleItem.id);
  assert.equal(map.get('growthPublishedLink').href, 'https://x.com/KK_PhoneRental/status/987654321');
});

test('AG-31 Growth Studio UI displays Buffer GraphQL (฿0) status badge when x_buffer_configured is true even without legacy X OAuth', async () => {
  const { sandbox, map } = createStudioDom(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      status: {
        supabase_configured: true,
        supabase_reachable: true,
        x_buffer_configured: true,
        x_oauth_configured: false,
        x_durable_tokens_stored: false,
        x_username: 'KK_PhoneRental',
        paused: false
      },
      counts: { total: 0, pending: 0, scheduled: 0, published: 0, failed: 0, skipped: 0 },
      queue: [],
      events: [],
      next_prime_slot: { iso: '2026-12-18T12:30:00.000Z', label: '19:30 น.' }
    })
  }));
  await sandbox.window.KKGrowthStudio.reload();
  assert.equal(map.get('growthXChip').dataset.state, 'ok');
  assert.match(map.get('growthXChip').textContent, /Buffer GraphQL/);
});

test('AG-31 Codex review — Growth Studio UI enforces per-item x_char_limit (280 for weekly_calendar vs 1024 for promo_event)', async () => {
  const calItem = {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'promo_x',
    card_type: 'weekly_calendar',
    status: 'pending',
    event_id: 'WEEKLY-2026-12-18',
    event_name: 'Weekly Calendar',
    event_date: '2026-12-18',
    event_date_display: '18 ธ.ค. 2026',
    lang: 'th',
    template_style: 'canva',
    caption_text: 'a'.repeat(280),
    weighted_length: 280,
    x_char_limit: 280,
    can_edit: true,
    can_schedule: true,
    can_approve_publish: true,
    can_reject: true,
    can_retry: false,
    audit_trail: []
  };
  const { sandbox, map } = createStudioDom(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      status: { supabase_configured: true, supabase_reachable: true, x_buffer_configured: true, paused: false },
      counts: { total: 1, pending: 1, scheduled: 0, published: 0, failed: 0, skipped: 0 },
      queue: [calItem],
      events: [],
      next_prime_slot: { iso: '2026-12-18T12:30:00.000Z', label: '19:30 น.' }
    })
  }));
  await sandbox.window.KKGrowthStudio.reload();
  assert.equal(map.get('growthCharCounter').textContent, '280 / 280 weighted chars');
  assert.equal(map.get('growthCharCounter').dataset.state, 'warn');

  map.get('growthCaptionInput').value = 'a'.repeat(281);
  map.get('growthCaptionInput').dispatch('input');
  assert.equal(map.get('growthCharCounter').textContent, '281 / 280 weighted chars');
  assert.equal(map.get('growthCharCounter').dataset.state, 'over');
  assert.equal(map.get('growthSaveCaptionBtn').disabled, true);
  assert.equal(map.get('growthApproveBtn').disabled, true);
});

test('AG-06 UI client-side XSS URL guard rejects javascript: links and unsaved lang/template disables approve', async () => {
  const sampleItem = {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'promo_x',
    status: 'pending',
    event_id: 'EVT-20270214-XSS',
    event_name: 'XSS GUARD SHOW',
    event_date: '2027-02-14',
    lang: 'th',
    template_style: 'canva',
    caption_text: 'ปลอดภัย 100%',
    x_post_url: 'javascript:alert(1)',
    card_preview_url: 'javascript:alert(2)',
    can_edit: true,
    can_schedule: true,
    can_approve_publish: true,
    can_reject: true,
    can_retry: false,
    audit_trail: []
  };
  const { sandbox, map } = createStudioDom(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      status: { supabase_configured: true, supabase_reachable: true, paused: false },
      counts: { total: 1, pending: 1 },
      queue: [sampleItem],
      events: []
    })
  }));

  await sandbox.window.KKGrowthStudio.reload();
  assert.equal(map.get('growthPublishedLinkWrap').hidden, true);
  assert.equal(map.get('growthPublishedLink').getAttribute('href'), null);
  assert.equal(map.get('growthCardPreviewImg').hidden, true);
  assert.equal(map.get('growthCardFullLink').hidden, true);

  // Changing language dropdown without saving must disable Approve
  assert.equal(map.get('growthApproveBtn').disabled, false);
  map.get('growthEditLang').value = 'en';
  map.get('growthEditLang').dispatch('change');
  assert.equal(map.get('growthApproveBtn').disabled, true);
});

test('AG-24 Growth Studio UI supports zero-crop preview, Thai+EN hashtag preview, and chronological Scheduled Calendar', async () => {
  // Zero-crop CSS rule prevents clipping 1024x1024 Canva cards
  assert.match(css, /\.growth-card-preview-box img\s*\{[^}]*object-fit:\s*contain;/);
  assert.match(html, /id="growthCalendarCard"/);
  assert.match(html, /id="growthHashtagPreview"/);
  assert.match(html, /id="growthCopyCaptionBtn"/);

  const scheduledLate = {
    id: '33333333-3333-4333-8333-333333333331',
    kind: 'promo_x',
    status: 'scheduled',
    event_id: 'EVT-20261226-FK',
    event_name: 'FUJII KAZE PREMA',
    event_date: '2026-12-26',
    scheduled_for: '2026-12-20T12:00:00.000Z',
    lang: 'th',
    template_style: 'canva',
    caption_text: 'งานดี #เช่ามือถือ #เช่ามือถือไปคอน #FujiiKazeBKK #เช่ามือถือ',
    can_edit: true,
    can_schedule: true,
    can_approve_publish: true,
    can_reject: true,
    can_retry: false,
    audit_trail: []
  };
  const scheduledEarly = Object.assign({}, scheduledLate, {
    id: '33333333-3333-4333-8333-333333333332',
    event_id: 'EVT-20261219-NINE',
    event_name: 'NINE 9 MOMENT',
    scheduled_for: '2026-12-17T12:00:00.000Z'
  });

  const { sandbox, map } = createStudioDom(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      status: { supabase_configured: true, supabase_reachable: true, paused: false },
      counts: { total: 2, pending: 0, scheduled: 2 },
      queue: [scheduledLate, scheduledEarly],
      events: []
    })
  }));

  // Thai combining marks must NOT split hashtags, and URL #fragments must be ignored
  assert.deepEqual(
    Array.from(sandbox.window.KKGrowthStudio.extractHashtags('เช่ามือถือ https://kk-phone-rental.vercel.app/#faq #เช่ามือถือ #เช่ามือถือไปคอน #FujiiKazeBKK #เช่ามือถือ')),
    ['#เช่ามือถือ', '#เช่ามือถือไปคอน', '#FujiiKazeBKK']
  );

  await sandbox.window.KKGrowthStudio.reload();
  assert.equal(map.get('growthCalendarCard').hidden, false);
  assert.match(map.get('growthCalendarCount').textContent, /^2 /);
  // Early scheduled post must render before late scheduled post
  const calHtml = map.get('growthCalendarList').innerHTML;
  assert.ok(calHtml.indexOf('NINE 9 MOMENT') < calHtml.indexOf('FUJII KAZE PREMA'));
  // Hashtag pills rendered cleanly
  assert.equal(map.get('growthHashtagPreview').hidden, false);
  assert.match(map.get('growthHashtagPreview').innerHTML, /#เช่ามือถือไปคอน/);
  assert.equal(map.get('growthCopyCaptionBtn').disabled, false);
});

test('unsaved or rejected drafts disable both schedules even on a direct event',async()=>{
  const calls=[];
  const item={id:'22222222-2222-4222-8222-222222222222',kind:'promo_x',status:'pending',lang:'th',
    template_style:'canva',caption_text:'approved stale',review_revision:'a'.repeat(64),can_schedule:true,can_approve_publish:true,can_edit:true};
  const {sandbox,map}=createStudioDom(async(url,opts)=>{
    const {action}=JSON.parse(opts.body);calls.push(action);
    if (action==='studioBootstrap') return {ok:true,status:200,json:async()=>({ok:true,
      status:{paused:false},queue:[item],events:[],counts:{total:1,pending:1}})};
    return {ok:false,status:409,json:async()=>({ok:false,error_code:'QUEUE_ITEM_CHANGED'})};
  });
  await sandbox.window.KKGrowthStudio.reload();
  const box=map.get('growthCaptionInput');
  const buttons=['growthSchedulePrimeBtn','growthScheduleCustomBtn'].map(id=>map.get(id));
  assert.equal(buttons.every(b=>!b.disabled),true);
  box.value='new draft';box.dispatch('input');
  assert.equal(buttons.every(b=>b.disabled),true);
  map.get('growthSaveCaptionBtn').dispatch('click');
  await new Promise(resolve=>setImmediate(resolve));
  map.get('growthScheduleInput').value='2099-01-01T05:00';
  for(const button of buttons){
    assert.equal(button.disabled,true);
    button.dispatch('click');
  }
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['studioBootstrap','studioUpdateDraft','studioBootstrap']);
  assert.equal(map.get('growthApproveBtn').disabled,true);
  assert.equal(box.value,'new draft');
});
