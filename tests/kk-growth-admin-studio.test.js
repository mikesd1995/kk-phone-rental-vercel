'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const crypto = require('node:crypto');

const Studio = require('../server/kk-growth-admin-studio');
const { reviewRevision } = require('../server/kk-growth-store');
const viewed = (store, id) => reviewRevision(store.rows.get(id));
const AdminSecurity = require('../server/admin-session');
const apiHandler = require('../api/kk-telegram-growth');

function makeMemoryStore(initialRows = [], { paused = false, failPauseRead = false } = {}) {
  const rows = new Map();
  const owned = new WeakSet();
  let pauseState = {
    paused,
    updated_at: '2026-12-15T07:00:00.000Z',
    revision: '1'.repeat(64),
    actor: 'owner',
    reason: paused ? 'maintenance' : ''
  };
  for (const r of initialRows) {
    const id = r.id || crypto.randomUUID();
    rows.set(id, Object.assign({ id, meta: {}, created_at: '2026-12-15T06:00:00.000Z', updated_at: '2026-12-15T06:00:00.000Z' }, r));
  }
  return {
    rows,
    async listQueue({ kind, status, limit = 20 } = {}) {
      let arr = Array.from(rows.values());
      if (kind) arr = arr.filter(r => r.kind === kind);
      if (status) arr = arr.filter(r => r.status === status);
      return arr.slice(0, limit);
    },
    async getById(id) {
      return rows.get(id) || null;
    },
    async getByDedupKey(dedupKey) {
      for (const r of rows.values()) {
        if (r.dedup_key === dedupKey) return r;
      }
      return null;
    },
    async upsertItem(record) {
      let existing = await this.getByDedupKey(record.dedup_key);
      const id = existing ? existing.id : crypto.randomUUID();
      const merged = Object.assign(
        { id, created_at: new Date().toISOString() },
        existing || {},
        record,
        { updated_at: new Date().toISOString() }
      );
      rows.set(id, merged);
      return merged;
    },
    async updateById(id, patch) {
      const existing = rows.get(id);
      if (!existing) return null;
      const merged = Object.assign({}, existing, patch, { queue_revision: crypto.randomUUID(), updated_at: new Date().toISOString() });
      rows.set(id, merged);
      return merged;
    },
    ownsClaim(row) { return owned.has(row); },
    async claimForExecution(id, allowedStatuses = ['pending', 'scheduled'], metaPatch = {}) {
      const current = rows.get(id);
      if (!current) return null;
      if (!allowedStatuses.includes(current.status)) return null;
      if (current.meta && current.meta.executing_lock) return null;
      const lockId = crypto.randomUUID();
      const nextMeta = Object.assign({}, current.meta || {}, metaPatch, {
        executing_lock: lockId,
        executing_locked_at: new Date().toISOString()
      });
      const updated = Object.assign({}, current, { meta: nextMeta });
      rows.set(id, updated);
      const claim = Object.assign({}, updated, { _claim_lock_id: lockId });
      owned.add(claim);
      return claim;
    },
    async getPauseState() {
      if (failPauseRead) throw new Error('Supabase timeout');
      return Object.assign({}, pauseState);
    },
    async setPauseState({ paused: p, actor = 'owner', reason = '' }) {
      pauseState = {
        paused: Boolean(p),
        revision: crypto.randomBytes(32).toString('hex'),
        updated_at: new Date().toISOString(),
        actor,
        reason
      };
      return Object.assign({}, pauseState);
    }
  };
}

function sampleCandidate(overrides = {}) {
  return Object.assign({
    event_id: 'EVT-20270214-TEST-CONCERT-BKK',
    event_name: 'TEST CONCERT BANGKOK 2027',
    event_date: '2027-02-14',
    venue: 'IMPACT ARENA',
    poster_url: 'https://kk-phone-rental.vercel.app/poster.jpg',
    min_price: 990,
    available_phones: 3,
    available_lenses: 2,
    days_away: 12,
    has_active_booking_on_date: false,
    active_bookings_on_date: 0,
    open_packages: [
      { package_name: 'vivo X300 Pro (Phone Only)', price: 590 },
      { package_name: 'vivo X500 Pro Max (Phone Only)', price: 990 },
      { package_name: 'vivo X500 Pro Max + Lens 200mm', price: 1290 }
    ]
  }, overrides);
}

async function invokeApi({ method = 'POST', url = '/api/kk-telegram-growth?mode=admin', headers = {}, body = null }) {
  const raw = body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  const req = Readable.from(raw ? [raw] : []);
  req.method = method;
  req.url = url;
  req.headers = Object.assign({ host: 'kk-phone-rental.vercel.app' }, headers);

  const outHeaders = {};
  let rawOut = '';
  const res = {
    statusCode: 200,
    setHeader(k, v) { outHeaders[String(k).toLowerCase()] = v; },
    getHeader(k) { return outHeaders[String(k).toLowerCase()]; },
    end(chunk) { if (chunk != null) rawOut += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk); }
  };
  await apiHandler(req, res);
  let json = null;
  try { json = JSON.parse(rawOut); } catch (_) {}
  return { statusCode: res.statusCode, headers: outHeaders, raw: rawOut, json };
}

test('AG-06 API auth gate: fails closed without session/PIN, rejects cross-origin, allows signed session cookie', async () => {
  const prevPin = process.env.KK_ADMIN_PIN;
  const prevSecret = process.env.KK_ADMIN_SESSION_SECRET;
  const prevUrl = process.env.KK_INBOX_SUPABASE_URL;
  const prevKey = process.env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY;
  process.env.KK_ADMIN_PIN = 'test-pin-884422';
  process.env.KK_ADMIN_SESSION_SECRET = 'test-session-secret-ag06-9999';
  delete process.env.KK_INBOX_SUPABASE_URL;
  delete process.env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY;
  AdminSecurity._test.attempts.clear();

  try {
    // 1) Unauthenticated -> 401
    const unauth = await invokeApi({ body: { action: 'studioBootstrap', include_events: false } });
    assert.equal(unauth.statusCode, 401);
    assert.equal(unauth.json.ok, false);

    // 2) Cross-origin POST -> 403 even with valid PIN
    const xOrigin = await invokeApi({
      headers: {
        origin: 'https://evil.example',
        'x-admin-pin': 'test-pin-884422'
      },
      body: { action: 'studioBootstrap', include_events: false }
    });
    assert.equal(xOrigin.statusCode, 403);
    assert.equal(xOrigin.json.error_code, 'FORBIDDEN_ORIGIN');

    // 3) GET ?mode=admin -> 405
    const badMethod = await invokeApi({ method: 'GET', url: '/api/kk-telegram-growth?mode=admin' });
    assert.equal(badMethod.statusCode, 405);

    // 4) Valid signed HttpOnly Admin cookie -> 200
    const token = AdminSecurity._test.issueToken();
    const okCookie = await invokeApi({
      headers: {
        cookie: `${AdminSecurity.COOKIE_NAME}=${token}`,
        origin: 'https://kk-phone-rental.vercel.app',
        'x-forwarded-proto': 'https'
      },
      body: { action: 'studioBootstrap', include_events: false }
    });
    assert.equal(okCookie.statusCode, 200);
    assert.equal(okCookie.json.ok, true);
    assert.equal(okCookie.json.contract_version, Studio.CONTRACT_VERSION);
    assert.equal(okCookie.headers['x-robots-tag'], 'noindex, nofollow, noarchive');
    assert.match(String(okCookie.headers['cache-control'] || ''), /no-store/);
  } finally {
    if (prevPin === undefined) delete process.env.KK_ADMIN_PIN; else process.env.KK_ADMIN_PIN = prevPin;
    if (prevSecret === undefined) delete process.env.KK_ADMIN_SESSION_SECRET; else process.env.KK_ADMIN_SESSION_SECRET = prevSecret;
    if (prevUrl === undefined) delete process.env.KK_INBOX_SUPABASE_URL; else process.env.KK_INBOX_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY; else process.env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY = prevKey;
    AdminSecurity._test.attempts.clear();
  }
});

test('AG-06 studioBootstrap returns sanitized queue, counts, live events, and next prime slot', async () => {
  const item1Id = crypto.randomUUID();
  const item2Id = crypto.randomUUID();
  const store = makeMemoryStore([
    {
      id: item1Id,
      kind: 'promo_x',
      status: 'pending',
      dedup_key: 'promo:EVT-20270214-TEST-CONCERT-BKK:2026-12-15',
      event_id: 'EVT-20270214-TEST-CONCERT-BKK',
      event_name: 'TEST CONCERT BANGKOK 2027',
      event_date: '2027-02-14',
      venue: 'IMPACT ARENA',
      min_price: 990,
      lang: 'th',
      variant_index: 0,
      caption_text: 'เช่ามือถือซูมคอนเสิร์ต https://kk-phone-rental.vercel.app/event/EVT-20270214-TEST-CONCERT-BKK',
      meta: { template_style: 'canva', available_phones: 3, available_lenses: 2 }
    },
    {
      id: item2Id,
      kind: 'scan_event',
      status: 'failed',
      dedup_key: 'scan:test-event:2027-03-01',
      event_name: 'SCANNED SHOW',
      event_date: '2027-03-01',
      venue: 'BITEC',
      lang: 'th',
      error_message: 'GAS timeout'
    }
  ]);

  const res = await Studio.handleAdminAction(
    { action: 'studioBootstrap' },
    {
      store,
      now: new Date('2026-12-15T07:00:00.000Z'),
      fetchDatasetFn: async () => ({ social_candidates: [sampleCandidate()] }),
      loadXTokensFn: async () => ({ refreshToken: 'r-tok', xUsername: 'KK_PhoneRental' })
    }
  );

  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status.supabase_reachable, true);
  assert.equal(res.body.status.x_durable_tokens_stored, true);
  assert.equal(res.body.status.x_username, 'KK_PhoneRental');
  assert.equal(res.body.counts.total, 2);
  assert.equal(res.body.counts.pending, 1);
  assert.equal(res.body.counts.failed, 1);
  assert.equal(res.body.events.length, 1);
  assert.ok(res.body.next_prime_slot && res.body.next_prime_slot.iso);

  const promoRow = res.body.queue.find(q => q.id === item1Id);
  assert.equal(promoRow.can_approve_publish, true);
  assert.equal(promoRow.can_edit, true);
  assert.match(promoRow.card_preview_url, /mode=card&event_id=EVT-20270214-TEST-CONCERT-BKK&lang=th&template=canva/);
  assert.ok(promoRow.weighted_length > 0 && promoRow.weighted_length <= 280);

  const scanRow = res.body.queue.find(q => q.id === item2Id);
  assert.equal(scanRow.can_approve_publish, false);
  assert.equal(scanRow.can_retry, true);
});

test('AG-06 studioCreateDraft creates pending draft only (0 auto-publish), respects Jan 2027 X300 sunset, and blocks committed dedup', async () => {
  const store = makeMemoryStore();
  let publishCalls = 0;

  const created = await Studio.handleAdminAction(
    {
      action: 'studioCreateDraft',
      event_id: 'EVT-20270214-TEST-CONCERT-BKK',
      lang: 'th',
      variant_index: 1,
      template_style: 'editorial'
    },
    {
      store,
      now: new Date('2026-12-15T07:00:00.000Z'),
      fetchDatasetFn: async () => ({ social_candidates: [sampleCandidate()] }),
      publishXFn: async () => { publishCalls += 1; return { post_id: 'bad', post_url: 'https://x.com/bad' }; }
    }
  );

  assert.equal(created.httpStatus, 201);
  assert.equal(created.body.ok, true);
  assert.equal(created.body.item.status, 'pending');
  assert.equal(created.body.item.template_style, 'editorial');
  assert.equal(publishCalls, 0);
  // 2027-02-14 must NOT mention X300 Pro (Jan 2027 X300 sunset rule)
  assert.doesNotMatch(created.body.item.caption_text, /X300/i);
  assert.ok(created.body.item.weighted_length <= 1024, `Promo draft must fit <=1024 weighted chars, got ${created.body.item.weighted_length}`);
  assert.equal(created.body.item.x_char_limit, 1024);

  // Newly created promo draft MUST be schedulable when expected_revision matches
  const sched = await Studio.handleAdminAction(
    { action: 'studioScheduleItem', id: created.body.item.id, expected_revision: created.body.item.review_revision },
    { store, now: new Date('2026-12-15T07:10:00.000Z') }
  );
  assert.equal(sched.httpStatus, 200);
  assert.equal(sched.body.item.status, 'scheduled');

  // Mark as published -> re-creating same-day draft must be rejected with 409
  await store.updateById(created.body.item.id, { status: 'published', x_post_url: 'https://x.com/KK_PhoneRental/status/1' });
  const duplicate = await Studio.handleAdminAction(
    { action: 'studioCreateDraft', event_id: 'EVT-20270214-TEST-CONCERT-BKK' },
    {
      store,
      now: new Date('2026-12-15T07:30:00.000Z'),
      fetchDatasetFn: async () => ({ social_candidates: [sampleCandidate()] })
    }
  );
  assert.equal(duplicate.httpStatus, 409);
  assert.equal(duplicate.body.error_code, 'ITEM_ALREADY_COMMITTED');
});

test('AG-06 studioUpdateDraft enforces 1024 weighted-char limit (X Premium/Buffer/Telegram cap), supports edit/regen, and blocks published rows', async () => {
  const id = crypto.randomUUID();
  const store = makeMemoryStore([{
    id,
    kind: 'promo_x',
    status: 'pending',
    dedup_key: 'promo:EVT-20270214-TEST-CONCERT-BKK:2026-12-15',
    event_id: 'EVT-20270214-TEST-CONCERT-BKK',
    event_name: 'TEST CONCERT BANGKOK 2027',
    event_date: '2027-02-14',
    venue: 'IMPACT ARENA',
    min_price: 990,
    lang: 'th',
    variant_index: 0,
    caption_text: 'Initial caption'
  }]);

  // Over 1024 weighted chars (emojis count as 2 -> 520 * 2 = 1040 > 1024)
  const overLimit = await Studio.handleAdminAction(
    { action: 'studioUpdateDraft', expected_revision: viewed(store, id), id, caption_text: '🔥'.repeat(520) },
    { store }
  );
  assert.equal(overLimit.httpStatus, 400);
  assert.equal(overLimit.body.error_code, 'CAPTION_EXCEEDS_X_LIMIT');
  assert.equal(overLimit.body.x_char_limit, 1024);

  // Valid custom edit
  const edited = await Studio.handleAdminAction(
    { action: 'studioUpdateDraft', expected_revision: viewed(store, id), id, caption_text: 'พร้อมลุยคอนเสิร์ต! ซูมชัดทุกโซน #KKPhoneRental', template_style: 'editorial' },
    { store }
  );
  assert.equal(edited.httpStatus, 200);
  assert.equal(edited.body.item.owner_custom_caption, true);
  assert.equal(edited.body.item.template_style, 'editorial');

  // Regenerate EN variant
  const regened = await Studio.handleAdminAction(
    { action: 'studioUpdateDraft', expected_revision: viewed(store, id), id, lang: 'en', regenerate: true },
    { store }
  );
  assert.equal(regened.httpStatus, 200);
  assert.equal(regened.body.item.lang, 'en');
  assert.equal(regened.body.item.owner_custom_caption, false);
  assert.equal(regened.body.item.variant_index, 1);

  // Published cannot be edited
  await store.updateById(id, { status: 'published' });
  const blocked = await Studio.handleAdminAction(
    { action: 'studioUpdateDraft', expected_revision: viewed(store, id), id, caption_text: 'Should fail' },
    { store }
  );
  assert.equal(blocked.httpStatus, 409);
  assert.equal(blocked.body.error_code, 'ALREADY_PUBLISHED');
});

test('AG-06 studioApprovePublish enforces explicit approval gate, pause lock, atomic lock, revalidation, and idempotent publish', async () => {
  const id = crypto.randomUUID();
  const store = makeMemoryStore([{
    id,
    kind: 'promo_x',
    status: 'pending',
    dedup_key: 'promo:EVT-20270214-TEST-CONCERT-BKK:2026-12-15',
    event_id: 'EVT-20270214-TEST-CONCERT-BKK',
    event_name: 'TEST CONCERT BANGKOK 2027',
    event_date: '2027-02-14',
    venue: 'IMPACT ARENA',
    min_price: 990,
    lang: 'th',
    variant_index: 0,
    caption_text: 'เช่ามือถือซูมคอนเสิร์ต vivo X500 Pro Max เริ่ม 990฿'
  }]);

  let publishCalls = 0;
  const mockRender = async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const mockPublish = async () => {
    publishCalls += 1;
    return { ok: true, post_id: '1999888777', post_url: 'https://x.com/KK_PhoneRental/status/1999888777', media_attached: true };
  };

  // 1) Without confirm_publish=true -> 400 EXPLICIT_APPROVAL_REQUIRED, 0 publish calls
  const noConfirm = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id },
    { store, renderPngFn: mockRender, publishXFn: mockPublish, revalidateFn: async () => ({ ok: true }) }
  );
  assert.equal(noConfirm.httpStatus, 400);
  assert.equal(noConfirm.body.error_code, 'EXPLICIT_APPROVAL_REQUIRED');
  assert.equal(publishCalls, 0);

  // 2) While Emergency Pause ON -> 409 GROWTH_STUDIO_PAUSED, 0 publish calls
  await Studio.handleAdminAction({ action: 'studioSetPause', paused: true, reason: 'Owner hold' }, { store });
  const whilePaused = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id, confirm_publish: true },
    { store, renderPngFn: mockRender, publishXFn: mockPublish, revalidateFn: async () => ({ ok: true }) }
  );
  assert.equal(whilePaused.httpStatus, 409);
  assert.equal(whilePaused.body.error_code, 'GROWTH_STUDIO_PAUSED');
  assert.equal(publishCalls, 0);
  const resumed = await Studio.handleAdminAction({ action: 'studioSetPause', paused: false, expected_revision: (await store.getPauseState()).revision }, { store });
  assert.equal(resumed.body.pause_state.paused, false);

  // 3) Revalidation conflict (PRICE_CHANGED) -> 409 REVALIDATION_CONFLICT, lock released, 0 publish calls
  const priceConflict = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id, confirm_publish: true },
    {
      store,
      renderPngFn: mockRender,
      publishXFn: mockPublish,
      revalidateFn: async () => ({ ok: false, code: 'PRICE_CHANGED', old_price: 990, new_price: 1190, reason: 'ราคาเปลี่ยนเป็น 1,190฿' })
    }
  );
  assert.equal(priceConflict.httpStatus, 409);
  assert.equal(priceConflict.body.error_code, 'REVALIDATION_CONFLICT');
  assert.equal(priceConflict.body.item.status, 'pending');
  assert.equal(priceConflict.body.item.min_price, 1190);
  assert.equal(priceConflict.body.item.is_locked, false);
  assert.equal(publishCalls, 0);

  // 4) Happy path with confirm_publish: true -> publishes once & persists receipt
  const published = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id, confirm_publish: true },
    {
      store,
      renderPngFn: mockRender,
      publishXFn: mockPublish,
      revalidateFn: async () => ({ ok: true, live: sampleCandidate({ min_price: 1190 }) })
    }
  );
  assert.equal(published.httpStatus, 200);
  assert.equal(published.body.ok, true);
  assert.equal(published.body.post_id, '1999888777');
  assert.equal(published.body.item.status, 'published');
  assert.equal(published.body.item.x_post_url, 'https://x.com/KK_PhoneRental/status/1999888777');
  assert.equal(published.body.item.is_locked, false);
  assert.equal(publishCalls, 1);

  // 5) Second approve click on already-published row -> idempotent, 0 extra X API calls
  const repeat = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id, confirm_publish: true },
    { store, renderPngFn: mockRender, publishXFn: mockPublish, revalidateFn: async () => ({ ok: true }) }
  );
  assert.equal(repeat.httpStatus, 200);
  assert.equal(repeat.body.already_published, true);
  assert.equal(publishCalls, 1);
});

test('AG-06 studioScheduleItem, studioRejectItem, and studioRetryItem preserve strict zero-auto-publish workflow', async () => {
  const id = crypto.randomUUID();
  const store = makeMemoryStore([{
    id,
    kind: 'promo_x',
    status: 'pending',
    dedup_key: 'promo:EVT-20270214-TEST-CONCERT-BKK:2026-12-15',
    event_id: 'EVT-20270214-TEST-CONCERT-BKK',
    event_name: 'TEST CONCERT BANGKOK 2027',
    event_date: '2027-02-14',
    venue: 'IMPACT ARENA',
    min_price: 990,
    lang: 'th',
    variant_index: 0,
    caption_text: 'พร้อมซูมชัดทุกโซน #KKPhoneRental'
  }]);
  const now = new Date('2026-12-15T07:00:00.000Z');

  // Past time rejected
  const past = await Studio.handleAdminAction(
    { action: 'studioScheduleItem', expected_revision: viewed(store, id), id, scheduled_for: '2026-12-15T06:00:00.000Z' },
    { store, now }
  );
  assert.equal(past.httpStatus, 400);
  assert.equal(past.body.error_code, 'SCHEDULE_TIME_IN_PAST');

  // Prime slot default schedule
  const sched = await Studio.handleAdminAction(
    { action: 'studioScheduleItem', expected_revision: viewed(store, id), id },
    { store, now }
  );
  assert.equal(sched.httpStatus, 200);
  assert.equal(sched.body.item.status, 'scheduled');
  assert.ok(sched.body.scheduled_for);

  // Reject -> skipped & clears scheduled_for
  const rej = await Studio.handleAdminAction(
    { action: 'studioRejectItem', expected_revision: viewed(store, id), id, reason: 'เปลี่ยนแผนโปรโมต' },
    { store, now }
  );
  assert.equal(rej.httpStatus, 200);
  assert.equal(rej.body.item.status, 'skipped');
  assert.equal(rej.body.item.scheduled_for, null);

  // Retry -> moves back to pending for human review (never auto-publishes)
  let publishCalls = 0;
  const retry = await Studio.handleAdminAction(
    { action: 'studioRetryItem', expected_revision: viewed(store, id), id },
    { store, now, publishXFn: async () => { publishCalls += 1; return {}; } }
  );
  assert.equal(retry.httpStatus, 200);
  assert.equal(retry.body.item.status, 'pending');
  assert.equal(publishCalls, 0);
});

test('AG-06 studioApprovePublish puts an unconfirmed X outcome on hold for reconciliation', async () => {
  const id = crypto.randomUUID();
  const store = makeMemoryStore([{
    id,
    kind: 'promo_x',
    status: 'pending',
    dedup_key: 'promo:EVT-20270214-TEST-CONCERT-BKK:2026-12-15',
    event_id: 'EVT-20270214-TEST-CONCERT-BKK',
    event_name: 'TEST CONCERT BANGKOK 2027',
    event_date: '2027-02-14',
    venue: 'IMPACT ARENA',
    min_price: 990,
    lang: 'th',
    variant_index: 0,
    caption_text: 'พร้อมซูมชัดทุกโซน'
  }]);

  const failRes = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id, confirm_publish: true },
    {
      store,
      revalidateFn: async () => ({ ok: true }),
      renderPngFn: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      publishXFn: async () => { throw new Error('X OAuth token refresh failed (401 Unauthorized)'); }
    }
  );
  assert.equal(failRes.httpStatus, 502);
  assert.equal(failRes.body.error_code, 'X_PUBLISH_UNCONFIRMED');
  assert.equal(failRes.body.x_reauth_needed, true);
  assert.equal(failRes.body.item.status, 'failed');
  assert.equal(failRes.body.item.is_locked, true);
  assert.equal(failRes.body.reconciliation_required, true);
});

test('AG-06 P1/P2 hardening: strips non-HTTPS x_post_url, fails closed on queue read error, and never downgrades live X post on DB persist failure', async () => {
  // 1) Unsafe x_post_url schemes/hosts are sanitized to null
  assert.equal(Studio.safeXPostUrl('javascript:alert(1)'), null);
  assert.equal(Studio.safeXPostUrl('data:text/html,<h1>x</h1>'), null);
  assert.equal(Studio.safeXPostUrl('https://evil.example/status/1'), null);
  assert.equal(Studio.safeXPostUrl('http://x.com/KK_PhoneRental/status/1'), null);
  assert.equal(Studio.safeXPostUrl('https://x.com/KK_PhoneRental/status/12345'), 'https://x.com/KK_PhoneRental/status/12345');

  // 2) studioBootstrap fails closed on pause when listQueue throws
  const brokenStore = makeMemoryStore();
  brokenStore.listQueue = async () => { throw new Error('Supabase down'); };
  const bootErr = await Studio.handleAdminAction(
    { action: 'studioBootstrap', include_events: false },
    { store: brokenStore }
  );
  assert.equal(bootErr.httpStatus, 200);
  assert.equal(bootErr.body.status.supabase_reachable, false);
  assert.equal(bootErr.body.status.paused, true);
  assert.equal(bootErr.body.status.pause_uncertain, true);

  // 3) Post-publish DB persist error returns PUBLISH_PERSIST_FAILED and NEVER downgrades row to failed
  const id = crypto.randomUUID();
  const store = makeMemoryStore([{
    id,
    kind: 'promo_x',
    status: 'pending',
    dedup_key: 'promo:EVT-20270214-TEST-CONCERT-BKK:2026-12-15',
    event_id: 'EVT-20270214-TEST-CONCERT-BKK',
    event_name: 'TEST CONCERT BANGKOK 2027',
    event_date: '2027-02-14',
    venue: 'IMPACT ARENA',
    min_price: 990,
    lang: 'th',
    variant_index: 0,
    caption_text: 'พร้อมซูมชัดทุกโซน'
  }]);
  let updateCalls = 0;
  store.updateById = async () => {
    updateCalls += 1;
    throw new Error('Supabase transient 503');
  };
  const persistFail = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, id), id, confirm_publish: true },
    {
      store,
      revalidateFn: async () => ({ ok: true }),
      renderPngFn: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      publishXFn: async () => ({ ok: true, post_id: '555666777', post_url: 'https://x.com/KK_PhoneRental/status/555666777', media_attached: true })
    }
  );
  assert.equal(persistFail.httpStatus, 500);
  assert.equal(persistFail.body.error_code, 'PUBLISH_PERSIST_FAILED');
  assert.equal(persistFail.body.published_on_x, true);
  assert.equal(persistFail.body.post_id, '555666777');
  assert.equal(updateCalls, 2); // retried once
  // Row must NOT have been downgraded to 'failed', and executing_lock remains set to prevent duplicate retry
  const rawRow = store.rows.get(id);
  assert.notEqual(rawRow.status, 'failed');
  assert.ok(rawRow.meta && rawRow.meta.executing_lock);
});

test('AG-31 Codex review — weekly_calendar keeps strict 280 weighted-char cap across update, schedule, and publish (0 publisher calls) while promo_event allows 1024', async () => {
  const calId = crypto.randomUUID();
  const promoId = crypto.randomUUID();
  const store = makeMemoryStore([
    {
      id: calId,
      kind: 'promo_x',
      status: 'pending',
      dedup_key: 'promo:WEEKLY_CALENDAR:2026-12-18',
      event_id: 'WEEKLY-2026-12-18',
      event_name: 'Weekly Calendar',
      event_date: '2026-12-18',
      venue: 'Bangkok',
      min_price: 990,
      lang: 'th',
      variant_index: 0,
      caption_text: 'a'.repeat(280),
      meta: { card_type: 'weekly_calendar' }
    },
    {
      id: promoId,
      kind: 'promo_x',
      status: 'pending',
      dedup_key: 'promo:EVT-20270214-TEST:2026-12-18',
      event_id: 'EVT-20270214-TEST',
      event_name: 'Promo Show',
      event_date: '2027-02-14',
      venue: 'IMPACT ARENA',
      min_price: 990,
      lang: 'th',
      variant_index: 0,
      caption_text: 'a'.repeat(600),
      meta: { card_type: 'promo_event' }
    }
  ]);

  const boot = await Studio.handleAdminAction({ action: 'studioBootstrap', include_events: false }, { store, env: { BUFFER_API_KEY: 'buf_key' } });
  assert.equal(boot.body.status.x_buffer_configured, true);
  assert.equal(boot.body.queue.find(q => q.id === calId).x_char_limit, 280);
  assert.equal(boot.body.queue.find(q => q.id === promoId).x_char_limit, 1024);

  // Calendar: 280 accepted, 281 rejected on update
  const ok280 = await Studio.handleAdminAction({ action: 'studioUpdateDraft', expected_revision: viewed(store, calId), id: calId, caption_text: 'a'.repeat(280) }, { store });
  assert.equal(ok280.httpStatus, 200);
  assert.equal(ok280.body.item.x_char_limit, 280);

  const bad281 = await Studio.handleAdminAction({ action: 'studioUpdateDraft', expected_revision: viewed(store, calId), id: calId, caption_text: 'a'.repeat(281) }, { store });
  assert.equal(bad281.httpStatus, 400);
  assert.equal(bad281.body.error_code, 'CAPTION_EXCEEDS_X_LIMIT');
  assert.equal(bad281.body.x_char_limit, 280);

  // Force an oversized 281-char custom caption in DB -> schedule & approvePublish MUST both reject with 0 publisher calls
  await store.updateById(calId, { caption_text: 'a'.repeat(281) }, await store.getById(calId));
  const schedBad = await Studio.handleAdminAction({ action: 'studioScheduleItem', expected_revision: viewed(store, calId), id: calId }, { store, now: new Date('2026-12-18T07:00:00Z') });
  assert.equal(schedBad.httpStatus, 400);
  assert.equal(schedBad.body.error_code, 'CAPTION_EXCEEDS_X_LIMIT');
  assert.equal(schedBad.body.x_char_limit, 280);

  let publishCalls = 0;
  const pubBad = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, calId), id: calId, confirm_publish: true },
    {
      store,
      revalidateFn: async () => ({ ok: true }),
      renderPngFn: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      publishXFn: async () => { publishCalls += 1; return { post_id: 'bad', post_url: 'https://x.com/KK_PhoneRental/status/1' }; }
    }
  );
  assert.equal(pubBad.httpStatus, 400);
  assert.equal(pubBad.body.error_code, 'CAPTION_EXCEEDS_X_LIMIT');
  assert.equal(pubBad.body.x_char_limit, 280);
  assert.equal(publishCalls, 0);

  // Promo item with 600 chars succeeds through schedule & approvePublish
  const promoSched = await Studio.handleAdminAction({ action: 'studioScheduleItem', expected_revision: viewed(store, promoId), id: promoId }, { store, now: new Date('2026-12-18T07:00:00Z') });
  assert.equal(promoSched.httpStatus, 200);
  const promoPub = await Studio.handleAdminAction(
    { action: 'studioApprovePublish', expected_revision: viewed(store, promoId), id: promoId, confirm_publish: true },
    {
      store,
      revalidateFn: async () => ({ ok: true }),
      renderPngFn: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      publishXFn: async () => { publishCalls += 1; return { ok: true, post_id: '777', post_url: 'https://x.com/KK_PhoneRental/status/777', media_attached: true }; }
    }
  );
  assert.equal(promoPub.httpStatus, 200);
  assert.equal(publishCalls, 1);
});

test('approval cannot authorize a replacement calendar even when a custom revalidator returns ok', async () => {
  const id = crypto.randomUUID();
  const approved = { event_id:'EVT-TEST', event_date:'2026-12-26', event_name:'Synthetic', venue:'Test Hall',
    date_display:'26/12', min_price:990, phones:2, lenses:1, open_packages:[{package_id:'T1',price:990}] };
  const {checkedCalendar}=require('../server/kk-telegram-growth-bot');
  assert.ok(checkedCalendar({caption_text:'Approved',meta:{card_type:'weekly_calendar',calendar_events:[approved]}},
    {ok:true,calendar_events:[approved]}).ok,'unchanged reviewed calendar must be eligible');
  for (const change of [{event_name:'Changed'},{event_date:'2026-12-28'},{venue:'Another venue'},
      {min_price:1000},{phones:1},{lenses:0},{open_packages:[]},{event_id:'EVT-OTHER'}]) {
    const store = makeMemoryStore([{ id, kind:'promo_x', status:'scheduled', scheduled_for:'2026-12-17T03:00:00.000Z',
      dedup_key:'promo:WEEKLY_CALENDAR:2026-12-17', caption_text:'Approved', event_name:'Calendar',
      meta:{card_type:'weekly_calendar', calendar_events:[approved]} }]);
    let effects = 0;
    const result = await Studio.handleAdminAction(
      { action:'studioApprovePublish', expected_revision:viewed(store,id), id, confirm_publish:true },
      {store, env:{}, now:new Date('2026-12-17T01:00:00Z'),
        revalidateFn:async()=>({ok:true, calendar_events:[{...approved,...change}]}),
        renderWeeklyPngFn:async()=>{effects++;return Buffer.from('test');}, publishXFn:async()=>{effects++;}}
    );
    assert.equal(result.body.conflict_code,'CALENDAR_REVIEW_REQUIRED');
    const row=await store.getById(id);
    assert.equal(row.status,'pending');
    assert.equal(row.scheduled_for,null);
    assert.equal(row.caption_text,'Approved');
    assert.deepEqual(row.meta.calendar_events,[approved]);
    assert.equal(effects,0);
  }
});
