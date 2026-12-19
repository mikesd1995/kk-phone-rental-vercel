// Source-only contract test in disposable PostgreSQL. The small adapter below translates
// the exact PostgREST filters and writes emitted by the real store into parameterized SQL.
// It does not contact hosted PostgREST or simulate LINE/Telegram deliveries.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Growth from '../server/kk-growth-store.js';
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const sql = name => readFile(new URL('../supabase/' + name + '.sql', import.meta.url), 'utf8');
const query = async (text, args=[]) => (await db.query(text, args)).rows;
const single = async (...a) => (await query(...a))[0];
let n = 0;
async function check(name, run) {
  try { await run(); console.log('ok ' + (++n) + ' - ' + name); }
  catch (err) {
    console.error('failed at ' + name + ' (' + (err.code || err.name) + ')');
    throw new Error('GROWTH_NATIVE_FAILED');
  }
}

const table = 'public.kk_growth_queue';
const allowed = new Set(['id','kind','status','meta','dedup_key','caption_text','event_name','min_price','lang',
  'queue_revision','scheduled_for','telegram_message_id','telegram_chat_id','error_message','updated_at','x_post_id','x_post_url']);
const column = k => { assert.ok(allowed.has(k)); return k; };
let lastDbCode;
async function bridge(url, options) {
  assert.equal(options.redirect, 'error');
  const { pathname, searchParams } = new URL(url);
  assert.equal(pathname, '/rest/v1/kk_growth_queue');
  const bind = [];
  const value = v => { bind.push(v); return '$' + bind.length; };
  const body = options.body ? JSON.parse(options.body) : null;
  const keys = body ? Object.keys(body).map(column) : [];
  let statement;
  if (options.method === 'POST') {
    assert.equal(searchParams.get('on_conflict'), 'dedup_key');
    assert.equal(options.headers.Prefer, 'resolution=ignore-duplicates,return=representation');
    statement = 'insert into ' + table + ' (' + keys.join(',') + ') values (' +
      keys.map(k => value(body[k])).join(',') + ') on conflict (dedup_key) do nothing returning *';
  } else {
    const where = [];
    for (const [k, filter] of searchParams) {
      if (k === 'limit') continue;
      const expr = k === 'meta->>executing_lock' ? "(meta->>'executing_lock')" : column(k);
      if (filter === 'is.null') where.push(expr + ' is null');
      else {
        assert.ok(filter.startsWith('eq.'));
        where.push(expr + ' = ' + value(filter.slice(3)));
      }
    }
    assert.ok(where.length);
    if (options.method === 'PATCH') {
      assert.equal(options.headers.Prefer, 'return=representation');
      for (const k of ['id','status','kind','queue_revision','updated_at','meta->>executing_lock']) assert.ok(searchParams.has(k));
      statement = 'update ' + table + ' set ' + keys.map(k => k + '=' + value(body[k])).join(',') +
        ' where ' + where.join(' and ') + ' returning *';
    } else {
      assert.equal(options.method, 'GET');
      statement = 'select * from ' + table + ' where ' + where.join(' and ') + ' limit 2';
    }
  }
  let rows;
  try {
    rows = await query('with written as (' + statement + ') select to_jsonb(written) as r from written', bind);
  } catch (err) {
    lastDbCode = err.code;
    return { ok: false, status: 409 };
  }
  return { ok: true, status: 200, text: async () => JSON.stringify(rows.map(x => x.r)) };
}
const store = () => Growth.createGrowthStore({ url: 'https://fixture.supabase.co', serviceKey: 'synthetic', fetchImpl: bridge });
const a = store(), b = store();
const draft = { kind:'promo_x', status:'pending', dedup_key:'promo:fixture', event_name:'Synthetic', caption_text:'draft', meta:{} };
let legacy, item, claim, winner, loser, old, second, pause;
const take = (s, row) => s.claimForExecution(row.id, ['pending','scheduled'], { lifecycle_state:'REVALIDATING' }, row);
try {
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
  await db.exec(await sql('migrations/20261209162000_kk_growth_studio_queue'));
  await db.exec(await sql('migrations/20261211153000_kk_growth_queue_state_hardening'));
  legacy = (await single("insert into public.kk_growth_queue(kind,dedup_key,event_name) values ('promo_x','promo:legacy','Legacy') returning id")).id;
  await check('additive version and least privilege catalog', async () => {
    await db.exec(await sql('kk_growth_fencing_v1'));
    const row = await single(await sql('kk_growth_fencing_catalog_verify'));
    assert.equal(Object.keys(row).length, 5);
    assert.ok(Object.values(row).every(v => v === true));
  });
  await check('no anonymous or signed-in client access to claims', async () => {
    for (const role of ['anon','authenticated']) {
      await db.exec('set role ' + role);
      for (const op of ['select * from ', 'delete from ']) await assert.rejects(query(op + table), { code: '42501' });
      await assert.rejects(query("update " + table + " set status='published'"), { code: '42501' });
      await db.exec('reset role');
    }
  });
  await db.exec('set role service_role');
  await check('legacy row remains inert until a conditional update, unknown pause fails closed', async () => {
    old = await a.getById(legacy);
    assert.equal(old.queue_revision, null);
    await assert.rejects(a.getPauseState(), { code:'GROWTH_PAUSE_UNVERIFIED' });
    await assert.rejects(take(a, old), { code:'GROWTH_STORE_HTTP_ERROR' });
    assert.equal(lastDbCode, 'P0001');
    await assert.rejects(a.setPauseState({ paused:false }), { code:'GROWTH_PAUSE_UNVERIFIED' });
    pause = await a.setPauseState({ paused:true });
    assert.equal(pause.paused, true);
    await assert.rejects(take(a, old), { code:'GROWTH_STORE_HTTP_ERROR' });
    assert.ok((await a.getPauseState()).paused);
  });
  await check('pause revision cannot resume over a newer hold', async () => {
    const newer = await b.setPauseState({ paused: true, actor: 'telegram:123' });
    assert.equal(newer.actor, 'telegram_owner');
    await assert.rejects(a.setPauseState({ paused:false, expectedRevision:pause.revision }), { code:'GROWTH_VERSION_CONFLICT' });
    assert.equal((await b.setPauseState({ paused: false, expectedRevision:newer.revision })).paused, false);
    const changed = await a.updateById(legacy, { caption_text:'versioned' }, old);
    assert.ok(changed.queue_revision);
    await assert.rejects(a.updateById(legacy, { caption_text:'late' }, old), { code:'GROWTH_VERSION_CONFLICT' });
  });
  await check('duplicate insert never rewrites a draft', async () => {
    item = await a.upsertItem(draft);
    await assert.rejects(b.upsertItem({...draft, caption_text:'duplicate'}), { code:'GROWTH_VERSION_CONFLICT' });
    assert.deepEqual(await b.getById(item.id), item);
  });
  await check('stale edit, stale claim and competing redraft fenced by PostgreSQL', async () => {
    second = await b.getById(item.id);
    const changed = await a.upsertItem({ ...draft, caption_text:'approved candidate' }, item);
    assert.notEqual(item.queue_revision, changed.queue_revision);
    assert.equal(await take(b, second), null);
    await assert.rejects(b.upsertItem(draft, second), { code:'GROWTH_VERSION_CONFLICT' });
    await assert.rejects(b.updateById(item.id, {status:'skipped'}, second), { code:'GROWTH_VERSION_CONFLICT' });
    item = changed;
  });
  await check('editing cancels a schedule and invalidates both old approvals', async () => {
    const editedMeta = { approval_binding:'old-card', schedule_binding:'old-schedule' };
    const scheduled = await a.updateById(item.id, { status:'scheduled', scheduled_for:'2027-01-03T12:00:00.000Z',
      meta:editedMeta, telegram_message_id:11 }, item);
    item = await a.updateById(item.id, { caption_text:'new caption' }, scheduled);
    assert.equal(item.status,'pending');
    assert.equal(item.scheduled_for,null);
    assert.equal(item.telegram_message_id,null);
    assert.equal(item.meta.approval_binding, undefined);
    assert.equal(item.meta.schedule_binding, undefined);
    assert.equal(await take(a, scheduled), null);
  });
  await check('two callers on one revision yield a single claim', async () => {
    const other = await b.getById(item.id);
    const results = await Promise.all([take(a,item),take(b,other)]);
    assert.equal(results.filter(Boolean).length,1);
    [winner, loser] = results[0] ? [a,b] : [b,a];
    claim = results.find(Boolean);
    await Growth.assertClaimCurrent(winner,claim);
  });
  await check('readers cannot finish another execution or reclaim it by age', async () => {
    const read = await loser.getById(item.id);
    assert.equal(await take(loser, read), null);
    await assert.rejects(loser.updateById(item.id,{ status:'published' },read), {code:'GROWTH_NOT_LOCK_OWNER'});
    await assert.rejects(winner.updateById(item.id,{},structuredClone(claim)), {code:'GROWTH_SNAPSHOT_REQUIRED'});
    await assert.rejects(query("update " + table + " set meta=jsonb_set(meta,'{executing_lock}',to_jsonb($1::text)) where id=$2",
      [randomUUID(),item.id]), {code:'P0001'});
    await assert.rejects(query("update " + table + " set meta='{}' where id=$1", [item.id]), {code:'P0001'});
  });
  await check('public fields, stale snapshots and another store cannot authorize dispatch or finalization', async () => {
    const read = await loser.getById(item.id);
    const fake = Object.assign(structuredClone(read), { _claim_lock_id: claim._claim_lock_id });
    for (const [store, row] of [[winner, fake], [loser, fake], [loser, claim], [loser, read]]) {
      await assert.rejects(Growth.assertClaimCurrent(store, row), {code:'GROWTH_NOT_LOCK_OWNER'});
      await assert.rejects(store.checkpointBuffer(row, null), {code:'GROWTH_NOT_LOCK_OWNER'});
    }
    const previous = claim.caption_text;
    claim.caption_text = 'drift';
    await assert.rejects(Growth.assertClaimCurrent(winner, claim), {code:'GROWTH_SNAPSHOT_REQUIRED'});
    claim.caption_text = previous;
    await Growth.assertClaimCurrent(winner,claim);
    for (const patch of ["status='published'", "caption_text='tampered'", "meta=meta || '{\"extra\":true}'::jsonb",
      "meta=meta || jsonb_build_object('executing_lock',null,'completed_lock',meta->>'executing_lock')",
      "meta=meta || jsonb_build_object('buffer_reconciliation_required',true,'buffer_post_id',null,'claim_proof',meta->>'claim_proof_hash')"]) {
      await assert.rejects(query("update " + table + " set " + patch + " where id=$1", [item.id]), {code:'P0001'});
    }
    assert.deepEqual(await winner.getById(item.id),claim);
  });
  await check('even a recognized proof cannot rewrite a locked row while retaining its lock', async () => {
    const row = await a.upsertItem({ ...draft, dedup_key:'promo:conditional' });
    const value = 'c'.repeat(64);
    await query("update " + table + " set meta=jsonb_build_object('executing_lock',gen_random_uuid()::text," +
      "'claim_proof_hash',encode(sha256(convert_to($2,'UTF8')),'hex')) where id=$1", [row.id,value]);
    const patch = "meta=meta || jsonb_build_object('claim_proof',$2::text,'buffer_reconciliation_required',true,'buffer_post_id',null)";
    for (const addition of [", status='published'",", caption_text='tampered'",", event_name='different'"]) {
      await assert.rejects(query("update " + table + " set " + patch + addition + " where id=$1", [row.id,value]), {code:'P0001'});
    }
    const held = await a.getById(row.id);
    assert.ok(!Object.hasOwn(held.meta, 'claim_proof'));
    assert.equal(held.status, 'pending');
    assert.equal(held.caption_text, draft.caption_text);
  });
  await check('an orphan Buffer hold cannot be reclaimed or overwritten by a legacy writer', async () => {
    const held = await single("insert into " + table + "(kind,dedup_key,event_name,meta) values " +
      "('promo_x','promo:orphan','Test','{\"buffer_reconciliation_required\":true}') returning id");
    const row = await a.getById(held.id);
    assert.ok(Growth.isHeld(row));
    assert.equal(await take(a,row), null);
    await assert.rejects(query("update " + table + " set meta='{}' where id=$1", [row.id]), {code:'P0001'});
  });
  await check('Buffer intent and receipt each advance exactly once and preserve the only owner', async () => {
    const row = await a.upsertItem({ ...draft, dedup_key:'promo:buffer' });
    const owner = await take(a,row);
    const v1 = owner.queue_revision;
    await assert.rejects(a.checkpointBuffer(owner,'receipt'), {code:'GROWTH_CHECKPOINT_INVALID'});
    await a.checkpointBuffer(owner,null);
    const v2 = owner.queue_revision;
    assert.notEqual(v2,v1);
    assert.equal(owner.meta.buffer_reconciliation_required,true);
    assert.equal(owner.meta.buffer_post_id,null);
    await assert.rejects(a.checkpointBuffer(owner,null), {code:'GROWTH_CHECKPOINT_INVALID'});
    await Growth.assertClaimCurrent(a,owner);
    await a.checkpointBuffer(owner,'receipt-1');
    assert.notEqual(v2,owner.queue_revision);
    assert.equal(owner.meta.buffer_post_id,'receipt-1');
    assert.equal(Object.hasOwn(owner.meta,'claim_proof'),false);
    await assert.rejects(a.checkpointBuffer(owner,'receipt-2'), {code:'GROWTH_CHECKPOINT_INVALID'});
    await assert.rejects(Growth.persist(a,owner,{status:'published',x_post_id:'12345',
      meta:{...owner.meta,executing_lock:null,buffer_reconciliation_required:false,buffer_post_id:'incorrect'}}),
      {code:'GROWTH_STORE_HTTP_ERROR'});
    const saved = await Growth.persist(a,owner,{status:'published',x_post_id:'12345',
      x_post_url:'https://x.com/KK_PhoneRental/status/12345',
      meta:{...owner.meta,executing_lock:null,buffer_reconciliation_required:false,lifecycle_state:'COMPLETED'}});
    assert.equal(saved.meta.buffer_post_id, 'receipt-1');
    assert.ok(!Object.hasOwn(saved.meta,'claim_proof_hash'));
    assert.deepEqual(await b.getById(saved.id),saved);
    await assert.rejects(Growth.assertClaimCurrent(a,owner),{code:'GROWTH_NOT_LOCK_OWNER'});
  });
  await check('a newer pause stops execution and an ambiguous result cannot be retried', async () => {
    const held = await loser.setPauseState({ paused:true });
    await assert.rejects(Growth.assertClaimCurrent(winner,claim), {code:'GROWTH_EXECUTION_PAUSED'});
    const failed = await Growth.markUnconfirmed(winner,claim,'PROVIDER_UNCONFIRMED');
    assert.ok(Growth.isHeld(failed));
    await assert.rejects(winner.updateById(item.id,{ status:'pending' },failed), {code:'GROWTH_NOT_LOCK_OWNER'});
    await assert.rejects(query("update " + table + " set status='pending' where id=$1",[item.id]), {code:'P0001'});
    await loser.setPauseState({paused:false,expectedRevision:held.revision});
  });
  await check('terminal receipt is irreversible and cannot be overwritten by notification errors', async () => {
    const current = await a.getById(legacy);
    const owner = await take(a,current);
    const done = await Growth.persist(a, owner, { status:'published', x_post_id:'12345',
      x_post_url:'https://x.com/KK_PhoneRental/status/12345', meta:{ ...owner.meta, executing_lock:null, lifecycle_state:'COMPLETED' } });
    assert.equal(done.status,'published');
    await assert.rejects(Growth.markUnconfirmed(a,owner,'LATE'), {code:'GROWTH_NOT_LOCK_OWNER'});
    await assert.rejects(query("update " + table + " set status='failed' where id=$1",[legacy]), {code:'P0001'});
    assert.deepEqual(await b.getById(legacy), done);
    await assert.rejects(query('delete from ' + table),{code:'42501'});
    await assert.rejects(query('truncate ' + table),{code:'42501'});
  });
  console.log(JSON.stringify({ passed:n, failed:0, skipped:0, live:false }, null, 2));
} finally { await db.close(); }
