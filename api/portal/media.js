'use strict';

// KK Phone Rental — $0-Cost Google Drive 4K + 1080p Media Gallery API (READ-ONLY)
// Hard architectural & security invariants:
// 1. NEVER proxies video bytes through Vercel Serverless Functions.
// 2. Validates customer session + Terms acceptance + booking ownership strictly via server-verified LINE userId.
// 3. Reads ONLY the verified booking's Google Drive folder and its direct `_1080p/` subfolder via Service Account.
// 4. Zero exposure of private/non-rental sheets, folders, customer PII, or service-account credentials.

const crypto = require('node:crypto');
const AuthApi = require('../kk-customer-auth');
const OAuth = require('../../server/kk-customer-line-oauth');
const AcceptOnce = require('../../server/kk-customer-accept-once-policy');
const Terms = require('../../server/kk-booking-terms-evidence');
const PortalBookings = require('../../server/kk-customer-portal-bookings');
const TestAdmission = require('../../server/kk-line-booking-test-admission');
const PrivateSheets = require('../../server/lib/private-google-sheets');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SUBFOLDER_1080P_NAME = '_1080p';
const BOOKING_ID_RE = /^BK-[A-Z0-9-]{4,40}$/i;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm)$/i;
const TEMP_FILE_RE = /\.tmp\.mp4$/i;
const REQUEST_TIMEOUT_MS = 10000;

let driveTokenCache = { token: '', expiresAt: 0, fingerprint: '' };

function text(value) {
  return String(value == null ? '' : value).trim();
}

function noStore(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

function clearCookie(name) {
  return OAuth.cookie(name, '', 0);
}

function b64url(input) {
  return Buffer.from(input).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function extractDriveFolderId(rawUrl) {
  const safe = PortalBookings.safeDriveUrl(rawUrl);
  if (!safe) return '';
  try {
    const u = new URL(safe);
    if (u.hostname.toLowerCase() !== 'drive.google.com') return '';
    // Matches /drive/folders/{id} or /drive/u/0/folders/{id}
    const folderMatch = u.pathname.match(/\/folders\/([A-Za-z0-9_-]{10,120})(?:\/|$)/);
    if (folderMatch && DRIVE_ID_RE.test(folderMatch[1])) return folderMatch[1];
    // Matches /open?id={id} or /drive/folders?id={id}
    const qId = text(u.searchParams.get('id'));
    if (DRIVE_ID_RE.test(qId)) return qId;
    return '';
  } catch (_) {
    return '';
  }
}

function safeDriveThumbnailUrl(rawUrl) {
  const s = text(rawUrl);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (host === 'drive.google.com' || host.endsWith('.googleusercontent.com')) {
      return u.href;
    }
    return null;
  } catch (_) {
    return null;
  }
}

function stripExtension(filename) {
  const name = text(filename);
  const dotIdx = name.lastIndexOf('.');
  return dotIdx > 0 ? name.slice(0, dotIdx) : name;
}

function isVideoFile(file) {
  if (!file || typeof file !== 'object') return false;
  const id = text(file.id);
  const name = text(file.name);
  const mime = text(file.mimeType).toLowerCase();
  if (!DRIVE_ID_RE.test(id) || !name) return false;
  if (mime === FOLDER_MIME) return false;
  if (TEMP_FILE_RE.test(name)) return false;
  return mime.startsWith('video/') || VIDEO_EXT_RE.test(name);
}

function toNullableNonNegInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function pairDriveVideos(rootFiles = [], sub1080pFiles = []) {
  const map1080p = new Map();
  for (const file of Array.isArray(sub1080pFiles) ? sub1080pFiles : []) {
    if (!isVideoFile(file)) continue;
    const key = text(file.name).toLowerCase();
    if (!map1080p.has(key)) {
      map1080p.set(key, file);
    }
  }

  const originals = (Array.isArray(rootFiles) ? rootFiles : []).filter(isVideoFile);
  originals.sort((a, b) => text(a.name).localeCompare(text(b.name), undefined, { numeric: true, sensitivity: 'base' }));

  return originals.map(orig => {
    const origId = text(orig.id);
    const origName = text(orig.name);
    const baseLower = stripExtension(origName).toLowerCase();
    const expected1080pKey = `${baseLower}_1080p.mp4`;
    const matched1080p = map1080p.get(expected1080pKey) || null;
    const matched1080pId = matched1080p ? text(matched1080p.id) : '';

    const durationRaw = (orig.videoMediaMetadata && orig.videoMediaMetadata.durationMillis) ||
      (matched1080p && matched1080p.videoMediaMetadata && matched1080p.videoMediaMetadata.durationMillis);

    return {
      id: origId,
      name: origName,
      sizeBytes4k: toNullableNonNegInt(orig.size),
      sizeBytes1080p: matched1080p ? toNullableNonNegInt(matched1080p.size) : null,
      durationMillis: toNullableNonNegInt(durationRaw),
      thumbnailLink: safeDriveThumbnailUrl(orig.thumbnailLink) || (matched1080p ? safeDriveThumbnailUrl(matched1080p.thumbnailLink) : null),
      previewUrl: `https://drive.google.com/file/d/${encodeURIComponent(origId)}/preview`,
      download4kUrl: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(origId)}`,
      download1080pUrl: matched1080pId
        ? `https://drive.google.com/uc?export=download&id=${encodeURIComponent(matched1080pId)}`
        : null
    };
  });
}

function createDriveAssertion(creds, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: creds.email,
    scope: DRIVE_READONLY_SCOPE,
    aud: TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600
  }));
  const unsigned = `${header}.${claims}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(creds.privateKey).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${unsigned}.${signature}`;
}

async function getDriveAccessToken({ env = process.env, fetchImpl = global.fetch } = {}) {
  const creds = PrivateSheets.credentialsFromEnv(env);
  if (!creds) {
    throw Object.assign(new Error('Google Drive service-account credentials are not configured'), {
      code: 'DRIVE_CREDENTIALS_NOT_CONFIGURED'
    });
  }
  if (typeof fetchImpl !== 'function') {
    throw Object.assign(new Error('fetch is not available'), { code: 'FETCH_UNAVAILABLE' });
  }
  const fingerprint = crypto.createHash('sha256').update(`${creds.email}\n${creds.privateKey}`).digest('hex');
  const now = Date.now();
  if (driveTokenCache.token && driveTokenCache.fingerprint === fingerprint && driveTokenCache.expiresAt - now > 120000) {
    return driveTokenCache.token;
  }

  const assertion = createDriveAssertion(creds);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      }).toString(),
      signal: controller.signal
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      throw Object.assign(new Error('Google Drive service-account token exchange failed'), {
        code: 'DRIVE_TOKEN_EXCHANGE_FAILED'
      });
    }
    const ttl = Math.max(300, Number(body.expires_in || 3600));
    driveTokenCache = {
      token: String(body.access_token),
      expiresAt: now + ttl * 1000,
      fingerprint
    };
    return driveTokenCache.token;
  } finally {
    clearTimeout(timer);
  }
}

async function listDriveFolderChildren(folderId, { accessToken, fetchImpl = global.fetch, maxPages = 5 } = {}) {
  if (!DRIVE_ID_RE.test(text(folderId))) {
    throw Object.assign(new Error('Invalid Drive folder ID'), { code: 'INVALID_DRIVE_FOLDER_ID' });
  }
  const files = [];
  let pageToken = '';
  for (let page = 0; page < maxPages; page += 1) {
    const params = new URLSearchParams({
      q: `'${text(folderId)}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType,size,videoMediaMetadata(durationMillis,width,height),thumbnailLink)',
      pageSize: '200',
      orderBy: 'name',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true'
    });
    if (pageToken) params.set('pageToken', pageToken);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(`${DRIVE_FILES_URL}?${params.toString()}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json'
        },
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }

    const body = await res.json().catch(() => ({}));
    if (!res.ok || !Array.isArray(body.files)) {
      throw Object.assign(new Error(`Google Drive files.list failed (${res.status})`), {
        code: 'DRIVE_LIST_FAILED',
        status: res.status
      });
    }
    files.push(...body.files);
    pageToken = text(body.nextPageToken);
    if (!pageToken) break;
  }
  return files;
}

async function fetchBookingMediaGallery(folderId, { env = process.env, fetchImpl = global.fetch, accessToken = '' } = {}) {
  const token = accessToken || await getDriveAccessToken({ env, fetchImpl });
  const rootFiles = await listDriveFolderChildren(folderId, { accessToken: token, fetchImpl });

  const sub1080pFolder = rootFiles.find(
    f => f && f.mimeType === FOLDER_MIME && text(f.name).toLowerCase() === SUBFOLDER_1080P_NAME && DRIVE_ID_RE.test(text(f.id))
  );

  let sub1080pFiles = [];
  if (sub1080pFolder) {
    sub1080pFiles = await listDriveFolderChildren(sub1080pFolder.id, { accessToken: token, fetchImpl });
  }

  return pairDriveVideos(rootFiles, sub1080pFiles);
}

function createPortalMediaHandler(deps = {}) {
  const getRuntime = deps.runtime || AuthApi._test.runtime;
  const loadBookings = deps.loadCustomerBookings || PortalBookings.loadCustomerBookings;
  const fetchGallery = deps.fetchBookingMediaGallery || fetchBookingMediaGallery;

  return async function handler(req, res) {
    noStore(res);
    if (String(req && req.method || '').toUpperCase() !== 'GET') {
      return send(res, 405, { ok: false, status: 'METHOD_NOT_ALLOWED' });
    }

    const env = deps.env || process.env;
    let config;
    try {
      config = getRuntime(env);
    } catch (_) {
      return send(res, 503, { ok: false, status: 'CUSTOMER_LOGIN_NOT_READY' });
    }
    if (!config) {
      return send(res, 404, { ok: false, status: 'FEATURE_DISABLED' });
    }

    if (typeof req.headers.host !== 'string' || req.headers.host.toLowerCase() !== config.host) {
      return send(res, 403, { ok: false, status: 'HOST_NOT_ALLOWED' });
    }

    const url = new URL(req.url || '/api/portal/media', config.origin);
    const bookingId = text(url.searchParams.get('booking_id') || url.searchParams.get('bookingId')).toUpperCase();
    if (!BOOKING_ID_RE.test(bookingId)) {
      return send(res, 400, { ok: false, status: 'INVALID_BOOKING_ID' });
    }

    const cookies = req.headers.cookie || '';
    const sessionToken = OAuth.readCookie(cookies, OAuth.SESSION_COOKIE);
    const sessionHash = sessionToken && /^[A-Za-z0-9_-]{43,100}$/.test(sessionToken)
      ? OAuth.tokenHash(sessionToken)
      : '';
    if (!sessionHash) {
      return send(res, 401, { ok: false, status: 'LOGIN_REQUIRED' });
    }

    try {
      const session = await config.store.readSession(sessionHash);
      if (!session || session.provider_id !== config.providerId) {
        res.setHeader('Set-Cookie', clearCookie(OAuth.SESSION_COOKIE));
        return send(res, 401, { ok: false, status: 'LOGIN_REQUIRED' });
      }
      if (!TestAdmission.isUserAllowed(session.line_user_id, config.admission)) {
        res.setHeader('Set-Cookie', clearCookie(OAuth.SESSION_COOKIE));
        return send(res, 403, { ok: false, status: 'CUSTOMER_TEST_ADMISSION_DENIED' });
      }

      const receipt = await config.store.findAcceptance(sessionHash, Terms.VERSION);
      const decision = AcceptOnce.decideAcceptOnce({ session, receipt });
      if (!decision.skip_agreement) {
        return send(res, 403, { ok: false, status: 'TERMS_ACCEPTANCE_REQUIRED', terms_version: Terms.VERSION });
      }

      const bookingPayload = await loadBookings(session.line_user_id, env);
      const owned = [
        ...(Array.isArray(bookingPayload && bookingPayload.active_bookings) ? bookingPayload.active_bookings : []),
        ...(Array.isArray(bookingPayload && bookingPayload.past_bookings) ? bookingPayload.past_bookings : [])
      ];
      const booking = owned.find(b => text(b && b.booking_id).toUpperCase() === bookingId);
      if (!booking) {
        return send(res, 403, { ok: false, status: 'BOOKING_ACCESS_DENIED' });
      }

      const folderId = extractDriveFolderId(booking.drive_link);
      if (!folderId) {
        return send(res, 200, {
          ok: true,
          booking_id: booking.booking_id,
          event_name: booking.event_name || '',
          folder_ready: false,
          videos: []
        });
      }

      const videos = await fetchGallery(folderId, { env, fetchImpl: deps.fetchImpl || global.fetch });
      return send(res, 200, {
        ok: true,
        booking_id: booking.booking_id,
        event_name: booking.event_name || '',
        folder_ready: true,
        videos
      });
    } catch (err) {
      const code = text(err && err.code);
      if (code === 'DRIVE_CREDENTIALS_NOT_CONFIGURED' || code === 'DRIVE_TOKEN_EXCHANGE_FAILED' || code === 'DRIVE_LIST_FAILED') {
        return send(res, 503, { ok: false, status: 'PORTAL_MEDIA_UNAVAILABLE' });
      }
      return send(res, 503, { ok: false, status: 'PORTAL_MEDIA_UNAVAILABLE' });
    }
  };
}

const defaultHandler = createPortalMediaHandler();

module.exports = defaultHandler;
module.exports._test = {
  BOOKING_ID_RE,
  DRIVE_ID_RE,
  extractDriveFolderId,
  safeDriveThumbnailUrl,
  stripExtension,
  isVideoFile,
  pairDriveVideos,
  getDriveAccessToken,
  listDriveFolderChildren,
  fetchBookingMediaGallery,
  createPortalMediaHandler,
  clearTokenCache: () => { driveTokenCache = { token: '', expiresAt: 0, fingerprint: '' }; }
};
