'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveChannel, publishViaBuffer, createReceiptGuard } = require('../server/kk-buffer-publisher');
const { publishToX, checkXAuthStatus } = require('../server/kk-x-publisher');

const envFor = label => ({ BUFFER_API_KEY: 'mock-buffer-key-' + label });
const reply = data => ({ ok: true, status: 200, json: async () => data });
const data = value => reply({ data: value });
const channel = { id: 'kk-channel', name: 'KK_PhoneRental', service: 'twitter' };
const selected = { ...channel, organizationId: 'org' };

test('discovers the X channel across organizations, prefers KK and coalesces concurrent discovery', async () => {
  const env = envFor('discovery');
  const calls = [];
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'https://api.buffer.com');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer ' + env.BUFFER_API_KEY);
    assert.equal(init.headers['Content-Type'], 'application/json');
    const { query, variables } = JSON.parse(init.body);
    calls.push(query);
    if (query.includes('query Account')) return data({ account: { id: 'account', organizations: [{ id: 'other' }, { id: 'org' }] } });
    assert.match(query, /query Channels/);
    return data({ channels: variables.organizationId === 'org'
      ? [channel, { id: 'ig', name: 'KK', service: 'instagram' }]
      : [{ id: 'other-x', name: 'Other', service: 'x' }] });
  };
  const [first, second] = await Promise.all([resolveChannel({ env, fetchImpl }), resolveChannel({ env, fetchImpl })]);
  assert.deepEqual(first, selected);
  assert.deepEqual(second, selected);
  assert.deepEqual(await resolveChannel({ env, fetchImpl }), selected);
  assert.equal(calls.length, 3);
  assert.equal((await checkXAuthStatus({ env, fetchImpl })).provider, 'buffer');
  assert.equal(calls.length, 3);
});

test('default publisher uploads the exact rendered PNG and creates an immediate automatic post', async () => {
  const env = { ...envFor('publish'), BUFFER_X_CHANNEL_ID: channel.id };
  const pngBuffer = Buffer.from('mock rendered PNG');
  const calls = [];
  const hooks = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    assert.equal(init.headers.Authorization, 'Bearer ' + env.BUFFER_API_KEY);
    if (url === 'https://uploads.buffer.com/uploads') {
      assert.equal(init.headers['Tus-Resumable'], '1.0.0');
      assert.equal(init.headers['Upload-Length'], String(pngBuffer.length));
      assert.equal(init.headers['Content-Type'], 'application/offset+octet-stream');
      assert.match(init.headers['Upload-Metadata'], /organizationId b3Jn/);
      assert.deepEqual(init.body, pngBuffer);
      return reply({ id: 'asset', type: 'image', status: 'ready' });
    }
    assert.equal(url, 'https://api.buffer.com');
    const { query, variables } = JSON.parse(init.body);
    if (query.includes('query Channel(')) {
      assert.equal(variables.id, channel.id);
      return data({ channel: selected });
    }
    assert.match(query, /mutation CreatePost/);
    assert.deepEqual(variables.input, {
      text: 'โปรโมชั่น', channelId: channel.id, schedulingType: 'automatic', mode: 'shareNow',
      assets: [{ image: { id: 'asset' } }]
    });
    assert.deepEqual(hooks, ['dispatch']);
    return data({ createPost: { __typename: 'PostActionSuccess', post: {
      id: 'buffer-post', status: 'sent', externalLink: 'https://x.com/KK_PhoneRental/status/123'
    } } });
  };
  const result = await publishToX({ caption: 'โปรโมชั่น', pngBuffer, env, fetchImpl,
    onBufferDispatch: async () => hooks.push('dispatch'), onBufferReceipt: async id => hooks.push(id) });
  assert.deepEqual(hooks, ['dispatch', 'buffer-post']);
  assert.deepEqual(result, { ok: true, provider: 'buffer', buffer_post_id: 'buffer-post', post_id: '123',
    post_url: 'https://x.com/KK_PhoneRental/status/123', media_attached: true, media_fallback_reason: '' });
  assert.equal(calls.length, 3);
});

test('GraphQL errors are actionable, redacted and never invoke direct X fallback', async () => {
  const env = { ...envFor('graphql-error'), BUFFER_X_CHANNEL_ID: channel.id };
  const calls = [];
  await assert.rejects(publishToX({ caption: 'test', env, fetchImpl: async (url, init) => {
    calls.push(url);
    assert.equal(url, 'https://api.buffer.com');
    const { query } = JSON.parse(init.body);
    if (query.includes('query Channel(')) return data({ channel: selected });
    return reply({ errors: [{ message: 'Quota exceeded for ' + env.BUFFER_API_KEY }] });
  } }), err => {
    assert.equal(err.code, 'BUFFER_GRAPHQL_ERROR');
    assert.match(err.message, /Quota exceeded/);
    assert.ok(!err.message.includes(env.BUFFER_API_KEY));
    assert.equal(err.buffer_reconciliation_required, true);
    return true;
  });
  assert.equal(calls.length, 2);
});

test('sending is not published; bounded readback returns the real X ID', async () => {
  const env = { ...envFor('readback'), BUFFER_X_CHANNEL_ID: channel.id };
  const calls = [];
  const result = await publishViaBuffer({ caption: 'test', env, sleep: async () => {}, fetchImpl: async (url, init) => {
    const { query } = JSON.parse(init.body);
    calls.push(query);
    if (query.includes('query Channel(')) return data({ channel: selected });
    if (query.includes('mutation CreatePost')) return data({ createPost: { post: { id: 'buf', status: 'sending' } } });
    return data({ post: { id: 'buf', status: 'sent', externalLink: 'https://twitter.com/KK_PhoneRental/status/456' } });
  } });
  assert.equal(result.post_id, '456');
  assert.equal(calls.filter(q => q.includes('mutation CreatePost')).length, 1);
  assert.equal(calls.length, 3);
});

function syntheticGuard(env, save = () => {}, paused = false) {
  const lock = '11111111-1111-4111-8111-111111111111';
  const row = {id:'row', meta:{ executing_lock:lock }, _claim_lock_id:lock, status:'pending'};
  const store = {
    ownsClaim(value) { return value === row; },
    async getById() { return structuredClone(row); },
    async getPauseState() { return {paused}; },
    async checkpointBuffer(value, postId) {
      assert.equal(value, row);
      row.meta = { ...row.meta, buffer_reconciliation_required:true, buffer_post_id:postId };
      save(structuredClone(row));
      return row;
    }
  };
  return createReceiptGuard(store, row, env);
}

test('Buffer fences and rechecks a pause before dispatch and binds the final receipt', async () => {
  const env = envFor('guard');
  const held = syntheticGuard(env, () => {}, true);
  await assert.rejects(held.hooks.onBufferDispatch(), {code:'GROWTH_EXECUTION_PAUSED'});
  const checkpoints = [];
  const guard = syntheticGuard(env, row => checkpoints.push(row.meta.buffer_post_id));
  const good = {provider:'buffer', buffer_post_id:'buffer-1'};
  assert.equal(guard.matches(good),false);
  await guard.hooks.onBufferDispatch();
  await assert.rejects(guard.hooks.onBufferDispatch(), {code:'BUFFER_ALREADY_DISPATCHED'});
  await guard.hooks.onBufferReceipt('buffer-1');
  assert.deepEqual(checkpoints,[null,'buffer-1']);
  assert.equal(guard.matches(good),true);
  assert.equal(guard.matches({provider:'buffer',buffer_post_id:'buffer-2'}),false);
  assert.equal(guard.matches({provider:'x'}),false);
  await assert.rejects(guard.hooks.onBufferReceipt('buffer-2'), {code:'BUFFER_RECEIPT_INVALID'});
});

test('a lone wrong X account or mismatched override cannot receive an approved post', async () => {
  for (const override of [true,false]) {
    const env = envFor('wrong' + override);
    if (override) env.BUFFER_X_CHANNEL_ID = selected.id;
    const other = {...selected, name:'Different'};
    let dispatches = 0;
    await assert.rejects(publishViaBuffer({env, caption:'synthetic', onBufferDispatch:async()=>{dispatches++;},
      fetchImpl: async (url,init) => {
        const {query} = JSON.parse(init.body);
        if (query.includes('query Channel(')) return data({channel:other});
        if (query.includes('query Account')) return data({account:{organizations:[{id:'org'}]}});
        assert.match(query,/query Channels/);
        return data({channels:[other]});
      }}), {code:override?'BUFFER_ACCOUNT_MISMATCH':'BUFFER_CHANNEL_NOT_RESOLVED'});
    assert.equal(dispatches,0);
  }
});

test('unconfirmed delivery stays fenced and does not retry the mutation', async () => {
  const env = { ...envFor('pending'), BUFFER_X_CHANNEL_ID: channel.id };
  let saved;
  let mutations = 0;
  const guard = syntheticGuard(env, patch => { saved = patch; });
  await assert.rejects(publishViaBuffer({ caption: 'test', env, ...guard.hooks, sleep: async () => {}, fetchImpl: async (url, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes('query Channel(')) return data({ channel: selected });
    if (query.includes('mutation CreatePost')) {
      mutations++;
      assert.equal(saved.meta.buffer_reconciliation_required, true);
      return data({ createPost: { post: { id: 'buf', status: 'sending' } } });
    }
    return data({ post: { id: 'buf', status: 'sending' } });
  } }), err => {
    assert.equal(err.code, 'BUFFER_DELIVERY_UNCONFIRMED');
    assert.deepEqual(guard.failureMeta(err), { buffer_reconciliation_required: true, buffer_post_id: 'buf' });
    return true;
  });
  assert.equal(mutations, 1);
  assert.equal(saved.meta.buffer_post_id, 'buf');
});

test('typed mutation rejection is reported without fallback and releases the receipt fence', async () => {
  const env = { ...envFor('typed'), BUFFER_X_CHANNEL_ID: channel.id };
  const guard = syntheticGuard(env);
  await assert.rejects(publishViaBuffer({ caption: 'test', env, ...guard.hooks, fetchImpl: async (url, init) => {
    const { query } = JSON.parse(init.body);
    if (query.includes('query Channel(')) return data({ channel: selected });
    return data({ createPost: { __typename: 'InvalidInputError', message: 'Invalid caption' } });
  } }), err => {
    assert.equal(err.code, 'BUFFER_MUTATION_ERROR');
    assert.match(err.message, /Invalid caption/);
    assert.equal(guard.failureMeta(err).buffer_reconciliation_required, false);
    return true;
  });
});

test('media upload failure never publishes a text-only fallback', async () => {
  const env = { ...envFor('media'), BUFFER_X_CHANNEL_ID: channel.id };
  let calls = 0;
  await assert.rejects(publishToX({ caption: 'test', pngBuffer: Buffer.from('png'), env, fetchImpl: async (url, init) => {
    calls++;
    if (url === 'https://uploads.buffer.com/uploads') return { ok: false, status: 403 };
    assert.match(JSON.parse(init.body).query, /query Channel\(/);
    return data({ channel: selected });
  } }), err => err.code === 'BUFFER_HTTP_ERROR' && err.status === 403);
  assert.equal(calls, 2);
});


test('Standard Thai Canva poster renders lossless 1254×1254 by default and honors explicit width override', async () => {
  const { renderPromoCardPng } = require('../server/kk-promo-card-renderer');
  const options = { eventName: 'KK Test', eventDate: '18/12/2026', posterDataUri: '', templateStyle: 'canva', lang: 'th' };
  const png = await renderPromoCardPng({ ...options, env: envFor('square') });
  assert.equal(png.readUInt32BE(16), 1254);
  assert.equal(png.readUInt32BE(20), 1254);
  const defaultRes = await renderPromoCardPng({ ...options, env: {} });
  assert.equal(defaultRes.readUInt32BE(16), 1254);
  assert.equal(defaultRes.readUInt32BE(20), 1254);
  const explicit1024 = await renderPromoCardPng({ ...options, env: {}, width: 1024 });
  assert.equal(explicit1024.readUInt32BE(16), 1024);
  assert.equal(explicit1024.readUInt32BE(20), 1024);
});
