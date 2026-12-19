'use strict';

const MODEL_SUNSET_CUTOFF_ISO = Object.freeze({
  VIVO_X300_PRO: '2027-01-01' // PHONE-001 last rental date is 2026-12-31 (Asia/Bangkok)
});

function normalizeDateIso(input) {
  if (!input) return '';
  const s = String(input).trim();
  const iso = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (iso) {
    let year = Number(iso[1]);
    if (year > 2500) year -= 543;
    return `${String(year).padStart(4, '0')}-${String(Number(iso[2])).padStart(2, '0')}-${String(Number(iso[3])).padStart(2, '0')}`;
  }
  const dmy = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (dmy) {
    let year = Number(dmy[3]);
    if (year > 2500) year -= 543;
    return `${String(year).padStart(4, '0')}-${String(Number(dmy[2])).padStart(2, '0')}-${String(Number(dmy[1])).padStart(2, '0')}`;
  }
  const evt = s.match(/^EVT-(\d{4})(\d{2})(\d{2})-/i);
  if (evt) return `${evt[1]}-${evt[2]}-${evt[3]}`;
  return '';
}

function normalizeModelGroupKey(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const canonical = raw.toUpperCase().replace(/[\s-]+/g, '_');
  if (MODEL_SUNSET_CUTOFF_ISO[canonical]) return canonical;
  if (/\bx\s*300\b|x300/i.test(raw)) return 'VIVO_X300_PRO';
  return canonical;
}

function isModelRetiredOnDate(modelGroup, eventDateInput) {
  const key = normalizeModelGroupKey(modelGroup);
  const cutoff = MODEL_SUNSET_CUTOFF_ISO[key];
  if (!cutoff) return false;
  const eventIso = normalizeDateIso(eventDateInput);
  if (!eventIso) return false;
  return eventIso >= cutoff;
}

function isPackageRetiredOnDate(pkg, eventDateInput) {
  if (!pkg || typeof pkg !== 'object') return false;
  const dateSource = eventDateInput || pkg.event_date || pkg.event_date_text || pkg.event_id || '';
  if (!dateSource) return false;
  const modelCandidates = [pkg.model_group, pkg.model_display, pkg.package_id];
  return modelCandidates.some((candidate) => candidate && isModelRetiredOnDate(candidate, dateSource));
}

function filterActiveFleetPackages(packages, eventDateInput) {
  if (!Array.isArray(packages)) return [];
  return packages.filter((pkg) => !isPackageRetiredOnDate(pkg, eventDateInput));
}

module.exports = {
  MODEL_SUNSET_CUTOFF_ISO,
  normalizeDateIso,
  normalizeModelGroupKey,
  isModelRetiredOnDate,
  isPackageRetiredOnDate,
  filterActiveFleetPackages
};
