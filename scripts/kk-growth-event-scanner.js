#!/usr/bin/env node
'use strict';

// Zero-cost Bangkok Concert & Fanmeet Event Scanner for KK Growth Studio.
// Scans public ThaiTicketMajor (/concert/ + /performance/) + LiveNation Tero fallback
// and outputs clean verified candidates (title, date, venue, high-res poster, source URL)
// for Telegram owner 1-tap approval -> GAS createEvent.

const PublicAdapters = require('../server/kk-ultra-deep-public-web-adapters');
const { bangkokDateKey, normalizeDateKey } = require('../server/kk-bangkok-date-utils');

const TTM_ORIGIN = 'https://www.thaiticketmajor.com';
const TTM_ENDPOINTS = [
  { url: `${TTM_ORIGIN}/concert/`, source: 'ThaiTicketMajor Concert' },
  { url: `${TTM_ORIGIN}/performance/`, source: 'ThaiTicketMajor Performance' }
];

const THAI_MONTHS = {
  'ม.ค.': 1, 'มกราคม': 1,
  'ก.พ.': 2, 'กุมภาพันธ์': 2,
  'มี.ค.': 3, 'มีนาคม': 3,
  'เม.ย.': 4, 'เมษายน': 4,
  'พ.ค.': 5, 'พฤษภาคม': 5,
  'มิ.ย.': 6, 'มิถุนายน': 6,
  'ก.ค.': 7, 'กรกฎาคม': 7,
  'ส.ค.': 8, 'สิงหาคม': 8,
  'ก.ย.': 9, 'กันยายน': 9,
  'ต.ค.': 10, 'ตุลาคม': 10,
  'พ.ย.': 11, 'พฤศจิกายน': 11,
  'ธ.ค.': 12, 'ธันวาคม': 12
};

const EN_MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};

function text(v) {
  return String(v == null ? '' : v).trim();
}

function decodeHtml(s) {
  return text(s)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeHttps(v, origin = TTM_ORIGIN) {
  const raw = text(v);
  if (!raw) return '';
  try {
    const u = raw.startsWith('/') ? new URL(raw, origin) : new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : '';
  } catch (_) {
    return '';
  }
}

function suggestBasePrice(venue = '', name = '') {
  const hay = `${venue} ${name}`.toLowerCase();
  if (/rajamangala|ราชมังคลา|impact\s*arena|อิมแพ็ค\s*อารีน่า|national\s*stadium|supachalasai|uob\s*live|qsncc/.test(hay)) {
    return 1290;
  }
  if (/thunder\s*dome|ธันเดอร์โดม|union\s*hall|ยูเนี่ยน\s*ฮอลล์|paragon\s*hall|พารากอน\s*ฮอลล์|bitec|ไบเทค|true\s*icon|ทรู\s*ไอคอน|mcc\s*hall/.test(hay)) {
    return 990;
  }
  return 590;
}

function parseSingleThaiOrEnDate(str) {
  const clean = decodeHtml(str);
  const direct = normalizeDateKey(clean);
  if (direct) return direct;

  // Thai format: "24 เม.ย. 2570" or "26 มกราคม 2570"
  const thMatch = clean.match(/(\d{1,2})\s+([\u0E00-\u0E7F.]+)\s+(\d{4})/u);
  if (thMatch) {
    const day = Number(thMatch[1]);
    const month = THAI_MONTHS[thMatch[2].trim()];
    let year = Number(thMatch[3]);
    if (year > 2400) year -= 543;
    if (month && day >= 1 && day <= 31 && year >= 2024 && year <= 2035) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // English format: "24 Apr 2027"
  const enMatch = clean.match(/(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})/);
  if (enMatch) {
    const day = Number(enMatch[1]);
    const month = EN_MONTHS[enMatch[2].toLowerCase()];
    let year = Number(enMatch[3]);
    if (year > 2400) year -= 543;
    if (month && day >= 1 && day <= 31 && year >= 2024 && year <= 2035) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  return '';
}

function parseEventDates(datetimeRaw) {
  const clean = decodeHtml(datetimeRaw);
  if (!clean) return [];
  const parts = clean.split(/\s*[-–]\s*/);
  const start = parseSingleThaiOrEnDate(parts[0]);
  if (!start) return [];
  if (parts.length < 2) return [start];
  const end = parseSingleThaiOrEnDate(parts[1]);
  if (!end || end <= start) return [start];

  const sMs = Date.parse(`${start}T00:00:00Z`);
  const eMs = Date.parse(`${end}T00:00:00Z`);
  const diffDays = Math.round((eMs - sMs) / 86400000);
  // Expand short concert runs (2-4 days); for long exhibitions/runs keep opening date only.
  if (diffDays >= 1 && diffDays <= 3) {
    const out = [];
    for (let i = 0; i <= diffDays; i++) {
      out.push(new Date(sMs + i * 86400000).toISOString().slice(0, 10));
    }
    return out;
  }
  return [start];
}

function parseThaiTicketMajorHtml(html, sourceName = 'ThaiTicketMajor', now = new Date()) {
  const today = bangkokDateKey(now, 0);
  const maxDate = bangkokDateKey(now, 210);
  const chunks = String(html || '').split(/<div\s+class="event-item">/i).slice(1);
  const out = [];

  for (const chunk of chunks) {
    const block = chunk.slice(0, 2600);
    const titleMatch = block.match(/<a\s+class="title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!titleMatch) continue;
    const sourceUrl = safeHttps(titleMatch[1], TTM_ORIGIN);
    const title = decodeHtml(titleMatch[2]);
    if (!title) continue;

    const imgMatch = block.match(/<a\s+class="box-img"[\s\S]*?<img[^>]+(?:data-src|src)="([^"]+)"/i);
    const posterUrl = imgMatch ? safeHttps(imgMatch[1], TTM_ORIGIN) : '';

    const dtMatch = block.match(/<span\s+class="datetime"[^>]*>([\s\S]*?)<\/span>\s*<\/span>/i) ||
      block.match(/<span\s+class="datetime"[^>]*>([\s\S]*?)<\/span>/i);
    const dates = dtMatch ? parseEventDates(dtMatch[1]) : [];
    if (!dates.length) continue;

    const venueMatch = block.match(/<a\s+class="venue"[^>]*>([\s\S]*?)<\/a>/i);
    const venue = venueMatch ? decodeHtml(venueMatch[1]) : 'Bangkok';

    for (const dateKey of dates) {
      if (dateKey < today || dateKey > maxDate) continue;
      out.push({
        event_name: title,
        event_date: dateKey,
        venue: venue || 'Bangkok',
        poster_url: posterUrl,
        source_url: sourceUrl,
        source_name: sourceName,
        suggested_min_price: suggestBasePrice(venue, title)
      });
    }
  }
  return out;
}

async function scanThaiTicketMajor({ fetchImpl = fetch, now = new Date() } = {}) {
  const all = [];
  for (const ep of TTM_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const r = await fetchImpl(ep.url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8'
        },
        signal: controller.signal
      }).finally(() => clearTimeout(timer));
      if (!r.ok) continue;
      const html = await r.text();
      all.push(...parseThaiTicketMajorHtml(html, ep.source, now));
    } catch (err) {
      console.warn(`[scanner:ttm:${ep.source}]`, err && err.message ? err.message : 'failed');
    }
  }
  return all;
}

async function scanLiveNationBangkok({ fetchImpl = fetch, now = new Date() } = {}) {
  const today = bangkokDateKey(now, 0);
  const maxDate = bangkokDateKey(now, 210);
  const out = [];
  try {
    const rows = await PublicAdapters.fetchLiveNationRows({ fetchImpl });
    for (const r of Array.isArray(rows) ? rows : []) {
      const name = text(r.title || r.event_name || r.name);
      const dateKey = normalizeDateKey(r.event_date || r.date);
      if (!name || !dateKey || dateKey < today || dateKey > maxDate) continue;
      const venue = text(r.venue || r.location || 'Bangkok');
      out.push({
        event_name: name,
        event_date: dateKey,
        venue,
        poster_url: safeHttps(r.poster_url || r.image || r.image_url),
        source_url: safeHttps(r.source_url || r.url),
        source_name: 'LiveNation Tero',
        suggested_min_price: suggestBasePrice(venue, name)
      });
    }
  } catch (_) {
    // LiveNation endpoint is optional secondary fallback.
  }
  return out;
}

async function scanAllSources({ fetchImpl = fetch, now = new Date() } = {}) {
  const [ttm, liveNation] = await Promise.all([
    scanThaiTicketMajor({ fetchImpl, now }),
    scanLiveNationBangkok({ fetchImpl, now })
  ]);
  const seen = new Set();
  const deduped = [];
  for (const item of [...ttm, ...liveNation]) {
    const key = `${item.event_date}|${item.event_name.toLowerCase().replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  deduped.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.event_name.localeCompare(b.event_name));
  return deduped;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const candidates = await scanAllSources();
  if (dryRun) {
    console.log(JSON.stringify({ ok: true, dry_run: true, count: candidates.length, sample: candidates.slice(0, 8) }, null, 2));
    return;
  }
  const outPath = process.argv.find(a => a.startsWith('--out='))?.slice('--out='.length);
  if (outPath) {
    const fs = require('node:fs');
    fs.writeFileSync(outPath, JSON.stringify({ candidates }, null, 2), 'utf8');
  }
  console.log(JSON.stringify({ ok: true, count: candidates.length }));
}

if (require.main === module) {
  main().catch(err => {
    console.error('[kk-growth-event-scanner]', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  suggestBasePrice,
  parseSingleThaiOrEnDate,
  parseEventDates,
  parseThaiTicketMajorHtml,
  scanThaiTicketMajor,
  scanLiveNationBangkok,
  scanAllSources
};
