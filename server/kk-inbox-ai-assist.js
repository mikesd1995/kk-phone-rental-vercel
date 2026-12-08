'use strict';

// Read-only AI Smart Assist for Admin Inbox.
// Uses our zero-cost Thai/EN hybrid reranker + optional Hugging Face Inference
// Router (server/hf-thai-reranker-assist.js) to match free-form customer chats
// against live canonical 08_Web_Ready + 09_Web_Packages rows and draft a polite
// Thai reply for owner review. NEVER sends messages and NEVER mutates Bookings.

const HfAssist = require('./hf-thai-reranker-assist.js');

const VERSION = 'KK_INBOX_AI_SMART_ASSIST_V1';
const SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';

function clean(v) {
  return String(v == null ? '' : v).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function extractEmbeddedDate(text) {
  const s = clean(text);
  if (!s) return '';
  const direct = HfAssist.normalizeIsoDate(s);
  if (direct) return direct;
  const patterns = [
    /\b\d{4}[\/-]\d{1,2}[\/-]\d{1,2}\b/,
    /\b\d{1,2}[\/-]\d{1,2}[\/-]\d{4}\b/,
    /\b\d{1,2}\s*(?:ม\.ค\.|มกราคม|ก\.พ\.|กุมภาพันธ์|มี\.ค\.|มีนาคม|เม\.ย\.|เมษายน|พ\.ค\.|พฤษภาคม|มิ\.ย\.|มิถุนายน|ก\.ค\.|กรกฎาคม|ส\.ค\.|สิงหาคม|ก\.ย\.|กันยายน|ต\.ค\.|ตุลาคม|พ\.ย\.|พฤศจิกายน|ธ\.ค\.|ธันวาคม)\s*\d{2,4}/i,
    /\b\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}\b/i,
    /EVT-(\d{4})(\d{2})(\d{2})-/
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (!m) continue;
    if (re.source.startsWith('EVT-')) return `${m[1]}-${m[2]}-${m[3]}`;
    const norm = HfAssist.normalizeIsoDate(m[0]);
    if (norm) return norm;
  }
  return '';
}

function detectVenueHint(text) {
  const norm = HfAssist.normalizeEventText(text);
  const venues = [
    ['one bangkok', 'One Bangkok'],
    ['impact arena', 'Impact Arena'],
    ['thunder dome', 'Thunder Dome'],
    ['rajamangala', 'Rajamangala National Stadium'],
    ['qsncc', 'QSNCC'],
    ['bitec', 'BITEC Bangna'],
    ['siam paragon', 'Siam Paragon'],
    ['centralworld', 'centralwOrld'],
    ['union hall', 'Union Hall'],
    ['uob live', 'UOB LIVE'],
    ['true icon hall', 'TRUE ICON HALL']
  ];
  for (const [needle, label] of venues) {
    if (norm.includes(needle)) return label;
  }
  return '';
}

function detectRequestedModel(text) {
  const s = clean(text).toLowerCase();
  if (!s) return { model_hint: '', lens_hint: '' };
  let modelHint = '';
  let lensHint = '';
  if (/x\s*500|x500/.test(s)) modelHint = 'VIVO_X500_PRO_MAX';
  else if (/x\s*300|x300/.test(s)) modelHint = 'VIVO_X300_PRO';
  if (/400\s*mm|400มม|เลนส์\s*400/.test(s)) lensHint = 'ZEISS_400MM';
  else if (/200\s*mm|200มม|เลนส์\s*200|zeiss|เลนส์เสริม|พร้อมเลนส์|รับเลนส์/.test(s)) lensHint = 'ZEISS_2_35X';
  else if (/เครื่องเปล่า|เฉพาะเครื่อง|ไม่เอาเลนส์/.test(s)) lensHint = 'NONE';
  return { model_hint: modelHint, lens_hint: lensHint };
}

function rowsToObjects(values) {
  if (!Array.isArray(values) || values.length < 2) return [];
  const headers = values[0].map(h => clean(h).toLowerCase());
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (!Array.isArray(row)) continue;
    const obj = Object.create(null);
    for (let c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      obj[headers[c]] = row[c] == null ? '' : String(row[c]).trim();
    }
    out.push(obj);
  }
  return out;
}

function isVisibleEvent(row) {
  const action = clean(row && row.action_for_web).toLowerCase();
  return action === 'show' || action === 'show_full';
}

function parsePrice(v) {
  const n = Number(String(v == null ? '' : v).replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function parseAvail(v) {
  const n = Number(String(v == null ? '' : v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
}

function formatPackageName(pkg) {
  const type = clean(pkg.package_type).toLowerCase();
  const model = clean(pkg.model_display) || 'มือถือ';
  const lensGroup = clean(pkg.lens_group).toLowerCase();
  const lensDisplay = clean(pkg.lens_display) || 'Lens';
  if (type === 'lens_only') return lensDisplay;
  if (type === 'phone_lens_bundle') {
    if (lensGroup === 'zeiss_2_35x') return model.includes('200mm') ? model + ' + Lens 200mm' : model + ' + Lens 200mm';
    if (lensGroup === 'zeiss_400mm') return model.includes('400mm') ? model + ' + Lens 400mm' : model + ' + Lens 400mm';
    return model + ' + Lens';
  }
  return model;
}

function isPackageBookable(pkg) {
  const status = clean(pkg.package_status).toLowerCase();
  const avail = parseAvail(pkg.available_count);
  const price = parsePrice(pkg.price);
  const note = clean(pkg.web_note);
  const useCase = clean(pkg.use_case);
  if (/\[INQUIRY_ONLY\]/i.test(note) || /(^|\b)INQUIRY_ONLY(\b|$)/i.test(useCase)) return false;
  return (status === 'available' || status === 'open') && avail > 0 && price > 0;
}

function buildThaiDraft({ topMatch, detectedModel }) {
  if (!topMatch) {
    return 'สวัสดีค่ะ ขอบคุณที่ทักสอบถาม KK Phone Rental นะคะ\nรบกวนแจ้งชื่องาน วันที่ และรุ่นมือถือที่สนใจ หรือดูรายการงานและราคาว่างล่าสุดได้ที่ ' + SITE_ORIGIN + '/ ค่ะ';
  }
  const ev = topMatch;
  const lines = [
    'สวัสดีค่ะ สำหรับงาน ' + ev.event_name + (ev.event_date_text ? ' (' + ev.event_date_text + ')' : ''),
  ];
  if (ev.venue) lines.push('📍 สถานที่: ' + ev.venue);

  const availPkgs = (ev.packages || []).filter(p => p.available);
  if (!availPkgs.length || ev.action_for_web === 'show_full' || ev.available_phone_count <= 0) {
    lines.push('ตอนนี้คิวเครื่องสำหรับงานนี้เต็มแล้วค่ะ หากมีคิวหลุดทางร้านจะแจ้งให้ทราบ หรือสามารถเช็กงานอื่นเพิ่มเติมได้ที่ ' + SITE_ORIGIN + '/?event=' + encodeURIComponent(ev.event_id) + ' ค่ะ');
    return lines.join('\n');
  }

  // Highlight requested model first if customer mentioned one.
  const sorted = availPkgs.slice().sort((a, b) => {
    const score = p => {
      let s = 0;
      if (detectedModel.model_hint && clean(p.model_group).toUpperCase() === detectedModel.model_hint) s += 2;
      if (detectedModel.lens_hint && clean(p.lens_group).toUpperCase() === detectedModel.lens_hint) s += 1;
      return s;
    };
    return score(b) - score(a);
  });

  lines.push('ตอนนี้ยังมีคิวว่างดังนี้ค่ะ:');
  for (const p of sorted.slice(0, 4)) {
    lines.push('• ' + p.label + ' — ' + p.price.toLocaleString('en-US') + ' บาท (ว่าง ' + p.available_count + ' คิว)');
  }
  lines.push('สามารถกดเลือกแพ็กเกจและส่งคำขอจองผ่านหน้าเว็บได้ที่ลิงก์นี้เลยค่ะ:\n' + SITE_ORIGIN + '/?event=' + encodeURIComponent(ev.event_id));
  return lines.join('\n');
}

async function analyzeInboxConversation({
  messages = [],
  webReadyValues = [],
  webPackageValues = [],
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  const inboundTexts = (Array.isArray(messages) ? messages : [])
    .filter(m => m && String(m.direction || '').toLowerCase() === 'inbound' && clean(m.body_text))
    .slice(-6)
    .map(m => clean(m.body_text));

  const combinedText = inboundTexts.join(' | ').slice(0, 1500);
  const detectedDate = extractEmbeddedDate(combinedText);
  const detectedVenue = detectVenueHint(combinedText);
  const detectedModel = detectRequestedModel(combinedText);

  if (!combinedText) {
    return {
      version: VERSION,
      mode: 'empty-input',
      authoritative: false,
      production_writes: 0,
      provider_sends: 0,
      detected: { date_iso: '', venue: '', model_hint: '', lens_hint: '' },
      matches: [],
      draft_reply: buildThaiDraft({ topMatch: null, detectedModel })
    };
  }

  const eventRows = rowsToObjects(webReadyValues).filter(row => row.event_id && row.event_name && isVisibleEvent(row));
  const packageRows = rowsToObjects(webPackageValues);
  const pkgByEvent = Object.create(null);
  for (const p of packageRows) {
    const eid = clean(p.event_id);
    if (!eid) continue;
    if (!pkgByEvent[eid]) pkgByEvent[eid] = [];
    pkgByEvent[eid].push(p);
  }

  const candidates = eventRows.map(ev => ({
    event_id: clean(ev.event_id),
    event_name: clean(ev.event_name),
    event_date_text: clean(ev.event_date_text),
    event_date_iso: extractEmbeddedDate(ev.event_date_text) || extractEmbeddedDate(ev.event_id) || '',
    venue: clean(ev.venue),
    action_for_web: clean(ev.action_for_web).toLowerCase(),
    booking_status_for_web: clean(ev.booking_status_for_web),
    available_phone_count: parseAvail(ev.available_phone_count),
    available_lens_count: parseAvail(ev.available_lens_count)
  }));

  const queryItem = {
    event_name: combinedText,
    venue: detectedVenue,
    event_date_iso: detectedDate
  };

  const ranked = await HfAssist.rerankEventCandidates(queryItem, candidates, {
    env,
    fetchImpl,
    topK: 3
  });

  const matches = (ranked.results || [])
    .filter(item => Number(item.score) >= 0.12)
    .map(item => {
      const ev = item.candidate;
      const rawPkgs = pkgByEvent[ev.event_id] || [];
      const pkgs = rawPkgs
        .filter(p => clean(p.package_status).toLowerCase() !== 'hidden')
        .map(p => ({
          package_id: clean(p.package_id),
          label: formatPackageName(p),
          model_group: clean(p.model_group),
          lens_group: clean(p.lens_group),
          price: parsePrice(p.price),
          available_count: parseAvail(p.available_count),
          available: isPackageBookable(p) && ev.available_phone_count > 0 && ev.action_for_web === 'show'
        }));
      return {
        event_id: ev.event_id,
        event_name: ev.event_name,
        event_date_text: ev.event_date_text,
        venue: ev.venue,
        action_for_web: ev.action_for_web,
        booking_status_for_web: ev.booking_status_for_web,
        available_phone_count: ev.available_phone_count,
        score: Number(Number(item.score || 0).toFixed(4)),
        packages: pkgs
      };
    });

  const topMatch = matches.length ? matches[0] : null;
  return {
    version: VERSION,
    mode: ranked.mode || 'zero-cost-local-hybrid',
    authoritative: false,
    production_writes: 0,
    provider_sends: 0,
    detected: {
      date_iso: detectedDate,
      venue: detectedVenue,
      model_hint: detectedModel.model_hint,
      lens_hint: detectedModel.lens_hint
    },
    matches,
    draft_reply: buildThaiDraft({ topMatch, detectedModel })
  };
}

module.exports = {
  VERSION,
  detectRequestedModel,
  analyzeInboxConversation
};
