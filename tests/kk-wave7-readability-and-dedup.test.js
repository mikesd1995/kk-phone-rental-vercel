'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const Dedup = require('../server/kk-event-dedup-guard.js');

test('Wave 7: Venue chips are hidden, soon filter hides noisy numeric count, and typography scale is upgraded', () => {
  const html = read('index.html');
  const js = read('script.js');
  const css = read('assets/kk-storefront-polish-20261209.css');

  assert.match(html, /id="kk-venue-chips"[^>]*hidden/);
  assert.match(js, /function updateVenueQuickChips\(\)\{[\s\S]*?wrap\.hidden=true;/);
  assert.match(js, /btn\.textContent=tr\("filter_soon"\);/);
  assert.doesNotMatch(js, /btn\.textContent=\(soonCount>0\?tr\("filter_soon_count"/);

  const w7 = css.slice(css.indexOf('20. Wave 7'));
  assert.ok(w7.length > 1500, 'Section 20 Wave 7 readability CSS must exist');
  assert.match(w7, /html \.kk-venue-chips\{\s*display:none!important;/);
  assert.match(w7, /font-size:19px!important/);
  assert.match(w7, /font-size:16\.5px!important/);
  assert.match(w7, /font-size:14\.5px!important/);
});

test('Wave 7: Backend duplicate event guard detects same-date matching titles across sponsors/punctuation/Buddhist years while keeping distinct shows separate', () => {
  const existing = [
    {
      event_id: 'EVT-20270116-STRAY-KIDS',
      event_name: 'Stray Kids World Tour <RUN IT BANGKOK>',
      event_date: '16/01/2027',
      venue: 'Impact Arena',
      event_status: 'open',
      active_on_web: true
    },
    {
      event_id: 'EVT-20261222-HIDDEN',
      event_name: 'Hidden Old Event',
      event_date: '22/12/2026',
      event_status: 'open',
      active_on_web: false
    }
  ];

  // Sponsor prefix + punctuation + Buddhist year variant -> DUPLICATE
  const dup = Dedup.findDuplicateEvent({
    event_name: 'LEO Presents Stray Kids World Tour RUN IT BANGKOK 2027',
    event_date: '16/01/2570'
  }, existing);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.match.event_id, 'EVT-20270116-STRAY-KIDS');

  // Day 2 (different date) -> NOT duplicate
  const day2 = Dedup.findDuplicateEvent({
    event_name: 'Stray Kids World Tour <RUN IT BANGKOK>',
    event_date: '2027-01-17'
  }, existing);
  assert.equal(day2.duplicate, false);

  // Different artist same date -> NOT duplicate
  const other = Dedup.findDuplicateEvent({
    event_name: 'BLACKPINK ENCORE IN BANGKOK',
    event_date: '2027-01-16'
  }, existing);
  assert.equal(other.duplicate, false);

  // Hidden/inactive row does not block creating a fresh event
  const hidden = Dedup.findDuplicateEvent({
    event_name: 'Hidden Old Event',
    event_date: '2026-12-22'
  }, existing);
  assert.equal(hidden.duplicate, false);
});

test('Wave 7: Admin proxy blocks duplicate createEvent with HTTP 409 DUPLICATE_EVENT_DETECTED unless override is explicitly set', async () => {
  const adminProxy = require('../server/admin-proxy.js');
  const fallback = require('../server/admin-sheet-fallback.js');
  const origPin = process.env.KK_ADMIN_PIN;
  const origBuild = fallback.buildSnapshot;
  process.env.KK_ADMIN_PIN = '554433';
  fallback.buildSnapshot = async () => ({
    events: [
      {
        event_id: 'EVT-20270219-CHO-TOKIMEKI',
        event_name: 'CHO TOKIMEKI♡SENDENBU : TOKISEN ASIA TOUR 2027',
        event_date: '19/02/2027',
        venue: 'SiamPic Hall',
        event_status: 'open',
        active_on_web: true
      }
    ]
  });
  try {
    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      setHeader(k, v) { this.headers[String(k).toLowerCase()] = String(v); },
      end(chunk) { this.body = String(chunk || ''); }
    };
    const bodyStr = JSON.stringify({
      action: 'createEvent',
      event_name: 'CHO TOKIMEKI SENDENBU TOKISEN ASIA TOUR',
      event_date: '2027-02-19',
      venue: 'SiamPic Hall'
    });
    const req = {
      method: 'POST',
      url: '/api/kk-admin',
      headers: { 'x-admin-pin': '554433' },
      on(ev, cb) {
        if (ev === 'data') cb(bodyStr);
        if (ev === 'end') cb();
      }
    };
    await adminProxy(req, res);
    assert.equal(res.statusCode, 409);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error_code, 'DUPLICATE_EVENT_DETECTED');
    assert.equal(parsed.duplicate_event.event_id, 'EVT-20270219-CHO-TOKIMEKI');
  } finally {
    fallback.buildSnapshot = origBuild;
    if (origPin === undefined) delete process.env.KK_ADMIN_PIN;
    else process.env.KK_ADMIN_PIN = origPin;
  }
});

test('Wave 7: Storefront render deduplicateStorefrontEvents collapses same-date duplicate rows and keeps the richer Drive/available card', () => {
  const js = read('script.js');
  const start = js.indexOf('function normalizeDedupTitle(');
  const end = js.indexOf('function renderConcerts(');
  assert.ok(start > 0 && end > start, 'deduplicateStorefrontEvents block must exist before renderConcerts');
  const snippet = js.slice(start, end);
  const ctx = {
    availCnt: c => Number(c._avail || 0),
    parseDate: d => {
      const m = String(d || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      return m ? new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])) : null;
    }
  };
  vm.runInNewContext(snippet + '\nthis.dedup = deduplicateStorefrontEvents;', ctx);
  const out = ctx.dedup([
    { id: 'EVT-DUP-WEAK', name: 'LEO Presents TATTOO STADIUM', date: '19/12/2026', rawPoster: 'https://example.com/a.jpg', _avail: 0, packages: [] },
    { id: 'EVT-DUP-RICH', name: 'TATTOO STADIUM', date: '19/12/2026', rawPoster: 'https://drive.google.com/thumbnail?id=abc&sz=w1200', _avail: 4, packages: [1, 2] },
    { id: 'EVT-OTHER', name: 'VICTON 10:NOW', date: '19/12/2026', rawPoster: 'https://drive.google.com/thumbnail?id=xyz&sz=w1200', _avail: 4, packages: [1] }
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, 'EVT-DUP-RICH');
  assert.equal(out[1].id, 'EVT-OTHER');
});
