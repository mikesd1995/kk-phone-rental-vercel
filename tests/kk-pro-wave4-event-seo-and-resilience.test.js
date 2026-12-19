'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const publicData = require('../api/kk-data.js');
const CorePrivacy = require('../server/core-sheet-private-reader.js');

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map(i => parseInt(clean.slice(i, i + 2), 16) / 255);
  const lin = rgb.map(c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(hex1, hex2) {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Wave 4: /event/:id renders CSP-safe branded Event Card with valid XSS-escaped Schema.org Event JSON-LD and strict HTTPS poster validation', () => {
  const csv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-20270307-MINAMI,"Minami </script><img onerror=alert(1)> Live",07/03/2027,SiamPic Hall,https://example.com/minami.jpg,,3,2,open,show,'
  ].join('\n');

  const thHtml = publicData._test.renderEventSharePage('EVT-20270307-MINAMI', csv, 'th');
  assert.match(thHtml, /href="\/assets\/kk-event-share\.css\?v=20261218-w4"/);
  assert.doesNotMatch(thHtml, /<style[\s>]/i, 'must not embed inline style violating /event/* CSP');
  assert.doesNotMatch(thHtml, /<script(?![^>]*type="application\/ld\+json")/i, 'must not embed executable script');
  assert.match(thHtml, /http-equiv="refresh"/);
  assert.match(thHtml, /ว่าง 3 เครื่อง/);
  assert.match(thHtml, /เปิดดูแพ็กเกจและจองเลย →/);
  const ldMatch = thHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ldMatch, 'must include Schema.org Event JSON-LD');
  assert.doesNotMatch(ldMatch[1], /<\/script>/i);
  const ld = JSON.parse(ldMatch[1]);
  assert.equal(ld['@type'], 'Event');
  assert.equal(ld.startDate, '2027-03-07');
  assert.equal(ld.location.name, 'SiamPic Hall');
  assert.equal(ld.offers.availability, 'https://schema.org/InStock');
  const enOpen = publicData._test.renderEventSharePage('EVT-20270307-MINAMI', csv, 'en');
  assert.match(enOpen, /View packages &amp; book →/);

  // Unsafe poster URLs (userinfo, http://, javascript:, malformed) MUST fall back to site hero asset
  for (const badPoster of ['https://user:pass@example.com/bad.jpg', 'http://example.com/insecure.jpg', 'javascript:alert(1)', 'not a url']) {
    const csvBad = [
      'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
      `EVT-20270424-BRUNO,Bruno Mars Tour,24/04/2027,Rajamangala,${badPoster},,0,0,full,show_full,`
    ].join('\n');
    const enHtml = publicData._test.renderEventSharePage('EVT-20270424-BRUNO', csvBad, 'en');
    assert.match(enHtml, /Waitlist open/);
    assert.match(enHtml, /View waitlist →/);
    assert.match(enHtml, /Join the waitlist via LINE OA/);
    assert.doesNotMatch(enHtml, /View packages &amp; book →/);
    const thFull = publicData._test.renderEventSharePage('EVT-20270424-BRUNO', csvBad, 'th');
    assert.match(thFull, /ดูวิธีรอคิวหลุด →/);
    assert.doesNotMatch(thFull, /เปิดดูแพ็กเกจและจองเลย →/);
    assert.match(enHtml, /kk-brand-hero-final-20260920\.png/);
    assert.doesNotMatch(enHtml, /javascript:|user:pass|insecure\.jpg/i);
    const enLd = JSON.parse(enHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(enLd.startDate, '2027-04-24');
    assert.equal(enLd.offers.availability, 'https://schema.org/SoldOut');
  }
});

test('Wave 4: assets/kk-event-share.css CTA passes WCAG AA (>=4.5:1) contrast', () => {
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'kk-event-share.css'), 'utf8');
  const cta = css.match(/--cta:\s*(#[0-9a-f]{6})/i);
  const ctaHover = css.match(/--cta-hover:\s*(#[0-9a-f]{6})/i);
  assert.ok(cta && ctaHover, 'CTA colors must be declared in kk-event-share.css');
  assert.ok(contrastRatio('#ffffff', cta[1]) >= 4.5, `CTA contrast failed for ${cta[1]}`);
  assert.ok(contrastRatio('#ffffff', ctaHover[1]) >= 4.5, `CTA hover contrast failed for ${ctaHover[1]}`);
});

test('Wave 4: /api/kk-data enforces batch cap <= totalBudgetMs, bounds single-flight fallback, and clears inflight for immediate recovery', async () => {
  const origBatch = CorePrivacy.readCsvBatch;
  const origSingle = CorePrivacy.readCsv;
  const origEnv = { ...process.env };
  let singleCalls = 0;
  let releaseBatch;
  let releaseSingle;
  const makeRes = () => {
    const headers = {};
    return {
      headers,
      statusCode: 0,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      end(b) { this.body = b; }
    };
  };
  const readyCsv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-20270501-RECOVER,Recovered Concert,01/05/2027,IMPACT Arena,,,2,2,open,show,LINE'
  ].join('\n');
  const pkgCsv = [
    'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
    'PKG-R1,EVT-20270501-RECOVER,phone_only,VIVO_X500_PRO_MAX,Vivo X500 Pro Max,NONE,,1290,2,available,10,,2,'
  ].join('\n');
  try {
    publicData._test.clearFeedCache();
    Object.assign(process.env, {
      GOOGLE_SHEET_ID: 'synthetic-timeout-sheet',
      KK_CORE_SHEET_REQUIRE_PRIVATE: 'true',
      KK_CORE_PRIVATE_TRANSPORT: 'apps-script',
      KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/synthetic-timeout/exec',
      KK_ADMIN_API_KEY: 'synthetic-admin-key-separate-0000',
      KK_CORE_PRIVATE_READ_KEY: 'synthetic_private_read_key_for_unit_tests_only_123456',
      // Deliberately set batchDeadline > totalBudgetMs to verify totalBudgetMs caps batch wait
      KK_DATA_BATCH_DEADLINE_MS: '5000',
      KK_DATA_TOTAL_BUDGET_MS: '320'
    });
    assert.equal(CorePrivacy.state(process.env).configured, true, 'Fixture must enable strict Apps Script private reader');

    // Case 1: Batch stalls -> capped by totalBudgetMs (320ms, NOT 5000ms), 0 single fallback calls
    CorePrivacy.readCsvBatch = () => new Promise(resolve => { releaseBatch = resolve; });
    CorePrivacy.readCsv = async () => { singleCalls++; return ''; };
    const reqBatch = { method: 'GET', url: '/api/kk-data?sheet=08_Web_Ready&range=A4:K&compact=1', headers: {} };
    const res1 = makeRes();
    const t0 = Date.now();
    await publicData(reqBatch, res1);
    assert.equal(res1.statusCode, 503);
    assert.equal(res1.headers['x-kk-sheet-source'], 'upstream-timeout');
    assert.equal(singleCalls, 0, 'Must NOT trigger single fallback after batch timeout');
    assert.ok(Date.now() - t0 < 1200, 'Batch deadline must be capped by totalBudgetMs');

    // Case 2: Subsequent batch request recovers immediately WITHOUT clearFeedCache() and while old batch promise is still unresolved
    CorePrivacy.readCsvBatch = async () => [readyCsv, pkgCsv];
    const res2 = makeRes();
    await publicData(reqBatch, res2);
    assert.equal(res2.statusCode, 200);
    assert.match(res2.body, /EVT-20270501-RECOVER/);

    // Case 2b: Resolve old timed-out batch promise BEFORE clearFeedCache() with stale data for BOTH feeds -> must NOT overwrite fresh cache!
    const staleCsv = [
      'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
      'EVT-20270101-STALE-OLD,Stale Old Concert,01/01/2027,Old Venue,,,1,1,open,show,LINE'
    ].join('\n');
    const stalePkgCsv = [
      'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case',
      'PKG-STALE,EVT-20270101-STALE-OLD,phone_only,VIVO_X500_PRO_MAX,Stale Model,NONE,,999,1,available,10,,1,'
    ].join('\n');
    releaseBatch([staleCsv, stalePkgCsv]);
    await new Promise(r => setTimeout(r, 25));
    const res2Ready = makeRes();
    await publicData(reqBatch, res2Ready);
    assert.equal(res2Ready.statusCode, 200);
    assert.equal(res2Ready.headers['x-kk-feed-cache'], 'hit');
    assert.match(res2Ready.body, /EVT-20270501-RECOVER/);
    assert.doesNotMatch(res2Ready.body, /EVT-20270101-STALE-OLD/);
    const reqBatchPkg = { method: 'GET', url: '/api/kk-data?sheet=09_Web_Packages&range=A4:N&compact=1', headers: {} };
    const res2Pkg = makeRes();
    await publicData(reqBatchPkg, res2Pkg);
    assert.equal(res2Pkg.statusCode, 200);
    assert.equal(res2Pkg.headers['x-kk-feed-cache'], 'hit');
    assert.match(res2Pkg.body, /PKG-R1/);
    assert.doesNotMatch(res2Pkg.body, /PKG-STALE/);

    // Case 3: Early batch rejection -> stalled single-flight fallback -> fails fast within totalBudgetMs
    publicData._test.clearFeedCache();
    CorePrivacy.readCsvBatch = async () => { throw new Error('EARLY_BATCH_ERR'); };
    CorePrivacy.readCsv = () => new Promise(resolve => { singleCalls++; releaseSingle = resolve; });
    const res3 = makeRes();
    const t3 = Date.now();
    await publicData(reqBatch, res3);
    assert.equal(res3.statusCode, 503);
    assert.equal(res3.headers['x-kk-sheet-source'], 'upstream-timeout');
    assert.equal(singleCalls, 1);
    assert.ok(Date.now() - t3 < 1200, 'Stalled single-flight fallback must respect totalBudgetMs');

    // Case 4: Next single-flight request recovers immediately WITHOUT clearFeedCache() and WITHOUT resolving old stalled single promise!
    CorePrivacy.readCsv = async () => readyCsv;
    const reqSingle = { method: 'GET', url: '/api/kk-data?sheet=08_Web_Ready&range=A4:K', headers: {} };
    const res4 = makeRes();
    await publicData(reqSingle, res4);
    assert.equal(res4.statusCode, 200);
    assert.match(res4.body, /EVT-20270501-RECOVER/);

    // Case 5 (P1 late-completion cache-poisoning guard): Resolving the old timed-out single-flight promise with stale data MUST NOT overwrite fresh cache!
    releaseSingle(staleCsv);
    await new Promise(r => setTimeout(r, 25));
    const res5 = makeRes();
    await publicData(reqSingle, res5);
    assert.equal(res5.statusCode, 200);
    assert.equal(res5.headers['x-kk-feed-cache'], 'hit');
    assert.match(res5.body, /EVT-20270501-RECOVER/);
    assert.doesNotMatch(res5.body, /EVT-20270101-STALE-OLD/, 'Timed-out upstream promise must NEVER overwrite fresher cache');
  } finally {
    if (releaseBatch) releaseBatch([]);
    if (releaseSingle) releaseSingle('');
    CorePrivacy.readCsvBatch = origBatch;
    CorePrivacy.readCsv = origSingle;
    for (const k of Object.keys(process.env)) { if (!(k in origEnv)) delete process.env[k]; }
    Object.assign(process.env, origEnv);
    publicData._test.clearFeedCache();
  }
});
