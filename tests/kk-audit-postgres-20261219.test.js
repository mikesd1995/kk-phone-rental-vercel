'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createMemoryStore } = require('../server/kk-inbox-store');
const { fileURLToPath } = require('node:url');
const sql = file => readFileSync(path.resolve(__dirname, '../supabase', file), 'utf8');
const migration = sql('migrations/20261217120000_audit_fencing_and_inbox_ordering.sql');
const inbox = sql('kk_inbox_v1.sql');
const message = (id, at, text) => ({
  message_id: id, external_message_id: id, external_user_id: 'synthetic-user',
  conversation_id: 'test-room', channel: 'line', received_at: at,
  text, message_type: text === 'new' ? 'image' : 'text', display_name: text
});
const recent = message('m-2', '2026-12-17T02:45:00.000Z', 'new');
const delayed = message('m-1', '2026-12-17T09:00:00.000+07:00', 'old');
const undated = message('m-3', null, 'unknown');

function verifyPreview(conversation) {
  assert.equal(conversation.last_message_text, 'new');
  assert.equal(conversation.last_message_type, 'image');
  assert.equal(new Date(conversation.last_message_at).toISOString(), recent.received_at);
  assert.equal(conversation.display_name, 'new');
  assert.equal(conversation.unread_count, 3);
}

test('the bootstrap and the upgrade install the same delayed-message trigger', () => {
  const trigger = src => src.slice(src.indexOf('create or replace function kk_private.keep_inbox_preview_order()'))
    .split('for each row execute function kk_private.keep_inbox_preview_order();')[0].replace(/\s+/g, ' ');
  for (const src of [inbox, migration]) {
    assert.match(src, /create or replace trigger kk_inbox_preview_order/);
    assert.match(src, /for each row execute function kk_private.keep_inbox_preview_order\(\);/);
  }
  assert.equal(trigger(inbox), trigger(migration));
  const list = src => src.match(/create or replace function public\.kk_inbox_list_messages\([^]*?\$\$;/)[0].replace(/\s+/g, ' ');
  assert.equal(list(inbox),list(migration));
});

test('the in-memory Inbox counts late messages exactly once without rewinding the preview', async () => {
  const store = createMemoryStore();
  for (const m of [recent, delayed, undated]) assert.equal((await store.persistInbound(m)).writes, 1);
  assert.equal((await store.persistInbound(delayed)).writes, 0);
  verifyPreview(store.listConversations()[0]);
  assert.deepEqual(store.listMessages('test-room',{limit:1}).map(m => m.text),['new']);
  assert.deepEqual(store.listMessages('test-room').map(m => m.text), ['unknown','old','new']);
});

// Optional local PostgreSQL acceptance. Zero-install CI still runs the guards above.
// Only the QA package on disk is used, never a database URL, cloud role or key.
const moduleUrl = process.env.PGLITE_MODULE;
if (moduleUrl) test('disposable PostgreSQL enforces lease ownership, immutable receipts and Inbox ordering', async t => {
  assert.match(moduleUrl, /^file:\/\//);
  const entry = fileURLToPath(moduleUrl);
  assert.equal(path.basename(entry), 'index.js');
  assert.equal(JSON.parse(readFileSync(path.join(path.dirname(entry), '../package.json'), 'utf8')).name, '@electric-sql/pglite');
  const { PGlite } = await import(moduleUrl);
  const db = new PGlite();
  const first = async (stmt, params = []) => (await db.query(stmt, params)).rows[0];
  const hash = '1'.repeat(64);
  const acquire = async id => {
    const row = await first("select * from kk_admin_lock_acquire('core-admin',$1,60)",[id]);
    assert.equal(row.acquired, true);
    return row.fencing_token;
  };
  const prepare = (id, token, digest = hash) => first("select * from kk_admin_receipt_prepare($1,'save',$2,$3)",[id,digest,token]);
  const commit = async (id, token, digest = hash, meta = {}) =>
    (await first('select kk_admin_receipt_commit($1,$2,$3,$4) as ok',[id,token,digest,JSON.stringify(meta)])).ok;
  const fail = async (id, token) => (await first("select kk_admin_receipt_fail($1,$2,'TEST') as ok",[id,token])).ok;
  const receipt = id => first('select *, updated_at::text as stamp from kk_admin_write_receipts where request_id=$1',[id]);
  const expire = () => db.exec("update kk_admin_write_locks set lease_until=clock_timestamp()-interval '1 second' where scope='core-admin'");
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    await t.test('a real PIN RPC remains locked across fresh admin modules, even with the correct PIN', async st => {
      const { randomUUID } = require('node:crypto');
      const config = {
        KK_ADMIN_PIN: randomUUID(), KK_ADMIN_SESSION_SECRET: randomUUID(),
        KK_ADMIN_PIN_RATE_STORE: 'supabase', KK_ADMIN_PIN_RATE_URL: 'https://local.supabase.co',
        KK_ADMIN_PIN_RATE_TOKEN: randomUUID()
      };
      const current = Object.keys(config).map(k => [k, process.env[k]]);
      st.after(() => {
        for (const [k, value] of current) {
          if (value === undefined) delete process.env[k]; else process.env[k] = value;
        }
      });
      Object.assign(process.env, config);
      const script = sql('kk_admin_pin_rate_limit_v1.sql');
      await db.exec(script);
      await db.exec(script);
      const permissions = await first(
        "select has_function_privilege('anon', $1, 'execute') as anon, " +
        "has_function_privilege('authenticated', $1, 'execute') as member, " +
        "has_function_privilege('service_role', $1, 'execute') as server",
        ['public.kk_admin_pin_attempt_v1(text,boolean,integer,integer,integer)']);
      assert.deepEqual(permissions, { anon: false, member: false, server: true });
      await db.exec('set role service_role');
      let calls = 0;
      st.mock.method(globalThis, 'fetch', async (url, init) => {
        calls++;
        assert.equal(url, config.KK_ADMIN_PIN_RATE_URL + '/rest/v1/rpc/kk_admin_pin_attempt_v1');
        const body = JSON.parse(init.body);
        const { p_key, p_matched, p_limit, p_window_ms, p_block_ms } = body;
        assert.match(p_key, /^kk:admin:pin:v1:[0-9a-f]{64}$/);
        const result = await first('select public.kk_admin_pin_attempt_v1($1,$2,$3,$4,$5) as wait',
          [p_key, p_matched, p_limit, p_window_ms, p_block_ms]);
        return Response.json(result.wait);
      });
      async function login(pin, ip = '192.0.2.1') {
        const file = require.resolve('../server/admin-session');
        const previous = require.cache[file];
        delete require.cache[file];
        const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end() {} };
        try {
          const admin = require(file);
          await admin.handleGate({ method: 'POST', headers: { 'x-vercel-forwarded-for': ip }, body: { pin } }, res, 'auth');
          assert.equal(admin._test.attempts.size, 0);
          return res;
        } finally {
          if (previous) require.cache[file] = previous; else delete require.cache[file];
        }
      }
      try {
        for (const status of [401, 401, 401, 401, 429]) assert.equal((await login('invalid')).statusCode, status);
        const blocked = await login(config.KK_ADMIN_PIN);
        assert.equal(blocked.statusCode, 429);
        assert.ok(Number(blocked.headers['retry-after']) > 0 && Number(blocked.headers['retry-after']) <= 900);
        assert.equal(blocked.headers['set-cookie'], undefined);
        assert.equal((await login(config.KK_ADMIN_PIN, '192.0.2.2')).statusCode, 200);
        assert.equal((await first('select count(*)::int as n from public.kk_admin_pin_rate_buckets')).n, 1);
        await db.exec("update public.kk_admin_pin_rate_buckets set blocked_until=clock_timestamp()-interval '1 second'");
        assert.equal((await login(config.KK_ADMIN_PIN)).statusCode, 200);
        assert.equal((await first('select count(*)::int as n from public.kk_admin_pin_rate_buckets')).n, 0);
        assert.equal(calls, 8);
      } finally {
        await db.exec('reset role');
      }
    });
    await t.test('Inbox-only project upgrades without creating a control plane', async () => {
      await db.exec(inbox);
      // Emulate the old installation before testing the upgrade.
      await db.exec('drop trigger kk_inbox_preview_order on kk_private.inbox_conversations; drop function kk_private.keep_inbox_preview_order(); drop function public.kk_inbox_list_messages(text,integer)');
      await db.exec(migration);
      assert.equal((await first("select to_regclass('public.kk_admin_write_receipts') as tbl")).tbl, null);
      await db.exec('set role service_role');
      const insert = m => first('select * from kk_inbox_persist_inbound($1)', [JSON.stringify(m)]);
      for (const m of [recent,delayed,undated]) assert.deepEqual(await insert(m), {duplicate:false,writes:1});
      assert.deepEqual(await insert(delayed), {duplicate:true,writes:0});
      const list = async limit => (await first("select public.kk_inbox_list_messages('test-room',$1) as messages", [limit])).messages;
      assert.deepEqual((await list(1)).map(m=>m.body_text),['new']);
      assert.deepEqual((await list(3)).map(m=>m.body_text),['unknown','old','new']);
      assert.equal((await first("select has_function_privilege('anon','public.kk_inbox_list_messages(text,integer)','execute') as allowed")).allowed,false);
      await db.exec('reset role');
      verifyPreview(await first('select * from kk_private.inbox_conversations'));
      assert.equal((await first('select count(*)::int as n from kk_private.inbox_messages')).n, 3);
      assert.equal((await first('select count(*)::int as n from kk_private.inbox_audit')).n, 3);
      await db.exec("update kk_private.inbox_conversations set last_message_at='2026-12-17T04:00Z', last_message_text='newer'");
      assert.equal((await first('select last_message_text from kk_private.inbox_conversations')).last_message_text,'newer');
    });
    await t.test('control-only and combined installs can be repeated without losing state or opening RPC access', async () => {
      await db.exec(sql('migrations/20260922130544_admin_write_lock_idempotency_v1.sql'));
      await db.exec(sql('migrations/20260922130806_admin_write_lock_acquire_qualified_v1.sql'));
      await db.exec(sql('migrations/20260922130931_admin_write_lock_single_row_return_v1.sql'));
      await db.exec('alter schema kk_private rename to isolated_inbox');
      await db.exec(migration);
      await db.exec('alter schema isolated_inbox rename to kk_private');
      await db.exec(migration);
      await db.exec(migration);
      for (const fn of ['kk_admin_receipt_prepare(text,text,text,bigint)','kk_admin_receipt_commit(text,bigint,text,jsonb)','kk_admin_receipt_fail(text,bigint,text)']) {
        for (const role of ['anon','authenticated','service_role']) {
          const row = await first("select has_function_privilege($1::name,$2::text,'EXECUTE') as ok", [role,fn]);
          assert.equal(row.ok, role === 'service_role');
        }
      }
      assert.equal((await first('select last_message_text from kk_private.inbox_conversations')).last_message_text,'newer');
    });
    await db.exec('set role service_role');
    await t.test('only the active holder can prepare and commit. Replaying cannot replace the result or timestamp', async () => {
      const id = 'case-001', token = await acquire(id);
      for (const wrong of [0,null,token+1]) assert.equal((await prepare(id,wrong)).conflict, true);
      assert.equal((await prepare('case-002',token)).conflict,true);
      assert.equal(await receipt(id),undefined);
      assert.deepEqual(await prepare(id,token),{receipt_state:'PREPARED',created:true,conflict:false});
      assert.equal((await prepare(id,token)).created,false);
      assert.equal((await prepare(id,token,'b'.repeat(64))).conflict,true);
      assert.equal(await commit(id,token+1),false);
      assert.equal(await fail(id,token+1),false);
      assert.equal(await commit(id,token,hash,{row_number:4}),true);
      const original=await receipt(id);
      assert.equal(original.state,'COMMITTED');
      assert.equal(await commit(id,token,hash,{row_number:4}),true);
      assert.equal(await commit(id,token,hash,{row_number:5}),false);
      assert.equal(await commit(id,token,'b'.repeat(64),{row_number:4}),false);
      assert.equal(await fail(id,token),false);
      assert.deepEqual(await receipt(id),original);
    });
    await t.test('an expired or superseded lease cannot commit, fail or reclaim PREPARED', async () => {
      await expire();
      const id='case-003', token=await acquire(id);
      assert.equal((await prepare(id,token)).created,true);
      await expire();
      assert.equal(await commit(id,token),false);
      assert.equal(await fail(id,token),false);
      const fresh=await acquire(id);
      assert.ok(fresh>token);
      assert.equal((await prepare(id,fresh)).conflict,true);
      for(const f of [token,fresh]){
        assert.equal(await commit(id,f),false);
        assert.equal(await fail(id,f),false);
      }
      assert.equal((await receipt(id)).state,'PREPARED');
    });
    await t.test('a failure is terminal and cannot be committed later', async () => {
      await expire();
      const id='case-004', token=await acquire(id);
      assert.equal((await prepare(id,token)).created,true);
      assert.equal(await fail(id,token),true);
      assert.equal(await commit(id,token),false);
      assert.equal((await receipt(id)).state,'FAILED');
    });
  } finally {
    await db.close();
  }
});
