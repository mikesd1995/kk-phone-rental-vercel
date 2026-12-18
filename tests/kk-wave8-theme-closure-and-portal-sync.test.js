'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const PortalBookings = require('../server/kk-customer-portal-bookings.js');

const USER_A = 'U' + 'a'.repeat(32);

test('Wave 8: Portal lifecycle status sync promotes confirmed + return_status=complete + file_transfer_status=uploaded to completed (matching Admin CRM)', () => {
  assert.equal(PortalBookings.deriveEffectiveBookingStatus('confirmed', 'complete', 'uploaded', ''), 'completed');
  assert.equal(PortalBookings.deriveEffectiveBookingStatus('confirmed', '', 'uploaded', ''), 'uploaded');
  assert.equal(PortalBookings.deriveEffectiveBookingStatus('confirmed', 'complete', '', ''), 'returned');
  assert.equal(PortalBookings.deriveEffectiveBookingStatus('confirmed', '', '', ''), 'confirmed');
  assert.equal(PortalBookings.deriveEffectiveBookingStatus('cancelled', 'complete', 'uploaded', ''), 'cancelled');
  assert.equal(PortalBookings.deriveEffectiveBookingStatus('no_show', 'complete', 'uploaded', ''), 'no_show');

  const csv = [
    'booking_id,booking_status,event_id,customer_contact,package_type,pickup_time,return_time,payment_status,return_status,file_transfer_status,drive_link,staff_note,event_name,event_date,package_price',
    `BK-20261216-003,confirmed,EVT-1,${USER_A},phone_lens_bundle,18:00,,paid,complete,uploaded,https://drive.google.com/drive/folders/abc123,,รักแห่งสยาม The Musical,46372,990`
  ].join('\n');

  const owned = PortalBookings.extractOwnedBookings(PortalBookings.parseCsv(csv), USER_A);
  assert.equal(owned.length, 1);
  assert.equal(owned[0].booking_status, 'completed');
  assert.equal(owned[0].drive_link, 'https://drive.google.com/drive/folders/abc123');

  const shaped = PortalBookings.shapePortalPayload(owned, []);
  assert.equal(shaped.summary.active_count, 0);
  assert.equal(shaped.summary.completed_count, 1);
  assert.equal(shaped.summary.files_ready_count, 1);
  assert.equal(shaped.past_bookings[0].booking_id, 'BK-20261216-003');
  assert.equal(shaped.past_bookings[0].booking_status, 'completed');
});

test('Wave 8: Complete Nocturne & Alabaster theme closure covers Event Modal, Legal pages, Agreement Gate, Offline page, and Portal completed step', () => {
  const polish = read('assets/kk-storefront-polish-20261209.css');
  const legal = read('assets/kk-legal.css');
  const agree = read('assets/kk-booking-agreement.css');
  const offline = read('offline.html');
  const portalCss = read('portal/portal.css');
  const portalJs = read('portal/portal.js');

  const w8 = polish.slice(polish.indexOf('21. Wave 8'));
  assert.ok(w8.length > 1500, 'Section 21 Wave 8 modal theme closure must exist');
  assert.match(w8, /\.badge\.book-pill[\s\S]*?background:var\(--aw-cta-bg\)!important/);
  assert.match(w8, /\.kk-lens-chip\.is-active[\s\S]*?background:var\(--aw-cta-bg\)!important/);
  const w9a = polish.slice(polish.indexOf('22. Wave 9.1'));
  assert.ok(w9a.length > 400, 'Section 22 Wave 9.1 CTA contrast guard must exist');
  assert.match(w9a, /\.badge\.book-pill[\s\S]*?-webkit-text-fill-color:var\(--aw-cta-ink\)!important/);
  assert.match(w9a, /:not\(\.waitlist-card\):hover \.pi-tap[\s\S]*?-webkit-text-fill-color:var\(--aw-cta-ink\)!important/);

  assert.match(legal, /body\.legal-page[\s\S]*?--kk-legal-bg:\s*#f6f5f1/);
  assert.match(legal, /--kk-legal-bg:\s*#07080a/);
  assert.match(legal, /body\.legal-page \.legal-contact\s*\{[\s\S]*?background:\s*#047835/);

  assert.match(agree, /Wave 8 — Nocturne & Alabaster/);
  assert.match(agree, /\.kk-booking-terms-continue\s*\{[\s\S]*?background:\s*#047835/);

  assert.match(offline, /background:#07080a/);
  assert.match(offline, /background:#047835/);
  assert.doesNotMatch(offline, /#06c755|#2563eb/i);

  assert.match(portalCss, /\.booking-timeline-step\.is-completed/);
  assert.match(portalJs, /is-completed/);
  assert.match(portalJs, /state\.bookings\.active_bookings\.length === 0 && state\.bookings\.past_bookings\.length > 0/);
});
