'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const XPublisher = require('../server/kk-x-publisher');

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; }
  };
}

test('publishToX via Buffer auto-discovers X channelId, uploads PNG via tus, publishes shareNow, and caches channel', async () => {
  XPublisher._clearTokenCache();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === 'https://api.buffer.com') {
      const payload = JSON.parse(init.body);
      if (payload.query.includes('GetBufferAccount')) {
        return jsonRes({
          data: {
            account: {
              id: 'acc_1',
              organizations: [{ id: 'org_kk_123', name: 'KK Phone Rental' }]
            }
          }
        });
      }
      if (payload.query.includes('GetBufferChannels')) {
        return jsonRes({
          data: {
            channels: [
              { id: 'ch_ig_1', name: 'kk_ig', displayName: 'KK IG', service: 'instagram' },
              { id: 'ch_x_999', name: '@KK_PhoneRental', displayName: 'KK Phone Rental', service: 'twitter' }
            ]
          }
        });
      }
      if (payload.query.includes('CreateBufferPost')) {
        assert.equal(payload.variables.text, 'Test KK Promo Caption');
        assert.match(payload.query, /channelId:\s*"ch_x_999"/);
        assert.match(payload.query, /schedulingType:\s*automatic/);
        assert.match(payload.query, /mode:\s*shareNow/);
        assert.match(payload.query, /assets:\s*\[\{\s*image:\s*\{\s*id:\s*"asset_png_777"\s*\}\s*\}\]/);
        return jsonRes({
          data: {
            createPost: {
              post: {
                id: 'buf_post_001',
                text: payload.variables.text,
                status: 'sent',
                assets: [{ id: 'asset_png_777', mimeType: 'image/png' }]
              }
            }
          }
        });
      }
    }
    if (url === 'https://uploads.buffer.com/uploads') {
      assert.equal(init.headers['Tus-Resumable'], '1.0.0');
      assert.equal(init.headers['Content-Type'], 'application/offset+octet-stream');
      assert.equal(init.headers['Upload-Length'], '8');
      const expectedOrgB64 = Buffer.from('org_kk_123', 'utf8').toString('base64');
      assert.ok(init.headers['Upload-Metadata'].includes(`organizationId ${expectedOrgB64}`));
      return jsonRes({ id: 'asset_png_777', type: 'image', status: 'ready' }, 201);
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const env = { BUFFER_API_KEY: 'buf_test_secret_key' };
  const pngBuffer = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const res1 = await XPublisher.publishToX({ caption: 'Test KK Promo Caption', pngBuffer, env, fetchImpl });
  assert.equal(res1.ok, true);
  assert.equal(res1.provider, 'buffer');
  assert.equal(res1.post_id, 'buf_post_001');
  assert.equal(res1.post_url, 'https://x.com/KK_PhoneRental');
  assert.equal(res1.media_attached, true);
  assert.equal(res1.channel_id, 'ch_x_999');
  assert.equal(calls.length, 4); // account + channels + tus upload + createPost

  // Second call should reuse cached channel (0 discovery queries -> only upload + createPost)
  const res2 = await XPublisher.publishToX({ caption: 'Test KK Promo Caption', pngBuffer, env, fetchImpl });
  assert.equal(res2.ok, true);
  assert.equal(calls.length, 6);
});

test('publishToX via Buffer gracefully falls back to text-only if media upload returns 403', async () => {
  XPublisher._clearTokenCache();
  const fetchImpl = async (url, init = {}) => {
    if (url === 'https://api.buffer.com') {
      const payload = JSON.parse(init.body);
      if (payload.query.includes('GetBufferAccount')) {
        return jsonRes({ data: { account: { id: 'acc_1', organizations: [{ id: 'org_1', name: 'KK' }] } } });
      }
      if (payload.query.includes('GetBufferChannels')) {
        return jsonRes({ data: { channels: [{ id: 'ch_x_1', name: 'KK_PhoneRental', service: 'twitter' }] } });
      }
      if (payload.query.includes('CreateBufferPost')) {
        assert.ok(!payload.query.includes('assets:'));
        return jsonRes({ data: { createPost: { post: { id: 'buf_post_text_only', text: payload.variables.text, status: 'sent' } } } });
      }
    }
    if (url === 'https://uploads.buffer.com/uploads') {
      return jsonRes({ error: 'Missing assets:write scope' }, 403);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await XPublisher.publishToX({
    caption: 'Fallback text post',
    pngBuffer: Buffer.from('fake-png'),
    env: { BUFFER_API_KEY: 'buf_key_no_media_scope' },
    fetchImpl
  });
  assert.equal(res.ok, true);
  assert.equal(res.media_attached, false);
  assert.match(res.media_fallback_reason, /assets:write/);
});

test('checkXAuthStatus returns Buffer X channel info when BUFFER_API_KEY is set', async () => {
  XPublisher._clearTokenCache();
  const fetchImpl = async (url, init = {}) => {
    const payload = JSON.parse(init.body);
    if (payload.query.includes('GetBufferAccount')) {
      return jsonRes({ data: { account: { id: 'acc_1', organizations: [{ id: 'org_1', name: 'KK' }] } } });
    }
    return jsonRes({ data: { channels: [{ id: 'ch_x_555', name: '@KK_PhoneRental', displayName: 'KK Phone Rental', service: 'twitter' }] } });
  };

  const status = await XPublisher.checkXAuthStatus({
    env: { BUFFER_API_KEY: 'buf_key_status' },
    fetchImpl
  });
  assert.equal(status.ok, true);
  assert.equal(status.provider, 'buffer');
  assert.equal(status.username, 'KK_PhoneRental');
  assert.equal(status.channel_id, 'ch_x_555');
});

test('publishToX via Buffer surfaces MutationError clearly', async () => {
  XPublisher._clearTokenCache();
  const fetchImpl = async (url, init = {}) => {
    const payload = JSON.parse(init.body);
    if (payload.query.includes('GetBufferAccount')) {
      return jsonRes({ data: { account: { id: 'acc_1', organizations: [{ id: 'org_1', name: 'KK' }] } } });
    }
    if (payload.query.includes('GetBufferChannels')) {
      return jsonRes({ data: { channels: [{ id: 'ch_x_1', name: 'KK_PhoneRental', service: 'twitter' }] } });
    }
    return jsonRes({ data: { createPost: { message: 'Channel disconnected' } } });
  };

  await assert.rejects(
    () => XPublisher.publishToX({
      caption: 'Will fail',
      env: { BUFFER_API_KEY: 'buf_key_err' },
      fetchImpl
    }),
    /Buffer publish failed: Channel disconnected/
  );
});
