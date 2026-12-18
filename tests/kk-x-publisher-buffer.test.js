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
      if (payload.query.includes('query Account')) {
        return jsonRes({
          data: {
            account: {
              id: 'acc_1',
              organizations: [{ id: 'org_kk_123', name: 'KK Phone Rental' }]
            }
          }
        });
      }
      if (payload.query.includes('query Channels')) {
        return jsonRes({
          data: {
            channels: [
              { id: 'ch_ig_1', name: 'kk_ig', displayName: 'KK IG', service: 'instagram' },
              { id: 'ch_x_999', name: '@KK_PhoneRental', displayName: 'KK Phone Rental', service: 'twitter' }
            ]
          }
        });
      }
      if (payload.query.includes('mutation CreatePost')) {
        assert.deepEqual(payload.variables.input, { text: 'Test KK Promo Caption', channelId: 'ch_x_999', schedulingType: 'automatic', mode: 'shareNow', assets: [{ image: { id: 'asset_png_777' } }] });
        return jsonRes({
          data: {
            createPost: {
              post: {
                id: 'buf_post_001',
                text: payload.variables.input.text,
                status: 'sent',
                externalLink: 'https://x.com/KK_PhoneRental/status/123',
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
  assert.equal(res1.post_id, '123');
  assert.equal(res1.buffer_post_id, 'buf_post_001');
  assert.equal(res1.post_url, 'https://x.com/KK_PhoneRental/status/123');
  assert.equal(res1.media_attached, true);
  assert.equal(calls.length, 4); // account + channels + tus upload + createPost

  // Second call should reuse cached channel (0 discovery queries -> only upload + createPost)
  const res2 = await XPublisher.publishToX({ caption: 'Test KK Promo Caption', pngBuffer, env, fetchImpl });
  assert.equal(res2.ok, true);
  assert.equal(calls.length, 6);
});

test('publishToX via Buffer rejects media upload failure without publishing an incomplete card', async () => {
  XPublisher._clearTokenCache();
  let mutations = 0;
  const fetchImpl = async (url, init = {}) => {
    if (url === 'https://uploads.buffer.com/uploads') return jsonRes({ error: 'Missing assets:write scope' }, 403);
    const payload = JSON.parse(init.body);
    if (payload.query.includes('query Account')) return jsonRes({ data: { account: { organizations: [{ id: 'org_1' }] } } });
    if (payload.query.includes('query Channels')) return jsonRes({ data: { channels: [{ id: 'ch_x_1', name: 'KK_PhoneRental', service: 'twitter' }] } });
    mutations++;
    throw new Error('Unexpected publish attempt');
  };
  await assert.rejects(XPublisher.publishToX({ caption: 'Must not send without media', pngBuffer: Buffer.from('fake-png'), env: { BUFFER_API_KEY: 'buf_key_no_media_scope' }, fetchImpl }), err => err.code === 'BUFFER_HTTP_ERROR' && err.status === 403);
  assert.equal(mutations, 0);
});

test('checkXAuthStatus returns Buffer X channel info when BUFFER_API_KEY is set', async () => {
  XPublisher._clearTokenCache();
  const fetchImpl = async (url, init = {}) => {
    const payload = JSON.parse(init.body);
    if (payload.query.includes('query Account')) {
      return jsonRes({ data: { account: { id: 'acc_1', organizations: [{ id: 'org_1', name: 'KK' }] } } });
    }
    return jsonRes({ data: { channels: [{ id: 'ch_x_555', name: '@KK_PhoneRental', displayName: 'KK Phone Rental', service: 'twitter' }] } });
  };

  const status = await XPublisher.checkXAuthStatus({
    env: { KK_BUFFER_API_KEY: 'buf_key_status' },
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
    if (payload.query.includes('query Account')) {
      return jsonRes({ data: { account: { id: 'acc_1', organizations: [{ id: 'org_1', name: 'KK' }] } } });
    }
    if (payload.query.includes('query Channels')) {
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
    /Buffer createPost: Channel disconnected/
  );
});

test('buildPromoCaption matches 18_X_Post_Queue 4-block Gold-Standard template (short domain, artist hook/CTA, 3-5 hashtags, <= 1024 chars)', () => {
  const disturbed = {
    event_id: 'EVT-20270516-DISTURBED-THE-SICKNESS-THE-G',
    event_name: 'Disturbed - The Sickness & the Greatest Hits',
    event_date: '2027-05-16',
    venue: 'ยูโอบี ไลฟ์, เอ็มสเฟียร์',
    min_price: 890,
    open_packages: [
      { model_group: 'VIVO_X300_PRO', lens_group: 'NONE', price: 590, available_count: 1 },
      { model_group: 'VIVO_X500_PRO_MAX', lens_group: 'NONE', price: 890, available_count: 1 },
      { model_group: 'VIVO_X500_PRO_MAX', lens_group: 'LENS_200MM', price: 1090, available_count: 1 },
      { model_group: 'VIVO_X500_PRO_MAX', lens_group: 'LENS_400MM', price: 1390, available_count: 1 }
    ]
  };
  const th0 = XPublisher.buildPromoCaption(disturbed, { lang: 'th', variantIndex: 0 });
  const th1 = XPublisher.buildPromoCaption(disturbed, { lang: 'th', variantIndex: 1 });
  const en0 = XPublisher.buildPromoCaption(disturbed, { lang: 'en', variantIndex: 0 });

  assert.notEqual(th0, th1);
  assert.equal(th0.split('\n\n').length, 4);
  assert.equal(en0.split('\n\n').length, 4);
  assert.ok(th0.length <= 1024, `Expected <= 1024 chars, got ${th0.length}`);
  assert.doesNotMatch(th0, /X300/i);
  assert.doesNotMatch(th0, /\/event\/EVT-/);
  assert.match(th0, /kk-phone-rental\.vercel\.app/);
  assert.match(th0, /📱 KK Phone Rental \| #เช่ามือถือ/);
  assert.match(th0, /✨ งาน #DisturbedInBKK/);
  const tailHashtags = (th0.split('\n\n')[3] || '').match(/#[^\s#]+/g) || [];
  assert.ok(tailHashtags.length >= 3 && tailHashtags.length <= 5, `Expected 3-5 anti-spam tail hashtags, got ${tailHashtags.length}`);
  assert.match(th0, /16 พ\.ค\. ✅ ว่าง/);
  assert.match(th0, /vivo X500 Pro Max 890฿/);
  assert.match(th0, /\+200mm 1,090฿ \| \+400mm 1,390฿/);
  assert.match(th0, /Disturbed/);
  assert.match(th0, /💙 ฟอล X ร้าน ฟรีประกันเครื่องและไม่มีมัดจำ/);
  assert.match(th0, /📱 รับ–คืนมือถือหน้างาน พร้อมสอนใช้งาน/);
  assert.match(th0, /☁️ Google Drive ฟรี 30 วัน/);
  assert.match(th0, /🎁 ลูกค้าใหม่ลด40 \/ ลูกค้าเก่ามีรีวิวลด100/);
  assert.match(th0, /#Disturbed\b/);
  assert.match(th0, /#UOBLIVE\b/);
  assert.match(th0, /#EMSPHERE\b/);
  assert.doesNotMatch(th0, /#เช่ามือถือคอนเสิร์ต/);
});
