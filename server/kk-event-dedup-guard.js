'use strict';

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function normalizeDateKey(value) {
  const s = cleanText(value);
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) {
    let y = Number(m[1]);
    if (y > 2400) y -= 543;
    return `${String(y).padStart(4, '0')}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
  }
  m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
  if (m) {
    let y = Number(m[3]);
    if (y > 2400) y -= 543;
    return `${String(y).padStart(4, '0')}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[1])).padStart(2, '0')}`;
  }
  return '';
}

function normalizeEventTitleKey(title) {
  let s = cleanText(title).toLowerCase();
  if (!s) return '';
  // Strip common sponsor prefixes ("XYZ presents ...")
  s = s.replace(/^[^:–—-]{2,45}\bpresents?\b[\s:–—-]*/i, '');
  // Strip common filler words & punctuation while keeping Thai + Latin + digits
  s = s
    .replace(/['"`’“”()\[\]{}<>♡♥★☆•·|,:;!?/\\–—-]+/g, ' ')
    .replace(/\b(?:in\s+bangkok|bangkok|thailand|live\s+in\s+bangkok|202\d|256\d|257\d)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function titleTokens(norm) {
  return cleanText(norm)
    .split(/\s+/)
    .filter(tok => tok.length >= 2);
}

function titlesLikelySameEvent(titleA, titleB) {
  const a = normalizeEventTitleKey(titleA);
  const b = normalizeEventTitleKey(titleB);
  if (!a || !b) return false;
  if (a === b) return true;
  const compactA = a.replace(/\s+/g, '');
  const compactB = b.replace(/\s+/g, '');
  if (compactA === compactB) return true;
  const shorter = compactA.length <= compactB.length ? compactA : compactB;
  const longer = compactA.length <= compactB.length ? compactB : compactA;
  if (shorter.length >= 10 && longer.includes(shorter)) return true;
  const tokA = titleTokens(a);
  const tokB = titleTokens(b);
  if (!tokA.length || !tokB.length) return false;
  const setB = new Set(tokB);
  const overlap = tokA.filter(t => setB.has(t)).length;
  const ratio = overlap / Math.min(tokA.length, tokB.length);
  return overlap >= 2 && ratio >= 0.75;
}

function findDuplicateEvent(candidate, existingEvents = []) {
  const candName = cleanText(candidate && (candidate.event_name || candidate.name));
  const candDate = normalizeDateKey(candidate && (candidate.event_date || candidate.event_date_text || candidate.date));
  if (!candName || !candDate) return { duplicate: false, match: null };

  for (const row of (Array.isArray(existingEvents) ? existingEvents : [])) {
    if (!row || typeof row !== 'object') continue;
    const status = cleanText(row.event_status || row.status).toLowerCase();
    if (status === 'closed' || status === 'cancelled' || status === 'canceled') continue;
    if (row.active_on_web === false || String(row.active_on_web).toUpperCase() === 'FALSE') continue;
    const rowDate = normalizeDateKey(row.event_date || row.event_date_text || row.date);
    if (!rowDate || rowDate !== candDate) continue;
    const rowName = cleanText(row.event_name || row.name);
    if (!rowName) continue;
    if (titlesLikelySameEvent(candName, rowName)) {
      return {
        duplicate: true,
        match: {
          event_id: cleanText(row.event_id || row.id),
          event_name: rowName,
          event_date: rowDate,
          venue: cleanText(row.venue)
        }
      };
    }
  }
  return { duplicate: false, match: null };
}

module.exports = {
  normalizeDateKey,
  normalizeEventTitleKey,
  titlesLikelySameEvent,
  findDuplicateEvent
};
