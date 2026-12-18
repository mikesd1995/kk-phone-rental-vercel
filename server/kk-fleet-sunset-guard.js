'use strict';

const MODEL_SUNSET_CUTOFF_ISO = Object.freeze({
  VIVO_X300_PRO: '2027-01-01' // PHONE-001 last rental date is 2026-12-31 (Asia/Bangkok)
});

function normalizeDateIso(input) {
  if (!input) return '';
  const s = String(input).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return '';
}

function isModelRetiredOnDate(modelGroup, eventDateInput) {
  const key = String(modelGroup || '').trim().toUpperCase();
  const cutoff = MODEL_SUNSET_CUTOFF_ISO[key];
  if (!cutoff) return false;
  const eventIso = normalizeDateIso(eventDateInput);
  if (!eventIso) return false;
  return eventIso >= cutoff;
}

function filterActiveFleetPackages(packages, eventDateInput) {
  if (!Array.isArray(packages)) return [];
  return packages.filter((pkg) => !isModelRetiredOnDate(pkg && pkg.model_group, eventDateInput));
}

module.exports = {
  MODEL_SUNSET_CUTOFF_ISO,
  normalizeDateIso,
  isModelRetiredOnDate,
  filterActiveFleetPackages
};
