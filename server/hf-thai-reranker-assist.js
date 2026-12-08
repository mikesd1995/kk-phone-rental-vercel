'use strict';

// Advisory Thai/English multilingual event reranker & structured extractor.
// Built on Hugging Face Inference Providers patterns (BAAI/bge-reranker-v2-m3 +
// OpenAI-compatible router /v1/chat/completions strict json_schema) with a
// zero-cost deterministic local hybrid fallback (Thai/EN venue aliases, BE/CE
// dates, token + char-trigram scoring).
//
// Authority boundary (AGENTS.md):
// - Strictly advisory (`authoritative: false`, `production_writes: 0`).
// - Never mutates events, pricing, bookings, inventory, or Machine SOT.
// - Hard date/show-id conflicts fail closed and cannot be merged by score.

const VERSION = 'KK_HF_THAI_RERANKER_ASSIST_V2';
const HF_INFERENCE_PREFIX = 'https://router.huggingface.co/hf-inference/models/';
const HF_CHAT_ROUTER_URL = 'https://router.huggingface.co/v1/chat/completions';
const DEFAULT_RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';
const DEFAULT_STRUCTURED_MODEL = 'Qwen/Qwen2.5-72B-Instruct';
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_HF_RERANK_CANDIDATES = 15;
const ALLOWED_EVENT_TYPES = Object.freeze(new Set(['CONCERT', 'FAN_MEETING', 'FAN_SIGN', 'FESTIVAL', 'BRAND_EVENT', 'OTHER']));

const THAI_MONTHS = Object.freeze({
  'ม.ค.': 1, 'มกราคม': 1, 'ก.พ.': 2, 'กุมภาพันธ์': 2, 'มี.ค.': 3, 'มีนาคม': 3,
  'เม.ย.': 4, 'เมษายน': 4, 'พ.ค.': 5, 'พฤษภาคม': 5, 'มิ.ย.': 6, 'มิถุนายน': 6,
  'ก.ค.': 7, 'กรกฎาคม': 7, 'ส.ค.': 8, 'สิงหาคม': 8, 'ก.ย.': 9, 'กันยายน': 9,
  'ต.ค.': 10, 'ตุลาคม': 10, 'พ.ย.': 11, 'พฤศจิกายน': 11, 'ธ.ค.': 12, 'ธันวาคม': 12
});

const EN_MONTHS = Object.freeze({
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
});

const VENUE_ALIASES = Object.freeze([
  [/อิมแพ็?ค\s*อารีน่า|impact\s*arena/gi, ' impact_arena '],
  [/ธันเดอร์\s*โดม|thunder\s*dome/gi, ' thunder_dome '],
  [/พารากอน\s*ฮอลล์|royal\s*paragon\s*hall|paragon\s*hall/gi, ' paragon_hall '],
  [/ไอคอนสยาม|true\s*icon\s*hall|iconsiam\s*hall|iconsiam/gi, ' iconsiam_hall '],
  [/ไบเทค\s*บางนา|ไบเทค|bitec\s*bangna|bitec/gi, ' bitec_bangna '],
  [/ราชมังคลากีฬาสถาน|ราชมังคลา|rajamangala\s*national\s*stadium|rajamangala/gi, ' rajamangala_stadium '],
  [/ยูเนี่ยน\s*ฮอลล์|union\s*hall/gi, ' union_hall '],
  [/เซ็นทรัลเวิลด์|central\s*world|centralw0rld/gi, ' centralworld '],
  [/ศูนย์สิริกิติ์|ศูนย์การประชุมแห่งชาติสิริกิติ์|qsncc/gi, ' qsncc '],
  [/เดอะมอลล์\s*ไลฟ์สโตร์\s*บางกะปิ|mcc\s*hall\s*bangkapi/gi, ' mcc_hall_bangkapi '],
  [/เมืองทองธานี|muang\s*thong\s*thani/gi, ' muang_thong_thani ']
]);

function clean(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

function safeModelId(model, { allowProviderSuffix = false } = {}) {
  const value = clean(model);
  const pattern = allowProviderSuffix
    ? /^([A-Za-z0-9][A-Za-z0-9._-]{0,80})\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})(?::([A-Za-z0-9][A-Za-z0-9._-]{0,40}))?$/
    : /^([A-Za-z0-9][A-Za-z0-9._-]{0,80})\/([A-Za-z0-9][A-Za-z0-9._-]{0,120})$/;
  const m = value.match(pattern);
  if (!m) throw new Error('INVALID_HF_MODEL_ID');
  const [, org, repo] = m;
  if (org === '.' || org === '..' || repo === '.' || repo === '..' || org.includes('..') || repo.includes('..')) {
    throw new Error('INVALID_HF_MODEL_ID');
  }
  return value;
}

function inferenceModelUrl(model) {
  const safe = safeModelId(model, { allowProviderSuffix: false });
  const url = new URL(HF_INFERENCE_PREFIX + safe);
  if (url.origin !== 'https://router.huggingface.co' || !url.href.startsWith(HF_INFERENCE_PREFIX) || url.href !== HF_INFERENCE_PREFIX + safe) {
    throw new Error('INVALID_HF_MODEL_URL');
  }
  return url.href;
}

function redactSecret(text, secret = '') {
  let out = String(text == null ? '' : text);
  if (secret) out = out.split(String(secret)).join('[REDACTED]');
  return out.replace(/Bearer\s+[^\s"'`,;]+/gi, 'Bearer [REDACTED]');
}

function validYmd(year, month, day) {
  let y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return '';
  if (y > 2500) y -= 543;
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d) return '';
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeIsoDate(raw) {
  const s = clean(raw).normalize('NFKC');
  if (!s) return '';
  let m = s.match(/\b(20\d{2}|25\d{2})[\/-](\d{1,2})[\/-](\d{1,2})\b/);
  if (m) return validYmd(m[1], m[2], m[3]);
  m = s.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](20\d{2}|25\d{2})\b/);
  if (m) return validYmd(m[3], m[2], m[1]);
  m = s.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(20\d{2}|25\d{2})\b/i);
  if (m) {
    const mo = EN_MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mo) return validYmd(m[3], mo, m[1]);
  }
  for (const [label, month] of Object.entries(THAI_MONTHS).sort((a, b) => b[0].length - a[0].length)) {
    const idx = s.indexOf(label);
    if (idx < 0) continue;
    const before = s.slice(0, idx).match(/(\d{1,2})\s*$/);
    const after = s.slice(idx + label.length).match(/^\s*(20\d{2}|25\d{2})/);
    if (before && after) return validYmd(after[1], month, before[1]);
  }
  return '';
}

function extractItemDate(item = {}) {
  for (const v of [item.event_date_iso, item.start_date_iso, item.event_date, item.start_date, item.date, item.event_date_text]) {
    const iso = normalizeIsoDate(v);
    if (iso) return iso;
  }
  return '';
}

function normalizeEventText(text) {
  let out = clean(text).normalize('NFKC').toLowerCase();
  for (const [pattern, canonical] of VENUE_ALIASES) {
    out = out.replace(pattern, canonical);
  }
  return out.replace(/[^\p{L}\p{N}_\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function tokenSet(normalized) {
  return new Set(normalized.split(' ').filter(t => t.length >= 2));
}

function trigramSet(normalized) {
  const compact = normalized.replace(/\s+/g, ' ');
  const grams = new Set();
  if (compact.length < 3) {
    if (compact) grams.add(compact);
    return grams;
  }
  for (let i = 0; i <= compact.length - 3; i++) {
    grams.add(compact.slice(i, i + 3));
  }
  return grams;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const item of a) if (b.has(item)) inter++;
  return inter / (a.size + b.size - inter);
}

function candidateText(item = {}) {
  return clean([
    item.event_name || item.name || item.title,
    item.artist || item.artists,
    item.venue,
    extractItemDate(item),
    item.text || item.source_text
  ].filter(Boolean).join(' ')).slice(0, 3000);
}

function hardConflict(left = {}, right = {}) {
  const ls = clean(left.show_id);
  const rs = clean(right.show_id);
  if (ls && rs && ls !== rs) return 'SHOW_ID_MISMATCH';
  const ld = extractItemDate(left);
  const rd = extractItemDate(right);
  if (ld && rd && ld !== rd) return 'EVENT_DATE_MISMATCH';
  return '';
}

function localHybridScore(queryItem, candidateItem) {
  const conflict = hardConflict(queryItem, candidateItem);
  if (conflict) return { score: 0, conflict, mode: 'local-deterministic-hybrid' };
  const qNorm = normalizeEventText(candidateText(queryItem));
  const cNorm = normalizeEventText(candidateText(candidateItem));
  if (!qNorm || !cNorm) return { score: 0, conflict: '', mode: 'local-deterministic-hybrid' };
  const tokSim = jaccard(tokenSet(qNorm), tokenSet(cNorm));
  const triSim = jaccard(trigramSet(qNorm), trigramSet(cNorm));
  const qDate = extractItemDate(queryItem);
  const cDate = extractItemDate(candidateItem);
  const dateBonus = qDate && cDate && qDate === cDate ? 0.15 : 0;
  const raw = Math.min(1, 0.55 * tokSim + 0.35 * triSim + dateBonus);
  return { score: Number(raw.toFixed(4)), conflict: '', mode: 'local-deterministic-hybrid' };
}

function hfEnabled(env = process.env) {
  return String(env.HF_EVENT_ASSIST_ENABLED || '').trim().toLowerCase() === 'true' && Boolean(clean(env.HF_TOKEN));
}

async function readBoundedText(res) {
  const contentLength = Number(res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : NaN);
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    if (res.body && typeof res.body.cancel === 'function') Promise.resolve(res.body.cancel()).catch(() => {});
    throw new Error('HF_RESPONSE_TOO_LARGE');
  }
  const stream = res && res.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    let bytes = 0;
    const chunks = [];
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        const buf = Buffer.isBuffer(part.value) ? part.value : Buffer.from(part.value);
        if (buf.byteLength > MAX_RESPONSE_BYTES - bytes) {
          Promise.resolve(reader.cancel()).catch(() => {});
          throw new Error('HF_RESPONSE_TOO_LARGE');
        }
        bytes += buf.byteLength;
        chunks.push(buf);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, bytes).toString('utf8');
  }
  const raw = await res.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('HF_RESPONSE_TOO_LARGE');
  }
  return raw;
}

async function boundedJsonFetch(url, options, token, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (typeof fetchImpl !== 'function') throw new Error('FETCH_UNAVAILABLE');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let raw;
  try {
    res = await fetchImpl(url, { ...options, redirect: 'error', signal: controller.signal });
    raw = await readBoundedText(res);
  } finally {
    clearTimeout(timer);
  }
  let parsed = null;
  try { parsed = raw ? JSON.parse(raw) : null; } catch (_) {
    throw new Error(`HF_NON_JSON_HTTP_${res.status}`);
  }
  if (!res.ok) {
    const rawErr = parsed && (
      (parsed.error && typeof parsed.error === 'object' ? parsed.error.message : parsed.error) ||
      parsed.message
    );
    throw new Error(`HF_HTTP_${res.status}: ${redactSecret(clean(rawErr), token)}`);
  }
  return parsed;
}

function validateExtractedEvent(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const requiredKeys = ['event_name', 'artist', 'venue', 'event_date_iso', 'event_type', 'confidence'];
  const keys = Object.keys(parsed);
  if (keys.length !== requiredKeys.length || !requiredKeys.every(k => Object.prototype.hasOwnProperty.call(parsed, k))) {
    return null;
  }
  for (const k of ['event_name', 'artist', 'venue', 'event_date_iso']) {
    if (typeof parsed[k] !== 'string') return null;
  }
  if (!ALLOWED_EVENT_TYPES.has(parsed.event_type)) return null;
  if (typeof parsed.confidence !== 'number' || !Number.isFinite(parsed.confidence) || parsed.confidence < 0 || parsed.confidence > 1) {
    return null;
  }
  const normalizedDate = parsed.event_date_iso ? (normalizeIsoDate(parsed.event_date_iso) || '') : '';
  return {
    event_name: clean(parsed.event_name).slice(0, 200),
    artist: clean(parsed.artist).slice(0, 200),
    venue: clean(parsed.venue).slice(0, 200),
    event_date_iso: normalizedDate,
    event_type: parsed.event_type,
    confidence: Number(parsed.confidence.toFixed(4))
  };
}

async function rerankEventCandidates(queryItem, candidates = [], { env = process.env, fetchImpl = globalThis.fetch, topK = 5 } = {}) {
  const list = Array.isArray(candidates) ? candidates.slice(0, 50) : [];
  const localScored = list.map((candidate, index) => {
    const r = localHybridScore(queryItem, candidate);
    return { index, candidate, local_score: r.score, score: r.score, conflict: r.conflict, source: r.mode };
  });

  if (!hfEnabled(env) || !list.length) {
    const ranked = localScored
      .filter(x => !x.conflict)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
    return {
      version: VERSION,
      status: 'LOCAL_HYBRID_READY',
      mode: 'zero-cost-local-hybrid',
      model: 'local-thai-en-hybrid-v1',
      authoritative: false,
      production_writes: 0,
      results: ranked,
      conflicts_blocked: localScored.filter(x => x.conflict).length
    };
  }

  const token = clean(env.HF_TOKEN);
  const model = safeModelId(env.HF_RERANK_MODEL || DEFAULT_RERANK_MODEL, { allowProviderSuffix: false });
  const endpoint = inferenceModelUrl(model);
  const eligible = localScored
    .filter(x => !x.conflict)
    .sort((a, b) => b.local_score - a.local_score)
    .slice(0, MAX_HF_RERANK_CANDIDATES);
  const qText = candidateText(queryItem);

  let hfSuccessCount = 0;
  const reranked = [];
  for (const item of eligible) {
    try {
      const payload = { inputs: { text: qText, text_pair: candidateText(item.candidate) } };
      const data = await boundedJsonFetch(
        endpoint,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload)
        },
        token,
        fetchImpl
      );
      const flat = Array.isArray(data) ? (Array.isArray(data[0]) ? data[0] : data) : [data];
      const top = flat.find(x => x && typeof x.score === 'number' && Number.isFinite(x.score));
      if (!top) {
        reranked.push(item);
        continue;
      }
      hfSuccessCount += 1;
      const hfScore = Math.max(0, Math.min(1, Number(top.score)));
      const blended = Number((0.7 * hfScore + 0.3 * item.local_score).toFixed(4));
      reranked.push({ ...item, hf_score: Number(hfScore.toFixed(4)), score: blended, source: 'hf-bge-reranker-hybrid' });
    } catch (_) {
      reranked.push(item);
    }
  }

  reranked.sort((a, b) => b.score - a.score);
  return {
    version: VERSION,
    status: hfSuccessCount > 0 ? 'HF_HYBRID_READY' : 'LOCAL_HYBRID_FALLBACK',
    mode: hfSuccessCount > 0 ? 'hf-cross-encoder-hybrid' : 'zero-cost-local-hybrid',
    model,
    hf_scored_count: hfSuccessCount,
    authoritative: false,
    production_writes: 0,
    results: reranked.slice(0, topK),
    conflicts_blocked: localScored.filter(x => x.conflict).length
  };
}

const EVENT_EXTRACTION_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['event_name', 'artist', 'venue', 'event_date_iso', 'event_type', 'confidence'],
  properties: {
    event_name: { type: 'string' },
    artist: { type: 'string' },
    venue: { type: 'string' },
    event_date_iso: { type: 'string' },
    event_type: { type: 'string', enum: ['CONCERT', 'FAN_MEETING', 'FAN_SIGN', 'FESTIVAL', 'BRAND_EVENT', 'OTHER'] },
    confidence: { type: 'number' }
  }
});

async function extractStructuredEvent(rawText, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const input = clean(rawText).slice(0, 4000);
  if (!input) {
    return { version: VERSION, status: 'SKIPPED', reason: 'EMPTY_INPUT', authoritative: false, production_writes: 0 };
  }
  if (!hfEnabled(env)) {
    return {
      version: VERSION,
      status: 'LOCAL_FALLBACK_ONLY',
      reason: 'HF_EVENT_ASSIST_DISABLED_OR_NO_TOKEN',
      authoritative: false,
      production_writes: 0,
      extracted: {
        event_date_iso: normalizeIsoDate(input),
        normalized_text: normalizeEventText(input)
      }
    };
  }

  const token = clean(env.HF_TOKEN);
  const model = safeModelId(env.HF_STRUCTURED_MODEL || DEFAULT_STRUCTURED_MODEL, { allowProviderSuffix: true });
  const body = {
    model,
    temperature: 0,
    max_tokens: 400,
    messages: [
      {
        role: 'system',
        content: 'Extract Thai/English concert or fanmeet event facts strictly as JSON. Convert Thai Buddhist Era years (e.g. 2569) to CE ISO YYYY-MM-DD. Leave unknown fields as empty string.'
      },
      { role: 'user', content: input }
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'kk_event_extraction', strict: true, schema: EVENT_EXTRACTION_SCHEMA }
    }
  };

  try {
    const res = await boundedJsonFetch(
      HF_CHAT_ROUTER_URL,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      },
      token,
      fetchImpl
    );
    const content = clean(res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content);
    const parsed = JSON.parse(content);
    const validated = validateExtractedEvent(parsed);
    if (!validated) {
      return {
        version: VERSION,
        status: 'HF_EXTRACTION_SCHEMA_INVALID',
        model,
        authoritative: false,
        production_writes: 0
      };
    }
    return {
      version: VERSION,
      status: 'HF_EXTRACTED',
      model,
      authoritative: false,
      production_writes: 0,
      extracted: validated
    };
  } catch (err) {
    return {
      version: VERSION,
      status: 'HF_EXTRACTION_FAILED_FAIL_CLOSED',
      model,
      reason: redactSecret(err.message || 'HF_ERROR', token),
      authoritative: false,
      production_writes: 0
    };
  }
}

module.exports = Object.freeze({
  VERSION,
  DEFAULT_RERANK_MODEL,
  DEFAULT_STRUCTURED_MODEL,
  EVENT_EXTRACTION_SCHEMA,
  safeModelId,
  inferenceModelUrl,
  normalizeIsoDate,
  normalizeEventText,
  hardConflict,
  localHybridScore,
  validateExtractedEvent,
  rerankEventCandidates,
  extractStructuredEvent
});
