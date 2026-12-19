'use strict';

// Direct X (@KK_PhoneRental) Publisher + Caption Generator + Bangkok Prime Time Scheduler.
// Uses existing OAuth 2.0 env tokens (KK_X_CLIENT_ID / SECRET / USER_ACCESS_TOKEN / REFRESH_TOKEN).

const XOAuth = require('./kk-x-oauth');
const BufferPublisher = require('./kk-buffer-publisher');
const XTokenStore = require('./kk-x-token-store');
const FleetSunset = require('./kk-fleet-sunset-guard');
const { formatShortDayMonth, normalizeDateKey } = require('./kk-bangkok-date-utils');

const { getSiteOrigin, getSiteHost } = require('./site-origin');
const X_TWEETS_URL = 'https://api.x.com/2/tweets';
const X_MEDIA_UPLOAD_URL = 'https://api.x.com/2/media/upload';
const X_USERS_ME_URL = 'https://api.x.com/2/users/me';

// Warm-instance access token cache (backed durably by encrypted Supabase public.kk_x_oauth_tokens).
let cachedAccessToken = '';
let cachedRefreshToken = '';
let cachedExpiresAt = 0;
let cachedScope = '';
let cachedSource = '';
let cachedXUserId = '';

function text(v) {
  return String(v == null ? '' : v).trim();
}

async function resolveActiveTokens({ env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  const client = XOAuth.clientConfig(env);
  if (!client) return null;

  if (cachedAccessToken && cachedRefreshToken) {
    return {
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      accessToken: cachedAccessToken,
      refreshToken: cachedRefreshToken,
      expiresAt: cachedExpiresAt,
      scope: cachedScope,
      xUserId: cachedXUserId,
      source: cachedSource || 'memory'
    };
  }

  // Prefer durable encrypted Supabase tokens so rotated refresh_tokens survive cold starts.
  try {
    const stored = await tokenStore.loadTokens({ env, fetchImpl });
    if (stored && stored.accessToken && stored.refreshToken) {
      cachedAccessToken = stored.accessToken;
      cachedRefreshToken = stored.refreshToken;
      cachedExpiresAt = Number(stored.expiresAt) || 0;
      cachedScope = text(stored.scope);
      cachedXUserId = text(stored.xUserId);
      cachedSource = 'supabase';
      return {
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        accessToken: stored.accessToken,
        refreshToken: stored.refreshToken,
        expiresAt: cachedExpiresAt,
        scope: cachedScope,
        xUserId: cachedXUserId,
        source: 'supabase'
      };
    }
  } catch (_) {
    // Fall back to Vercel env tokens if Supabase store is not configured or unreachable.
  }

  const envCfg = XOAuth.config(env);
  if (!envCfg) return null;
  return {
    clientId: envCfg.clientId,
    clientSecret: envCfg.clientSecret,
    accessToken: envCfg.accessToken,
    refreshToken: envCfg.refreshToken,
    expiresAt: 0,
    scope: '',
    source: 'env'
  };
}

async function refreshAndPersistTokens(currentRefreshToken, { env = process.env, fetchImpl = fetch, tokenStore = XTokenStore, xUserId } = {}) {
  const refreshed = await XOAuth.refreshAccessToken({
    env,
    fetchImpl,
    refreshToken: currentRefreshToken
  });
  const expiresAt = Date.now() + Math.max(60, Number(refreshed.expiresIn) || 7200) * 1000;
  cachedAccessToken = refreshed.accessToken;
  cachedXUserId = text(xUserId);
  cachedRefreshToken = refreshed.refreshToken;
  cachedExpiresAt = expiresAt;
  if (refreshed.scope) cachedScope = refreshed.scope;
  cachedSource = 'memory';

  // Persist rotated single-use refresh_token immediately (encrypted at rest) so it never dies on cold start.
  try {
    const saved = await tokenStore.saveTokens({
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      expiresIn: refreshed.expiresIn,
      scope: refreshed.scope
    }, { env, fetchImpl });
    if (saved?.ok === true && cachedAccessToken === refreshed.accessToken) cachedSource = 'supabase';
  } catch {
    console.warn('[kk-x-publisher] rotated X token persistence unavailable');
  }
  return refreshed;
}

async function callWithAutoRefresh(fn, { env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  const tokens = await resolveActiveTokens({ env, fetchImpl, tokenStore });
  if (!tokens) {
    throw Object.assign(new Error('X OAuth credentials are not configured on Vercel'), { code: 'X_OAUTH_NOT_CONFIGURED' });
  }
  // Compare against the request's original identity, even if another
  // in-flight refresh replaces the process cache during the first call.
  const xUserId = text(tokens.xUserId);
  let accessToken = tokens.accessToken;
  let refreshToken = tokens.refreshToken;

  // Proactive refresh when encrypted DB token is within 2 minutes of expiry.
  if (tokens.expiresAt && tokens.expiresAt <= Date.now() + 120 * 1000) {
    const refreshed = await refreshAndPersistTokens(refreshToken, { env, fetchImpl, tokenStore, xUserId });
    accessToken = refreshed.accessToken;
    refreshToken = refreshed.refreshToken;
  }

  const res = await fn(accessToken);
  if (res.status !== 401) return res;

  // A different worker may already have rotated the single-use token.
  // Never catch the retry itself. A transport error is an unknown delivery outcome.
  let latest;
  try {
    latest = await tokenStore.loadTokens({ env, fetchImpl });
  } catch { /* the configured store is optional */ }
  if (latest?.accessToken && latest.refreshToken && latest.accessToken !== accessToken) {
    if (!xUserId || text(latest.xUserId) !== xUserId) {
      throw Object.assign(new Error('X account changed during authorization'), { code: 'X_ACCOUNT_CHANGED' });
    }
    cachedAccessToken = latest.accessToken;
    cachedRefreshToken = latest.refreshToken;
    cachedExpiresAt = Number(latest.expiresAt) || 0;
    cachedScope = text(latest.scope);
    cachedXUserId = text(latest.xUserId);
    cachedSource = 'supabase';
    return fn(latest.accessToken);
  }
  const refreshed = await refreshAndPersistTokens(refreshToken, { env, fetchImpl, tokenStore, xUserId });
  return fn(refreshed.accessToken);
}

async function checkXAuthStatus({ env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  if (BufferPublisher.isBufferConfigured(env)) {
    try {
      const channel = await BufferPublisher.resolveChannel({ env, fetchImpl });
      return { ok: true, configured: true, id: channel.id, username: text(channel.name).replace(/^@/, ''), name: channel.name, source: 'buffer', provider: 'buffer', channel_id: channel.id, organization_id: channel.organizationId };
    } catch (err) {
      return { ok: false, configured: true, code: err.code || 'BUFFER_AUTH_ERROR', error: text(err.message), provider: 'buffer' };
    }
  }
  const tokens = await resolveActiveTokens({ env, fetchImpl, tokenStore });
  if (!tokens) {
    return { ok: false, configured: false, code: 'X_OAUTH_NOT_CONFIGURED', error: 'ยังไม่ได้ตั้งค่า KK_X_* OAuth บน Vercel' };
  }
  try {
    const res = await callWithAutoRefresh(
      token => fetchImpl(X_USERS_ME_URL, { headers: { Authorization: `Bearer ${token}` } }),
      { env, fetchImpl, tokenStore }
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        configured: true,
        status: res.status,
        code: 'X_AUTH_FAILED',
        error: text(body.detail || body.title || `HTTP ${res.status}`)
      };
    }
    return {
      ok: true,
      configured: true,
      id: text(body.data && body.data.id),
      username: text(body.data && body.data.username),
      name: text(body.data && body.data.name),
      scope: cachedScope || tokens.scope || '',
      source: cachedSource || tokens.source || 'env'
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      code: text(err && err.code) || 'X_AUTH_ERROR',
      error: text(err && err.message) || 'Unknown X auth error'
    };
  }
}

async function tryUploadMediaV2(pngBuffer, { env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  if (!Buffer.isBuffer(pngBuffer) || !pngBuffer.length) {
    return { ok: false, reason: 'NO_IMAGE_BUFFER' };
  }
  try {
    const res = await callWithAutoRefresh(token => {
      const form = new FormData();
      form.append('media', new Blob([pngBuffer], { type: 'image/png' }), 'kk-promo-card.png');
      form.append('media_category', 'tweet_image');
      form.append('media_type', 'image/png');
      return fetchImpl(X_MEDIA_UPLOAD_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form
      });
    }, { env, fetchImpl, tokenStore });
    const body = await res.json().catch(() => ({}));
    const mediaId = text((body.data && body.data.id) || body.media_id_string || body.media_id);
    if (res.ok && mediaId) {
      return { ok: true, media_id: mediaId };
    }
    return {
      ok: false,
      status: res.status,
      reason: text(body.detail || body.title || `MEDIA_UPLOAD_HTTP_${res.status}`)
    };
  } catch (err) {
    return { ok: false, reason: text(err && err.message) || 'MEDIA_UPLOAD_FAILED' };
  }
}

async function publishToX({ caption, pngBuffer = null, env = process.env, fetchImpl = fetch, tokenStore = XTokenStore, onBufferDispatch, onBufferReceipt, onXDispatch } = {}) {
  const cleanCaption = text(caption);
  if (!cleanCaption) {
    throw Object.assign(new Error('Caption text is required'), { code: 'X_CAPTION_EMPTY' });
  }

  // Buffer is authoritative when configured. Do not consume paid X credits on any Buffer error.
  if (BufferPublisher.isBufferConfigured(env)) {
    return BufferPublisher.publishViaBuffer({ caption: cleanCaption, pngBuffer, env, fetchImpl, onBufferDispatch, onBufferReceipt });
  }

  let mediaId = '';
  let mediaFallbackReason = '';
  if (pngBuffer && Buffer.isBuffer(pngBuffer) && pngBuffer.length) {
    const uploaded = await tryUploadMediaV2(pngBuffer, { env, fetchImpl, tokenStore });
    if (uploaded.ok) {
      mediaId = uploaded.media_id;
    } else {
      mediaFallbackReason = uploaded.reason || 'MEDIA_UPLOAD_UNAVAILABLE';
    }
  }

  const payload = { text: cleanCaption };
  if (mediaId) payload.media = { media_ids: [mediaId] };

  const res = await callWithAutoRefresh(async token => {
    if (onXDispatch) await onXDispatch();
    return fetchImpl(X_TWEETS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
  }, { env, fetchImpl, tokenStore });

  const body = await res.json().catch(() => ({}));
  const postId = text(body.data && body.data.id);
  if (!res.ok || !postId) {
    throw Object.assign(
      new Error(`X publish failed (${res.status}): ${text(body.detail || body.title || JSON.stringify(body)).slice(0, 200)}`),
      { code: 'X_PUBLISH_FAILED', status: res.status, x_definitive_failure: [400, 401, 403, 422, 429].includes(res.status) }
    );
  }

  return {
    ok: true,
    post_id: postId,
    post_url: `https://x.com/KK_PhoneRental/status/${postId}`,
    media_attached: Boolean(mediaId),
    media_fallback_reason: mediaFallbackReason
  };
}

function estimateXWeightedLength(input = '') {
  // Keep the editor and the server on the same conservative weighted estimate.
  const normalized = String(input || '').normalize('NFC')
    .replace(/https?:\/\/\S+/gi, 'x'.repeat(23))
    .replace(/(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}\uFE0F?|\p{Extended_Pictographic}\uFE0F)\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)/gu, '🟢');
  let total = 0;
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    const single = cp <= 0x10FF || (cp >= 0x2000 && cp <= 0x200D) ||
      (cp >= 0x2010 && cp <= 0x201F) || (cp >= 0x2032 && cp <= 0x2037);
    total += single ? 1 : 2;
  }
  return total;
}

function clipText(s, maxChars) {
  const clean = text(s).replace(/\s+/g, ' ');
  const gs = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
    ? Array.from(new Intl.Segmenter('th', { granularity: 'grapheme' }).segment(clean), (x) => x.segment)
    : Array.from(clean);
  if (gs.length <= maxChars) return clean;
  const cut = gs.slice(0, Math.max(1, maxChars - 1)).join('')
    .replace(/[\u0E40-\u0E44]+$/u, '')
    .trimEnd();
  return `${cut || gs[0]}…`;
}

function formatOpenPackagePriceLines(event = {}, normDate = '') {
  const rawPkgs = Array.isArray(event.open_packages)
    ? event.open_packages
    : (Array.isArray(event.meta && event.meta.open_packages) ? event.meta.open_packages : []);
  const effectiveDate = normDate || event.event_date || event.event_date_text || event.event_id || '';
  const activePkgs = FleetSunset.filterActiveFleetPackages(rawPkgs, effectiveDate);

  let x300Phone = null;
  let x300Lens = null;
  let x500Phone = null;
  let x500Lens200 = null;
  let x500Lens400 = null;

  for (const p of activePkgs) {
    if (!p || Number(p.available_count) <= 0 || !(Number(p.price) > 0)) continue;
    const price = Number(p.price);
    const modelHay = `${p.model_group || ''} ${p.model_display || ''} ${p.package_id || ''}`.toLowerCase();
    const lensHay = `${p.lens_group || ''} ${p.lens_display || ''} ${p.package_type || ''} ${p.package_id || ''}`.toLowerCase();
    const hasLens = /lens|200|400|bundle|เลนส์/.test(lensHay) && !/none|^phone_only$/i.test(text(p.lens_group));

    if (/x\s*300/.test(modelHay)) {
      if (hasLens) x300Lens = x300Lens === null ? price : Math.min(x300Lens, price);
      else x300Phone = x300Phone === null ? price : Math.min(x300Phone, price);
    } else if (/x\s*500/.test(modelHay)) {
      if (/400/.test(lensHay)) x500Lens400 = x500Lens400 === null ? price : Math.min(x500Lens400, price);
      else if (/200/.test(lensHay) || hasLens) x500Lens200 = x500Lens200 === null ? price : Math.min(x500Lens200, price);
      else x500Phone = x500Phone === null ? price : Math.min(x500Phone, price);
    }
  }

  const lines = [];
  if (x300Phone !== null || x300Lens !== null) {
    const parts = [];
    if (x300Phone !== null) parts.push(`vivo X300 Pro ${x300Phone.toLocaleString('en-US')}฿`);
    if (x300Lens !== null) parts.push(`${x300Phone !== null ? 'พร้อมเลนส์' : 'vivo X300 Pro+เลนส์'} ${x300Lens.toLocaleString('en-US')}฿`);
    lines.push(`📸 ${parts.join(' | ')}`);
  }
  if (x500Phone !== null || x500Lens200 !== null || x500Lens400 !== null) {
    if (x500Phone !== null) lines.push(`📸 vivo X500 Pro Max ${x500Phone.toLocaleString('en-US')}฿`);
    const lensParts = [];
    if (x500Lens200 !== null) lensParts.push(`+200mm ${x500Lens200.toLocaleString('en-US')}฿`);
    if (x500Lens400 !== null) lensParts.push(`+400mm ${x500Lens400.toLocaleString('en-US')}฿`);
    if (lensParts.length) {
      lines.push(x500Phone !== null ? lensParts.join(' | ') : `📸 vivo X500 Pro Max ${lensParts.join(' | ')}`);
    }
  }
  return lines;
}

const THAI_SHORT_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function formatThaiShortDate(normDate = '') {
  const m = String(normDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const day = Number(m[3]);
  const monthIdx = Number(m[2]) - 1;
  if (!(day >= 1 && day <= 31) || !(monthIdx >= 0 && monthIdx < 12)) return '';
  return `${day} ${THAI_SHORT_MONTHS[monthIdx]}`;
}

function extractArtistTitle(rawName = '') {
  const clean = text(rawName).replace(/^202\d\s+/, '');
  if (!clean) return 'คอนเสิร์ตนี้';
  const beforeSep = clean.split(/\s+[-—–:|]\s+|\s+(?:in\s+bangkok|live\s+in|world\s+tour|asia\s+tour|the\s+\w+\s+tour|concert|fancon|fan\s*meeting|showcase|festival|countdown)\b/i)[0];
  const candidate = text(beforeSep).replace(/[“”"'()[\]]+/g, '').replace(/^202\d\s+/, '').trim();
  if (candidate && candidate.length >= 2 && candidate.length <= 42) return candidate;
  return clean.split(/\s+/).slice(0, 3).join(' ');
}

function formatVenueShortTh(venue = '') {
  const v = text(venue).replace(/,\s*(?:Bangkok|Nonthaburi|Thailand)\b/gi, '').trim();
  const low = v.toLowerCase();
  if (!v) return '';
  if (/uob\s*live|ยูโอบี\s*ไลฟ์/.test(low) && /emsphere|เอ็มสเฟียร์/.test(low)) return 'UOB LIVE, EMSPHERE';
  if (/uob\s*live|ยูโอบี\s*ไลฟ์/.test(low)) return 'UOB LIVE';
  if (/ราชมัง|rajamangala/.test(low)) return 'ราชมังฯ';
  if (/impact\s*arena|อิมแพ็ค\s*อารีน่า|อิมแพค\s*อารีน่า/.test(low)) return 'IMPACT Arena';
  if (/thunder\s*dome|ธันเดอร์โดม/.test(low)) return 'Thunder Dome';
  if (/bitec|ไบเทค/.test(low)) return 'BITEC บางนา';
  if (/parc\s*paragon|พาร์ค\s*พารากอน/.test(low)) return 'Parc Paragon';
  if (/paragon|พารากอน/.test(low)) return 'Paragon Hall';
  if (/union\s*hall|ยูเนี่ยน/.test(low)) return 'Union Hall';
  if (/true\s*icon|ทรู\s*ไอคอน/.test(low)) return 'TRUE ICON HALL';
  if (/centralworld|เซ็นทรัลเวิลด์/.test(low)) return 'centralwOrld';
  if (/iconsiam|ไอคอนสยาม/.test(low)) return 'ICONSIAM';
  if (/phenix\s*grand\s*ballroom/.test(low)) return 'Phenix Grand Ballroom';
  if (/mcc\s*hall/.test(low)) return 'MCC Hall';
  return v;
}

function buildPrimaryEventHashtag(event = {}, { rawName = '', artistTitle = '' } = {}) {
  const cleanTag = (s) => String(s || '').replace(/^#+/, '').replace(/[^\p{L}\p{M}\p{N}_]/gu, '');
  if (event.official_hashtag) {
    const t = cleanTag(event.official_hashtag);
    if (t.length >= 2) return t;
  }
  const bracketMatch = text(rawName).match(/\[([^\]]{2,20})\]|‘([^’]{2,20})’|'([^']{2,20})'/);
  const subtitle = bracketMatch ? cleanTag(bracketMatch[1] || bracketMatch[2] || bracketMatch[3]) : '';
  const artistCore = text(artistTitle)
    .replace(/['’`]/g, '')
    .split(/[^A-Za-z0-9\u0E00-\u0E7F]+/)
    .filter(w => w && !/^(in|at|the|of|and|for|to|bangkok|bkk|202\d)$/i.test(w))
    .slice(0, 2)
    .map(w => /^[A-Za-z]/.test(w) ? (w === w.toUpperCase() && w.length <= 6 ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()) : w)
    .join('');
  if (artistCore && subtitle && subtitle.toLowerCase() !== artistCore.toLowerCase()) {
    return `${artistCore}_${subtitle}_BKK`.slice(0, 32);
  }
  if (artistCore) return `${artistCore}InBKK`.slice(0, 32);
  const fallback = cleanTag(rawName).slice(0, 28);
  return fallback || 'ConcertBangkok';
}

function buildEventHashtags(event = {}, { rawName = '', artistTitle = '', venue = '', primaryEventTag = '' } = {}) {
  const tags = [];
  const seen = new Set();
  const pushTag = (raw) => {
    const cleaned = String(raw || '').replace(/^#+/, '').replace(/[^\p{L}\p{M}\p{N}_]/gu, '');
    if (!cleaned || cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(`#${cleaned}`);
  };

  if (Array.isArray(event.hashtags)) {
    for (const t of event.hashtags) pushTag(t);
  }

  const artistWords = text(artistTitle || rawName)
    .replace(/^202\d\s+/, '')
    .replace(/['’`]/g, '')
    .split(/[^A-Za-z0-9\u0E00-\u0E7F]+/)
    .filter(w => w && !/^(in|at|the|of|and|for|to|bangkok|bkk|202\d)$/i.test(w));
  if (artistWords.length) {
    const artistTag = artistWords
      .slice(0, 3)
      .map(w => /^[A-Za-z]/.test(w) ? (w === w.toUpperCase() && w.length <= 6 ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()) : w)
      .join('');
    pushTag(artistTag);
    if (artistTag.length <= 18) pushTag(`${artistTag}BKK`);
  }

  const vLow = text(venue).toLowerCase();
  if (/uob\s*live|ยูโอบี\s*ไลฟ์/.test(vLow)) pushTag('UOBLIVE');
  if (/emsphere|เอ็มสเฟียร์/.test(vLow)) pushTag('EMSPHERE');
  if (/ราชมัง|rajamangala/.test(vLow)) pushTag('Rajamangala');
  if (/impact|อิมแพ็ค|อิมแพค/.test(vLow)) pushTag('IMPACTArena');
  if (/thunder\s*dome|ธันเดอร์โดม/.test(vLow)) pushTag('ThunderDome');
  if (/bitec|ไบเทค/.test(vLow)) pushTag('BITEC');
  if (/centralworld|เซ็นทรัลเวิลด์/.test(vLow)) pushTag('centralwOrld');
  if (/iconsiam|ไอคอนสยาม/.test(vLow)) pushTag('ICONSIAM');
  if (/true\s*icon|ทรู\s*ไอคอน/.test(vLow)) pushTag('TRUEICONHALL');
  if (/paragon|พารากอน/.test(vLow)) pushTag('SiamParagon');
  if (/union\s*hall|ยูเนี่ยน/.test(vLow)) pushTag('UnionHall');
  if (/qsncc|ศูนย์สิริกิติ์/.test(vLow)) pushTag('QSNCC');
  if (/siampic|สยามพิฆเนศ/.test(vLow)) pushTag('SiamPicHall');
  if (/king\s*power|คิง\s*เพาเวอร์/.test(vLow)) pushTag('KingPower');
  if (/the\s*mall|เดอะมอลล์/.test(vLow)) pushTag('TheMallLifestore');
  if (/one\s*bangkok|วัน\s*แบงค็อก/.test(vLow)) pushTag('OneBangkok');
  if (/phenix/.test(vLow)) pushTag('PhenixGrandBallroom');
  if (/mcc\s*hall/.test(vLow)) pushTag('MCCHall');

  if (tags.length < 3 && primaryEventTag) pushTag(primaryEventTag);
  if (tags.length < 3) pushTag('ConcertBKK');
  return tags.slice(0, 5);
}

function buildPromoCaption(event = {}, { lang = 'th', variantIndex = 0 } = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const eid = text(event.event_id);
  const rawName = text(event.event_name || eid || 'Concert');
  const artistTitle = extractArtistTitle(rawName);
  const normDate = normalizeDateKey(event.event_date || event.event_date_text);
  const dateDisplayEn = normDate ? formatShortDayMonth(normDate) : text(event.event_date || event.event_date_text || '-');
  const dateDisplayTh = formatThaiShortDate(normDate) || dateDisplayEn;
  const venueClean = text(event.venue);
  const venueShortTh = formatVenueShortTh(venueClean);
  const minPrice = Number(event.min_price) || 0;
  const siteLink = getSiteHost() + (en ? '/?lang=en' : '');
  const idx = ((Number(variantIndex) || 0) % 3 + 3) % 3;

  const pkgLines = formatOpenPackagePriceLines(event, normDate);
  const joinedPkgs = pkgLines.join(' ');
  const primaryModelLabel = /x\s*500/i.test(joinedPkgs)
    ? 'X500 Pro Max'
    : (/x\s*300/i.test(joinedPkgs) ? 'X300 Pro' : 'มือถือ');
  const primaryEventTag = buildPrimaryEventHashtag(event, { rawName, artistTitle });
  const hashtags = buildEventHashtags(event, { rawName, artistTitle, venue: venueClean, primaryEventTag });

  if (en) {
    const fallbackPriceLine = minPrice > 0
      ? `📸 Concert Phone Rental from ${minPrice.toLocaleString('en-US')} THB/day`
      : '📸 Check live models & rates on our site';
    const priceBlock = pkgLines.length ? pkgLines : [fallbackPriceLine];
    const hooks = [
      `🔥 Ready for ${artistTitle}${venueShortTh ? ` at ${venueShortTh}` : ''}? Capture every stage moment in crisp 4K!`,
      `✨ Heading to ${artistTitle}${venueShortTh ? ` at ${venueShortTh}` : ''}? Front-row zoom from any seat!`,
      `🎶 Don't miss a single frame of ${artistTitle}${venueShortTh ? ` at ${venueShortTh}` : ''}!`
    ];
    const bodies = [
      `Bring home sharp photos and 4K concert clips of ${artistTitle} — clear zoom even from the back rows. 🎤`,
      `On-site venue handover with quick camera setup before the show, so you can enjoy ${artistTitle} worry-free. 📸`,
      `Zero deposit, free insurance, and 30-day Google Drive backup so every favorite moment of ${artistTitle} stays safe. ✨`
    ];
    const ctas = [
      `👉 Reserve for ${dateDisplayEn}: ${siteLink}`,
      `👉 Book ${primaryModelLabel} for ${artistTitle}: ${siteLink}`,
      `👉 Check live packages for ${dateDisplayEn}: ${siteLink}`
    ];

    const block1 = [
      '📱 KK Phone Rental | Concert Phone Rental',
      `✨ #${primaryEventTag}`,
      ...priceBlock,
      `${dateDisplayEn} ✅ Open`
    ].join('\n');
    const block2 = [hooks[idx], bodies[idx]].join('\n');
    const block3 = [
      ctas[idx],
      '💙 Follow our X for free insurance & zero deposit',
      '📱 On-site venue pickup & return + quick setup guide',
      '☁️ Free 30-day Google Drive backup',
      '🎁 40 THB off (new) / 100 THB off (returning with review)'
    ].join('\n');
    const block4 = hashtags.length ? hashtags.join(' ') : '#ConcertBangkok #KKPhoneRental';
    return [block1, block2, block3, block4].join('\n\n');
  }

  // Owner-locked 4-block Gold-Standard Master Post Template (Hook + Body merged in Block 2, 3-5 anti-spam hashtags)
  const fallbackPriceLine = minPrice > 0
    ? `📸 เช่ามือถือถ่ายคอน เริ่ม ${minPrice.toLocaleString('en-US')}฿`
    : '📸 เช็กรุ่นและราคาว่างหน้าเว็บ';
  const priceBlock = pkgLines.length ? pkgLines : [fallbackPriceLine];
  const eventHeaderLine = `✨ งาน #${primaryEventTag}`;
  const atVenue = venueShortTh ? `ที่ ${venueShortTh}` : '';

  const hooks = [
    `🔥 เตรียมไปมันส์กับ ${artistTitle}${atVenue ? ` ${atVenue}` : ''}!`,
    `✨ นับถอยหลังไปเจอ ${artistTitle}${atVenue ? ` ${atVenue}` : ''}!`,
    `🎶 เตรียมเก็บทุกสเตจของ ${artistTitle} แบบชัดทุกเฟรม!`
  ];
  const bodies = [
    `เก็บทุกโมเมนต์บนเวทีและช็อตโปรดของ ${artistTitle} ไว้ดูวนซ้ำแบบคมชัดแม้อยู่แถวหลัง 🎤`,
    `ไปสนุกแบบไม่ต้องห่วงแบตหรือเมมเต็ม รับเครื่องพร้อมสอนตั้งค่าถ่ายคอนที่หน้างานก่อนเข้าฮอลล์ 📸`,
    `พกกล้องซูมไกลเก็บทั้งภาพนิ่งและวิดีโอ 4K สุดคม ไม่ว่าจะนั่งโซนไหนก็เอาอยู่ ✨`
  ];
  const ctas = [
    `👉 สำรองเครื่องสำหรับคืน ${dateDisplayTh}: ${siteLink}`,
    `👉 สำรองเครื่องไปเก็บโมเมนต์ ${artistTitle}: ${siteLink}`,
    `👉 จองคิวรับเครื่องหน้างาน ${dateDisplayTh}: ${siteLink}`
  ];

  const block1 = [
    '📱 KK Phone Rental | #เช่ามือถือ',
    eventHeaderLine,
    ...priceBlock,
    `${dateDisplayTh} ✅ ว่าง`
  ].join('\n');
  const block2 = [hooks[idx], bodies[idx]].join('\n');
  const block3 = [
    ctas[idx],
    '💙 ฟอล X ร้าน ฟรีประกันเครื่องและไม่มีมัดจำ',
    '📱 รับ–คืนมือถือหน้างาน พร้อมสอนใช้งาน',
    '☁️ Google Drive ฟรี 30 วัน',
    '🎁 ลูกค้าใหม่ลด40 / ลูกค้าเก่ามีรีวิวลด100'
  ].join('\n');
  const block4 = hashtags.length ? hashtags.join(' ') : '#ConcertBKK #KKPhoneRental';

  return [block1, block2, block3, block4].join('\n\n');
}

function buildWeeklyCalendarCaption(candidates = [], { lang = 'th', variantIndex = 0 } = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const allRows = (Array.isArray(candidates) ? candidates : []).slice(0, 4);
  const vIdx = ((Number(variantIndex) || 0) % 3 + 3) % 3;
  if (en) {
    const enHeaders = [
      '📱 KK Phone Rental | Open Concert Slots',
      '🎤 KK Phone Rental | Upcoming Open Lineup',
      '✨ KK Phone Rental | Concert Camera Phones Ready'
    ];
    const buildEn = (rowLimit, maxName) => [
      enHeaders[vIdx],
      ...allRows.slice(0, rowLimit).map(c => {
        const d = normalizeDateKey(c.event_date) ? formatShortDayMonth(normalizeDateKey(c.event_date)) : '-';
        return `• ${d}: ${clipText(c.event_name, maxName)}`;
      }),
      'Zero deposit · Venue handover · 30-day Drive',
      `👉 Book: ${getSiteOrigin()}/?lang=en`,
      '#ConcertBangkok #VivoX500ProMax'
    ].join('\n');
    for (const rLim of [allRows.length, 3, 2, 1].filter((n, i, a) => n > 0 && a.indexOf(n) === i)) {
      for (const m of [30, 22, 16, 10, 6]) {
        const out = buildEn(rLim, m);
        if (estimateXWeightedLength(out) <= 280) return out;
      }
    }
    return [enHeaders[vIdx], 'Zero deposit · Venue handover', `${getSiteOrigin()}/?lang=en`].join('\n');
  }
  const thHeaders = [
    '📱 KK Phone Rental | อัปเดตคิวว่าง #เช่ามือถือ',
    '🎤 KK Phone Rental | ตารางงานคิวว่างพร้อมจอง #เช่ามือถือ',
    '✨ KK Phone Rental | รวมงานคอนเสิร์ตคิวว่าง #เช่ามือถือ'
  ];
  const buildTh = (rowLimit, maxName) => [
    thHeaders[vIdx],
    ...allRows.slice(0, rowLimit).map(c => {
      const d = normalizeDateKey(c.event_date) ? formatShortDayMonth(normalizeDateKey(c.event_date)) : '-';
      return `• ${d} ${clipText(c.event_name, maxName)} ✅ว่าง`;
    }),
    '💙 ฟอลXฟรีประกัน·ไม่มีมัดจำ·รับคืนหน้างาน·Drive30วัน',
    '🎁 ใหม่ลด40 / เก่ามีรีวิวลด100',
    `👉 จอง: ${getSiteOrigin()}/`
  ].join('\n');
  for (const rLim of [allRows.length, 3, 2, 1].filter((n, i, a) => n > 0 && a.indexOf(n) === i)) {
    for (const m of [28, 20, 14, 10, 6]) {
      const out = buildTh(rLim, m);
      if (estimateXWeightedLength(out) <= 280) return out;
    }
  }
  return [thHeaders[0], '💙 ฟอลXฟรีประกัน·ไม่มีมัดจำ·รับคืนหน้างาน', `👉 ${getSiteOrigin()}/`].join('\n');
}

function buildDailyPostingPlan(candidates = [], { recentEventIds = new Set(), slots } = {}) {
  const XPostingPlan = require('./kk-x-posting-plan');
  const recentSet = recentEventIds instanceof Set
    ? recentEventIds
    : new Set((Array.isArray(recentEventIds) ? recentEventIds : []).map(text).filter(Boolean));

  const mapped = (Array.isArray(candidates) ? candidates : [])
    .filter(c => c && !c.has_active_booking_on_date)
    .map(c => ({
      event: text(c.event_name || c.event_id),
      event_id: text(c.event_id),
      event_date: text(c.event_date),
      venue: text(c.venue),
      min_price: Number(c.min_price) || 0,
      verified_event: true,
      event_is_today: Number(c.days_away) === 0,
      event_is_tomorrow: Number(c.days_away) === 1,
      days_to_event: Number.isFinite(Number(c.days_away)) ? Number(c.days_away) : 7,
      recent_posted_hours_ago: recentSet.has(text(c.event_id)) ? 6 : 72
    }));

  return XPostingPlan.plan({ candidates: mapped, slots });
}

// Compute the next Bangkok Prime Time slot (19:30, 21:00, 22:30 ICT).
function nextBangkokPrimeSlot(now = new Date()) {
  const bkkOffsetMs = 7 * 60 * 60 * 1000;
  const bkkNow = new Date(now.getTime() + bkkOffsetMs);
  const y = bkkNow.getUTCFullYear();
  const m = bkkNow.getUTCMonth();
  const d = bkkNow.getUTCDate();
  const slots = [
    { h: 19, min: 30, label: '19:30' },
    { h: 21, min: 0, label: '21:00' },
    { h: 22, min: 30, label: '22:30' }
  ];
  // Add 10 min buffer so we don't schedule for a slot 1 minute away that already fired.
  const minTargetMs = now.getTime() + 10 * 60 * 1000;
  for (let dayAdd = 0; dayAdd <= 1; dayAdd++) {
    for (const s of slots) {
      const slotUtcMs = Date.UTC(y, m, d + dayAdd, s.h, s.min, 0) - bkkOffsetMs;
      if (slotUtcMs >= minTargetMs) {
        const slotBkk = new Date(slotUtcMs + bkkOffsetMs);
        const dd = String(slotBkk.getUTCDate()).padStart(2, '0');
        const mm = String(slotBkk.getUTCMonth() + 1).padStart(2, '0');
        return {
          iso: new Date(slotUtcMs).toISOString(),
          label_th: `${dayAdd === 0 ? 'วันนี้' : 'พรุ่งนี้'} (${dd}/${mm}) เวลา ${s.label} น.`
        };
      }
    }
  }
  return { iso: new Date(now.getTime() + 3600000).toISOString(), label_th: 'รอบถัดไป' };
}

function _clearTokenCache() {
  BufferPublisher.clearChannelCache();
  cachedAccessToken = '';
  cachedRefreshToken = '';
  cachedExpiresAt = 0;
  cachedScope = '';
  cachedSource = '';
  cachedXUserId = '';
}

module.exports = {
  checkXAuthStatus,
  tryUploadMediaV2,
  publishToX,
  estimateXWeightedLength,
  formatOpenPackagePriceLines,
  buildPromoCaption,
  buildWeeklyCalendarCaption,
  buildDailyPostingPlan,
  nextBangkokPrimeSlot,
  _clearTokenCache
};
