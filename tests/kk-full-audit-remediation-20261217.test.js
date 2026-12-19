'use strict';

// The December 17 findings, rechecked against the integrated worktree. No provider I/O.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { Readable } = require('node:stream');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const vm = require('node:vm');
const admin = require('../server/admin-session');
const guard = require('../api/kk-admin-guard');
const adminControl = require('../server/admin-write-control-oidc');
const tokenStore = require('../server/kk-x-token-store');
const publisher = require('../server/kk-x-publisher');
const { createReceiptGuard } = require('../server/kk-buffer-publisher');
const growth = require('../server/kk-growth-store');
const { createGrowthStore } = growth;
const telegram = require('../server/kk-telegram-growth-bot');
const read = file => readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r/g, '');
const fixture = () => ({
  KK_INBOX_SUPABASE_URL: 'https://kk-local-dummy.supabase.co',
  KK_INBOX_SUPABASE_SERVICE_ROLE_KEY: randomUUID(),
  KK_X_CLIENT_ID: 'local', KK_X_CLIENT_SECRET: randomUUID()
});

// Exercise the real V2 client, including revision rotation and its separate readback.
// Only the HTTP transport is local. No cloud connection or credentials are used.
function localQueue(overrides = {}, loseAck = false) {
  let record = {
    id:randomUUID(), dedup_key:'promo:local:2099', status:'pending', kind:'promo_x',
    updated_at:'2026-12-19T04:00:00.123Z', queue_revision:randomUUID(),
    caption_text:'local only', meta:{}, ...overrides
  };
  const patches = [];
  const store = createGrowthStore({env:fixture(), fetchImpl:async (url, init) => {
    if (init.method === 'GET') return Response.json([record]);
    if (init.method !== 'PATCH') throw Error('Unexpected write');
    const params = new URL(url).searchParams;
    const patch = JSON.parse(init.body);
    patches.push(params);
    if (params.get('queue_revision') !== 'eq.'+record.queue_revision ||
        params.get('meta->>executing_lock') !== (record.meta.executing_lock ? 'eq.'+record.meta.executing_lock : 'is.null')) {
      return Response.json([]);
    }
    if (patch.meta) delete patch.meta.claim_proof;
    record = {...record,...patch,queue_revision:randomUUID()};
    if (loseAck && patch.status === 'published') throw new Error('lost acknowledgement');
    return Response.json([record]);
  }});
  store.getPauseState = async () => ({paused:false});
  return {store, patches, read:() => structuredClone(record)};
}

function isolatedFunctions(file, names) {
  const code = read(file);
  const source = names.map(name => {
    const start = code.indexOf('function ' + name + '(');
    assert.ok(start >= 0, name);
    const end = code.indexOf('\n}', start);
    assert.ok(end > start, name);
    return code.slice(start, end + 2);
  }).join('\n');
  const scope = {};
  vm.runInNewContext(source, scope, { filename: file, timeout: 2000 });
  return scope;
}

function request(method, body, headers = {}) {
  return Object.assign(Readable.from(body ? [body] : []), {
    method, headers, url: '/api/kk-admin-guard', socket: { remoteAddress: '192.0.2.4' }
  });
}
function response() {
  return {
    headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(data) { this.body = String(data || ''); }
  };
}

test('P0 admin guard enforces the central PIN lock on direct GET and malformed requests', async t => {
  const keys = ['KK_ADMIN_PIN', 'KK_ADMIN_SESSION_SECRET', 'KK_ADMIN_PIN_RATE_STORE',
    'KK_ADMIN_PIN_RATE_TOKEN', 'KK_ADMIN_PIN_RATE_URL', 'KK_INBOX_SUPABASE_URL', 'KK_INBOX_SUPABASE_SERVICE_ROLE_KEY'];
  const saved = keys.map(k => [k, process.env[k]]);
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    admin._test.attempts.clear();
  });
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, { KK_ADMIN_PIN: randomUUID(), KK_ADMIN_SESSION_SECRET: randomUUID(), ...fixtureForProbe() });
  function fixtureForProbe() {
    const { KK_INBOX_SUPABASE_URL, KK_INBOX_SUPABASE_SERVICE_ROLE_KEY } = fixture();
    return { KK_INBOX_SUPABASE_URL, KK_INBOX_SUPABASE_SERVICE_ROLE_KEY };
  }
  admin._test.attempts.clear();
  let res;
  for (let i = 0; i < 12; i++) {
    const req = request(i % 2 ? 'POST' : 'GET', '{', {
      'x-vercel-forwarded-for': '192.0.2.15', 'x-real-ip': '192.0.2.20',
      'x-forwarded-for': '198.51.100.' + i, 'x-admin-pin': 'incorrect'
    });
    assert.equal(admin._test.clientIp(req), '192.0.2.15');
    res = response();
    await guard(req, res);
    if (!i) assert.equal(res.statusCode, 401);
  }
  assert.equal(res.statusCode, 429);
  assert.ok(Number(res.headers['retry-after']) > 0);
  process.env.KK_ADMIN_PIN_RATE_STORE = 'kv';
  res = response();
  await guard(request('POST', '{', { 'x-admin-pin': process.env.KK_ADMIN_PIN }), res);
  assert.equal(res.statusCode, 401);
  res = response();
  const valid = request('POST', '{', { cookie: admin.COOKIE_NAME + '=' + admin._test.issueToken() });
  await guard(valid, res);
  assert.equal(res.statusCode, 400);
  assert.ok(admin.isAuthorizedRequest(valid));
  const probe = request('GET');
  probe.url = '/api/kk-telegram-growth?mode=health&probe=1';
  res = response();
  await require('../api/kk-telegram-growth')(probe, res);
  assert.equal(res.statusCode, 401);
  assert.doesNotMatch(res.body, /queue_configured/);
  assert.match(read('api/kk-admin-guard.js'), /const AdminWriteControl\s*=\s*require\(['"]\.\.\/server\/admin-write-control-oidc/);
  assert.match(read('api/kk-admin-guard.js'), /function text\(/);
});

test('P0 consent timestamp is invariant under Drive tagging, cleanup and ordinary edits', () => {
  const fn = isolatedFunctions('apps-script/Code.gs', [
    'kkLineNativeConsentReceiptTime_', 'kkBookingNoteWithDriveMeta_', 'kkBookingNoteForUpdate_',
    'kkBookingRequestMarker_', 'kkBookingNoteWithRequest_', 'kkBookingTemplateIdFromNote_',
    'kkBookingQuotedPriceFromNote_', 'kkBookingNoteWithTemplate_', 'kkBookingRequestIdFromNote_'
  ]);
  const marker = 'TERMS_ACK_BACKEND:KK-TERMS-2026-11-06';
  fn.kkLineNativeConsentMarker_ = () => marker;
  const iso = '2026-12-19T02:31:08.000Z';
  const stamp = 'TERMS_AT:' + iso;
  const receipt = marker + ' | ' + stamp;
  const timestamp = fn.kkLineNativeConsentReceiptTime_;
  for (const [raw, expected] of [
    [receipt, iso], ['เก็บ | ' + receipt + ' | [KK_DRIVE_PRE:1]', iso],
    ['', ''], [marker, ''], [stamp, ''], [' ' + receipt, ''], [receipt + ' ', ''],
    [marker + '  | ' + stamp, ''], [marker + ' |  ' + stamp, ''],
    [marker + ' | [KK_DRIVE_PRE:1] | ' + stamp, ''], [marker + ' | แยก | ' + stamp, ''],
    [receipt + ' [KK_DRIVE_PRE:1]', ''], [receipt + ' | ' + stamp, ''],
    [receipt.replace('12-19', '02-31'), ''], [receipt.replace('.000', ''), '']
  ]) {
    assert.equal(timestamp(raw), expected);
    let note = raw;
    for (const meta of [{ preCreated: true }, { uploadedAt: '2026-12-19' }, { cleanedAt: '2026-12-20' }, {}]) {
      note = fn.kkBookingNoteWithDriveMeta_(note, meta);
      assert.equal(timestamp(note), expected, raw);
      assert.equal(timestamp(fn.kkBookingNoteForUpdate_('แก้ไข | ' + receipt, note)), expected, raw);
    }
  }
});

test('P0 package activity uses the template derived from the actual public package, even after row reorder', () => {
  const fn = isolatedFunctions('apps-script/Code.gs', ['kkWebPackageTemplateFormula_', 'kkFormulaWebPackageStatus_']);
  for (const row of [5, 17, 508]) {
    const formula = fn.kkFormulaWebPackageStatus_(row);
    const key = fn.kkWebPackageTemplateFormula_(row);
    assert.ok(key.includes('A' + row));
    assert.ok(formula.includes("VLOOKUP(" + key + ",'03_Packages'!$A$5:$H,8,FALSE)"));
  }
});

test('P1 FAQ enforces phone-first availability and all public projections honor the last row', () => {
  const { formatOpenEventsReply } = require('../server/line-booking-faq');
  const { renderEventSharePage, renderSitemapXml } = require('../api/kk-data')._test;
  const header = ['event_id', 'event_name', 'action_for_web', 'available_phone_count', 'available_lens_count'];
  const a = 'EVT-20991220-AUDITA', b = 'EVT-20991220-AUDITB';
  const rows = [header, [a, 'GoneName', 'show', 2, 1], [a, 'HiddenName', 'hide', 2, 1],
    [b, 'StaleName', 'show', 4, 1], [b, 'OpenName', 'show', 2, 0],
    ['EVT-20991220-LENS', 'LensOnlyName', 'show', 0, 4],
    ['EVT-20991220-FULL', 'FullName', 'show_full', 2, 2]];
  header.push('booking_status_for_web');
  for (const row of rows.slice(1)) row.push('เปิดจอง');
  for (const status of ['', 'closed', 'unknown', 'ปิดจอง','full']) {
    const blocked = [header, [b,'BlockedName','show',4,2,status]];
    assert.doesNotMatch(formatOpenEventsReply(blocked,'en',new Date('2026-12-19T00:00:00Z')), /BlockedName/);
  }
  const faq = formatOpenEventsReply(rows, 'en', new Date('2026-12-19T00:00:00Z'));
  assert.match(faq, /OpenName/);
  assert.doesNotMatch(faq, /(Gone|Hidden|Stale|LensOnly|Full)Name/);
  const csv = rows.map(row => row.join(',')).join('\n');
  assert.doesNotMatch(renderEventSharePage(a, csv, 'en'), /(Gone|Hidden)Name/);
  assert.match(renderEventSharePage(b, csv, 'th'), /OpenName/);
  const xml = renderSitemapXml(csv);
  assert.ok(!xml.includes(a));
  assert.equal(xml.split(b).length, 2);
});

test('P1 LINE poster accepts only configured site poster assets or existing trusted sources', () => {
  const { safePosterSource } = require('../server/line-poster');
  const env = { KK_SITE_ORIGIN: 'https://book.example.test', KK_EXTRA_ALLOWED_HOSTS: 'img.example.test' };
  const asset = '/assets/event-posters/dev.webp';
  assert.equal(safePosterSource(asset, env), env.KK_SITE_ORIGIN + asset);
  assert.equal(safePosterSource('https://img.example.test' + asset, env), 'https://img.example.test' + asset);
  for (const input of ['//book.example.test' + asset, 'https://book.example.test.fake.test' + asset,
    '/api/admin', '/assets/event-posters/../../secrets.png', 'https://user@book.example.test' + asset]) {
    assert.equal(safePosterSource(input, env), '');
  }
});

test('P0 weekly preview uses the installed renderer and requires a persisted receipt', async t => {
  const studio = require('../server/kk-growth-admin-studio');
  const renderer = require('../server/kk-promo-card-renderer');
  const id = randomUUID();
  let renderCount = 0;
  t.mock.method(renderer, 'renderWeeklyCalendarCardPng', async () => {
    renderCount++;
    return Buffer.from('local-calendar');
  });
  const events = [{event_id:'EVT-TEST',event_name:'Synthetic',event_date:'2026-12-26',date_display:'26/12',
    venue:'Test Hall',min_price:990,phones:2,lenses:1,open_packages:[]}];
  const queue = localQueue({id,meta:{card_type:'weekly_calendar',calendar_events:events,owner_custom_caption:true}},true);
  let dispatches=0;
  const result = await studio.handleAdminAction({ action:'studioApprovePublish',id,confirm_publish:true,
    expected_revision:growth.reviewRevision(queue.read()) }, {
    env:{}, revalidateFn:async()=>({ok:true,calendar_events:events}),store:queue.store,
    publishXFn:async({pngBuffer,onXDispatch})=>{
      assert.equal(String(pngBuffer),'local-calendar');
      await onXDispatch();
      dispatches++;
      return {ok:true,post_id:'101',post_url:'https://x.com/KK_PhoneRental/status/101'};
    }
  });
  assert.equal(renderCount,1);
  assert.equal(dispatches,1);
  assert.equal(result.body.error_code,'PUBLISH_PERSIST_FAILED');
  assert.equal(queue.patches.length,2,'one claim and one publish acknowledgement with no retry after revision changed');
  assert.equal(queue.read().x_post_id,'101');
});

test('P1 receipt bridge rejects success-shaped HTTP errors, missing authentication and negative RPC results', async () => {
  const run = (action, status, fields) => adminControl.call(action, {}, {
    getTokenImpl: async () => randomUUID(),
    fetchImpl: async () => Response.json({ ok: true, authenticated: true, ...fields }, { status })
  });
  for (const [action, fields] of [['receiptCommit', { committed: true }], ['receiptFail', { failed: true }],
    ['receiptPrepare', { receipt: { created: true, conflict: false, receipt_state: 'PREPARED' } }]]) {
    assert.equal((await run(action, 503, fields)).ok, false);
    assert.equal((await run(action, 200, {})).ok, false);
    assert.equal((await run(action, 200, { ...fields, authenticated: false })).ok, false);
    assert.equal((await run(action, 200, fields)).ok, true);
  }
  assert.equal((await run('receiptPrepare', 200, { receipt: { created: false, conflict: false, receipt_state: 'COMMITTED' } })).ok, false);
  const edge = read('supabase/functions/kk-admin-write-control/index.ts');
  const code = edge.match(/function safeFence\(value: unknown\) \{[^}]*\}/)[0].replace(': unknown', '');
  const safeFence = vm.runInNewContext('(' + code + ')');
  for (const v of [0, -1, true, {}, '3.5', '1e1', ' 2', '01', 1.25, Infinity, 2 ** 53]) assert.equal(safeFence(v), null);
  for (const v of [1, '2', Number.MAX_SAFE_INTEGER]) assert.equal(safeFence(v), Number(v));
  const migration = read('supabase/migrations/20261217120000_audit_fencing_and_inbox_ordering.sql');
  for (const action of ['prepare', 'commit', 'fail']) assert.ok(migration.includes('kk_admin_receipt_' + action));
  assert.match(migration, /FOR UPDATE/i);
  assert.match(migration, /fencing_token/i);
});

test('P1 X encrypted tokens reject noncanonical encodings and short IV or GCM tag', () => {
  const env = fixture();
  const value = randomUUID();
  const enc = tokenStore.encryptSecret(value, env);
  assert.equal(tokenStore.decryptSecret(enc, env), value);
  const parts = enc.split(':');
  for (const [i, replacement] of [[1, Buffer.alloc(11).toString('base64url')],
    [2, Buffer.from(parts[2], 'base64url').subarray(0, 12).toString('base64url')],
    [2, parts[2] + '='], [3, parts[3] + '!'], [3, '']]) {
    const changed = parts.slice();
    changed[i] = replacement;
    assert.throws(() => tokenStore.decryptSecret(changed.join(':'), env), { code: 'X_TOKEN_DECRYPT_FAILED' });
  }
});

test('P1 bad OAuth state preserves the session and simultaneous valid callbacks can consume it only once', async () => {
  const env = fixture();
  const verifier = randomUUID();
  const state = randomUUID();
  let writes = 0;
  const row = { account_key: tokenStore.ACCOUNT_KEY, pkce_state: state,
    pkce_expires_at: '2099-12-31T00:00:00.000Z', pkce_verifier_enc: tokenStore.encryptSecret(verifier, env) };
  const options = { env, fetchImpl: async (url, opts) => {
    if (opts.method === 'GET') return Response.json([row]);
    assert.equal(opts.method, 'PATCH');
    assert.equal(new URL(url).searchParams.get('pkce_state'), 'eq.' + state);
    if (row.pkce_state !== state) return Response.json([]);
    writes++;
    Object.assign(row, JSON.parse(opts.body));
    return Response.json([row]);
  } };
  await assert.rejects(tokenStore.consumePkceSession('wrong', options), { code: 'X_OAUTH_STATE_MISMATCH' });
  assert.equal(writes, 0);
  const outcomes = await Promise.allSettled([1, 2].map(() => tokenStore.consumePkceSession(state, options)));
  assert.equal(outcomes.filter(v => v.status === 'fulfilled' && v.value === verifier).length, 1);
  assert.equal(outcomes.filter(v => v.reason?.code === 'X_OAUTH_STATE_INVALID').length, 1);
  assert.equal(writes, 1);
  assert.equal(row.pkce_verifier_enc, null);
});

test('P1 a rotated token allows one retry after 401 only, with no refresh or republish after an ambiguous response', async t => {
  publisher._clearTokenCache();
  t.after(() => publisher._clearTokenCache());
  let calls = 0;
  let loads = 0;
  const options = { env: fixture(), caption: 'isolated', tokenStore: {
    async loadTokens() {
      loads++;
      return { xUserId: 'local', accessToken: randomUUID(), refreshToken: randomUUID() };
    }
  }, fetchImpl: async url => {
    assert.equal(new URL(url).pathname, '/2/tweets');
    if (++calls === 1) return Response.json({}, { status: 401 });
    throw new Error('ambiguous write');
  } };
  await assert.rejects(publisher.publishToX(options), /ambiguous write/);
  assert.equal(calls, 2);
  assert.equal(loads, 2);
  publisher._clearTokenCache();
  // A refreshed token is not proof of the account for the original request.
  for(const [original,rotated] of [['', 'local'],['',''],['local','']]){
    publisher._clearTokenCache();
    calls = 0;
    let n = 0;
    options.tokenStore.loadTokens = async () => ({xUserId: n++ ? rotated : original,
      accessToken:randomUUID(),refreshToken:randomUUID()});
    await assert.rejects(publisher.publishToX(options), {code:'X_ACCOUNT_CHANGED'});
    assert.equal(calls,1);
  }
  publisher._clearTokenCache();
  let account = 0;
  calls = 0;
  options.tokenStore.loadTokens = async () => ({ xUserId: String(++account), accessToken: randomUUID(), refreshToken: randomUUID() });
  await assert.rejects(publisher.publishToX(options), { code: 'X_ACCOUNT_CHANGED' });
  assert.equal(calls, 1);
});

test('P1 claim survives uncertain delivery and cannot be cleared by another lock or missing readback', async () => {
  for (const loseAck of [false,true]) {
    const {store,read,patches}=localQueue({},loseAck);
    const row=await store.getById(read().id);
    const claimed=await store.claimForExecution(row.id,['pending'],{},row);
    const guard=createReceiptGuard(store,claimed,{});
    await guard.hooks.onXDispatch();
    const lock=claimed.meta.executing_lock;
    assert.ok(lock && read().meta.claim_proof_hash);
    assert.equal(growth.isHeld(read()),true);
    const other=await store.getById(row.id);
    const impostor=createReceiptGuard(store,other,{});
    await assert.rejects(impostor.hooks.onXDispatch(),{code:'GROWTH_NOT_LOCK_OWNER'});
    await assert.rejects(growth.markUnconfirmed(store,other,'LOST'),{code:'GROWTH_NOT_LOCK_OWNER'});
    assert.equal(patches.length,1);
    const receipt=guard.failureMeta(new Error('timeout'));
    assert.equal(receipt.x_reconciliation_required,true);
    if (!loseAck) {
      await growth.markUnconfirmed(store,claimed,'LOST',receipt);
      assert.equal(read().meta.x_reconciliation_required,true);
      assert.equal(read().meta.lifecycle_state,'UNCONFIRMED');
      assert.equal(growth.isHeld(read()),true);
    } else {
      const patch={status:'published',x_post_id:'52',x_post_url:'https://x.com/KK_PhoneRental/status/52',
        caption_text:'local',meta:{executing_lock:null,...guard.successMeta({})}};
      await assert.rejects(growth.persist(store,claimed,patch),{code:'GROWTH_STORE_RESPONSE_INVALID'});
      assert.equal(read().x_post_id,'52');
      await assert.rejects(guard.hooks.onXDispatch(),{code:'GROWTH_CLAIM_CHANGED'});
    }
    assert.equal(patches.length,2);
    assert.equal(patches[1].get('meta->>executing_lock'),'eq.'+lock);
    assert.equal(patches[1].get('kind'),'eq.promo_x');
    assert.equal(patches[1].get('queue_revision'),'eq.'+claimed.queue_revision);
  }
});

test('P1 Telegram scheduling fails closed on pause, reconciliation, wrong status and long calendars', async () => {
  const id = randomUUID();
  const env = { KK_OWNER_TELEGRAM_CHAT_ID: '1000007' };
  let writes = 0;
  const item = { id, kind: 'promo_x', status: 'pending', caption_text: 'a'.repeat(300), meta: {} };
  const store = { getById: async () => item, getPauseState: async () => { throw new Error('offline'); },
    async updateById(key, patch) { writes++; return Object.assign(item, patch); } };
  const tg = { answerCallbackQuery: async () => {}, sendMessage: async () => {} };
  const run = async () => (await telegram.handleTelegramUpdate({ callback_query: { id: 'local',
    data: 'p:sched:' + id, message: { chat: { id: env.KK_OWNER_TELEGRAM_CHAT_ID } } } }, { env, tg, store })).action;
  assert.equal(await run(), 'p:sched_blocked_paused');
  store.getPauseState = async () => ({ paused: false });
  item.meta.x_reconciliation_required = true;
  assert.equal(await run(), 'p:locked_in_flight');
  item.meta = { card_type: 'weekly_calendar' };
  assert.equal(await run(), 'p:sched_invalid_caption');
  item.status = 'skipped';
  assert.equal(await run(), 'p:sched_not_eligible');
  assert.equal(writes, 0);
  item.status = 'pending';
  item.meta = {};
  assert.equal(await run(), 'p:sched');
  assert.equal(writes, 1);
  assert.equal(await run(), 'p:sched_not_eligible');
});

test('P2 editor and publisher agree on Thai, symbols, links and emoji, clipping keeps complete graphemes', () => {
  const editor = isolatedFunctions('admin/growth-studio.js', ['estimateXWeightedLength']);
  for (const [input, weight] of [['ไทย', 3], ['•…→⏰⭐', 10], ['👩🏽‍💻', 2], ['🇹🇭', 2], ['https://example.test/path', 23]]) {
    assert.equal(editor.estimateXWeightedLength(input), weight);
    assert.equal(publisher.estimateXWeightedLength(input), weight);
  }
  const promo = isolatedFunctions('server/kk-promo-card-renderer.js', ['splitGraphemes', 'clip', 'clipSmart']);
  const x = isolatedFunctions('server/kk-x-publisher.js', ['text', 'clipText']);
  const tg = isolatedFunctions('server/kk-telegram-growth-bot.js', ['safeTelegramSlice']);
  for (const fn of [x.clipText, promo.clip, promo.clipSmart]) {
    assert.equal(fn('กี้กี้กี้', 2), 'กี้…');
    assert.equal(fn('👩🏽‍💻XY', 2), '👩🏽‍💻…');
  }
  assert.equal(tg.safeTelegramSlice('A👩🏽‍💻B', 3), 'A');
  assert.equal(tg.safeTelegramSlice('Aกี้B', 3), 'A');
});

test('P2 network-only navigation without an offline cache returns a real 503 and never caches the admin area', async () => {
  const handlers = {};
  const origin = 'https://site.example.test';
  const scope = { URL, Response, self: { location: { origin }, addEventListener: (name, fn) => { handlers[name] = fn; } },
    fetch: async () => { throw new Error('offline'); }, caches: { match: async () => undefined } };
  vm.runInNewContext(read('sw.js'), scope);
  let result;
  function navigate(url) {
    result = undefined;
    handlers.fetch({ request: { url: origin + url, method: 'GET', mode: 'navigate' },
      respondWith(promise) { result = promise; } });
    return result;
  }
  assert.equal((await navigate('/')).status, 503);
  assert.equal(navigate('/admin/'), undefined);
  assert.equal(navigate('/api/kk-data'), undefined);
  assert.match(read('vercel.json'), /Strict-Transport-Security/i);
  assert.match(read('portal/portal.js'), /generation !== bookingsGeneration/);
  assert.match(read('script.js'), /bangkokMidnightTs/);
});

test('P1 token rotation and PKCE setup require one exact returned row', async () => {
  const env = fixture();
  const creds = { accessToken:randomUUID(), refreshToken:randomUUID(), xUserId:'local' };
  const good = { env, fetchImpl:async (_, init) => Response.json([JSON.parse(init.body)]) };
  assert.equal((await tokenStore.saveTokens(creds, good)).ok, true);
  assert.ok((await tokenStore.createPkceSession(good)).state);
  for (const response of [[], [{}], [{}, {}]]) {
    const missing = { env, fetchImpl:async () => Response.json(response) };
    await assert.rejects(tokenStore.saveTokens(creds, missing), { code:'X_TOKEN_WRITE_UNVERIFIED' });
    await assert.rejects(tokenStore.createPkceSession(missing), { code:'X_OAUTH_WRITE_UNVERIFIED' });
  }
});

test('P1 a delayed promo preview cannot replace a claimed, published or unconfirmed item', async () => {
  const draft = { kind:'promo_x', dedup_key:'promo:local:2099', status:'pending', meta:{} };
  const row = { ...draft, id:randomUUID(), queue_revision:randomUUID(), updated_at:'2026-12-19T04:00:00.123Z' };
  const calls = [];
  const db = createGrowthStore({ env:fixture(), fetchImpl:async (url, init) => {
    calls.push([new URL(url), init]);
    return Response.json(init.method==='GET'?[row]:[]);
  } });
  for (const stale of [{ status:'scheduled' }, { status:'published' }, { x_post_id:'1' },
    { meta:{ executing_lock:randomUUID() } }, { meta:{ x_reconciliation_required:true } },
    { meta:{ buffer_reconciliation_required:true } }]) {
    await assert.rejects(db.upsertItem(draft,{...row,...stale}),{code:'GROWTH_REDRAFT_BLOCKED'});
  }
  await assert.rejects(db.upsertItem(draft,row),{code:'GROWTH_SNAPSHOT_REQUIRED'});
  assert.equal(calls.length,0);
  const before=await db.getById(row.id);
  await assert.rejects(db.upsertItem(draft,before),{code:'GROWTH_VERSION_CONFLICT'});
  assert.equal(calls[1][1].method,'PATCH');
  assert.equal(calls[1][0].searchParams.get('updated_at'),'eq.'+row.updated_at);
  assert.equal(calls[1][0].searchParams.get('queue_revision'),'eq.'+row.queue_revision);
  assert.equal(calls[1][0].searchParams.get('meta->>executing_lock'),'is.null');
  await assert.rejects(db.upsertItem(draft,null),{code:'GROWTH_VERSION_CONFLICT'});
  assert.equal(calls[2][1].method,'POST');
  assert.match(new Headers(calls[2][1].headers).get('prefer'),/ignore-duplicates/);
});

test('P2 admin run reports readiness only for the requested mode and never accepts a read-only write', async t => {
  const saved=process.env;
  process.env={...saved,KK_ADMIN_PIN:randomUUID(),KK_ADMIN_SESSION_SECRET:randomUUID()};
  t.after(()=>{process.env=saved;});
  const runtime=require('../server/kk-ultra-deep-direct-zero-cost');
  const cookie=admin.COOKIE_NAME+'='+admin._test.issueToken();
  t.mock.method(adminControl,'health',async()=>({ok:true,authenticated:true}));
  let result;
  t.mock.method(runtime,'run',async()=>result);
  for(const action of ['ultraDeepVercelNativeRun','ultraDeepDirectRun']){
    for(const [commit,status,writes,expected] of [
      [false,'V2_READ_ONLY_READY',0,200],[false,'V2_READ_ONLY_HOLD',0,409],
      [false,'COMPLETE',0,409],[false,'V2_READ_ONLY_READY',1,500],
      [true,'V2_READ_ONLY_READY',0,409],[true,'COMPLETE',1,200]
    ]){
      result={status,production_writes:writes};
      const res=response();
      await guard(request('POST',JSON.stringify({action,month:'2099-12',commit}),{cookie}),res);
      assert.equal(res.statusCode,expected,action+' '+status);
      assert.equal(JSON.parse(res.body).ok,expected===200);
    }
  }
});

test('P1 Edge receipt lookup distinguishes absence from malformed or unrelated readbacks', async () => {
  const src=read('supabase/functions/kk-admin-write-control/index.ts');
  const lookup=src.slice(src.indexOf('async function receiptGet('),src.indexOf('Deno.serve(')).replace('requestId: string','requestId');
  const validators=src.slice(src.indexOf('function safeHash('),src.indexOf('async function rest(')).replaceAll('value: unknown','value');
  const run=values=>vm.runInNewContext(validators+'\n('+lookup.trim()+')',{URLSearchParams,rest:async()=>values})('req_one');
  assert.equal(await run([]),null);
  const row={request_id:'req_one',state:'PREPARED',action:'bookingUpdate',payload_hash:'a'.repeat(64),fencing_token:12};
  const committed={...row,state:'COMMITTED',result_hash:'b'.repeat(64),result_json:{ok:true}};
  assert.deepEqual(await run([row]),row);
  assert.deepEqual(await run([committed]),committed);
  for(const patch of [{action:''},{payload_hash:null},{fencing_token:null},{fencing_token:'0'},
    {result_hash:null},{result_hash:'invalid'},{fencing_token:Number.MAX_SAFE_INTEGER+1}]) {
    await assert.rejects(run([{...committed,...patch}]),/RECEIPT_READBACK_INVALID/);
  }
  for(const invalid of [null,{},'bad',[null],[{}],[{...row,request_id:'req_other'}],[row,row]]) {
    await assert.rejects(run(invalid),/RECEIPT_READBACK_INVALID/);
  }
});

test('P2 held schedules cannot starve the next approved promotion at the database limit', async () => {
  const rows=['PENDING_APPROVAL','REVALIDATING','SENT_UNCONFIRMED',null,'REJECTED','APPROVED'].map((state,i)=>({
    id:randomUUID(),queue_revision:randomUUID(),kind:'promo_x',dedup_key:'promo:local:'+i,
    updated_at:'2026-12-19T04:00:00.123Z',status:'scheduled',meta:{lifecycle_state:state}
  }));
  let read=0;
  const store=createGrowthStore({env:fixture(),fetchImpl:async (url,init)=>{
    read++;
    assert.equal(init.method,'GET');
    const params=new URL(url).searchParams;
    assert.equal(params.get('status'),'eq.scheduled');
    assert.equal(params.get('limit'),'5');
    assert.equal(params.get('meta->>executing_lock'),'is.null');
    assert.equal(params.get('order'),'scheduled_for.asc,id.asc');
    const filter=params.get('meta->>lifecycle_state');
    return Response.json(rows.filter(r=>!filter||'eq.'+r.meta.lifecycle_state===filter).slice(0,Number(params.get('limit'))));
  }});
  assert.deepEqual((await store.listDueScheduled('2026-12-19T00:00:00Z',5)).map(r=>r.id),[rows[5].id]);
  assert.equal(read,1);
});

test('P2 event share labels and structured data require open status and whole phone stock', () => {
  const {renderEventSharePage}=require('../api/kk-data')._test;
  const id='EVT-20991220-SHARE';
  const header='event_id,event_name,action_for_web,booking_status_for_web,available_phone_count';
  for(const status of ['show_full,open,2','show,closed,2','show,,2','show,เปิดจอง,1.5','show,open,0']){
    const html=renderEventSharePage(id,header+'\n'+id+',Event,'+status,'en');
    assert.match(html,/Waitlist open/);
    assert.match(html,/schema\.org\/SoldOut/);
    assert.doesNotMatch(html,/schema\.org\/InStock|phones? available/);
  }
  const th=renderEventSharePage(id,header+'\n'+id+',Event,show,เปิดจอง,2','th');
  assert.match(th,/ว่าง 2 เครื่อง/);
  assert.match(th,/schema\.org\/InStock/);
});

test('P1 LINE rejects stale prices after the public feed redacts internal inquiry tokens', async () => {
  const data=require('../api/kk-data')._test;
  const line=require('../server/line-booking-webhook')._test;
  const id='EVT-20991220-PUBLIC';
  const events='event_id,event_name,event_date_text,venue,action_for_web,booking_status_for_web,available_phone_count\n'+id+',Example,20/12/2099,Test Hall,show,เปิดจอง,1';
  const header='package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case';
  const quote=async(note,useCase)=>{
    const csv=header+'\n'+[id+'-TPL-ABC',id,'phone_only','MODEL','Phone','NONE','',900,1,'available',1,note,1,useCase].join(',');
    const packages=data.projectPublicFeedSinglePass('09_Web_Packages',csv);
    assert.ok(packages.ok);
    assert.doesNotMatch(packages.text,/INQUIRY_ONLY|OWNER_PRICE_ADJUST/i);
    return line.resolveCanonicalPackage({event_name:'Example',event_date:'20/12/2099',venue:'Test Hall',package_name:'Phone'},
      async url=>new Response(String(url).includes('08_Web_Ready')?events:packages.text),{});
  };
  assert.equal((await quote('เหมาะสำหรับงานกลางแจ้ง','')).template_id,'TPL-ABC');
  assert.equal(await quote('[INQUIRY_ONLY] OWNER_PRICE_ADJUST',''),null);
  assert.equal(await quote('','INQUIRY_ONLY'),null);
});

test('P1 editing an approved schedule invalidates time, message and old approval on the actual store',async()=>{
  for(const edit of [{caption_text:'edited'},{lang:'en'},{variant_index:3},{min_price:900},{meta:{template_style:'spotlight'}}]){
    const {store,read}=localQueue({status:'scheduled',scheduled_for:'2026-12-23T06:00:00Z',
      telegram_message_id:41,meta:{lifecycle_state:'APPROVED',approved_at:'2026-12-19T01:00:00Z',
        approval_binding:'old',schedule_binding:'old',template_style:'canva'}});
    const before=await store.getById(read().id);
    const updated=await growth.persist(store,before,edit);
    assert.equal(updated.status,'pending');
    assert.equal(updated.meta.lifecycle_state,'PENDING_APPROVAL');
    assert.equal(updated.scheduled_for,null);
    assert.equal(updated.telegram_message_id,null);
    assert.ok(['approval_binding','schedule_binding','approved_at'].every(k=>!Object.hasOwn(updated.meta,k)));
    assert.notEqual(growth.reviewRevision(updated),growth.reviewRevision(before));
    assert.deepEqual(read(),updated);
  }
});
