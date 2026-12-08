'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AiAssist = require('../server/kk-inbox-ai-assist.js');

const WEB_READY = [
  ['event_id', 'event_name', 'event_date_text', 'venue', 'poster_image_url', 'event_note', 'available_phone_count', 'available_lens_count', 'booking_status_for_web', 'action_for_web', 'line_message_template'],
  ['EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY', 'MINT × One Bangkok — DEXX Lucky Fan Meet & Greet', '08/12/2026', 'Parade Square, G Floor, One Bangkok, Bangkok', '', '', '2', '2', 'เปิดจอง', 'show', ''],
  ['EVT-20261219-JASPER-TEMPTATION-CONCERT', 'JASPER Temptation Concert', '19/12/2026', 'Impact Arena Muang Thong Thani', '', '', '0', '0', 'เต็มแล้ว', 'show_full', ''],
  ['EVT-20261231-SECRET-HIDDEN', 'Secret Hidden Event', '31/12/2026', 'One Bangkok', '', '', '2', '2', 'ซ่อนจากเว็บ', 'hide', '']
];

const WEB_PACKAGES = [
  ['package_id', 'event_id', 'package_type', 'model_group', 'model_display', 'lens_group', 'lens_display', 'price', 'available_count', 'package_status', 'sort_order', 'web_note', 'raw_available_count', 'use_case'],
  ['EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY-TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM', 'EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY', 'phone_lens_bundle', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max (400mm)', 'ZEISS_400MM', 'Lens 400mm', '890', '2', 'available', '50', '', '2', ''],
  ['EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY-TPL-VIVO-X500-PRO-MAX-PHONE', 'EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY', 'phone_only', 'VIVO_X500_PRO_MAX', 'Vivo X500 Pro Max', 'NONE', '', '590', '2', 'available', '35', '', '2', ''],
  ['EVT-20261219-JASPER-TEMPTATION-CONCERT-TPL-X300', 'EVT-20261219-JASPER-TEMPTATION-CONCERT', 'phone_only', 'VIVO_X300_PRO', 'Vivo X300 Pro', 'NONE', '', '790', '0', 'full', '10', '', '0', ''],
  ['EVT-20261231-SECRET-HIDDEN-TPL-X300', 'EVT-20261231-SECRET-HIDDEN', 'phone_only', 'VIVO_X300_PRO', 'Vivo X300 Pro', 'NONE', '', '990', '2', 'available', '10', '', '2', '']
];

test('AI Smart Assist matches free-form Thai inquiry to exact canonical event, model, and price with zero writes/sends', async () => {
  const result = await AiAssist.analyzeInboxConversation({
    messages: [
      { direction: 'inbound', body_text: 'พี่คะ งาน DEXX วันที่ 8 ธ.ค. 2569 ที่วันแบงค็อก ยังมี X500 เลนส์ 400mm ว่างมั้ยคะ' }
    ],
    webReadyValues: WEB_READY,
    webPackageValues: WEB_PACKAGES,
    env: {}
  });
  assert.equal(result.production_writes, 0);
  assert.equal(result.provider_sends, 0);
  assert.equal(result.authoritative, false);
  assert.equal(result.detected.date_iso, '2026-12-08');
  assert.equal(result.detected.model_hint, 'VIVO_X500_PRO_MAX');
  assert.equal(result.detected.lens_hint, 'ZEISS_400MM');
  assert.ok(result.matches.length >= 1);
  assert.equal(result.matches[0].event_id, 'EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY');
  assert.match(result.draft_reply, /890 บาท/);
  assert.match(result.draft_reply, /EVT-20261208-MINT-ONEBANGKOK-DEXX-LUCKY/);
});

test('AI Smart Assist never surfaces hidden events and marks full events as sold out', async () => {
  const hiddenCheck = await AiAssist.analyzeInboxConversation({
    messages: [{ direction: 'inbound', body_text: 'Secret Hidden Event 31/12/2026' }],
    webReadyValues: WEB_READY,
    webPackageValues: WEB_PACKAGES,
    env: {}
  });
  assert.ok(hiddenCheck.matches.every(m => m.event_id !== 'EVT-20261231-SECRET-HIDDEN'));

  const fullCheck = await AiAssist.analyzeInboxConversation({
    messages: [{ direction: 'inbound', body_text: 'JASPER Temptation Concert 19/12/2026 ที่อิมแพ็ค' }],
    webReadyValues: WEB_READY,
    webPackageValues: WEB_PACKAGES,
    env: {}
  });
  assert.equal(fullCheck.matches[0].event_id, 'EVT-20261219-JASPER-TEMPTATION-CONCERT');
  assert.match(fullCheck.draft_reply, /เต็มแล้ว/);
  assert.doesNotMatch(fullCheck.draft_reply, /790 บาท/);
});

test('AI Smart Assist returns safe fallback without inventing prices for empty or generic chat', async () => {
  const res = await AiAssist.analyzeInboxConversation({
    messages: [{ direction: 'inbound', body_text: 'ขอบคุณค่ะ' }],
    webReadyValues: WEB_READY,
    webPackageValues: WEB_PACKAGES,
    env: {}
  });
  assert.equal(res.production_writes, 0);
  assert.equal(res.provider_sends, 0);
  assert.match(res.draft_reply, /https:\/\/kk-phone-rental\.vercel\.app\//);
  assert.doesNotMatch(res.draft_reply, /บาท/);
});
