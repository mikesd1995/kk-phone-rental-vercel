'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PortalMedia = require('../api/portal/media');
const OAuth = require('../server/kk-customer-line-oauth');

const ROOT = path.resolve(__dirname, '..');

function mkRes() {
  const headers = {};
  let body = '';
  return {
    statusCode: 0,
    headers,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    end(chunk) { body = String(chunk || ''); },
    json() { return JSON.parse(body || '{}'); }
  };
}

test('pairDriveVideos pairs 4K originals with _1080p/<basename>_1080p.mp4, ignores .tmp.mp4, and falls back to null when missing', () => {
  const rootFiles = [
    {
      id: 'folder_1080p_id_0001',
      name: '_1080p',
      mimeType: 'application/vnd.google-apps.folder'
    },
    {
      id: '4k_clip_002_id_aaaa',
      name: 'VID_002.MOV',
      mimeType: 'video/quicktime',
      size: '524288000',
      videoMediaMetadata: { durationMillis: '61000', width: 3840, height: 2160 },
      thumbnailLink: 'https://lh3.googleusercontent.com/thumb-2'
    },
    {
      id: '4k_clip_001_id_bbbb',
      name: 'VID_001.MP4',
      mimeType: 'video/mp4',
      size: '410000000',
      videoMediaMetadata: { durationMillis: '45200', width: 3840, height: 2160 },
      thumbnailLink: 'https://lh3.googleusercontent.com/thumb-1'
    },
    {
      id: 'tmp_partial_id_cccc',
      name: 'VID_003.tmp.mp4',
      mimeType: 'video/mp4',
      size: '1024'
    },
    {
      id: 'photo_still_id_dddd',
      name: 'IMG_001.jpg',
      mimeType: 'image/jpeg',
      size: '3500000'
    }
  ];

  const sub1080pFiles = [
    {
      id: '1080p_clip_001_id_eeee',
      name: 'vid_001_1080p.mp4',
      mimeType: 'video/mp4',
      size: '82000000',
      videoMediaMetadata: { durationMillis: '45200', width: 1920, height: 1080 }
    },
    {
      id: '1080p_partial_id_ffff',
      name: 'VID_002_1080p.tmp.mp4',
      mimeType: 'video/mp4',
      size: '12345'
    }
  ];

  const paired = PortalMedia._test.pairDriveVideos(rootFiles, sub1080pFiles);
  assert.equal(paired.length, 2);

  // Naturally sorted: VID_001 first (paired with 1080p)
  assert.deepEqual(paired[0], {
    id: '4k_clip_001_id_bbbb',
    name: 'VID_001.MP4',
    sizeBytes4k: 410000000,
    sizeBytes1080p: 82000000,
    durationMillis: 45200,
    thumbnailLink: 'https://lh3.googleusercontent.com/thumb-1',
    previewUrl: 'https://drive.google.com/file/d/4k_clip_001_id_bbbb/preview',
    download4kUrl: 'https://drive.google.com/uc?export=download&id=4k_clip_001_id_bbbb',
    download1080pUrl: 'https://drive.google.com/uc?export=download&id=1080p_clip_001_id_eeee'
  });

  // VID_002 missing completed 1080p (only .tmp.mp4 exists) -> null fallback
  assert.deepEqual(paired[1], {
    id: '4k_clip_002_id_aaaa',
    name: 'VID_002.MOV',
    sizeBytes4k: 524288000,
    sizeBytes1080p: null,
    durationMillis: 61000,
    thumbnailLink: 'https://lh3.googleusercontent.com/thumb-2',
    previewUrl: 'https://drive.google.com/file/d/4k_clip_002_id_aaaa/preview',
    download4kUrl: 'https://drive.google.com/uc?export=download&id=4k_clip_002_id_aaaa',
    download1080pUrl: null
  });
});

test('extractDriveFolderId validates strict HTTPS Google Drive folder URLs only', () => {
  const { extractDriveFolderId } = PortalMedia._test;
  assert.equal(extractDriveFolderId('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(extractDriveFolderId('https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(extractDriveFolderId('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(extractDriveFolderId('https://evil.example.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'), '');
  assert.equal(extractDriveFolderId('http://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'), '');
  assert.equal(extractDriveFolderId('https://drive.google.com/drive/folders/short'), '');
});

test('api/portal/media enforces auth, Terms acceptance, booking ownership isolation, and returns paired videos', async () => {
  const USER_A = 'U' + 'a'.repeat(32);
  const TOKEN_A = OAuth.randomToken(32);
  const HASH_A = OAuth.tokenHash(TOKEN_A);
  const FOLDER_A = '1FolderOwnedByCustomerA0001';

  let acceptedTerms = false;
  const queriedFolders = [];

  const handler = PortalMedia._test.createPortalMediaHandler({
    runtime: () => ({
      admission: { enabled: false },
      providerId: 'prov-1',
      origin: 'https://kk-phone-rental.vercel.app',
      host: 'kk-phone-rental.vercel.app',
      store: {
        async readSession(hash) {
          if (hash !== HASH_A) return null;
          return { authentication: 'LINE_ID_TOKEN_SERVER_VERIFIED', provider_id: 'prov-1', line_user_id: USER_A };
        },
        async findAcceptance(hash) {
          if (!acceptedTerms || hash !== HASH_A) return null;
          return {
            provider_id: 'prov-1',
            line_user_id: USER_A,
            terms_version: 'KK-TERMS-2026-11-06',
            evidence_verified: true,
            evidence_source: 'AUTHENTICATED_WEB_ACTION',
            accepted_at: new Date().toISOString(),
            evidence_reference: 'web:synthetic-reference-0123456789'
          };
        }
      }
    }),
    loadCustomerBookings: async (lineUserId) => {
      assert.equal(lineUserId, USER_A);
      return {
        active_bookings: [
          {
            booking_id: 'BK-20261219-001',
            event_name: 'Bangkok Concert Night',
            drive_link: `https://drive.google.com/drive/folders/${FOLDER_A}`
          },
          {
            booking_id: 'BK-20261219-002',
            event_name: 'Pending Upload Concert',
            drive_link: ''
          }
        ],
        past_bookings: []
      };
    },
    fetchBookingMediaGallery: async (folderId) => {
      queriedFolders.push(folderId);
      return PortalMedia._test.pairDriveVideos(
        [{
          id: 'vid_orig_4k_0001',
          name: 'CLIP_01.mp4',
          mimeType: 'video/mp4',
          size: '350000000',
          videoMediaMetadata: { durationMillis: '30000' },
          thumbnailLink: 'https://lh3.googleusercontent.com/clip-01'
        }],
        [{
          id: 'vid_1080p_0001',
          name: 'CLIP_01_1080p.mp4',
          mimeType: 'video/mp4',
          size: '65000000'
        }]
      );
    }
  });

  // 1. POST rejected with 405
  const postRes = mkRes();
  await handler({ method: 'POST', url: '/api/portal/media?booking_id=BK-20261219-001', headers: { host: 'kk-phone-rental.vercel.app' } }, postRes);
  assert.equal(postRes.statusCode, 405);

  // 2. Invalid booking ID rejected with 400
  const badIdRes = mkRes();
  await handler({ method: 'GET', url: '/api/portal/media?booking_id=INVALID', headers: { host: 'kk-phone-rental.vercel.app' } }, badIdRes);
  assert.equal(badIdRes.statusCode, 400);
  assert.equal(badIdRes.json().status, 'INVALID_BOOKING_ID');

  // 3. Unauthenticated guest rejected with 401
  const guestRes = mkRes();
  await handler({ method: 'GET', url: '/api/portal/media?booking_id=BK-20261219-001', headers: { host: 'kk-phone-rental.vercel.app' } }, guestRes);
  assert.equal(guestRes.statusCode, 401);
  assert.equal(guestRes.json().status, 'LOGIN_REQUIRED');

  // 4. Authenticated without accepted Terms -> 403 TERMS_ACCEPTANCE_REQUIRED
  const unacceptedRes = mkRes();
  await handler({
    method: 'GET',
    url: '/api/portal/media?booking_id=BK-20261219-001',
    headers: { host: 'kk-phone-rental.vercel.app', cookie: `${OAuth.SESSION_COOKIE}=${TOKEN_A}` }
  }, unacceptedRes);
  assert.equal(unacceptedRes.statusCode, 403);
  assert.equal(unacceptedRes.json().status, 'TERMS_ACCEPTANCE_REQUIRED');

  // 5. Authenticated Customer A requesting someone else's booking BK-20261219-999 -> 403 BOOKING_ACCESS_DENIED (Drive never called!)
  acceptedTerms = true;
  const otherRes = mkRes();
  await handler({
    method: 'GET',
    url: '/api/portal/media?booking_id=BK-20261219-999',
    headers: { host: 'kk-phone-rental.vercel.app', cookie: `${OAuth.SESSION_COOKIE}=${TOKEN_A}` }
  }, otherRes);
  assert.equal(otherRes.statusCode, 403);
  assert.equal(otherRes.json().status, 'BOOKING_ACCESS_DENIED');
  assert.equal(queriedFolders.length, 0);

  // 6. Owned booking without Drive link -> 200 folder_ready: false, videos: []
  const pendingRes = mkRes();
  await handler({
    method: 'GET',
    url: '/api/portal/media?booking_id=BK-20261219-002',
    headers: { host: 'kk-phone-rental.vercel.app', cookie: `${OAuth.SESSION_COOKIE}=${TOKEN_A}` }
  }, pendingRes);
  assert.equal(pendingRes.statusCode, 200);
  assert.equal(pendingRes.json().folder_ready, false);
  assert.deepEqual(pendingRes.json().videos, []);
  assert.equal(queriedFolders.length, 0);

  // 7. Owned booking with Drive folder -> 200 paired 4K + 1080p JSON
  const okRes = mkRes();
  await handler({
    method: 'GET',
    url: '/api/portal/media?booking_id=BK-20261219-001',
    headers: { host: 'kk-phone-rental.vercel.app', cookie: `${OAuth.SESSION_COOKIE}=${TOKEN_A}` }
  }, okRes);
  assert.equal(okRes.statusCode, 200);
  const okBody = okRes.json();
  assert.equal(okBody.ok, true);
  assert.equal(okBody.folder_ready, true);
  assert.equal(okBody.videos.length, 1);
  assert.equal(okBody.videos[0].download4kUrl, 'https://drive.google.com/uc?export=download&id=vid_orig_4k_0001');
  assert.equal(okBody.videos[0].download1080pUrl, 'https://drive.google.com/uc?export=download&id=vid_1080p_0001');
  assert.deepEqual(queriedFolders, [FOLDER_A]);
});

test('Portal Media Gallery UI, CSP headers, and Windows FFmpeg transcoder script match hard constraints', () => {
  const html = fs.readFileSync(path.join(ROOT, 'portal/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'portal/portal.js'), 'utf8');
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const ps1 = fs.readFileSync(path.join(ROOT, 'scripts/local-media-transcoder.ps1'), 'utf8');

  // Strict CSP preserved on portal UI
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(js, /\.innerHTML\s*=|insertAdjacentHTML/i);
  assert.doesNotMatch(js, /\.style\.[a-zA-Z]+\s*=/);

  // Required Portal UI elements and copy
  assert.ok(html.includes('id="portal-media-modal"'));
  assert.ok(html.includes('id="portal-media-iframe"'));
  assert.ok(js.includes("MEDIA_API = '/api/portal/media'"));
  assert.ok(js.includes('🎬 โหลด 4K ต้นฉบับ'));
  assert.ok(js.includes('⚡ โหลด 1080p คมชัดพิเศษ'));
  assert.ok(js.includes('กำลังเตรียมไฟล์ 1080p'));
  assert.ok(js.includes('Files'));

  // CSP allows Drive iframe embed + Googleusercontent thumbnails while staying locked down
  const portalHdr = vercel.headers.find(h => h.source === '/portal/(.*)');
  const csp = portalHdr.headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /frame-src https:\/\/drive\.google\.com/);
  assert.match(csp, /https:\/\/\*\.googleusercontent\.com/);
  assert.match(csp, /frame-ancestors 'none'/);

  // vercel.json schema hygiene: /api/portal/media in headers (not rewrites) and every rewrite has source+destination only
  assert.ok(vercel.headers.some(h => h.source === '/api/portal/media'));
  for (const rw of vercel.rewrites || []) {
    assert.ok(rw.source && rw.destination, `Invalid rewrite entry: ${JSON.stringify(rw)}`);
    assert.equal('headers' in rw, false, `Rewrite entry must not contain headers: ${rw.source}`);
  }

  // PowerShell transcoder contract
  assert.match(ps1, /\[string\]\$WatchDir/);
  assert.match(ps1, /ffprobe/i);
  assert.match(ps1, /bt2020/i);
  assert.match(ps1, /tonemap=tonemap=hable/);
  assert.match(ps1, /h264_nvenc/);
  assert.match(ps1, /-cq[\s\S]{0,20}19/);
  assert.match(ps1, /libx264/);
  assert.match(ps1, /-crf[\s\S]{0,20}19/);
  assert.match(ps1, /scale=1920:1080.*flags=lanczos/);
  assert.match(ps1, /yuv420p/);
  assert.match(ps1, /-c:a[\s\S]{0,20}copy/);
  assert.match(ps1, /\+faststart/);
  assert.match(ps1, /\.tmp\.mp4/);
  assert.match(ps1, /Move-Item/);
});
