'use strict';

// Direct X (@KK_PhoneRental) Publisher + Caption Generator + Bangkok Prime Time Scheduler.
// Uses existing OAuth 2.0 env tokens (KK_X_CLIENT_ID / SECRET / USER_ACCESS_TOKEN / REFRESH_TOKEN).

const XOAuth = require('./kk-x-oauth');
const XTokenStore = require('./kk-x-token-store');
const { formatShortDayMonth, normalizeDateKey } = require('./kk-bangkok-date-utils');

const SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';
const X_TWEETS_URL = 'https://api.x.com/2/tweets';
const X_MEDIA_UPLOAD_URL = 'https://api.x.com/2/media/upload';
const X_USERS_ME_URL = 'https://api.x.com/2/users/me';

// Warm-instance access token cache (backed durably by encrypted Supabase public.kk_x_oauth_tokens).
let cachedAccessToken = '';
let cachedRefreshToken = '';
let cachedExpiresAt = 0;
let cachedScope = '';
let cachedSource = '';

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
      cachedSource = 'supabase';
      return {
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        accessToken: stored.accessToken,
        refreshToken: stored.refreshToken,
        expiresAt: cachedExpiresAt,
        scope: cachedScope,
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

async function refreshAndPersistTokens(currentRefreshToken, { env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  const refreshed = await XOAuth.refreshAccessToken({
    env,
    fetchImpl,
    refreshToken: currentRefreshToken
  });
  const expiresAt = Date.now() + Math.max(60, Number(refreshed.expiresIn) || 7200) * 1000;
  cachedAccessToken = refreshed.accessToken;
  cachedRefreshToken = refreshed.refreshToken;
  cachedExpiresAt = expiresAt;
  if (refreshed.scope) cachedScope = refreshed.scope;

  // Persist rotated single-use refresh_token immediately (encrypted at rest) so it never dies on cold start.
  try {
    await tokenStore.saveTokens({
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      expiresIn: refreshed.expiresIn,
      scope: refreshed.scope
    }, { env, fetchImpl });
    cachedSource = 'supabase';
  } catch (err) {
    console.warn('[kk-x-publisher] failed to persist rotated X token:', text(err && err.message));
  }
  return refreshed;
}

async function callWithAutoRefresh(fn, { env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  const tokens = await resolveActiveTokens({ env, fetchImpl, tokenStore });
  if (!tokens) {
    throw Object.assign(new Error('X OAuth credentials are not configured on Vercel'), { code: 'X_OAUTH_NOT_CONFIGURED' });
  }
  let accessToken = tokens.accessToken;
  let refreshToken = tokens.refreshToken;

  // Proactive refresh when encrypted DB token is within 2 minutes of expiry.
  if (tokens.expiresAt && tokens.expiresAt <= Date.now() + 120 * 1000) {
    const refreshed = await refreshAndPersistTokens(refreshToken, { env, fetchImpl, tokenStore });
    accessToken = refreshed.accessToken;
    refreshToken = refreshed.refreshToken;
  }

  let res = await fn(accessToken);
  if (res.status === 401) {
    // Check if another warm instance rotated tokens in Supabase before burning our cached refresh token.
    try {
      if (tokenStore && typeof tokenStore.loadTokens === 'function') {
        const latest = await tokenStore.loadTokens({ env, fetchImpl });
        if (latest && latest.accessToken && latest.accessToken !== accessToken) {
          cachedAccessToken = latest.accessToken;
          cachedRefreshToken = latest.refreshToken || refreshToken;
          cachedExpiresAt = latest.expiresAt || 0;
          if (latest.scope) cachedScope = latest.scope;
          cachedSource = 'supabase';
          const retryRes = await fn(latest.accessToken);
          if (retryRes.status !== 401) return retryRes;
          refreshToken = cachedRefreshToken;
        }
      }
    } catch (_) {}
    try {
      const refreshed = await refreshAndPersistTokens(refreshToken, { env, fetchImpl, tokenStore });
      res = await fn(refreshed.accessToken);
    } catch (refreshErr) {
      cachedAccessToken = '';
      cachedRefreshToken = '';
      cachedExpiresAt = 0;
      throw refreshErr;
    }
  }
  return res;
}

async function checkXAuthStatus({ env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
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

async function publishToX({ caption, pngBuffer = null, env = process.env, fetchImpl = fetch, tokenStore = XTokenStore } = {}) {
  const cleanCaption = text(caption);
  if (!cleanCaption) {
    throw Object.assign(new Error('Caption text is required'), { code: 'X_CAPTION_EMPTY' });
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

  const res = await callWithAutoRefresh(token => fetchImpl(X_TWEETS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  }), { env, fetchImpl, tokenStore });

  const body = await res.json().catch(() => ({}));
  const postId = text(body.data && body.data.id);
  if (!res.ok || !postId) {
    throw Object.assign(
      new Error(`X publish failed (${res.status}): ${text(body.detail || body.title || JSON.stringify(body)).slice(0, 200)}`),
      { code: 'X_PUBLISH_FAILED', status: res.status }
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
  const withTco = String(input || '').replace(/https?:\/\/\S+/gi, 'x'.repeat(23));
  let total = 0;
  for (const ch of withTco) {
    const cp = ch.codePointAt(0) || 0;
    // Emoji / astral planes and CJK wide ranges count as 2 in X weighted text; Thai (0E00-0E7F) & Latin count as 1.
    if (cp === 0xFE0F || cp === 0x200D) {
      continue;
    }
    // twitter-text v3: weight 1 for 0x0000..0x10FF, 0x2000..0x200D, 0x2010..0x201F, 0x2032..0x2037; weight 2 for everything else (including •, …, ⏰, ⭐, →, emoji, CJK).
    const isWeight1 = (
      cp <= 0x10FF ||
      (cp >= 0x2000 && cp <= 0x200D) ||
      (cp >= 0x2010 && cp <= 0x201F) ||
      (cp >= 0x2032 && cp <= 0x2037)
    );
    total += isWeight1 ? 1 : 2;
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
  const allowX300 = !normDate || normDate < '2027-01-01';

  let x300Phone = null;
  let x300Lens = null;
  let x500Phone = null;
  let x500Lens200 = null;
  let x500Lens400 = null;

  for (const p of rawPkgs) {
    if (!p || Number(p.available_count) <= 0 || !(Number(p.price) > 0)) continue;
    const price = Number(p.price);
    const modelHay = `${p.model_group || ''} ${p.model_display || ''} ${p.package_id || ''}`.toLowerCase();
    const lensHay = `${p.lens_group || ''} ${p.lens_display || ''} ${p.package_type || ''} ${p.package_id || ''}`.toLowerCase();
    const hasLens = /lens|200|400|bundle|เลนส์/.test(lensHay) && !/none|^phone_only$/i.test(text(p.lens_group));

    if (/x\s*300/.test(modelHay)) {
      if (!allowX300) continue; // Owner Policy: sunset vivo X300 Pro from Jan 2027 onwards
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

function buildPromoCaption(event = {}, { lang = 'th', variantIndex = 0 } = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const eid = text(event.event_id);
  const rawName = text(event.event_name || eid || 'Concert');
  const normDate = normalizeDateKey(event.event_date || event.event_date_text);
  const dateDisplay = normDate ? formatShortDayMonth(normDate) : text(event.event_date || event.event_date_text || '-');
  const venue = clipText(event.venue || 'Bangkok', 28);
  const minPrice = Number(event.min_price) || 0;
  const shareUrl = eid
    ? `${SITE_ORIGIN}/event/${encodeURIComponent(eid)}${en ? '?lang=en' : ''}`
    : `${SITE_ORIGIN}/${en ? '?lang=en' : ''}`;
  const idx = ((Number(variantIndex) || 0) % 3 + 3) % 3;

  if (en) {
    const enPkgLines = formatOpenPackagePriceLines(event, normDate);
    const enJoined = enPkgLines.join(' ');
    const enModelTag = /x\s*500/i.test(enJoined)
      ? '#VivoX500ProMax'
      : (/x\s*300/i.test(enJoined) ? '#VivoX300Pro' : '#ConcertCameraRental');
    const priceStr = minPrice > 0 ? `From ${minPrice.toLocaleString('en-US')} THB/day` : 'Check live packages';
    const hooks = [
      'Zoom crisp from any seat with our concert camera phone & telephoto lens!',
      'Open slots available! Zero deposit, free insurance & venue handover.',
      'Capture stage moments clearly — venue pickup & 30-day free Drive.'
    ];
    const assembleEn = ({ titleMax = 48, venueMax = 24, compact = false } = {}) => {
      const vEn = clipText(event.venue || 'Bangkok', venueMax);
      if (compact) {
        return [
          '📱 KK Phone Rental | Concert Phone',
          `🎤 ${clipText(rawName, titleMax)}`,
          `📅 ${dateDisplay} ✅ Open · ${vEn}`,
          `💰 ${priceStr} · Zero deposit`,
          `👉 ${shareUrl}`,
          `#ConcertBangkok ${enModelTag}`
        ].join('\n');
      }
      return [
        '📱 KK Phone Rental | Concert Phone',
        `🎤 ${clipText(rawName, titleMax)}`,
        `📅 ${dateDisplay} ✅ Open · 📍 ${vEn}`,
        `💰 ${priceStr} · Zero deposit`,
        hooks[idx],
        `👉 Book: ${shareUrl}`,
        `#ConcertBangkok #PhoneRentalBKK ${enModelTag}`
      ].join('\n');
    };
    for (const cfg of [
      { titleMax: 48, venueMax: 24, compact: false },
      { titleMax: 28, venueMax: 18, compact: false },
      { titleMax: 32, venueMax: 18, compact: true },
      { titleMax: 16, venueMax: 12, compact: true }
    ]) {
      const candEn = assembleEn(cfg);
      if (estimateXWeightedLength(candEn) <= 280) return candEn;
    }
    return [
      '📱 KK Phone Rental',
      `🎤 ${clipText(rawName, 20)} (${dateDisplay})`,
      `💰 ${priceStr}`,
      shareUrl
    ].join('\n');
  }

  const pkgLines = formatOpenPackagePriceLines(event, normDate);
  const fallbackPriceLine = minPrice > 0
    ? `📸 เช่ามือถือถ่ายคอน เริ่ม ${minPrice.toLocaleString('en-US')}฿`
    : '📸 เช็กรุ่นและราคาว่างหน้าเว็บ';
  const priceBlock = pkgLines.length ? pkgLines : [fallbackPriceLine];
  const joinedPkgs = pkgLines.join(' ');
  const modelTag = /x\s*500/i.test(joinedPkgs)
    ? '#VivoX500ProMax'
    : (/x\s*300/i.test(joinedPkgs) ? '#VivoX300Pro' : '#เช่ามือถือถ่ายคอนเสิร์ต');

  const hooks = [
    'ดอยแค่ไหนก็ซูมชัดถึงหน้าเวที!',
    'คิวยังว่าง ตั้งค่าถ่ายคอนให้ครบก่อนเข้างาน',
    'เก็บโมเมนต์เมนคมชัดทุกช็อต ซูมไกลชัดเป๊ะ'
  ];
  const shortHooks = [
    'ซูมชัดถึงหน้าเวที!',
    'คิวว่าง ตั้งค่าครบพร้อมถ่าย',
    'เก็บทุกช็อตเมนคมชัด!'
  ];

  const assembleTh = ({ titleMax = 48, venueMax = 28, tier = 'full' } = {}) => {
    const vShort = clipText(event.venue || 'Bangkok', venueMax);
    if (tier === 'minimal') {
      return [
        '📱 KK Phone Rental | #เช่ามือถือ',
        `🎤 ${clipText(rawName, titleMax)} (${dateDisplay} ✅ ว่าง)`,
        ...priceBlock.slice(0, 2),
        shareUrl,
        '💙 ฟอลXฟรีประกัน·ไม่มีมัดจำ·รับคืนหน้างาน·Drive30วัน'
      ].join('\n');
    }
    if (tier === 'ultra_compact') {
      return [
        '📱 KK Phone Rental | #เช่ามือถือ',
        `🎤 ${clipText(rawName, titleMax)}`,
        ...priceBlock,
        `${dateDisplay} ✅ ว่าง · ${vShort}`,
        shortHooks[idx],
        shareUrl,
        '💙 ฟอลXฟรีประกัน·ไม่มีมัดจำ·รับคืนหน้างาน·Drive30วัน·ลด40/100'
      ].join('\n');
    }
    const lines = [
      '📱 KK Phone Rental | #เช่ามือถือ',
      `🎤 ${clipText(rawName, titleMax)}`,
      ...priceBlock,
      `📅 ${dateDisplay} ✅ ว่าง · 📍 ${vShort}`,
      hooks[idx],
      `👉 จอง: ${shareUrl}`
    ];
    if (tier === 'full') {
      lines.push(
        '💙 ฟอล X ฟรีประกันเครื่อง·ไม่มีมัดจำ',
        '📱 รับ–คืนหน้างาน · ☁️ Drive ฟรี 30 วัน',
        '🎁 ลูกค้าใหม่ลด40 / ลูกค้าเก่ามีรีวิวลด100',
        `#เช่ามือถือคอนเสิร์ต ${modelTag}`
      );
    } else {
      lines.push(
        '💙 ฟอลXฟรีประกัน·ไม่มีมัดจำ·รับคืนหน้างาน',
        '☁️ Drive30วัน · 🎁 ใหม่ลด40/เก่าลด100'
      );
    }
    return lines.join('\n');
  };

  for (const cfg of [
    { titleMax: 48, venueMax: 28, tier: 'full' },
    { titleMax: 34, venueMax: 22, tier: 'compact' },
    { titleMax: 24, venueMax: 16, tier: 'ultra_compact' },
    { titleMax: 16, venueMax: 12, tier: 'minimal' }
  ]) {
    const candidate = assembleTh(cfg);
    if (estimateXWeightedLength(candidate) <= 280) return candidate;
  }
  return [
    '📱 KK Phone Rental | #เช่ามือถือ',
    `🎤 ${clipText(rawName, 18)} (${dateDisplay} ✅ ว่าง)`,
    fallbackPriceLine,
    shareUrl
  ].join('\n');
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
      `👉 Book: ${SITE_ORIGIN}/?lang=en`,
      '#ConcertBangkok #VivoX500ProMax'
    ].join('\n');
    for (const rLim of [allRows.length, 3, 2, 1].filter((n, i, a) => n > 0 && a.indexOf(n) === i)) {
      for (const m of [30, 22, 16, 10, 6]) {
        const out = buildEn(rLim, m);
        if (estimateXWeightedLength(out) <= 280) return out;
      }
    }
    return [enHeaders[vIdx], 'Zero deposit · Venue handover', `${SITE_ORIGIN}/?lang=en`].join('\n');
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
    `👉 จอง: ${SITE_ORIGIN}/`
  ].join('\n');
  for (const rLim of [allRows.length, 3, 2, 1].filter((n, i, a) => n > 0 && a.indexOf(n) === i)) {
    for (const m of [28, 20, 14, 10, 6]) {
      const out = buildTh(rLim, m);
      if (estimateXWeightedLength(out) <= 280) return out;
    }
  }
  return [thHeaders[0], '💙 ฟอลXฟรีประกัน·ไม่มีมัดจำ·รับคืนหน้างาน', `👉 ${SITE_ORIGIN}/`].join('\n');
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
  cachedAccessToken = '';
  cachedRefreshToken = '';
  cachedExpiresAt = 0;
  cachedScope = '';
  cachedSource = '';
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
