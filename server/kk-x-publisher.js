'use strict';

// Direct X (@KK_PhoneRental) Publisher + Caption Generator + Bangkok Prime Time Scheduler.
// Uses existing OAuth 2.0 env tokens (KK_X_CLIENT_ID / SECRET / USER_ACCESS_TOKEN / REFRESH_TOKEN).

const XOAuth = require('./kk-x-oauth');
const { formatShortDayMonth, normalizeDateKey } = require('./kk-bangkok-date-utils');

const SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';
const X_TWEETS_URL = 'https://api.x.com/2/tweets';
const X_MEDIA_UPLOAD_URL = 'https://api.x.com/2/media/upload';
const X_USERS_ME_URL = 'https://api.x.com/2/users/me';

// Warm-instance access token cache (updated automatically after OAuth refresh).
let cachedAccessToken = '';
let cachedRefreshToken = '';

function text(v) {
  return String(v == null ? '' : v).trim();
}

function activeTokens(env = process.env) {
  const cfg = XOAuth.config(env);
  if (!cfg) return null;
  return {
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    accessToken: cachedAccessToken || cfg.accessToken,
    refreshToken: cachedRefreshToken || cfg.refreshToken
  };
}

async function callWithAutoRefresh(fn, { env = process.env, fetchImpl = fetch } = {}) {
  const tokens = activeTokens(env);
  if (!tokens) {
    throw Object.assign(new Error('X OAuth credentials are not configured on Vercel'), { code: 'X_OAUTH_NOT_CONFIGURED' });
  }
  let res = await fn(tokens.accessToken);
  if (res.status === 401) {
    const refreshed = await XOAuth.refreshAccessToken({
      env: Object.assign({}, env, { KK_X_REFRESH_TOKEN: tokens.refreshToken }),
      fetchImpl
    });
    cachedAccessToken = refreshed.accessToken;
    cachedRefreshToken = refreshed.refreshToken;
    res = await fn(refreshed.accessToken);
  }
  return res;
}

async function checkXAuthStatus({ env = process.env, fetchImpl = fetch } = {}) {
  const tokens = activeTokens(env);
  if (!tokens) {
    return { ok: false, configured: false, code: 'X_OAUTH_NOT_CONFIGURED', error: 'ยังไม่ได้ตั้งค่า KK_X_* OAuth บน Vercel' };
  }
  try {
    const res = await callWithAutoRefresh(
      token => fetchImpl(X_USERS_ME_URL, { headers: { Authorization: `Bearer ${token}` } }),
      { env, fetchImpl }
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
      name: text(body.data && body.data.name)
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

async function tryUploadMediaV2(pngBuffer, { env = process.env, fetchImpl = fetch } = {}) {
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
    }, { env, fetchImpl });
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

async function publishToX({ caption, pngBuffer = null, env = process.env, fetchImpl = fetch } = {}) {
  const cleanCaption = text(caption);
  if (!cleanCaption) {
    throw Object.assign(new Error('Caption text is required'), { code: 'X_CAPTION_EMPTY' });
  }

  let mediaId = '';
  let mediaFallbackReason = '';
  if (pngBuffer && Buffer.isBuffer(pngBuffer) && pngBuffer.length) {
    const uploaded = await tryUploadMediaV2(pngBuffer, { env, fetchImpl });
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
  }), { env, fetchImpl });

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

function buildPromoCaption(event = {}, { lang = 'th', variantIndex = 0 } = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const eid = text(event.event_id);
  const name = text(event.event_name || eid || 'Concert');
  const normDate = normalizeDateKey(event.event_date || event.event_date_text);
  const dateDisplay = normDate ? formatShortDayMonth(normDate) : text(event.event_date || event.event_date_text || '-');
  const venue = text(event.venue || 'Bangkok');
  const minPrice = Number(event.min_price) || 0;
  const shareUrl = eid
    ? `${SITE_ORIGIN}/event/${encodeURIComponent(eid)}${en ? '?lang=en' : ''}`
    : `${SITE_ORIGIN}/${en ? '?lang=en' : ''}`;
  const idx = ((Number(variantIndex) || 0) % 3 + 3) % 3;

  if (en) {
    const priceStr = minPrice > 0 ? `From ${minPrice.toLocaleString('en-US')} THB/day` : 'Check live packages';
    const hooks = [
      'Capture every stage detail from any seat with Vivo X500 Pro Max + 200mm/400mm telephoto lens!',
      'Still have open camera phone slots! Zero deposit, free insurance & quick venue handover.',
      'Zoom crisp to the main stage without buying a camera — pick up & return right at the venue.'
    ];
    return [
      '📱 KK Phone Rental | Concert Phone Rental',
      `🎤 ${name}`,
      `📅 ${dateDisplay} · 📍 ${venue}`,
      `💰 ${priceStr} (No deposit · 30-day free Google Drive)`,
      '',
      hooks[idx],
      `👉 Book / Check live slots: ${shareUrl}`,
      '#ConcertBangkok #PhoneRentalBKK #VivoX500ProMax'
    ].join('\n');
  }

  const priceStr = minPrice > 0 ? `เริ่ม ${minPrice.toLocaleString('en-US')}฿/วัน` : 'เช็กราคาหน้าเว็บ';
  const hooks = [
    'ดอยแค่ไหนก็ซูมชัดถึงหน้าเวที! Vivo X500 Pro Max + เลนส์ซูม 200mm/400mm คิวยังว่างค่ะ',
    'ยังว่างรับจองอยู่นะคะ ฟรีประกันเครื่อง ไม่มีมัดจำ พร้อมรับ-คืนหน้างาน + สอนตั้งค่าก่อนเข้างาน',
    'เก็บโมเมนต์เมนแบบคมชัดทุกช็อต ไม่ต้องซื้อเครื่องใหม่ ถ่ายเสร็จอัปโหลดขึ้น Google Drive ให้ฟรี 30 วัน'
  ];
  return [
    '📱 KK Phone Rental | #เช่ามือถือ',
    `🎤 ${name}`,
    `📅 ${dateDisplay} · 📍 ${venue}`,
    `💰 ${priceStr} · ไม่มีมัดจำ · รับ-คืนหน้างาน`,
    '',
    hooks[idx],
    `👉 เช็กคิวว่าง / จองเลย: ${shareUrl}`,
    '#เช่ามือถือคอนเสิร์ต #เช่ามือถือไปคอน #VivoX500ProMax'
  ].join('\n');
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
}

module.exports = {
  checkXAuthStatus,
  tryUploadMediaV2,
  publishToX,
  buildPromoCaption,
  nextBangkokPrimeSlot,
  _clearTokenCache
};
