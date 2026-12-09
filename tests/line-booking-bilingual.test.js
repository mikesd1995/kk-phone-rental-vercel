'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Webhook = require('../server/line-booking-webhook')._test;
const { buildBookingFlex } = require('../server/line-booking-flex');
const Approval = require('../server/line-booking-owner-approval');

const scriptSrc = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');

test('storefront I18N provides full English booking header and model label without hardcoded Thai', () => {
  assert.match(scriptSrc, /line_booking_header:"สนใจเช่ามือถือ"/);
  assert.match(scriptSrc, /line_model:"รุ่น"/);
  assert.match(scriptSrc, /line_booking_header:"Interested in renting a phone"/);
  assert.match(scriptSrc, /line_model:"Model"/);
  const fn = scriptSrc.slice(scriptSrc.indexOf('function buildBookingMsg('), scriptSrc.indexOf('function getBookingUrl('));
  assert.match(fn, /tr\("line_booking_header"\)/);
  assert.match(fn, /tr\("line_model"\)/);
  assert.doesNotMatch(fn, /"📱 รุ่น: "/);
});

test('parseBookingText detects English vs Thai and parses English Phone number & Pick-up time', () => {
  const enMsg = [
    'Interested in renting a phone',
    '🎫 Event: M CARD M UNIVERSE DAY',
    '📅 Date: 09/12/2026',
    '📍 Venue: EMSPHERE, Bangkok',
    '📱 Model: Vivo X500 Pro Max (400mm) + Lens 400mm',
    '💰 Price: 990 THB/day',
    '⏰ Preferred equipment pick-up time: 15:00',
    '',
    '👤 Nickname: Alex',
    '📞 Phone number: 0812345678'
  ].join('\n');
  const enParsed = Webhook.parseBookingText(enMsg);
  assert.equal(enParsed.lang, 'en');
  assert.equal(enParsed.event_name, 'M CARD M UNIVERSE DAY');
  assert.equal(enParsed.package_name, 'Vivo X500 Pro Max (400mm) + Lens 400mm');
  assert.equal(enParsed.nickname, 'Alex');
  assert.equal(enParsed.phone, '0812345678');
  assert.equal(enParsed.pickup_time, '15:00');

  const thMsg = [
    'สนใจเช่ามือถือ',
    '🎫 งาน: M CARD M UNIVERSE DAY',
    '📅 วันที่: 09/12/2026',
    '📍 สถานที่: EMSPHERE, Bangkok',
    '📱 รุ่น: Vivo X500 Pro Max',
    '💰 ราคา: 990 บาท/วัน',
    '⏰ เวลาที่สะดวกรับอุปกรณ์: 15:00',
    '',
    '👤 ชื่อเล่น: มายด์',
    '📞 เบอร์โทร: 0812345678'
  ].join('\n');
  const thParsed = Webhook.parseBookingText(thMsg);
  assert.equal(thParsed.lang, 'th');
  assert.equal(thParsed.nickname, 'มายด์');
});

test('buildBookingFlex renders full English card when lang=en and preserves Thai default', () => {
  const enCard = buildBookingFlex({
    event: { event_name: 'TAEYEON CONCERT', event_date: '27/02/2027', venue: 'IMPACT Arena' },
    package: { package_name: 'Vivo X500 Pro Max', price_display: '1,290 บาท' },
    customer: { nickname: 'Alex', pickup_time: '14:00' },
    booking: { booking_id: 'BK-20270227-099' },
    lang: 'en'
  });
  const enText = JSON.stringify(enCard);
  assert.match(enCard.altText, /^Booking request received • /);
  assert.match(enText, /Rental Request • Checking Availability/);
  assert.match(enText, /Price  1,290 THB/);
  assert.match(enText, /Booking request received/);
  assert.doesNotMatch(enText, /[\u0E00-\u0E7F]/, 'English card must not contain Thai characters');

  const thCard = buildBookingFlex({
    event: { event_name: 'TAEYEON CONCERT', event_date: '27/02/2027', venue: 'IMPACT Arena' },
    package: { package_name: 'Vivo X500 Pro Max', price_display: '1,290 บาท' },
    customer: { nickname: 'มายด์', pickup_time: '14:00' },
    booking: { booking_id: 'BK-20270227-099' }
  });
  assert.match(thCard.altText, /^รับคำขอเช่าแล้ว • /);
  assert.match(JSON.stringify(thCard), /คำขอเช่า • รอตรวจสอบคิว/);
});

test('missing nickname reply matches customer language (EN vs TH)', async () => {
  const webReady = 'event_id,event_name,event_date_text,venue,poster_image_url,action_for_web,booking_status_for_web,available_phone_count\nEVT-1,TEST SHOW,27/02/2027,IMPACT,,show,เปิดจอง,2';
  const webPkgs = 'package_id,event_id,package_type,model_group,model_display,lens_group,lens_display,price,available_count,package_status,sort_order,web_note,raw_available_count,use_case\nEVT-1-TPL-X500,EVT-1,phone_only,VIVO_X500_PRO_MAX,Vivo X500 Pro Max,NONE,,1290,2,available,1,,2,';
  const replies = [];
  const mockFetch = async (url, opts) => {
    if (url.includes('08_Web_Ready')) return { ok: true, status: 200, text: async () => webReady };
    if (url.includes('09_Web_Packages')) return { ok: true, status: 200, text: async () => webPkgs };
    if (url.endsWith('/reply')) {
      replies.push(JSON.parse(opts.body).messages[0].text);
      return { ok: true, status: 200, text: async () => '{}' };
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  const enEvent = {
    type: 'message',
    replyToken: 'tok-en',
    source: { type: 'user', userId: 'U' + 'c'.repeat(32) },
    message: {
      id: 'm1',
      type: 'text',
      text: 'Interested in renting a phone\n🎫 Event: TEST SHOW\n📅 Date: 27/02/2027\n📍 Venue: IMPACT\n📱 Model: Vivo X500 Pro Max\n💰 Price: 1,290 THB/day\n👤 Nickname: '
    }
  };
  await Webhook.processEvent(enEvent, { LINE_CHANNEL_ACCESS_TOKEN: 'tok' }, mockFetch);
  assert.equal(replies.length, 1);
  assert.match(replies[0], /Please include your nickname/);
});

test('customerDecisionMessage is clearly bilingual TH/EN for both approve and reject', () => {
  const ok = Approval.customerDecisionMessage('approve', 'BK-20270227-099').text;
  assert.match(ok, /ยืนยันการจองแล้ว/);
  assert.match(ok, /Booking Confirmed/);
  const no = Approval.customerDecisionMessage('reject', 'BK-20270227-099').text;
  assert.match(no, /ยังไม่สามารถยืนยันได้/);
  assert.match(no, /could not be confirmed/);
});

test('modal nickname/phone inputs and hero trust strip are translated in applyStaticLanguage', () => {
  assert.match(scriptSrc, /modal_nickname_placeholder:"Nickname \(recommended for booking card\)"/);
  assert.match(scriptSrc, /modal_phone_placeholder:"Phone number \(optional\)"/);
  assert.match(scriptSrc, /setAttr\("#kk-modal-nickname","placeholder","modal_nickname_placeholder"\)/);
  assert.match(scriptSrc, /setAttr\("#kk-modal-phone","placeholder","modal_phone_placeholder"\)/);
  assert.match(scriptSrc, /hero_trust_1_title:"100% Genuine Phones"/);
  assert.match(scriptSrc, /hero_trust_2_title:"Venue Pickup & Return"/);
  assert.match(scriptSrc, /hero_trust_3_title:"Dedicated Support"/);
  assert.match(scriptSrc, /document\.querySelectorAll\("\.kk-hero-trust \.kk-hero-trust-item"\)/);
});
