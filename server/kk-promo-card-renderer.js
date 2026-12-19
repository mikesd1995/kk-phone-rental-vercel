'use strict';

// Branded 1080x1350 (4:5) Promo Card PNG Renderer for Telegram Review & X Publishing.
// Uses @resvg/resvg-js (Rust HarfBuzz/rustybuzz) + bundled Noto Sans Thai & Noto Sans TTFs
// for razor-sharp Thai vowel/tone shaping with zero system font dependency.

const { getSiteHost, isAllowedSiteHost } = require('./site-origin');
const fs = require('node:fs');
const path = require('node:path');
// Keep URL validation and SVG generation independent of the native PNG renderer.
const LinePoster = require('./line-poster');
const FleetSunset = require('./kk-fleet-sunset-guard');

const ASSETS_DIR = path.resolve(__dirname, '..', 'assets');
const FONTS_DIR = path.join(ASSETS_DIR, 'fonts');
const FONT_FILES = [
  path.join(FONTS_DIR, 'NotoSansThai-Bold.ttf'),
  path.join(FONTS_DIR, 'NotoSansThai-Regular.ttf'),
  path.join(FONTS_DIR, 'NotoSans-Bold.ttf'),
  path.join(FONTS_DIR, 'NotoSans-Regular.ttf')
].filter(p => fs.existsSync(p));

const CANVA_TEMPLATE_HQ_PATH = path.join(ASSETS_DIR, 'templates', 'kk-canva-promo-base-hq.png');
const CANVA_TEMPLATE_PATH = path.join(ASSETS_DIR, 'templates', 'kk-canva-promo-base.jpg');
const CANVA_POSTER_SLOT = Object.freeze({ x: 35, y: 280, width: 534, height: 624, rx: 22 });
let cachedCanvaTemplateDataUri = null;

function getCanvaTemplateDataUri() {
  if (cachedCanvaTemplateDataUri !== null) return cachedCanvaTemplateDataUri;
  try {
    if (fs.existsSync(CANVA_TEMPLATE_HQ_PATH)) {
      cachedCanvaTemplateDataUri = `data:image/png;base64,${fs.readFileSync(CANVA_TEMPLATE_HQ_PATH).toString('base64')}`;
      return cachedCanvaTemplateDataUri;
    }
    if (fs.existsSync(CANVA_TEMPLATE_PATH)) {
      cachedCanvaTemplateDataUri = `data:image/jpeg;base64,${fs.readFileSync(CANVA_TEMPLATE_PATH).toString('base64')}`;
      return cachedCanvaTemplateDataUri;
    }
  } catch (_) {
    // Fall back gracefully to editorial SVG card if template image is unavailable.
  }
  cachedCanvaTemplateDataUri = '';
  return cachedCanvaTemplateDataUri;
}

const MAX_POSTER_BYTES = 4 * 1024 * 1024;
const MIN_POSTER_BYTES = 1024;
const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

function detectMimeFromMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  // WEBP: RIFF....WEBP
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
}

function isValidImageMagic(buf) {
  return Boolean(detectMimeFromMagic(buf));
}

function detectImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  // PNG IHDR
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return (width > 0 && height > 0) ? { width, height } : null;
  }
  // JPEG SOF0/SOF1/SOF2
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 8 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(i + 2);
      if (len < 2) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        return (width > 0 && height > 0) ? { width, height } : null;
      }
      i += 2 + len;
    }
    return null;
  }
  // WEBP VP8X / VP8L / VP8
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = buf.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + buf.readUIntLE(24, 3);
      const height = 1 + buf.readUIntLE(27, 3);
      return (width > 0 && height > 0) ? { width, height } : null;
    }
    if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return (width > 0 && height > 0) ? { width, height } : null;
    }
    if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return (width > 0 && height > 0) ? { width, height } : null;
    }
  }
  return null;
}

function extractGoogleDriveFileId(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{6,})/,
    /[?&]id=([a-zA-Z0-9_-]{6,})/,
    /\/thumbnail\?id=([a-zA-Z0-9_-]{6,})/,
    /googleusercontent\.com\/d\/([a-zA-Z0-9_-]{6,})/,
    /uc\?export=(?:view|download)&id=([a-zA-Z0-9_-]{6,})/
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && m[1]) {
      try { return decodeURIComponent(m[1]).trim(); } catch (_) { return m[1].trim(); }
    }
  }
  return '';
}

function resolveLocalStorefrontAssetPath(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  let pathname = '';
  if (clean.startsWith('/assets/')) {
    pathname = clean.split(/[?#]/)[0];
  } else {
    try {
      const u = new URL(clean);
      if (u.protocol === 'https:' && !u.username && !u.password &&
          isAllowedSiteHost(u.host) && u.pathname.startsWith('/assets/')) {
        pathname = u.pathname;
      }
    } catch (_) {
      return '';
    }
  }
  if (!pathname) return '';
  let decoded = pathname;
  try { decoded = decodeURIComponent(pathname); } catch (_) { return ''; }
  if (!/\.(jpe?g|png|webp)$/i.test(decoded)) return '';
  const rel = decoded.replace(/^\/assets\/+/i, '');
  const resolved = path.resolve(ASSETS_DIR, rel);
  if (!resolved.startsWith(ASSETS_DIR + path.sep)) return '';
  try {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  } catch (_) {
    return '';
  }
  return '';
}

function loadLocalPosterBuffer(rawUrl) {
  const filePath = resolveLocalStorefrontAssetPath(rawUrl);
  if (!filePath) return null;
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < MIN_POSTER_BYTES || buf.length > MAX_POSTER_BYTES) return null;
    const mime = detectMimeFromMagic(buf);
    if (!mime) return null;
    return {
      mime,
      buf,
      dimensions: detectImageDimensions(buf)
    };
  } catch (_) {
    return null;
  }
}

function buildWsrvFallbackUrl(rawUrl) {
  if (!isSafeExternalPosterUrl(rawUrl)) return '';
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      host === 'wsrv.nl' ||
      host === 'images.weserv.nl' ||
      host === 'drive.google.com' ||
      host === 'googleusercontent.com' ||
      host.endsWith('.googleusercontent.com') ||
      isAllowedSiteHost(host)
    ) {
      return '';
    }
    return `https://wsrv.nl/?url=${encodeURIComponent(u.toString())}&w=1200&we=1&output=jpg&q=92`;
  } catch (_) {
    return '';
  }
}

function buildPosterUrlCandidates(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return [];
  if (clean.startsWith('/assets/')) {
    return resolveLocalStorefrontAssetPath(clean) ? [clean] : [];
  }
  if (!isSafeExternalPosterUrl(clean)) return [];
  const out = [];
  const pushUnique = (u) => {
    if (u && !out.includes(u)) out.push(u);
  };
  let upgradedExternal = '';
  try {
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();
    // Mirror storefront 3-tier Google Drive loader (script.js getImgCandidates) with HD w1200 first.
    if (host === 'drive.google.com' || host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com')) {
      const driveId = extractGoogleDriveFileId(clean);
      if (driveId) {
        const enc = encodeURIComponent(driveId);
        pushUnique(`https://drive.google.com/thumbnail?id=${enc}&sz=w1200`);
        pushUnique(clean);
        pushUnique(`https://lh3.googleusercontent.com/d/${enc}=w1200`);
        pushUnique(`https://drive.google.com/uc?export=view&id=${enc}`);
        return out;
      }
    }
    // Upgrade IMPACT calendar /thumbs/ URLs to full-resolution original poster when available.
    if (host === 'www.impact.co.th' && u.pathname.includes('/media/com_eventbooking/images/thumbs/')) {
      const full = new URL(u.toString());
      full.pathname = u.pathname.replace('/media/com_eventbooking/images/thumbs/', '/media/com_eventbooking/images/');
      upgradedExternal = full.toString();
      pushUnique(upgradedExternal);
    }
  } catch (_) {
    // Keep original URL only.
  }
  pushUnique(clean);
  // Zero-cost global CDN image proxy fallback when ticketing WAF/CDN blocks Vercel datacenter IPs (e.g. ThaiTicketMajor).
  if (upgradedExternal) pushUnique(buildWsrvFallbackUrl(upgradedExternal));
  pushUnique(buildWsrvFallbackUrl(clean));
  return out;
}

function computeZeroCropPosterBox(dimensions) {
  const { x, y, width, height } = CANVA_POSTER_SLOT;
  let inset = 10;
  if (dimensions && dimensions.width > 0 && dimensions.height > 0) {
    const ar = dimensions.width / dimensions.height;
    // Close portrait match (4:5 or 3:4): tighter 4px frame edge; square/landscape/ultra-tall: 12px safe breathing margin.
    if (ar >= 0.76 && ar <= 0.96) {
      inset = 4;
    } else {
      inset = 12;
    }
  }
  return {
    x: x + inset,
    y: y + inset,
    width: width - inset * 2,
    height: height - inset * 2,
    inset
  };
}

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function splitGraphemes(str) {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('th', { granularity: 'grapheme' });
    return Array.from(seg.segment(str), (x) => x.segment);
  }
  return Array.from(str);
}

function clip(s, max) {
  const str = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!str) return '';
  const gs = splitGraphemes(str);
  if (gs.length <= max) return str;
  const cut = gs.slice(0, Math.max(1, max - 1)).join('')
    .replace(/[\u0E40-\u0E44]+$/u, '')
    .trimEnd();
  return `${cut || gs[0]}…`;
}

function clipSmart(s, max) {
  const str = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!str) return '';
  const gs = splitGraphemes(str);
  if (gs.length <= max) return str;
  const raw = gs.slice(0, Math.max(1, max - 1)).join('');
  const lastSpace = raw.lastIndexOf(' ');
  const candidate = lastSpace >= Math.floor(raw.length * 0.55) ? raw.slice(0, lastSpace) : raw;
  const clean = candidate
    .replace(/[\u0E40-\u0E44]+$/u, '')
    .replace(/[\s\-·•|/]+$/, '')
    .trimEnd();
  return `${clean || raw.trimEnd()}…`;
}

function parseIsoYear(rawDate) {
  const s = String(rawDate || '').trim();
  let m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    let y = Number(m[1]);
    if (y > 2500) y -= 543;
    return y;
  }
  m = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (m) {
    let y = Number(m[3]);
    if (y > 2500) y -= 543;
    return y;
  }
  return 0;
}

function summarizeOfferedTagline(openPackages, en, eventDate = '') {
  const pkgs = FleetSunset.filterActiveFleetPackages(
    Array.isArray(openPackages) ? openPackages : [],
    eventDate
  );
  const models = [];
  const lenses = [];
  for (const p of pkgs) {
    if (!p) continue;
    if (p.available_count !== undefined && p.available_count !== '' && Number(p.available_count) <= 0) continue;
    const m = String(p.model_display || p.model_group || '').trim();
    const l = String(p.lens_display || p.lens_group || '').trim();
    if (m && !models.some(x => x.toLowerCase() === m.toLowerCase())) models.push(m);
    if (l && !/^none$/i.test(l) && !lenses.some(x => x.toLowerCase() === l.toLowerCase())) lenses.push(l);
  }
  if (models.length) {
    const modelPart = models.slice(0, 2).join(' / ');
    if (lenses.length) {
      return en
        ? `${modelPart} · ${lenses.slice(0, 2).join(' / ')} Lens`
        : `${modelPart} · เลนส์ ${lenses.slice(0, 2).join(' / ')}`;
    }
    return en ? `${modelPart} · Concert Camera Rental` : `${modelPart} · เช่ามือถือถ่ายคอนเสิร์ต`;
  }
  return en
    ? 'Concert Camera Phone & Telephoto Lens Rental'
    : 'เช่ามือถือซูมคอนเสิร์ต · รับ-คืนหน้างาน';
}

function wrapLines(text, maxCharsPerLine = 28, maxLines = 2) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!clean) return ['KK Phone Rental'];
  const words = clean.split(' ');
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if ((current.length + 1 + w.length) <= maxCharsPerLine) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  const usedCount = lines.reduce((acc, l) => acc + l.split(' ').length, 0);
  if (lines.length < maxLines) {
    const rest = words.slice(usedCount).join(' ');
    if (rest) lines.push(clip(rest, maxCharsPerLine + 2));
  } else if (usedCount < words.length) {
    lines[maxLines - 1] = clip(lines[maxLines - 1] + ' ' + words.slice(usedCount).join(' '), maxCharsPerLine + 2);
  }
  return lines.slice(0, maxLines).map(l => clip(l, maxCharsPerLine + 4));
}

function isSafeExternalPosterUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase().replace(/\.+$/, '');
    if (!h) return false;
    // Reject lookalikes of a first-party image origin on direct fetches and
    // redirects too. Never forward these URLs to the external proxy.
    if ((u.port || h !== u.hostname) && isAllowedSiteHost(h)) return false;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h)) return false;
    if (h.includes(':')) return false;
    return true;
  } catch (_) {
    return false;
  }
}

async function fetchRemotePosterBuffer(url, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  let currentUrl = url;
  let r = null;
  try {
    for (let hop = 0; hop <= 2; hop++) {
      if (!isSafeExternalPosterUrl(currentUrl)) { r = null; break; }
      const uObj = new URL(currentUrl);
      const isProxy = uObj.hostname.toLowerCase() === 'wsrv.nl';
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': 'image/avif,image/webp,image/apng,image/jpeg,image/png,*/*;q=0.8',
        'Accept-Language': 'th-TH,th;q=0.9,en-US;q=0.8,en;q=0.7'
      };
      if (!isProxy) {
        headers.Referer = `${uObj.origin}/`;
      }
      r = await fetchImpl(currentUrl, {
        headers,
        redirect: 'manual',
        signal: controller.signal
      });
      if (r && [301, 302, 303, 307, 308].includes(r.status)) {
        const loc = r.headers && typeof r.headers.get === 'function' ? r.headers.get('location') : '';
        discardBody(r);
        if (!loc) { r = null; break; }
        currentUrl = new URL(loc, currentUrl).toString();
        r = null;
        continue;
      }
      break;
    }
    if (!r) return null;
    if (!r.ok || (r.url && !isSafeExternalPosterUrl(r.url))) { discardBody(r); return null; }
    const headerMime = String(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-type') : '').split(';')[0].trim().toLowerCase();
    if (headerMime && !ALLOWED_IMAGE_MIME.has(headerMime) && headerMime !== 'application/octet-stream') { discardBody(r); return null; }
    const declaredLen = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : 0);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_POSTER_BYTES) { discardBody(r); return null; }
    // Body is read while the abort deadline is still armed, with a hard byte cap (handles chunked/no-length bodies).
    const buf = await readBodyCapped(r, MAX_POSTER_BYTES);
    if (!buf || buf.length < MIN_POSTER_BYTES || buf.length > MAX_POSTER_BYTES) return null;
    const magicMime = detectMimeFromMagic(buf);
    if (!magicMime) return null;
    return {
      mime: magicMime,
      buf,
      dimensions: detectImageDimensions(buf)
    };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
    // Close any request/body still in flight (no-op once the body has been fully consumed).
    try { controller.abort(); } catch (_) {}
  }
}

function discardBody(r) {
  try {
    const body = r && r.body;
    if (body && typeof body.cancel === 'function') {
      const p = body.cancel();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    }
  } catch (_) {}
}

async function readBodyCapped(r, maxBytes) {
  const stream = r && r.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (_) {}
        return null;
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  }
  // Native fetch Responses always expose a streaming body; a native Response without one is unexpected -> fail closed.
  if (typeof Response === 'function' && r instanceof Response) return null;
  // Injected (non-native) fetch implementations without streams: only accept a declared, in-cap length when present.
  const declared = Number(r && r.headers && typeof r.headers.get === 'function' ? r.headers.get('content-length') : NaN);
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!r || typeof r.arrayBuffer !== 'function') return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.length > maxBytes ? null : buf;
}

async function loadPosterBuffer({ eventId, posterUrl, env = process.env, fetchImpl = fetch, preferTelegramSafe = false } = {}) {
  // 1) Fast path: local storefront asset checked into /assets/ (zero network latency)
  const localAsset = loadLocalPosterBuffer(posterUrl);
  if (localAsset) {
    return {
      buf: localAsset.buf,
      mime: localAsset.mime,
      dimensions: localAsset.dimensions,
      source: 'local'
    };
  }

  // 2) Direct storefront poster URL candidates (HD upgrade -> direct origin -> Drive mirrors -> wsrv.nl CDN fallback)
  let webpFallback = null;
  for (const candidateUrl of buildPosterUrlCandidates(posterUrl)) {
    if (candidateUrl.startsWith('/assets/')) continue;
    try {
      const fetched = await fetchRemotePosterBuffer(candidateUrl, fetchImpl);
      if (fetched) {
        if (preferTelegramSafe && fetched.mime === 'image/webp') {
          if (!webpFallback) {
            webpFallback = {
              buf: fetched.buf,
              mime: fetched.mime,
              dimensions: fetched.dimensions,
              source: 'remote'
            };
          }
          continue;
        }
        return {
          buf: fetched.buf,
          mime: fetched.mime,
          dimensions: fetched.dimensions,
          source: 'remote'
        };
      }
    } catch (_) {
      // Try next candidate URL.
    }
  }
  if (webpFallback) return webpFallback;

  // 3) Fallback: LinePoster lookup by eventId when posterUrl was missing or all direct/proxy fetches failed
  try {
    if (eventId && /^EVT-[A-Z0-9-]{3,180}$/i.test(String(eventId))) {
      const out = await LinePoster.fetchPoster(String(eventId), fetchImpl, env);
      if (out && out.status === 200 && Buffer.isBuffer(out.body) && out.body.length >= MIN_POSTER_BYTES && out.body.length <= MAX_POSTER_BYTES) {
        const magicMime = detectMimeFromMagic(out.body);
        if (magicMime && ALLOWED_IMAGE_MIME.has(magicMime)) {
          return {
            buf: out.body,
            mime: magicMime,
            dimensions: detectImageDimensions(out.body),
            source: 'line_poster'
          };
        }
      }
    }
  } catch (_) {
    // Graceful fallback to caller.
  }

  return null;
}

async function loadPosterAsset({ eventId, posterUrl, env = process.env, fetchImpl = fetch } = {}) {
  const loaded = await loadPosterBuffer({ eventId, posterUrl, env, fetchImpl });
  if (!loaded) return { dataUri: '', dimensions: null };
  return {
    dataUri: `data:${loaded.mime};base64,${loaded.buf.toString('base64')}`,
    dimensions: loaded.dimensions
  };
}

async function loadPosterDataUri(options = {}) {
  const asset = await loadPosterAsset(options);
  return asset.dataUri;
}

function buildCanvaPromoCardSvg({
  eventName = 'Concert Event',
  eventDate = '',
  venue = '',
  minPrice = 0,
  phones = 0,
  lenses = 0,
  daysAway = null,
  explicitSoldOut = false,
  lang = 'th',
  badgeLabel = '',
  posterDataUri = '',
  posterDimensions = null
} = {}) {
  const baseDataUri = getCanvaTemplateDataUri();
  const en = String(lang || 'th').toLowerCase() === 'en';
  const { x, y, width, height, rx } = CANVA_POSTER_SLOT;
  const fitBox = computeZeroCropPosterBox(posterDimensions);
  const titleLines = wrapLines(eventName, 29, 2);
  const dateText = clip(eventDate || (en ? 'Upcoming Date' : 'รอบงานเร็วๆ นี้'), 28);
  const venueText = clip(venue || 'Bangkok', 36);
  const priceNum = Number(minPrice) || 0;
  const priceText = priceNum > 0
    ? (en ? `From ${priceNum.toLocaleString('en-US')} THB/day` : `เริ่ม ${priceNum.toLocaleString('en-US')}฿ / วัน`)
    : (en ? 'Check Live Rates' : 'เช็กราคาหน้าเว็บ');
  const slotText = explicitSoldOut
    ? (en ? 'Sold Out · Waitlist Only' : 'คิวเต็มครบทุกเครื่องแล้ว')
    : ((phones > 0 || lenses > 0)
      ? (en ? `Available: ${phones} Phone · ${lenses} Lens` : `คิวว่าง: มือถือ ${phones} · เลนส์ ${lenses}`)
      : (en ? 'Open for Booking' : 'เปิดรับจองคิวแล้ว'));
  const resolvedBadge = badgeLabel
    || (explicitSoldOut ? (en ? 'SOLD OUT' : 'คิวเต็มแล้ว · SOLD OUT') : '')
    || (daysAway === 0 ? (en ? 'TODAY · VENUE HANDOVER' : 'งานวันนี้ · รับหน้างาน') : '')
    || (phones === 1 ? (en ? 'LAST DEVICE LEFT' : 'เหลือคิวสุดท้าย · ด่วน!') : '')
    || (en ? 'OPEN FOR BOOKING' : 'เปิดรับจองคิว · LIVE');
  const topPill = clip(resolvedBadge, 26);

  // Zero-crop fitting: full official poster always rendered with xMidYMid meet inside safe breathing margins,
  // backed by a matching soft-blurred ambient backdrop of the same poster so no text or logo is ever cut off.
  const posterInterior = posterDataUri
    ? `
      <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#0A1836"/>
      <image href="${posterDataUri}" x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" filter="url(#canvaAmbientBlur)" opacity="0.62"/>
      <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#071229" fill-opacity="0.22"/>
      <image href="${posterDataUri}" x="${fitBox.x}" y="${fitBox.y}" width="${fitBox.width}" height="${fitBox.height}" preserveAspectRatio="xMidYMid meet"/>
    `
    : `
      <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="url(#canvaFallbackGrad)"/>
      <circle cx="${x + width - 60}" cy="${y + 90}" r="140" fill="#2563EB" opacity="0.22"/>
      <circle cx="${x + 70}" cy="${y + height - 80}" r="130" fill="#38BDF8" opacity="0.16"/>
      <rect x="${x + 76}" y="${y + 44}" width="${width - 152}" height="44" rx="22" fill="#10B981" fill-opacity="0.22" stroke="#34D399" stroke-width="1.5"/>
      <text x="${x + width / 2}" y="${y + 73}" text-anchor="middle" fill="#6EE7B7" font-family="Noto Sans Thai, Noto Sans" font-size="20" font-weight="700">${escXml(topPill)}</text>
      ${titleLines.map((ln, idx) => `<text x="${x + width / 2}" y="${y + 204 + idx * 42}" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="28" font-weight="700">${escXml(ln)}</text>`).join('\n      ')}
      <text x="${x + width / 2}" y="${y + 344}" text-anchor="middle" fill="#BAE6FD" font-family="Noto Sans Thai, Noto Sans" font-size="24" font-weight="700">${escXml(dateText)}</text>
      <text x="${x + width / 2}" y="${y + 384}" text-anchor="middle" fill="#CBD5E1" font-family="Noto Sans Thai, Noto Sans" font-size="20">${escXml(venueText)}</text>
      <rect x="${x + 56}" y="${y + 432}" width="${width - 112}" height="58" rx="16" fill="url(#canvaPriceGrad)"/>
      <text x="${x + width / 2}" y="${y + 470}" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="27" font-weight="700">${escXml(priceText)}</text>
      <rect x="${x + 56}" y="${y + 508}" width="${width - 112}" height="52" rx="14" fill="#0F172A" fill-opacity="0.82" stroke="#38BDF8" stroke-opacity="0.55" stroke-width="1.5"/>
      <text x="${x + width / 2}" y="${y + 542}" text-anchor="middle" fill="#E0F2FE" font-family="Noto Sans Thai, Noto Sans" font-size="22" font-weight="700">${escXml(slotText)}</text>
    `;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <clipPath id="canvaPosterSlot">
      <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" ry="${rx}"/>
    </clipPath>
    <filter id="canvaAmbientBlur" x="-12%" y="-12%" width="124%" height="124%">
      <feGaussianBlur stdDeviation="20"/>
    </filter>
    <linearGradient id="canvaFallbackGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#091633"/>
      <stop offset="100%" stop-color="#173470"/>
    </linearGradient>
    <linearGradient id="canvaPriceGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  ${baseDataUri ? `<image href="${baseDataUri}" x="0" y="0" width="1024" height="1024"/>` : '<rect width="1024" height="1024" fill="#0B1936"/>'}
  <g clip-path="url(#canvaPosterSlot)">
    ${posterInterior}
  </g>
  <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" ry="${rx}" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-opacity="0.96"/>
</svg>`;
}

function buildPromoCardSvg(options = {}) {
  const styleKey = String(options.templateStyle || 'canva').toLowerCase();
  const isEn = String(options.lang || 'th').toLowerCase() === 'en';
  if (!isEn && (styleKey === 'canva' || styleKey === 'standard') && getCanvaTemplateDataUri()) {
    return buildCanvaPromoCardSvg(options);
  }
  return buildDarkEditorialPromoCardSvg(options);
}

// Fit the complete booking address in the 1080px artwork, including wide DNS
// labels. Keep the standard single-line layout for short domains.
function contactFooter(prefix, y, size) {
  const host = getSiteHost();
  const contact = 'LINE @827blnmo  •  X @KK_PhoneRental';
  const line = (label, baseline, px) =>
    `<text x="540" y="${baseline}" text-anchor="middle" fill="#93C5FD" font-family="Noto Sans Thai, Noto Sans" font-size="${px}" font-weight="700">${escXml(label)}</text>`;
  const address = prefix + host;
  const units = host.length * 0.7 + (host.match(/[mw]/g) || []).length * 0.3;
  if (units <= 18.5) return line(`${address}  •  ${contact}`, y, size);

  const fontSize = Math.floor(940 / (units + (prefix ? 7 : 0)));
  if (fontSize >= 16) {
    return line(address, 1272, Math.min(fontSize, 24)) + '\n' + line(contact, 1310, 21);
  }

  // At most 253 DNS characters plus the localized lead-in. Reserve a
  // separate row for contact details and keep all baselines above the edge.
  const rows = Math.min(4, Math.ceil(address.length / 44));
  const columns = Math.ceil(address.length / rows);
  const px = Math.min(rows === 4 ? 16 : 20, Math.floor(940 / columns));
  const gap = px + 4;
  const start = 1290 - Math.ceil(rows * gap / 2);
  const labels = Array.from({ length: rows }, (_, i) =>
    line(address.slice(i * columns, (i + 1) * columns), start + i * gap, px));
  return [...labels, line(contact, start + rows * gap + 4, 19)].join('\n');
}

function buildDarkEditorialPromoCardSvg({
  eventName = 'Concert Event',
  eventDate = '',
  venue = '',
  minPrice = 0,
  phones = 0,
  lenses = 0,
  daysAway = null,
  explicitSoldOut = false,
  templateStyle = 'standard',
  lang = 'th',
  badgeLabel = '',
  posterDataUri = '',
  openPackages = []
} = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const titleLines = wrapLines(eventName, 29, 2);
  const dateText = clip(eventDate || (en ? 'Upcoming Date' : 'รอบงานเร็วๆ นี้'), 28);
  const venueText = clip(venue || 'Bangkok', 46);
  const priceNum = Number(minPrice) || 0;
  const priceText = priceNum > 0
    ? (en ? `From ${priceNum.toLocaleString('en-US')} THB/day` : `เริ่ม ${priceNum.toLocaleString('en-US')}฿ / วัน`)
    : (en ? 'Check Live Rates' : 'เช็กราคาหน้าเว็บ');
  const slotText = explicitSoldOut
    ? (en ? 'Sold Out · Waitlist Only' : 'คิวเต็มครบทุกเครื่องแล้ว')
    : ((phones > 0 || lenses > 0)
      ? (en ? `Available: ${phones} Phone · ${lenses} Lens` : `คิวว่าง: มือถือ ${phones} · เลนส์ ${lenses}`)
      : (en ? 'Open for Booking' : 'เปิดรับจองคิวแล้ว'));
  const resolvedBadge = badgeLabel
    || (explicitSoldOut ? (en ? 'SOLD OUT' : 'คิวเต็มแล้ว · SOLD OUT') : '')
    || (daysAway === 0 ? (en ? 'TODAY · VENUE HANDOVER' : 'งานวันนี้ · รับหน้างาน') : '')
    || (phones === 1 ? (en ? 'LAST DEVICE LEFT' : 'เหลือคิวสุดท้าย · ด่วน!') : '')
    || (en ? 'OPEN FOR BOOKING' : 'เปิดรับจองคิว · LIVE');
  const topPill = clip(resolvedBadge, 26);
  const deviceTagline = clip(summarizeOfferedTagline(openPackages, en, eventDate), 58);
  const perks = en
    ? 'Zero Deposit  •  Free Device Insurance  •  Venue Handover  •  30-Day Drive'
    : 'ไม่มีมัดจำ\u00A0 •  ฟรีประกันเครื่อง  •  รับ-คืนหน้างาน  •  เก็บไฟล์ Drive ฟรี 30 วัน';

  const posterBlock = posterDataUri
    ? `
      <clipPath id="posterClip"><rect x="110" y="138" width="860" height="720" rx="28" /></clipPath>
      <rect x="106" y="134" width="868" height="728" rx="32" fill="#0B1325" stroke="#3B82F6" stroke-opacity="0.45" stroke-width="2"/>
      <image href="${posterDataUri}" x="110" y="138" width="860" height="720" preserveAspectRatio="xMidYMid slice" opacity="0.22" clip-path="url(#posterClip)"/>
      <image href="${posterDataUri}" x="110" y="138" width="860" height="720" preserveAspectRatio="xMidYMid meet" clip-path="url(#posterClip)"/>
    `
    : `
      <rect x="106" y="134" width="868" height="728" rx="32" fill="url(#fallbackPoster)" stroke="#3B82F6" stroke-opacity="0.45" stroke-width="2"/>
      <circle cx="540" cy="460" r="150" fill="#2563EB" opacity="0.18"/>
      <text x="540" y="450" text-anchor="middle" fill="#E2E8F0" font-family="Noto Sans, Noto Sans Thai" font-size="88" font-weight="700">KK</text>
      <text x="540" y="520" text-anchor="middle" fill="#93C5FD" font-family="Noto Sans, Noto Sans Thai" font-size="30" font-weight="700">CONCERT CAMERA PHONE RENTAL</text>
      <text x="540" y="566" text-anchor="middle" fill="#94A3B8" font-family="Noto Sans Thai, Noto Sans" font-size="24">${escXml(deviceTagline)}</text>
    `;

  const titleSvg = titleLines.length === 1
    ? `<text x="96" y="958" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="44" font-weight="700">${escXml(titleLines[0])}</text>`
    : `<text x="96" y="942" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="40" font-weight="700">${escXml(titleLines[0])}</text>
       <text x="96" y="994" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="40" font-weight="700">${escXml(titleLines[1])}</text>`;

  const metaY = titleLines.length === 1 ? 1020 : 1048;

  const styleKey = String(templateStyle || 'standard').toLowerCase();
  const bgEndColor = styleKey === 'urgency' ? '#1E1B4B' : (styleKey === 'spotlight' ? '#0C4A6E' : '#142347');
  const accentStart = styleKey === 'urgency' ? '#1D4ED8' : '#2563EB';
  const accentEnd = styleKey === 'spotlight' ? '#38BDF8' : '#0EA5E9';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#060B18"/>
      <stop offset="52%" stop-color="#0F172A"/>
      <stop offset="100%" stop-color="${bgEndColor}"/>
    </linearGradient>
    <linearGradient id="accentBtn" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${accentStart}"/>
      <stop offset="100%" stop-color="${accentEnd}"/>
    </linearGradient>
    <linearGradient id="fallbackPoster" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0F1C3A"/>
      <stop offset="100%" stop-color="#1E293B"/>
    </linearGradient>
  </defs>

  <rect width="1080" height="1350" fill="url(#bg)"/>
  <circle cx="960" cy="140" r="280" fill="#2563EB" opacity="0.16"/>
  <circle cx="120" cy="1200" r="260" fill="#0EA5E9" opacity="0.12"/>

  <!-- Top Brand Header -->
  <rect x="64" y="46" width="54" height="54" rx="14" fill="url(#accentBtn)"/>
  <text x="91" y="83" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans" font-size="26" font-weight="700">KK</text>
  <text x="136" y="72" fill="#FFFFFF" font-family="Noto Sans" font-size="26" font-weight="700">KK PHONE RENTAL</text>
  <text x="136" y="98" fill="#93C5FD" font-family="Noto Sans Thai, Noto Sans" font-size="18">${escXml(deviceTagline)}</text>

  <rect x="720" y="50" width="296" height="48" rx="24" fill="#10B981" fill-opacity="0.18" stroke="#34D399" stroke-width="1.5"/>
  <text x="868" y="81" text-anchor="middle" fill="#6EE7B7" font-family="Noto Sans Thai, Noto Sans" font-size="21" font-weight="700">${escXml(topPill)}</text>

  <!-- Hero Poster -->
  ${posterBlock}

  <!-- Bottom Event & Offer Panel -->
  <rect x="64" y="888" width="952" height="338" rx="28" fill="#0B1325" fill-opacity="0.92" stroke="#334155" stroke-width="1.5"/>
  ${titleSvg}

  <text x="96" y="${metaY}" fill="#CBD5E1" font-family="Noto Sans Thai, Noto Sans" font-size="25" font-weight="400">${escXml(`${dateText}   •   ${venueText}`)}</text>

  <!-- Price + Slot Pills -->
  <rect x="96" y="1084" width="380" height="66" rx="18" fill="url(#accentBtn)"/>
  <text x="286" y="1126" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="30" font-weight="700">${escXml(priceText)}</text>

  <rect x="496" y="1084" width="488" height="66" rx="18" fill="#1E293B" stroke="#38BDF8" stroke-opacity="0.45" stroke-width="1.5"/>
  <text x="740" y="1126" text-anchor="middle" fill="#BAE6FD" font-family="Noto Sans Thai, Noto Sans" font-size="25" font-weight="700">${escXml(slotText)}</text>

  <!-- Perks Strip -->
  <text x="540" y="1205" text-anchor="middle" fill="#E2E8F0" font-family="Noto Sans Thai, Noto Sans" font-size="22" font-weight="400">${escXml(perks)}</text>

  <!-- Footer CTA -->
  ${contactFooter(en ? 'Book now at ' : 'จองคิวที่ ', 1296, 22)}
</svg>`;
}

async function renderPromoCardPng(options = {}) {
  let posterDataUri = options.posterDataUri;
  let posterDimensions = options.posterDimensions || null;
  if (posterDataUri === undefined) {
    const asset = await loadPosterAsset(options);
    posterDataUri = asset.dataUri;
    posterDimensions = asset.dimensions;
  } else if (posterDataUri && !posterDimensions && /^data:image\/[^;]+;base64,/.test(posterDataUri)) {
    const b64 = posterDataUri.slice(posterDataUri.indexOf(',') + 1);
    posterDimensions = detectImageDimensions(Buffer.from(b64, 'base64'));
  }
  const styleKey = String(options.templateStyle || 'canva').toLowerCase();
  const isEn = String(options.lang || 'th').toLowerCase() === 'en';
  const useCanva = !isEn && (styleKey === 'canva' || styleKey === 'standard') && Boolean(getCanvaTemplateDataUri());
  const svg = buildPromoCardSvg(Object.assign({}, options, { posterDataUri, posterDimensions }));
  // Render square Canva artwork at native 1254px lossless PNG; editorial/weekly layouts retain their aspect ratio.
  const targetWidth = Number(options.width) || (useCanva ? 1254 : 1080);
  const { Resvg } = require('@resvg/resvg-js');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: targetWidth },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Noto Sans Thai'
    }
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

function buildWeeklyCalendarSvg({ events = [], headerLabel = '', lang = 'th' } = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const rows = (Array.isArray(events) ? events : []).slice(0, 6);
  const topTitle = en ? 'UPCOMING OPEN CONCERTS' : 'ปฏิทินงานคอนเสิร์ตที่ยังเปิดรับจอง';
  const allOpenPkgs = rows.flatMap(ev => {
    const y = parseIsoYear(ev && ev.event_date);
    const pkgs = Array.isArray(ev && ev.open_packages) ? ev.open_packages : [];
    return y >= 2027 ? pkgs.filter(p => !/x\s*300/i.test(`${p && p.model_display || ''} ${p && p.model_group || ''}`)) : pkgs;
  });
  const defaultSubTitle = allOpenPkgs.length
    ? `${summarizeOfferedTagline(allOpenPkgs, en)} · ${en ? 'Venue Handover' : 'รับ-คืนหน้างาน'}`
    : (en ? 'Concert Camera Phone Rental · Zero Deposit · Venue Handover' : 'เช่ามือถือซูมคอนเสิร์ต · ไม่มีมัดจำ\u00A0 · รับ-คืนหน้างาน');
  const subTitle = clip(headerLabel || defaultSubTitle, 64);

  const rowBlocks = rows.map((ev, idx) => {
    const y = 248 + idx * 146;
    const dateStr = clip(ev.date_display || ev.event_date || '-', 14);
    const nameStr = clipSmart(ev.event_name || ev.event_id || 'Concert', 34);
    const venueStr = clipSmart(ev.venue || 'Bangkok', 36);
    const minP = Number(ev.min_price) || 0;
    const pText = minP > 0 ? `${minP.toLocaleString('en-US')}฿` : (en ? 'Open' : 'ว่าง');
    const phones = Number(ev.available_phones ?? ev.phones) || 0;
    const slotBadge = phones === 1
      ? (en ? '1 LEFT!' : 'เหลือ 1 คิว!')
      : (en ? `${phones || 1}+ Open` : `ว่าง ${phones || 1} คิว`);
    return `
      <rect x="64" y="${y}" width="952" height="126" rx="22" fill="#0B1325" fill-opacity="0.92" stroke="#3B82F6" stroke-opacity="0.35" stroke-width="1.5"/>
      <rect x="86" y="${y + 22}" width="150" height="82" rx="16" fill="#1E3A8A"/>
      <text x="161" y="${y + 72}" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="25" font-weight="700">${escXml(dateStr)}</text>
      <text x="260" y="${y + 56}" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="29" font-weight="700">${escXml(nameStr)}</text>
      <text x="260" y="${y + 96}" fill="#94A3B8" font-family="Noto Sans Thai, Noto Sans" font-size="22">${escXml(venueStr)}</text>
      <rect x="816" y="${y + 22}" width="176" height="82" rx="16" fill="url(#accentBtn)"/>
      <text x="904" y="${y + 58}" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="27" font-weight="700">${escXml(pText)}</text>
      <text x="904" y="${y + 88}" text-anchor="middle" fill="#E0F2FE" font-family="Noto Sans Thai, Noto Sans" font-size="18" font-weight="700">${escXml(slotBadge)}</text>
    `;
  }).join('\n');

  const perks = en
    ? 'Zero Deposit  •  Free Device Insurance  •  Venue Handover  •  30-Day Drive'
    : 'ไม่มีมัดจำ\u00A0 •  ฟรีประกันเครื่อง  •  รับ-คืนหน้างาน  •  เก็บไฟล์ Drive ฟรี 30 วัน';

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#060B18"/>
      <stop offset="55%" stop-color="#0F172A"/>
      <stop offset="100%" stop-color="#142347"/>
    </linearGradient>
    <linearGradient id="accentBtn" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  <rect width="1080" height="1350" fill="url(#bg)"/>
  <circle cx="960" cy="140" r="280" fill="#2563EB" opacity="0.16"/>
  <circle cx="120" cy="1220" r="260" fill="#0EA5E9" opacity="0.12"/>
  <rect x="64" y="46" width="54" height="54" rx="14" fill="url(#accentBtn)"/>
  <text x="91" y="83" text-anchor="middle" fill="#FFFFFF" font-family="Noto Sans" font-size="26" font-weight="700">KK</text>
  <text x="136" y="76" fill="#FFFFFF" font-family="Noto Sans" font-size="26" font-weight="700">KK PHONE RENTAL · LINEUP</text>
  <text x="64" y="164" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="42" font-weight="700">${escXml(topTitle)}</text>
  <text x="64" y="208" fill="#93C5FD" font-family="Noto Sans Thai, Noto Sans" font-size="23">${escXml(subTitle)}</text>
  ${rowBlocks}
  <text x="540" y="1196" text-anchor="middle" fill="#E2E8F0" font-family="Noto Sans Thai, Noto Sans" font-size="22">${escXml(perks)}</text>
  ${contactFooter('', 1280, 23)}
</svg>`;
}

async function renderWeeklyCalendarCardPng(options = {}) {
  const svg = buildWeeklyCalendarSvg(options);
  const { Resvg } = require('@resvg/resvg-js');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: Number(options.width || 1080) },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Noto Sans Thai'
    }
  });
  return Buffer.from(resvg.render().asPng());
}

module.exports = {
  FONT_FILES,
  CANVA_TEMPLATE_HQ_PATH,
  CANVA_TEMPLATE_PATH,
  CANVA_POSTER_SLOT,
  isSafeExternalPosterUrl,
  fetchRemotePosterBuffer,
  detectMimeFromMagic,
  isValidImageMagic,
  detectImageDimensions,
  extractGoogleDriveFileId,
  resolveLocalStorefrontAssetPath,
  buildPosterUrlCandidates,
  computeZeroCropPosterBox,
  loadPosterBuffer,
  loadPosterAsset,
  loadPosterDataUri,
  buildCanvaPromoCardSvg,
  buildDarkEditorialPromoCardSvg,
  buildPromoCardSvg,
  renderPromoCardPng,
  buildWeeklyCalendarSvg,
  renderWeeklyCalendarCardPng
};
