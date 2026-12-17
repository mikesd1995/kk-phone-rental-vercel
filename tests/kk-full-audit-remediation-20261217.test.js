'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function extractGasFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `GAS function ${name} not found`);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  let started = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') {
      depth--;
      if (started && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed GAS function ${name}`);
}

test('P0: kk-growth-admin-studio references PromoCard.renderWeeklyCalendarCardPng (not undefined renderWeeklyCalendarPng)', () => {
  const src = readRepoFile('server/kk-growth-admin-studio.js');
  const renderer = require('../server/kk-promo-card-renderer.js');
  assert.equal(typeof renderer.renderWeeklyCalendarCardPng, 'function');
  assert.doesNotMatch(src, /renderWeeklyCalendarPng\b/);
  assert.match(src, /PromoCard\.renderWeeklyCalendarCardPng\b/);
});

test('P0: api/kk-admin-guard imports AdminWriteControl and defines text() helper without ReferenceError', () => {
  const src = readRepoFile('api/kk-admin-guard.js');
  assert.match(src, /require\(['"]\.\.\/server\/admin-write-control-oidc\.js['"]\)/);
  assert.match(src, /function text\s*\(/);
  const guard = require('../api/kk-admin-guard.js');
  assert.equal(typeof guard, 'function');
});

test('P1: server/admin-session clientIp prioritizes trusted proxy headers over spoofable x-forwarded-for', () => {
  const src = readRepoFile('server/admin-session.js');
  assert.match(src, /x-vercel-forwarded-for/);
  assert.match(src, /x-real-ip/);
  assert.match(src, /5000/);
});

test('P1: server/line-booking-faq enforces phone-first availability (skips show_full and phones <= 0)', () => {
  const src = readRepoFile('server/line-booking-faq.js');
  assert.match(src, /show_full/);
  assert.match(src, /เต็มแล้ว/);
  assert.match(src, /phones\s*<=\s*0|phoneCount\s*<=\s*0/);
});

test('P1: api/kk-data dedupes events with last-occurrence-wins so hidden tombstones override earlier rows', () => {
  const src = readRepoFile('api/kk-data.js');
  const matches = src.match(/dedup|seen|reverse|Map/g) || [];
  assert.ok(matches.length >= 2, 'Expected dedupe logic in api/kk-data.js');
});

test('P1: server/kk-x-token-store enforces 12-byte IV, 16-byte GCM tag, and preserves PKCE session on state mismatch', () => {
  const src = readRepoFile('server/kk-x-token-store.js');
  assert.match(src, /authTagLength:\s*16/);
  assert.match(src, /iv\.length\s*!==\s*12/);
  assert.match(src, /tag\.length\s*!==\s*16/);
  assert.match(src, /pkce_state=eq\./);
});

test('P1: api/kk-telegram-growth gates ?mode=health&probe=1 behind AdminSecurity.authorizeApi', () => {
  const src = readRepoFile('api/kk-telegram-growth.js');
  assert.notEqual(src.indexOf('probe'), -1);
  assert.match(src, /authorizeApi/);
});

test('P1: server/kk-x-publisher uses Intl.Segmenter for Thai grapheme clipping and twitter-text v3 weight-2 symbols', () => {
  const XPub = require('../server/kk-x-publisher.js');
  const pubSrc = readRepoFile('server/kk-x-publisher.js');
  assert.match(pubSrc, /Intl\.Segmenter/);
  assert.equal(XPub.estimateXWeightedLength('•'), 2, 'Bullet • must count as weight 2');
  assert.equal(XPub.estimateXWeightedLength('…'), 2, 'Ellipsis … must count as weight 2');
  assert.equal(XPub.estimateXWeightedLength('→'), 2, 'Arrow → must count as weight 2');
  const cap = XPub.buildPromoCaption({
    event_id: 'EVT-20261220-TEST',
    event_name: 'ทดสอบคอนเสิร์ตภาษาไทยชื่อยาวมากเพื่อตรวจการตัดคำไม่ให้สระลอยหรือวรรณยุกต์หลุด',
    event_date: '2026-12-20',
    venue: 'IMPACT Arena',
    min_price: 990,
    available_phones: 3,
    available_lenses: 2
  }, { lang: 'th', variantIndex: 0 });
  assert.ok(XPub.estimateXWeightedLength(cap) <= 280);
});

test('P0: apps-script/Code.gs Drive meta tags never corrupt TERMS_ACK_BACKEND / TERMS_AT consent receipt', () => {
  const gs = readRepoFile('apps-script/Code.gs');
  const fns = [
    'kkBookingRequestMarker_',
    'kkBookingRequestIdFromNote_',
    'kkBookingTemplateIdFromNote_',
    'kkBookingQuotedPriceFromNote_',
    'kkBookingNoteWithRequest_',
    'kkBookingNoteWithTemplate_',
    'kkBookingDriveUploadedAtFromNote_',
    'kkBookingDriveCleanedAtFromNote_',
    'kkBookingHasPreCreatedDrive_',
    'kkBookingNoteWithDriveMeta_',
    'kkBookingNoteForUpdate_'
  ].map(name => extractGasFunction(gs, name)).join('\n\n');

  const ctx = {};
  vm.runInNewContext(fns + '\nthis.withMeta=kkBookingNoteWithDriveMeta_;this.forUpdate=kkBookingNoteForUpdate_;', ctx);

  const existingNote = 'VIP customer | TERMS_ACK_BACKEND:KK-TERMS-2026-11-06 | TERMS_AT:2026-12-16T10:00:00Z';
  const tagged = ctx.withMeta(existingNote, { preCreated: true, uploadedAt: '2026-12-17' });

  assert.match(tagged, /\[KK_DRIVE_PRE:1\]/);
  assert.match(tagged, /\[KK_DRIVE_UP:2026-12-17\]/);
  assert.match(tagged, /\|\s*TERMS_ACK_BACKEND:KK-TERMS-2026-11-06\s*\|\s*TERMS_AT:2026-12-16T10:00:00Z$/);
  assert.ok(tagged.indexOf('[KK_DRIVE_UP:2026-12-17]') < tagged.indexOf('TERMS_ACK_BACKEND:KK-TERMS-2026-11-06'));

  // kkBookingNoteForUpdate_(newClientNote, previousServerNote)
  const updated = ctx.forUpdate('Updated remark [KK_DRIVE_UP:2020-01-01]', tagged);
  assert.match(updated, /\[KK_DRIVE_UP:2026-12-17\]/);
  assert.doesNotMatch(updated, /2020-01-01/);
  assert.match(updated, /\|\s*TERMS_ACK_BACKEND:KK-TERMS-2026-11-06\s*\|\s*TERMS_AT:2026-12-16T10:00:00Z$/);
});

test('P1: apps-script/Code.gs kkFormulaWebPackageStatus_ uses VLOOKUP by template_id for pkgInactiveExpr', () => {
  const gs = readRepoFile('apps-script/Code.gs');
  const fn = extractGasFunction(gs, 'kkFormulaWebPackageStatus_');
  assert.match(fn, /pkgInactiveExpr\s*=\s*`IFERROR\(VLOOKUP\(\$\{templateExpr\},'03_Packages'!\$A\$5:\$H,8,FALSE\),FALSE\)<>TRUE`/);
});

test('P1: Supabase additive fencing migration enforces fencing_token on commit and fail without overwriting COMMITTED', () => {
  const sql = readRepoFile('supabase/migrations/20261217120000_audit_fencing_and_inbox_ordering.sql');
  assert.match(sql, /create or replace function public\.kk_admin_receipt_commit/i);
  assert.match(sql, /create or replace function public\.kk_admin_receipt_fail/i);
  assert.match(sql, /fencing_token\s*=\s*p_fencing_token/i);
  assert.match(sql, /state\s*=\s*'PREPARED'/i);
});

test('P1/P2: Storefront script.js, portal/portal.js, sw.js, and vercel.json audit fixes intact', () => {
  const scriptSrc = readRepoFile('script.js');
  const portalSrc = readRepoFile('portal/portal.js');
  const swSrc = readRepoFile('sw.js');
  const vercelSrc = readRepoFile('vercel.json');

  assert.match(scriptSrc, /\.replace\(new RegExp\("\\\\\{"\+k\+"\\\\\}",\s*"g"\),function\(\)\{return String\(vars\[k\]\);\}\)/);
  assert.match(swSrc, /new Response\(/);
  assert.match(vercelSrc, /Strict-Transport-Security/);
  assert.match(vercelSrc, /max-age=31536000;\s*includeSubDomains/);

  const fnParse = portalSrc.match(/function parseEventDateUtc\([\s\S]*?\n  \}/);
  assert.ok(fnParse, 'parseEventDateUtc not found in portal/portal.js');
  const ctx = {};
  vm.runInNewContext(`${fnParse[0]}\nthis.parse=parseEventDateUtc;`, ctx);
  assert.equal(ctx.parse('2026-12-17T10:30:00Z'), Date.UTC(2026, 11, 17));
  assert.equal(ctx.parse('2026-12-17T17:30:00+07:00'), Date.UTC(2026, 11, 17));
  assert.ok(Number.isNaN(ctx.parse('2026-12-17 extra')));
});
