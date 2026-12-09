'use strict';

// Branded 1080x1350 (4:5) Promo Card PNG Renderer for Telegram Review & X Publishing.
// Uses @resvg/resvg-js (Rust HarfBuzz/rustybuzz) + bundled Noto Sans Thai & Noto Sans TTFs
// for razor-sharp Thai vowel/tone shaping with zero system font dependency.

const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const LinePoster = require('./line-poster');

const FONTS_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FONT_FILES = [
  path.join(FONTS_DIR, 'NotoSansThai-Bold.ttf'),
  path.join(FONTS_DIR, 'NotoSansThai-Regular.ttf'),
  path.join(FONTS_DIR, 'NotoSans-Bold.ttf'),
  path.join(FONTS_DIR, 'NotoSans-Regular.ttf')
].filter(p => fs.existsSync(p));

const MAX_POSTER_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clip(s, max) {
  const str = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  if (!str) return '';
  return str.length > max ? `${str.slice(0, max - 1)}…` : str;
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
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h)) return false;
    if (h.includes(':')) return false;
    return true;
  } catch (_) {
    return false;
  }
}

async function loadPosterDataUri({ eventId, posterUrl, env = process.env, fetchImpl = fetch } = {}) {
  try {
    if (eventId && /^EVT-[A-Z0-9-]{3,180}$/i.test(String(eventId))) {
      const out = await LinePoster.fetchPoster(String(eventId), fetchImpl, env);
      if (out && out.status === 200 && Buffer.isBuffer(out.body) && out.body.length > 0 && out.body.length <= MAX_POSTER_BYTES) {
        const mime = String(out.type || 'image/jpeg').split(';')[0].trim().toLowerCase();
        if (ALLOWED_IMAGE_MIME.has(mime)) {
          return `data:${mime === 'image/jpg' ? 'image/jpeg' : mime};base64,${out.body.toString('base64')}`;
        }
      }
    }
  } catch (_) {
    // Fall through to external posterUrl if available.
  }

  if (posterUrl && isSafeExternalPosterUrl(posterUrl)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      const r = await fetchImpl(posterUrl, {
        headers: { 'User-Agent': 'KK-Phone-Rental-PromoCard/1' },
        redirect: 'follow',
        signal: controller.signal
      }).finally(() => clearTimeout(timer));
      if (r.ok) {
        const mime = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (ALLOWED_IMAGE_MIME.has(mime)) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 0 && buf.length <= MAX_POSTER_BYTES) {
            return `data:${mime === 'image/jpg' ? 'image/jpeg' : mime};base64,${buf.toString('base64')}`;
          }
        }
      }
    } catch (_) {
      // Fall through to clean branded card without poster image.
    }
  }
  return '';
}

function buildPromoCardSvg({
  eventName = 'Concert Event',
  eventDate = '',
  venue = '',
  minPrice = 0,
  phones = 0,
  lenses = 0,
  lang = 'th',
  badgeLabel = '',
  posterDataUri = ''
} = {}) {
  const en = String(lang || 'th').toLowerCase() === 'en';
  const titleLines = wrapLines(eventName, 29, 2);
  const dateText = clip(eventDate || (en ? 'Upcoming Date' : 'รอบงานเร็วๆ นี้'), 28);
  const venueText = clip(venue || 'Bangkok', 46);
  const priceNum = Number(minPrice) || 0;
  const priceText = priceNum > 0
    ? (en ? `From ${priceNum.toLocaleString('en-US')} THB/day` : `เริ่ม ${priceNum.toLocaleString('en-US')}฿ / วัน`)
    : (en ? 'Check Live Rates' : 'เช็กราคาหน้าเว็บ');
  const slotText = (phones > 0 || lenses > 0)
    ? (en ? `Available: ${phones} Phone · ${lenses} Lens` : `คิวว่าง: มือถือ ${phones} · เลนส์ ${lenses}`)
    : (en ? 'Open for Booking' : 'เปิดรับจองคิวแล้ว');
  const topPill = clip(badgeLabel || (en ? 'OPEN FOR BOOKING' : 'เปิดรับจองคิว · LIVE'), 26);
  const perks = en
    ? 'Zero Deposit   |   Free Device Insurance   |   Venue Handover   |   30-Day Drive'
    : 'ไม่มีมัดจำ   |   ฟรีประกันเครื่อง   |   รับ-คืนหน้างาน   |   เก็บไฟล์ Drive ฟรี 30 วัน';
  const ctaLine = en
    ? 'Book now at kk-phone-rental.vercel.app   |   LINE @827blnmo   |   X @KK_PhoneRental'
    : 'จองคิวที่ kk-phone-rental.vercel.app   |   LINE @827blnmo   |   X @KK_PhoneRental';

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
      <text x="540" y="566" text-anchor="middle" fill="#94A3B8" font-family="Noto Sans Thai, Noto Sans" font-size="24">${escXml(en ? 'Vivo X500 Pro Max · 200mm / 400mm Telephoto Lens' : 'Vivo X500 Pro Max · เลนส์ซูม 200mm / 400mm')}</text>
    `;

  const titleSvg = titleLines.length === 1
    ? `<text x="96" y="958" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="44" font-weight="700">${escXml(titleLines[0])}</text>`
    : `<text x="96" y="942" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="40" font-weight="700">${escXml(titleLines[0])}</text>
       <text x="96" y="994" fill="#FFFFFF" font-family="Noto Sans Thai, Noto Sans" font-size="40" font-weight="700">${escXml(titleLines[1])}</text>`;

  const metaY = titleLines.length === 1 ? 1020 : 1048;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#060B18"/>
      <stop offset="52%" stop-color="#0F172A"/>
      <stop offset="100%" stop-color="#142347"/>
    </linearGradient>
    <linearGradient id="accentBtn" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2563EB"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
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
  <text x="136" y="98" fill="#93C5FD" font-family="Noto Sans Thai, Noto Sans" font-size="18">${escXml(en ? 'Concert Camera Phone &amp; Telephoto Lens' : 'เช่ามือถือซูมคอนเสิร์ต · Vivo X500 Pro Max + เลนส์ 400mm')}</text>

  <rect x="720" y="50" width="296" height="48" rx="24" fill="#10B981" fill-opacity="0.18" stroke="#34D399" stroke-width="1.5"/>
  <text x="868" y="81" text-anchor="middle" fill="#6EE7B7" font-family="Noto Sans Thai, Noto Sans" font-size="21" font-weight="700">${escXml(topPill)}</text>

  <!-- Hero Poster -->
  ${posterBlock}

  <!-- Bottom Event & Offer Panel -->
  <rect x="64" y="888" width="952" height="352" rx="28" fill="#0B1325" fill-opacity="0.92" stroke="#334155" stroke-width="1.5"/>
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
  <text x="540" y="1296" text-anchor="middle" fill="#93C5FD" font-family="Noto Sans Thai, Noto Sans" font-size="22" font-weight="700">${escXml(ctaLine)}</text>
</svg>`;
}

async function renderPromoCardPng(options = {}) {
  const posterDataUri = options.posterDataUri !== undefined
    ? options.posterDataUri
    : await loadPosterDataUri(options);
  const svg = buildPromoCardSvg(Object.assign({}, options, { posterDataUri }));
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: Number(options.width || 1080) },
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: 'Noto Sans Thai'
    }
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

module.exports = {
  FONT_FILES,
  isSafeExternalPosterUrl,
  loadPosterDataUri,
  buildPromoCardSvg,
  renderPromoCardPng
};
