'use strict';

// Buffer's current media API accepts the actual rendered PNG via a one-request tus upload.
// No public Drive permissions, additional dependencies, or X API requests are needed.
const { createHash } = require('node:crypto');
const GRAPHQL = 'https://api.buffer.com';
const UPLOAD = 'https://uploads.buffer.com/uploads';
const POST_FIELDS = 'id status externalLink error { message }';
let channelCache;
const text = value => String(value ?? '').trim();
const bufferKey = (env = process.env) => text(env.BUFFER_API_KEY || env.KK_BUFFER_API_KEY);
const bufferOverride = (env = process.env) => text(env.BUFFER_X_CHANNEL_ID || env.KK_BUFFER_X_CHANNEL_ID);
const isBufferConfigured = (env = process.env) => Boolean(bufferKey(env));
function clearChannelCache() { channelCache = undefined; }

function failure(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function safeMessage(message, env) {
  let value = text(message);
  for (const [name, secret] of Object.entries(env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name) && typeof secret === 'string' && secret.length >= 4) {
      value = value.split(secret).join('[redacted]');
    }
  }
  return value.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]').slice(0, 160);
}

async function request(url, init, { env, fetchImpl }, operation) {
  let res;
  let body;
  try {
    res = await fetchImpl(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { ...init.headers, Authorization: 'Bearer ' + bufferKey(env) }
    });
    if (res.ok) body = await res.json();
  } catch (_) {
    throw failure('BUFFER_RESPONSE_UNCONFIRMED', 'Buffer ' + operation + ': request or response unavailable');
  }
  if (!res.ok) {
    throw failure('BUFFER_HTTP_ERROR', 'Buffer ' + operation + ': HTTP ' + res.status, { status: res.status });
  }
  return body;
}

async function graphql(operation, query, variables, context) {
  const body = await request(GRAPHQL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables })
  }, context, operation);
  if (body && Array.isArray(body.errors) && body.errors.length) {
    throw failure('BUFFER_GRAPHQL_ERROR', 'Buffer ' + operation + ': ' +
      safeMessage(body.errors.map(error => error.message).join('; '), context.env));
  }
  if (!body || !body.data) {
    throw failure('BUFFER_RESPONSE_UNCONFIRMED', 'Buffer ' + operation + ': missing data');
  }
  return body.data;
}

async function discoverChannel(context, override) {
  if (override) {
    // A media upload also needs the organization that owns the explicitly selected channel.
    const data = await graphql('channel', 'query Channel($id: ChannelId!) { channel(input: { id: $id }) { id name service organizationId } }', { id: override }, context);
    const channel = data.channel;
    if (!channel || !/^(twitter|x)$/i.test(channel.service) || !channel.organizationId || channel.id !== override) {
      throw failure('BUFFER_CHANNEL_INVALID', 'BUFFER_X_CHANNEL_ID must identify an X channel');
    }
    if (text(channel.name).replace(/^@/, '').toLowerCase() !== 'kk_phonerental') {
      throw failure('BUFFER_ACCOUNT_MISMATCH', 'Selected channel is not the approved X account');
    }
    return channel;
  }
  const data = await graphql('account', 'query Account { account { id organizations { id } } }', {}, context);
  const organizations = data.account && data.account.organizations;
  const channels = [];
  for (const org of organizations || []) {
    const result = await graphql('channels', 'query Channels($organizationId: OrganizationId!) { channels(input: { organizationId: $organizationId }) { id name service } }', { organizationId: org.id }, context);
    for (const channel of result.channels || []) {
      if (channel.id && /^(twitter|x)$/i.test(channel.service)) channels.push({ ...channel, organizationId: org.id });
    }
  }
  const preferred = channels.filter(channel => text(channel.name).replace(/^@/, '').toLowerCase() === 'kk_phonerental');
  if (preferred.length === 1) return preferred[0];
  throw failure('BUFFER_CHANNEL_NOT_RESOLVED', channels.length
    ? 'Cannot identify exactly one KK X channel'
    : 'No X channel connected to Buffer');
}

async function resolveChannel({ env = process.env, fetchImpl = fetch } = {}) {
  if (!isBufferConfigured(env)) throw failure('BUFFER_NOT_CONFIGURED', 'Buffer API key is not configured');
  const override = bufferOverride(env);
  const cacheKey = createHash('sha256').update(bufferKey(env)).update('\0' + override).digest('hex');
  if (channelCache && channelCache.key === cacheKey) return channelCache.promise;
  const entry = { key: cacheKey, promise: discoverChannel({ env, fetchImpl }, override) };
  channelCache = entry;
  try {
    return await entry.promise;
  } catch (error) {
    if (channelCache === entry) channelCache = undefined;
    throw error;
  }
}

async function uploadPng(pngBuffer, organizationId, context) {
  const encode = value => Buffer.from(value, 'utf8').toString('base64');
  const asset = await request(UPLOAD, {
    method: 'POST',
    headers: {
      'Tus-Resumable': '1.0.0',
      'Content-Type': 'application/offset+octet-stream',
      'Upload-Length': String(pngBuffer.length),
      'Upload-Metadata': 'filename ' + encode('kk-promo-card.png') + ',organizationId ' + encode(organizationId)
    },
    body: pngBuffer
  }, context, 'upload');
  if (!asset || !asset.id || asset.type !== 'image' || asset.status !== 'ready') {
    throw failure('BUFFER_MEDIA_NOT_READY', 'Buffer image upload did not return a ready asset; post was not submitted');
  }
  return asset.id;
}

function confirmedPost(post, assetId, channel) {
  if (!post || post.status !== 'sent') return null;
  const match = /^https:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([a-z0-9_]+|i\/web)\/status\/(\d+)(?:[/?#].*)?$/i.exec(text(post.externalLink));
  if (!match) return null;
  const handle = text(channel.name).replace(/^@/, '');
  if (handle.toLowerCase() !== 'kk_phonerental' || match[1].toLowerCase() !== handle.toLowerCase() ||
      !/^[1-9]\d{0,19}$/.test(match[2])) return null;
  return {
    ok: true, provider: 'buffer', buffer_post_id: post.id,
    post_id: match[2], post_url: 'https://x.com/KK_PhoneRental/status/' + match[2],
    media_attached: Boolean(assetId), media_fallback_reason: ''
  };
}

async function publishViaBuffer({ caption, pngBuffer, env = process.env, fetchImpl = fetch,
  onBufferDispatch, onBufferReceipt, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const context = { env, fetchImpl };
  const channel = await resolveChannel(context);
  const assetId = Buffer.isBuffer(pngBuffer) && pngBuffer.length
    ? await uploadPng(pngBuffer, channel.organizationId, context) : null;
  const input = { text: caption, channelId: channel.id, schedulingType: 'automatic', mode: 'shareNow',
    assets: assetId ? [{ image: { id: assetId } }] : [] };
  if (onBufferDispatch) await onBufferDispatch();
  let postId = '';
  try {
    const data = await graphql('createPost',
      'mutation CreatePost($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { ' +
      POST_FIELDS + ' } } ... on MutationError { message } } }', { input }, context);
    const result = data.createPost;
    if (result && result.message && !result.post) {
      throw failure('BUFFER_MUTATION_ERROR', 'Buffer createPost: ' + safeMessage(result.message, env), { buffer_definitive_failure: true });
    }
    let post = result && result.post;
    postId = text(post && post.id);
    if (!postId) throw failure('BUFFER_RESPONSE_UNCONFIRMED', 'Buffer createPost: missing post receipt');
    if (onBufferReceipt) await onBufferReceipt(postId);
    // shareNow may return sending. At most two readbacks, never retry createPost.
    for (let attempt = 0; attempt <= 2; attempt++) {
      if (post && post.status === 'error') {
        throw failure('BUFFER_DELIVERY_FAILED', 'Buffer delivery: ' + safeMessage(post.error && post.error.message || 'publishing failed', env));
      }
      const receipt = confirmedPost(post, assetId, channel);
      if (receipt) return receipt;
      if (attempt === 2) break;
      await sleep(1500 * (attempt + 1));
      const read = await graphql('post', 'query Post($id: PostId!) { post(input: { id: $id }) { ' + POST_FIELDS + ' } }', { id: postId }, context);
      post = read.post;
      if (!post || post.id !== postId) break;
    }
    throw failure('BUFFER_DELIVERY_UNCONFIRMED', 'Buffer accepted post but X delivery is not confirmed; check Buffer before retrying');
  } catch (error) {
    if (error.buffer_definitive_failure) throw error;
    // Even a timed-out mutation may have taken effect. Never fall back or blindly retry.
    throw failure(error.code || 'BUFFER_DELIVERY_UNCONFIRMED',
      safeMessage(error.message, env) + '; reconcile in Buffer before retrying',
      { buffer_reconciliation_required: true, buffer_post_id: postId || null });
  }
}

// The queue provides the only CAS writer. No upload receipt or timeout
// releases a claim by age. A new dispatch must still own the updated row.
function createReceiptGuard(store, claimed, env) {
  const useBuffer = isBufferConfigured(env);
  let dispatched = false;
  let postId = null;
  async function persistFence() {
    const saved = await store.checkpointBuffer(claimed, postId);
    if (saved !== claimed || saved.meta.buffer_reconciliation_required !== true || saved.meta.buffer_post_id !== postId) {
      throw failure('BUFFER_FENCE_WRITE_FAILED', 'Could not persist Buffer receipt fence');
    }
  }
  return {
    hooks: useBuffer ? {
      async onBufferDispatch() {
        if (dispatched) throw failure('BUFFER_ALREADY_DISPATCHED', 'Cannot dispatch twice');
        dispatched = true;
        await persistFence();
        await require('./kk-growth-store').assertClaimCurrent(store, claimed);
      },
      async onBufferReceipt(id) {
        if (!dispatched || postId !== null || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
          throw failure('BUFFER_RECEIPT_INVALID', 'Missing or conflicting Buffer receipt');
        }
        postId = id;
        await persistFence();
      }
    } : {
      async onXDispatch() {
        // A token refresh may delay the request. Recheck ownership before each attempt.
        await require('./kk-growth-store').assertClaimCurrent(store, claimed);
        dispatched = true;
      }
    },
    matches(pub) {
      if (!useBuffer) return pub?.provider !== 'buffer';
      return dispatched && Boolean(postId) && pub?.provider === 'buffer' &&
        pub.buffer_post_id === postId && postId === claimed.meta.buffer_post_id;
    },
    failureMeta(error) {
      if (!dispatched) return {};
      if (!useBuffer) return { x_reconciliation_required: true };
      return {
        buffer_reconciliation_required: error?.buffer_definitive_failure !== true || postId !== null,
        buffer_post_id: postId
      };
    },
    successMeta(pub) {
      return pub.provider === 'buffer' ? {
        buffer_reconciliation_required: false,
        buffer_post_id: pub.buffer_post_id
      } : {};
    }
  };
}

module.exports = { resolveChannel, publishViaBuffer, createReceiptGuard, isBufferConfigured, clearChannelCache };
