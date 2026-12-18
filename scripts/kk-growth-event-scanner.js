#!/usr/bin/env node
'use strict';

// Zero-cost Bangkok Concert & Fanmeet Event Scanner for KK Growth Studio.
// Scans public ThaiTicketMajor (/concert/ + /performance/) + LiveNation Tero fallback
// and outputs clean verified candidates (title, date, venue, high-res poster, source URL)
// for Telegram owner 1-tap approval -> GAS createEvent.

const PublicAdapters = require('../server/kk-ultra-deep-public-web-adapters');
const UltraDeepRegistry = require('../server/kk-ultra-deep-source-registry');
const DemandScorer = require('../server/kk-ultra-deep-rentability-score');
const { bangkokDateKey, normalizeDateKey } = require('../server/kk-bangkok-date-utils');

const TTM_ORIGIN = 'https://www.thaiticketmajor.com';
const IMPACT_ORIGIN = 'https://www.impact.co.th';
const TTM_ENDPOINTS = [
  { id: 'ttm_concert', url: `${TTM_ORIGIN}/concert/`, source: 'ThaiTicketMajor Concert' },
  { id: 'ttm_performance', url: `${TTM_ORIGIN}/performance/`, source: 'ThaiTicketMajor Performance' }
];
const IMPACT_MD_ENDPOINTS = [
  'https://www.impact.co.th/en/visitors/event-calendar/concert.md',
  'https://www.impact.co.th/en/visitors/event-calendar/concert.md?start=6',
  'https://www.impact.co.th/en/visitors/event-calendar/concert.md?start=12'
];

const SOURCE_REGISTRY = Object.freeze([
  Object.freeze({
    source_id: 'ttm_concert',
    name: 'ThaiTicketMajor Concert',
    source_type: 'ticketing',
    access_method: 'https_html',
    priority: 1,
    rate_limit_ms: 1000,
    retry_policy: 'next_scheduled_scan',
    expected_update_frequency: 'daily'
  }),
  Object.freeze({
    source_id: 'ttm_performance',
    name: 'ThaiTicketMajor Performance',
    source_type: 'ticketing',
    access_method: 'https_html',
    priority: 1,
    rate_limit_ms: 1000,
    retry_policy: 'next_scheduled_scan',
    expected_update_frequency: 'daily'
  }),
  Object.freeze({
    source_id: 'impact_concert_md',
    name: 'IMPACT Arena & Thunder Dome Official Calendar (.md)',
    source_type: 'venue',
    access_method: 'https_markdown',
    priority: 1,
    rate_limit_ms: 1000,
    retry_policy: 'next_scheduled_scan',
    expected_update_frequency: 'daily'
  }),
  Object.freeze({
    source_id: 'livenation_bangkok',
    name: 'LiveNation Tero',
    source_type: 'organizer',
    access_method: 'https_json',
    priority: 2,
    rate_limit_ms: 1000,
    retry_policy: 'optional_secondary',
    expected_update_frequency: 'daily'
  })
]);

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
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[a-z][a-z0-9]*(?:\s+[^>]*)?\/?>/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeHttps(v, origin = TTM_ORIGIN) {
  const raw = text(v).replace(/ /g, '%20');
  if (!raw) return '';
  try {
    const u = raw.startsWith('/') ? new URL(raw, origin) : new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : '';
  } catch (_) {
    return '';
  }
}

// Compute strictly external-market demand score via canonical KK_ULTRA_DEEP_EXTERNAL_DEMAND_V2
function computeExternalDemandProfile(name = '', venue = '', eventType = 'CONCERT') {
  const base = suggestBasePrice(venue, name);
  const isScreening = eventType === 'SPECIAL_SCREENING';
  const highDemandKeyword = /world\s*tour|asia\s*tour|encore|fancon|fan\s*con|fan\s*meet|gmmtv|domundi|be\s*on\s*cloud|idol\s*factory|t-?pop|k-?pop|sold\s*out/i.test(name);
  const competitorPrior = isScreening ? 42 : (base >= 1290 ? 85 : (base >= 990 ? 73 : 60));
  const socialPrior = isScreening ? 48 : (highDemandKeyword ? 86 : (base >= 1290 ? 82 : (base >= 990 ? 72 : 62)));
  const venueCapture = isScreening ? 50 : (base >= 1290 ? 95 : (base >= 990 ? 82 : 66));
  const fandomPhoto = ['FAN_CONCERT', 'FAN_MEETING'].includes(eventType)
    ? 90
    : (eventType === 'CONCERT' ? 84 : (isScreening ? 48 : 68));
  const ticketDemand = highDemandKeyword ? 86 : (base >= 1290 ? 80 : (isScreening ? 50 : 66));
  const historicalMarket = isScreening ? 45 : (base >= 1290 ? 88 : (base >= 990 ? 76 : 62));
  const scored = DemandScorer.score({
    competitor_rental_activity: competitorPrior,
    social_engagement: socialPrior,
    venue_capture_value: venueCapture,
    fandom_photo_intent: fandomPhoto,
    ticket_demand: ticketDemand,
    historical_market_rental: historicalMarket
  });
  return {
    demand_score: scored.total,
    demand_tier: scored.tier,
    score_basis: scored.score_basis
  };
}

function classifyEventType(name = '', venue = '') {
  const hay = `${name} ${venue}`.toLowerCase();
  if (/fan\s*con|แฟนคอน/.test(hay)) return 'FAN_CONCERT';
  if (/fan\s*meet|fanmeeting|แฟนมีต|แฟนมีท/.test(hay)) return 'FAN_MEETING';
  if (/showcase|โชว์เคส/.test(hay)) return 'SHOWCASE';
  if (/fest|festival|เฟสติวัล/.test(hay)) return 'FESTIVAL';
  if (/musical|ละครเวที|screening|cinema|โรงภาพยนตร์/.test(hay)) return 'SPECIAL_SCREENING';
  return 'CONCERT';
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

function recommendPackagePricing(venue = '', name = '', dateKey = '') {
  const base = suggestBasePrice(venue, name);
  const allowX300 = !dateKey || dateKey < '2027-01-01';
  if (base >= 1290) {
    return Object.assign(
      allowX300 ? { x300_pro: 990, x300_pro_lens: 1290 } : {},
      { tier: 'MASS_ARENA', x500_pro_max: 1290, x500_200mm: 1490, x500_400mm: 1790 }
    );
  }
  if (base >= 990) {
    return Object.assign(
      allowX300 ? { x300_pro: 890, x300_pro_lens: 1090 } : {},
      { tier: 'MID_HALL', x500_pro_max: 1090, x500_200mm: 1290, x500_400mm: 1490 }
    );
  }
  return Object.assign(
    allowX300 ? { x300_pro: 590, x300_pro_lens: 690 } : {},
    { tier: 'STANDARD', x500_pro_max: 690, x500_200mm: 890, x500_400mm: 1090 }
  );
}

function isValidGregorianDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 2024 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function parseSingleThaiOrEnDate(str) {
  const clean = decodeHtml(str);
  const direct = normalizeDateKey(clean);
  if (direct) {
    const [y, m, d] = direct.split('-').map(Number);
    return isValidGregorianDate(y, m, d) ? direct : '';
  }

  // Thai format: "24 เม.ย. 2570" or "26 มกราคม 2570"
  const thMatch = clean.match(/(\d{1,2})\s+([\u0E00-\u0E7F.]+)\s+(\d{4})/u);
  if (thMatch) {
    const day = Number(thMatch[1]);
    const month = THAI_MONTHS[thMatch[2].trim()];
    let year = Number(thMatch[3]);
    if (year > 2400) year -= 543;
    if (month && isValidGregorianDate(year, month, day)) {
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
    if (month && isValidGregorianDate(year, month, day)) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  return '';
}

function parseEventDates(datetimeRaw) {
  const clean = decodeHtml(datetimeRaw);
  if (!clean) return [];
  // Never treat ticket on-sale / pre-sale dates as concert show dates.
  if (/^(?:pre[\s-]*sale|public\s*sale|on[\s-]*sale|live\s+nation\s+tero\s+presale|membership\s*\([^)]*\)\s*pre[\s-]*sale|เปิดจำหน่าย|จำหน่ายบัตร)\b/i.test(clean)) {
    return [];
  }

  // Thai multi-day list in same month: "วันศุกร์ที่ 18 วันเสาร์ที่ 19 และ วันอาทิตย์ที่ 20 ธันวาคม 2569"
  const thaiTailMatch = clean.match(/(\d{1,2})\s+([\u0E00-\u0E7F.]+)\s+(\d{4})\s*$/u);
  if (thaiTailMatch && !/[-–]/.test(clean)) {
    const tailMonth = THAI_MONTHS[thaiTailMatch[2].trim()];
    let tailYear = Number(thaiTailMatch[3]);
    if (tailYear > 2400) tailYear -= 543;
    if (tailMonth) {
      const prefix = clean.slice(0, clean.length - thaiTailMatch[0].length);
      const dayMatches = [...prefix.matchAll(/(?:ที่|,|และ|\s|^)(\d{1,2})(?=\s|$|,)/g)].map(m => Number(m[1]));
      const allDays = [...new Set([...dayMatches, Number(thaiTailMatch[1])])].filter(d => isValidGregorianDate(tailYear, tailMonth, d)).sort((a, b) => a - b);
      if (allDays.length >= 2 && allDays.length <= 4) {
        return allDays.map(d => `${String(tailYear).padStart(4, '0')}-${String(tailMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
      }
    }
  }

  // Compact same-month day range: "18-20 December 2026" or "07-08 พฤศจิกายน 2569"
  const sameMonthMatch = clean.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})\s+([A-Za-z\u0E00-\u0E7F.]+)\s+(\d{4})$/u);
  if (sameMonthMatch) {
    const d1 = parseSingleThaiOrEnDate(`${sameMonthMatch[1]} ${sameMonthMatch[3]} ${sameMonthMatch[4]}`);
    const d2 = parseSingleThaiOrEnDate(`${sameMonthMatch[2]} ${sameMonthMatch[3]} ${sameMonthMatch[4]}`);
    if (d1 && d2 && d2 >= d1) {
      const sMs = Date.parse(`${d1}T00:00:00Z`);
      const eMs = Date.parse(`${d2}T00:00:00Z`);
      const diffDays = Math.round((eMs - sMs) / 86400000);
      if (diffDays >= 1 && diffDays <= 3) {
        const out = [];
        for (let i = 0; i <= diffDays; i++) {
          out.push(new Date(sMs + i * 86400000).toISOString().slice(0, 10));
        }
        return out;
      }
      return [d1];
    }
  }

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

// Walk balanced <span>...</span> blocks for every <span class="datetime"> inside a TTM card
// so Coming Soon cards with [Pre-sale / Public Sale] + [วันแสดง] never leak sale dates as show dates.
function extractBalancedDatetimeSpans(block) {
  const src = String(block || '');
  const results = [];
  const openRe = /<span\b[^>]*class="[^"]*\bdatetime\b[^"]*"[^>]*>/gi;
  let m;
  while ((m = openRe.exec(src)) !== null) {
    const contentStart = m.index + m[0].length;
    const tagRe = /<\/?span\b[^>]*>/gi;
    tagRe.lastIndex = contentStart;
    let depth = 1;
    let tm;
    let endIdx = -1;
    while ((tm = tagRe.exec(src)) !== null) {
      if (tm[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          endIdx = tm.index;
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (endIdx >= contentStart) {
      results.push(src.slice(contentStart, endIdx));
      openRe.lastIndex = endIdx + 7;
    }
  }
  return results;
}

function extractTtmShowDates(block) {
  const spans = extractBalancedDatetimeSpans(block);
  const showDates = [];
  const unlabeledDates = [];
  let sawSaleBlock = false;
  for (const inner of spans) {
    const labelMatch = inner.match(/<span\b[^>]*class="[^"]*\btxt-label\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    if (labelMatch) {
      const label = decodeHtml(labelMatch[1]).toLowerCase();
      const restHtml = inner.replace(labelMatch[0], ' ');
      if (/วันแสดง|show\s*date|event\s*date|performance\s*date/i.test(label)) {
        showDates.push(...parseEventDates(restHtml));
      } else if (/pre[\s-]*sale|public\s*sale|on[\s-]*sale|sale|เปิดจำหน่าย|จำหน่ายบัตร|early\s*bird/i.test(label)) {
        sawSaleBlock = true;
      }
      continue;
    }
    const decoded = decodeHtml(inner);
    if (/(?:pre[\s-]*sale|public\s*sale|on[\s-]*sale|เปิดจำหน่าย|จำหน่ายบัตร)\s*[:：]?/i.test(decoded)) {
      sawSaleBlock = true;
      continue;
    }
    unlabeledDates.push(...parseEventDates(inner));
  }
  if (showDates.length) return [...new Set(showDates)];
  if (sawSaleBlock) return [];
  return [...new Set(unlabeledDates)];
}

function parseThaiTicketMajorHtml(html, sourceName = 'ThaiTicketMajor', now = new Date()) {
  const today = bangkokDateKey(now, 0);
  const maxDate = bangkokDateKey(now, 210);
  const chunks = String(html || '').split(/<div\s+class="event-item">/i).slice(1);
  const out = [];

  for (const chunk of chunks) {
    const block = chunk.slice(0, 3200);
    const titleMatch = block.match(/<a\s+class="title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!titleMatch) continue;
    const sourceUrl = safeHttps(titleMatch[1], TTM_ORIGIN);
    const title = decodeHtml(titleMatch[2]);
    if (!title) continue;

    const imgMatch = block.match(/<a\s+class="box-img"[\s\S]*?<img[^>]+(?:data-src|src)="([^"]+)"/i);
    const posterUrl = imgMatch ? safeHttps(imgMatch[1], TTM_ORIGIN) : '';

    const dates = extractTtmShowDates(block);
    if (!dates.length) continue;

    const venueMatch = block.match(/<a\s+class="venue"[^>]*>([\s\S]*?)<\/a>/i);
    const venue = venueMatch ? decodeHtml(venueMatch[1]) : 'Bangkok';

    for (const dateKey of dates) {
      if (dateKey < today || dateKey > maxDate) continue;
      const evType = classifyEventType(title, venue);
      const demand = computeExternalDemandProfile(title, venue, evType);
      out.push({
        event_name: title,
        event_date: dateKey,
        venue: venue || 'Bangkok',
        poster_url: posterUrl,
        source_url: sourceUrl,
        source_name: sourceName,
        event_type: evType,
        source_confidence: sourceUrl && posterUrl ? 'VERIFIED_OFFICIAL_TICKETING' : 'PARTIAL_TICKETING',
        demand_score: demand.demand_score,
        demand_tier: demand.demand_tier,
        suggested_min_price: suggestBasePrice(venue, title),
        recommended_packages: recommendPackagePricing(venue, title, dateKey)
      });
    }
  }
  return out;
}

async function scanThaiTicketMajor({ fetchImpl = fetch, now = new Date(), sourceStats = null } = {}) {
  const all = [];
  for (const ep of TTM_ENDPOINTS) {
    const t0 = Date.now();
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
      if (!r.ok) {
        if (Array.isArray(sourceStats)) {
          sourceStats.push({ source_id: ep.id, name: ep.source, ok: false, status: r.status, candidate_count: 0, duration_ms: Date.now() - t0, error: `HTTP_${r.status}` });
        }
        continue;
      }
      const html = await r.text();
      const rows = parseThaiTicketMajorHtml(html, ep.source, now);
      all.push(...rows);
      if (Array.isArray(sourceStats)) {
        sourceStats.push({ source_id: ep.id, name: ep.source, ok: true, status: r.status, candidate_count: rows.length, duration_ms: Date.now() - t0, error: null });
      }
    } catch (err) {
      const errMsg = err && err.message ? err.message : 'failed';
      console.warn(`[scanner:ttm:${ep.source}]`, errMsg);
      if (Array.isArray(sourceStats)) {
        sourceStats.push({ source_id: ep.id, name: ep.source, ok: false, status: 0, candidate_count: 0, duration_ms: Date.now() - t0, error: errMsg.slice(0, 120) });
      }
    }
  }
  return all;
}

async function scanLiveNationBangkok({ fetchImpl = fetch, now = new Date(), sourceStats = null } = {}) {
  const today = bangkokDateKey(now, 0);
  const maxDate = bangkokDateKey(now, 210);
  const out = [];
  const t0 = Date.now();
  try {
    const rows = await PublicAdapters.fetchLiveNationRows({ fetchImpl });
    for (const r of Array.isArray(rows) ? rows : []) {
      const name = text(r.title || r.event_name || r.name);
      const dateKey = normalizeDateKey(r.event_date || r.date);
      if (!name || !dateKey || dateKey < today || dateKey > maxDate) continue;
      const venue = text(r.venue || r.location || 'Bangkok');
      const evType = classifyEventType(name, venue);
      const demand = computeExternalDemandProfile(name, venue, evType);
      out.push({
        event_name: name,
        event_date: dateKey,
        venue,
        poster_url: safeHttps(r.poster_url || r.image || r.image_url),
        source_url: safeHttps(r.source_url || r.url),
        source_name: 'LiveNation Tero',
        event_type: evType,
        source_confidence: 'VERIFIED_ORGANIZER',
        demand_score: demand.demand_score,
        demand_tier: demand.demand_tier,
        suggested_min_price: suggestBasePrice(venue, name),
        recommended_packages: recommendPackagePricing(venue, name, dateKey)
      });
    }
    if (Array.isArray(sourceStats)) {
      sourceStats.push({ source_id: 'livenation_bangkok', name: 'LiveNation Tero', ok: true, status: 200, candidate_count: out.length, duration_ms: Date.now() - t0, error: null });
    }
  } catch (err) {
    if (Array.isArray(sourceStats)) {
      sourceStats.push({ source_id: 'livenation_bangkok', name: 'LiveNation Tero', ok: false, status: 0, candidate_count: 0, duration_ms: Date.now() - t0, error: text(err && err.message).slice(0, 120) || 'unavailable' });
    }
  }
  return out;
}

function parseImpactConcertMarkdown(markdown, now = new Date()) {
  const today = bangkokDateKey(now, 0);
  const maxDate = bangkokDateKey(now, 210);
  const out = [];
  const raw = String(markdown || '');
  // Blocks start with [![Title](posterUrl)](detailUrl) (supports both full https://www.impact.co.th/... and root-relative /...)
  const cardRe = /\[!\[([^\]]+)\]\(((?:https:\/\/www\.impact\.co\.th)?\/[^)]+)\)\]\(((?:https:\/\/www\.impact\.co\.th)?\/[^)]+)\)([\s\S]*?)(?=\[!\[|$)/g;
  for (const m of raw.matchAll(cardRe)) {
    const title = decodeHtml(m[1]);
    const posterUrl = safeHttps(m[2], IMPACT_ORIGIN);
    const sourceUrl = safeHttps(m[3], IMPACT_ORIGIN);
    const tailLines = String(m[4] || '')
      .split(/\r?\n/)
      .map(l => String(l || '').trim())
      .filter(l => l && !/^#{1,6}\s+/.test(l) && !/^\[[^\]]*\]\([^)]*\)$/.test(l))
      .map(l => decodeHtml(l))
      .filter(l => l && !/^(?:upcoming|ongoing|เร็วๆ\s*นี้)$/i.test(l));

    let dates = [];
    let venue = 'IMPACT Muang Thong Thani';
    for (let i = 0; i < tailLines.length; i++) {
      const parsed = parseEventDates(tailLines[i]);
      if (parsed.length) {
        dates = parsed;
        if (tailLines[i + 1] && !/THB|บาท/i.test(tailLines[i + 1])) {
          venue = tailLines[i + 1];
        }
        break;
      }
    }
    if (!title || !dates.length) continue;

    const evType = classifyEventType(title, venue);
    const demand = computeExternalDemandProfile(title, venue, evType);
    for (const dateKey of dates) {
      if (dateKey < today || dateKey > maxDate) continue;
      out.push({
        event_name: title,
        event_date: dateKey,
        venue,
        poster_url: posterUrl,
        source_url: sourceUrl,
        source_name: 'IMPACT Official Calendar',
        event_type: evType,
        source_confidence: 'VERIFIED_OFFICIAL_VENUE',
        demand_score: demand.demand_score,
        demand_tier: demand.demand_tier,
        suggested_min_price: suggestBasePrice(venue, title),
        recommended_packages: recommendPackagePricing(venue, title, dateKey)
      });
    }
  }
  return out;
}

async function scanImpactConcertMarkdown({ fetchImpl = fetch, now = new Date(), sourceStats = null } = {}) {
  const all = [];
  const t0 = Date.now();
  let anyOk = false;
  let lastErr = '';
  for (const url of IMPACT_MD_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      const r = await fetchImpl(url, {
        headers: { 'User-Agent': 'KKPhoneRental-Discovery/1.0' },
        signal: controller.signal
      }).finally(() => clearTimeout(timer));
      if (!r.ok) {
        lastErr = `HTTP_${r.status}`;
        continue;
      }
      anyOk = true;
      const md = await r.text();
      const parsed = parseImpactConcertMarkdown(md, now);
      all.push(...parsed);
      if (!md.includes('[![')) break;
    } catch (err) {
      lastErr = text(err && err.message).slice(0, 120) || 'failed';
    }
  }
  if (Array.isArray(sourceStats)) {
    sourceStats.push({
      source_id: 'impact_concert_md',
      name: 'IMPACT Arena & Thunder Dome Official Calendar (.md)',
      ok: anyOk,
      status: anyOk ? 200 : 0,
      candidate_count: all.length,
      duration_ms: Date.now() - t0,
      error: anyOk ? null : (lastErr || 'unavailable')
    });
  }
  return all;
}

function normalizeScannerTitle(name) {
  return text(name).normalize('NFKC').toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/''/g, '"')
    .replace(/^.{2,70}?\bpresents?\s*[:\-–—]?\s*/iu, '')
    .replace(/\s+presented\s+by\s+.+$/iu, '')
    .replace(/\s+[—–-]\s+day\s+\d+\s*$/iu, '')
    .replace(/\s+(?:live\s+)?in\s+bangkok\s*$/iu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
}

function canonicalScannerUrl(value) {
  try {
    const u = new URL(text(value));
    if (u.protocol !== 'https:') return '';
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`;
  } catch (_) {
    return '';
  }
}

function sameScannerCandidate(a, b) {
  if (!a || !b || a.event_date !== b.event_date) return false;
  const ua = canonicalScannerUrl(a.source_url);
  const ub = canonicalScannerUrl(b.source_url);
  if (ua && ub && ua === ub) return true;
  const ta = normalizeScannerTitle(a.event_name);
  const tb = normalizeScannerTitle(b.event_name);
  if (!ta || !tb) return false;
  if (ta === tb) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return short.length >= 16 && long.includes(short);
}

async function scanWithManifest({ fetchImpl = fetch, now = new Date() } = {}) {
  const sourceStats = [];
  const [ttm, impact, liveNation] = await Promise.all([
    scanThaiTicketMajor({ fetchImpl, now, sourceStats }),
    scanImpactConcertMarkdown({ fetchImpl, now, sourceStats }),
    scanLiveNationBangkok({ fetchImpl, now, sourceStats })
  ]);
  const deduped = [];
  for (const item of [...ttm, ...impact, ...liveNation]) {
    const existingIdx = deduped.findIndex(prev => sameScannerCandidate(prev, item));
    if (existingIdx >= 0) {
      const prev = deduped[existingIdx];
      // Prefer candidate that carries a poster_url if the previous one lacked one.
      if (!prev.poster_url && item.poster_url) deduped[existingIdx] = item;
      continue;
    }
    deduped.push(item);
  }
  deduped.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.event_name.localeCompare(b.event_name));

  const failedSources = sourceStats.filter(s => !s.ok);
  // Never report FULL_COVERAGE; report truthful bounded source status per Scanner Acceptance Criteria.
  const coverageStatus = failedSources.length === 0
    ? 'ACTIVE_REGISTERED_SOURCES_OK'
    : (sourceStats.some(s => s.ok) ? 'PARTIAL_SOURCE_DEGRADED' : 'ALL_SOURCES_FAILED');

  return {
    schema_version: 'KK_GROWTH_SCAN_MANIFEST_V2',
    ultra_deep_registry_version: UltraDeepRegistry.VERSION,
    ultra_deep_universe_sources: UltraDeepRegistry.allSources().length,
    demand_model_version: DemandScorer.VERSION,
    scanned_at: now.toISOString(),
    horizon: {
      start: bangkokDateKey(now, 0),
      end: bangkokDateKey(now, 210),
      rolling_days: 210
    },
    coverage_status: coverageStatus,
    registered_sources: SOURCE_REGISTRY.length,
    succeeded_sources: sourceStats.filter(s => s.ok).length,
    failed_sources: failedSources.length,
    sources: SOURCE_REGISTRY.map(reg => {
      const stat = sourceStats.find(s => s.source_id === reg.source_id) || { ok: false, candidate_count: 0, error: 'not_executed' };
      return Object.assign({}, reg, stat);
    }),
    count: deduped.length,
    candidates: deduped
  };
}

async function scanAllSources({ fetchImpl = fetch, now = new Date() } = {}) {
  const manifest = await scanWithManifest({ fetchImpl, now });
  return manifest.candidates;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const manifest = await scanWithManifest();
  const candidates = manifest.candidates;
  if (dryRun) {
    console.log(JSON.stringify({
      ok: true,
      dry_run: true,
      coverage_status: manifest.coverage_status,
      horizon: manifest.horizon,
      sources: manifest.sources,
      count: candidates.length,
      sample: candidates.slice(0, 8)
    }, null, 2));
    return;
  }
  const outPath = process.argv.find(a => a.startsWith('--out='))?.slice('--out='.length);
  if (outPath) {
    const fs = require('node:fs');
    fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2), 'utf8');
  }
  console.log(JSON.stringify({
    ok: true,
    coverage_status: manifest.coverage_status,
    succeeded_sources: manifest.succeeded_sources,
    failed_sources: manifest.failed_sources,
    count: candidates.length
  }));
}

if (require.main === module) {
  main().catch(err => {
    console.error('[kk-growth-event-scanner]', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  SOURCE_REGISTRY,
  classifyEventType,
  computeExternalDemandProfile,
  suggestBasePrice,
  recommendPackagePricing,
  parseSingleThaiOrEnDate,
  parseEventDates,
  extractTtmShowDates,
  parseThaiTicketMajorHtml,
  parseImpactConcertMarkdown,
  scanThaiTicketMajor,
  scanImpactConcertMarkdown,
  scanLiveNationBangkok,
  scanWithManifest,
  scanAllSources
};
