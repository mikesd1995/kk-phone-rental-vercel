'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SmartFaq = require('../server/line-booking-faq.js');
const PublicData = require('../api/kk-data.js');

test('Tier 1: manifest.json is valid UTF-8 Thai JSON with zero Mojibake', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  const parsed = JSON.parse(raw);
  assert.match(parsed.description, /เช่ามือถือ/);
  assert.doesNotMatch(raw, /à¸/);
  assert.equal(parsed.shortcuts[0].short_name, 'จองเลย');
  assert.equal(parsed.shortcuts[0].name, 'ดูงานที่เปิดจอง');
});

test('Tier 1: LINE Smart FAQ matches all 8 TH/EN topics with Quick Replies and zero push cost', async () => {
  const cases = [
    ['มีมัดจำไหมคะ', 'deposit', 'th'],
    ['Do I need to pay a deposit?', 'deposit', 'en'],
    ['ลูกค้าใหม่มีส่วนลดไหม', 'discount', 'th'],
    ['Any promo discount for returning customer?', 'discount', 'en'],
    ['ในเซ็ตเช่ามีอุปกรณ์อะไรบ้าง', 'accessories', 'th'],
    ["What's included in the set?", 'accessories', 'en'],
    ['รับเครื่องที่ไหนคะ', 'pickup', 'th'],
    ['Where to pick up the phone?', 'pickup', 'en'],
    ['ต้องใช้เอกสารอะไรบ้าง', 'documents', 'th'],
    ['Do I need my passport or ID card?', 'documents', 'en'],
    ['เก็บไฟล์กี่วันคะ รูปใน google drive', 'drive', 'th'],
    ['How long do you keep files on Google Drive?', 'drive', 'en'],
    ['เช่ายังไงคะ', 'howto', 'th'],
    ['How to book a phone?', 'howto', 'en'],
    ['ราคาเท่าไหร่คะ มีรุ่นไหนบ้าง', 'pricing', 'th'],
    ['How much is the pricing?', 'pricing', 'en']
  ];

  for (const [text, expectedTopic, expectedLang] of cases) {
    const m = SmartFaq.matchFaqQuery(text);
    assert.ok(m, `Expected FAQ match for "${text}"`);
    assert.equal(m.topicId, expectedTopic);
    assert.equal(m.lang, expectedLang);
    assert.ok(m.text.length > 30);
  }

  // Must NEVER intercept booking drafts, BK-IDs, multi-line messages, or ordinary chat
  assert.equal(SmartFaq.matchFaqQuery('สนใจเช่ามือถือ\nEvent: Test\nราคาเท่าไหร่'), null);
  assert.equal(SmartFaq.matchFaqQuery('BK-20261220-001 ราคาเท่าไหร่'), null);
  assert.equal(SmartFaq.matchFaqQuery('line1\nมีมัดจำไหม'), null);
  assert.equal(SmartFaq.matchFaqQuery('ขอบคุณมากค่ะ เดี๋ยวเจอกันหน้างานนะคะ'), null);

  // Signature gate + Reply API payload verification
  const sent = [];
  const unsigned = await SmartFaq.handleFaqQuery(
    { replyToken: 'tok-1', message: { type: 'text', text: 'มีมัดจำไหม' } },
    { signatureVerified: false, replyFn: async (...args) => sent.push(args) }
  );
  assert.equal(unsigned.handled, false);
  assert.equal(sent.length, 0);

  const verified = await SmartFaq.handleFaqQuery(
    { replyToken: 'tok-2', message: { type: 'text', text: 'How to book?' } },
    { signatureVerified: true, replyFn: async (token, msg) => sent.push({ token, msg }) }
  );
  assert.equal(verified.handled, true);
  assert.equal(verified.topic, 'howto');
  assert.equal(verified.lang, 'en');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, 'tok-2');
  assert.equal(sent[0].msg.type, 'text');
  assert.ok(Array.isArray(sent[0].msg.quickReply.items));
  assert.equal(sent[0].msg.quickReply.items.length, 5);
});

test('Final Roadmap: LINE Smart FAQ live open events lookup replies with upcoming open events & /event/<id> links (TH/EN, free replyToken)', async () => {
  assert.deepEqual(SmartFaq.matchAvailabilityQuery('คิวว่าง'), { topicId: 'live_availability', lang: 'th' });
  assert.deepEqual(SmartFaq.matchAvailabilityQuery('มีงานไหนว่างบ้างคะ'), { topicId: 'live_availability', lang: 'th' });
  assert.deepEqual(SmartFaq.matchAvailabilityQuery('Open events'), { topicId: 'live_availability', lang: 'en' });
  assert.deepEqual(SmartFaq.matchAvailabilityQuery('Check availability please'), { topicId: 'live_availability', lang: 'en' });
  assert.equal(SmartFaq.matchAvailabilityQuery('สนใจเช่ามือถือ\nEvent: Test\nคิวว่าง'), null);
  assert.equal(SmartFaq.matchAvailabilityQuery('BK-20261220-001 คิวว่าง'), null);

  const webReadyValues = [
    ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'],
    ['EVT-20261201-PAST','Past Concert','01/12/2026','IMPACT','','','2','2','open','show',''],
    ['EVT-20261215-OPEN','Winter Live 2026','15/12/2026','IMPACT Arena','','','3','2','open','show',''],
    ['EVT-20261216-FULL','Sold Out Show','16/12/2026','Union Hall','','','0','0','full','show',''],
    ['EVT-20261217-HIDE','Hidden Draft','17/12/2026','Paragon Hall','','','2','2','open','hide',''],
    ['EVT-20261220-OPEN2','Fanmeet Gala','20/12/2026','ICONSIAM','','','1','0','open','show','']
  ];
  const nowBkk = new Date('2026-12-09T01:00:00Z');

  const sent = [];
  const thRes = await SmartFaq.handleFaqQuery(
    { replyToken: 'tok-th-avail', message: { type: 'text', text: 'งานไหนว่างบ้าง' } },
    {
      signatureVerified: true,
      now: nowBkk,
      readValuesFn: async () => webReadyValues,
      replyFn: async (token, msg) => sent.push({ token, msg })
    }
  );
  assert.equal(thRes.handled, true);
  assert.equal(thRes.topic, 'live_availability');
  assert.equal(thRes.lang, 'th');
  assert.equal(sent.length, 1);
  assert.match(sent[0].msg.text, /Winter Live 2026/);
  assert.match(sent[0].msg.text, /https:\/\/kk-phone-rental\.vercel\.app\/event\/EVT-20261215-OPEN/);
  assert.match(sent[0].msg.text, /Fanmeet Gala/);
  assert.doesNotMatch(sent[0].msg.text, /Past Concert|Sold Out Show|Hidden Draft/);
  assert.equal(sent[0].msg.quickReply.items.length, 5);

  const enRes = await SmartFaq.handleFaqQuery(
    { replyToken: 'tok-en-avail', message: { type: 'text', text: 'Open events' } },
    {
      signatureVerified: true,
      now: nowBkk,
      readValuesFn: async () => webReadyValues,
      replyFn: async (token, msg) => sent.push({ token, msg })
    }
  );
  assert.equal(enRes.handled, true);
  assert.equal(enRes.lang, 'en');
  assert.match(sent[1].msg.text, /Upcoming Open Events \(2 available\)/);
  assert.match(sent[1].msg.text, /\/event\/EVT-20261215-OPEN\?lang=en/);

  // Graceful fallback on private reader failure
  const fallbackRes = await SmartFaq.handleFaqQuery(
    { replyToken: 'tok-err', message: { type: 'text', text: 'คิวว่าง' } },
    {
      signatureVerified: true,
      now: nowBkk,
      readValuesFn: async () => { throw new Error('network error'); },
      replyFn: async (token, msg) => sent.push({ token, msg })
    }
  );
  assert.equal(fallbackRes.handled, true);
  assert.match(sent[2].msg.text, /https:\/\/kk-phone-rental\.vercel\.app\//);
});

test('Tier 1 + Tier 2: GAS kkApiUpdateBooking_ persists post-handover fields without touching return_time, and Accessory Stock API preserves col D formula', () => {
  const code = fs.readFileSync(path.join(ROOT, 'apps-script', 'Code.gs'), 'utf8');
  const bookingRow = [
    'BK-20261220-001', '2026-12-01', 'returned', 'EVT-20261220-TEST',
    'Mint', '@mint', '0812345678', 'LINE', 'phone_only',
    'PHONE-001', '', '16:00', '22:00', 'paid', 790,
    '', '', '', 0, ''
  ];
  const accRows = [
    ['powerbank', 1, 0, 1, '20000mAh'],
    ['phone_bag', 1, 0, 1, 'Waterproof']
  ];
  const accFormulas = ['=MAX(0,B5-C5)', '=MAX(0,B6-C6)'];

  const makeBookingSheet = () => ({
    getRange(row, col, numRows, numCols) {
      assert.equal(row, 5);
      assert.equal(col, 1);
      assert.equal(numRows, 1);
      assert.equal(numCols, 20);
      return {
        getValues: () => [bookingRow.slice()],
        setValues: vals => { for (let i = 0; i < 20; i++) bookingRow[i] = vals[0][i]; }
      };
    }
  });

  const makeAccSheet = () => ({
    getRange(row, col, numRows, numCols) {
      const idx = row - 5;
      while (accRows.length <= idx) { accRows.push(['', 0, 0, 0, '']); accFormulas.push(''); }
      if (numRows === 1 && numCols === 3) {
        return {
          setValues: vals => {
            accRows[idx][0] = vals[0][0];
            accRows[idx][1] = vals[0][1];
            accRows[idx][2] = vals[0][2];
            accRows[idx][3] = Math.max(0, vals[0][1] - vals[0][2]);
          }
        };
      }
      if (col === 4) {
        return {
          getFormula: () => accFormulas[idx] || '',
          setFormula: f => { accFormulas[idx] = f; }
        };
      }
      if (col === 5) {
        return { setValue: v => { accRows[idx][4] = v; } };
      }
      throw new Error(`Unexpected range (${row},${col},${numRows},${numCols})`);
    }
  });

  const bookingSheet = makeBookingSheet();
  const accSheet = makeAccSheet();
  const sandbox = {
    SpreadsheetApp: { flush() {} },
    KK: { bookings: '00_Master_Booking', accessories: '06_Accessory_Stock' },
    kkAcquireDocumentLock_: () => ({ releaseLock() {} }),
    kkFindBookingRow_: () => 5,
    kkSheet_: name => (name === '00_Master_Booking' ? bookingSheet : accSheet),
    kkApiNumber_: (v, f, allowZero) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || (!allowZero && n <= 0)) throw new Error('Invalid ' + f);
      return n;
    },
    kkBookingNoteForUpdate_: v => String(v || ''),
    kkAssertNativeLineBookingEdit_: () => false,
    kkAssertCancellationSafety_: () => true,
    kkGetEventById_: () => ({ event_id: 'EVT-20261220-TEST', event_date: '2026-12-20' }),
    kkBookingTemplateIdFromNote_: () => '',
    kkGetPackageByTemplateId_: () => null,
    kkActiveHold_: () => false,
    kkAssertBookingAssetShape_: () => true,
    kkAssignMissingAssetsForPreparedBooking_: () => {},
    kkAssertBookingAssetsNotDoubleBooked_: () => {},
    kkAssertCancellationReceiptReadback_: () => {},
    kkGetValues_: (sheet, startRow, startCol, numCols) => {
      if (sheet === '06_Accessory_Stock') {
        return accRows.map(r => r.slice(startCol - 1, startCol - 1 + numCols));
      }
      return [];
    },
    kkFirstEmptyRow_: () => 5 + accRows.length
  };

  const fnStart = code.indexOf('function kkApiUpdateBooking_(payload)');
  const fnEnd = code.indexOf('function kkEnsureSheetWithHeaders_');
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  vm.runInNewContext(code.slice(fnStart, fnEnd), sandbox);

  // 1) Valid update of post-handover fields
  const res = sandbox.kkApiUpdateBooking_({
    row_number: 5,
    booking_id: 'BK-20261220-001',
    booking_status: 'uploaded',
    return_status: 'complete',
    file_transfer_status: 'sent',
    drive_link: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr',
    damage_fee: 0
  });
  assert.equal(res.return_status, 'complete');
  assert.equal(res.file_transfer_status, 'sent');
  assert.equal(res.drive_link, 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr');
  assert.equal(res.damage_fee, 0);
  // return_time in col M (index 12) MUST remain untouched
  assert.equal(bookingRow[12], '22:00');

  // 2) Invalid drive_link & return_status rejected
  assert.throws(() => sandbox.kkApiUpdateBooking_({ row_number: 5, drive_link: 'javascript:alert(1)' }), /Invalid drive_link/);
  assert.throws(() => sandbox.kkApiUpdateBooking_({ row_number: 5, return_status: 'bogus' }), /Invalid return_status/);
  assert.throws(() => sandbox.kkApiUpdateBooking_({ row_number: 5, file_transfer_status: 'bogus' }), /Invalid file_transfer_status/);

  // 3) Accessory Stock API: list, update existing without touching col D formula, and add new with formula
  const list1 = sandbox.kkApiListAccessories_();
  assert.equal(list1.accessories.length, 2);
  assert.equal(list1.accessories[0].accessory_type, 'powerbank');

  const upd = sandbox.kkApiUpdateAccessoryStock_({ accessory_type: 'powerbank', total_qty: 3, damaged_qty: 1, notes: '20000mAh x3' });
  assert.equal(upd.updated, 1);
  assert.equal(accFormulas[0], '=MAX(0,B5-C5)');
  assert.equal(upd.accessories[0].available_qty, 2);

  const added = sandbox.kkApiUpdateAccessoryStock_({ accessory_type: 'cable_usbc', total_qty: 4, damaged_qty: 0, notes: '65W' });
  assert.equal(added.accessories.length, 3);
  assert.equal(accFormulas[2], '=MAX(0,B7-C7)');

  // Formula injection rejected
  assert.throws(() => sandbox.kkApiUpdateAccessoryStock_({ accessory_type: '=CMD()', total_qty: 1, damaged_qty: 0 }), /Invalid accessory_type/);
  assert.throws(() => sandbox.kkApiUpdateAccessoryStock_({ accessory_type: 'tripod', total_qty: 1, damaged_qty: 2 }), /cannot exceed total_qty/);
});

test('Tier 2: Dynamic Social OG Preview supports bilingual TH and EN + escapes XSS', () => {
  const csv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-20261220-SAMPLE,"Sample <Concert> & Live",20/12/2026,IMPACT Arena,https://example.com/poster.jpg,,2,2,open,show,'
  ].join('\n');

  const thHtml = PublicData._test.renderEventSharePage('EVT-20261220-SAMPLE', csv, 'th');
  assert.match(thHtml, /<html lang="th">/);
  assert.match(thHtml, /og:locale" content="th_TH"/);
  assert.match(thHtml, /Sample &lt;Concert&gt; &amp; Live \| KK Phone Rental/);
  assert.match(thHtml, /og:image" content="https:\/\/example\.com\/poster\.jpg"/);
  assert.match(thHtml, /\?event=EVT-20261220-SAMPLE"/);

  const enHtml = PublicData._test.renderEventSharePage('EVT-20261220-SAMPLE', csv, 'en');
  assert.match(enHtml, /<html lang="en">/);
  assert.match(enHtml, /og:locale" content="en_US"/);
  assert.match(enHtml, /Date: 20\/12\/2026/);
  assert.match(enHtml, /\?event=EVT-20261220-SAMPLE&amp;lang=en"/);
});

test('Tier 1 + Tier 2: Admin HTML/JS contracts expose Post-Handover, Discount Helper, Today/Tomorrow, Inbox->Booking, Accessories, CAPEX ROI, and Bilingual LINE copy', () => {
  const html = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');
  const inboxJs = fs.readFileSync(path.join(ROOT, 'admin', 'inbox-preview.js'), 'utf8');
  const webhookJs = fs.readFileSync(path.join(ROOT, 'server', 'line-booking-webhook.js'), 'utf8');
  const proxyJs = fs.readFileSync(path.join(ROOT, 'server', 'admin-proxy.js'), 'utf8');

  for (const id of [
    'inboxCreateBookingBtn',
    'todayModeTodayBtn',
    'todayModeTomorrowBtn',
    'bookingCustomerTierHint',
    'editBookingDiscountBar',
    'editOpenDriveBtn',
    'editCopyDriveThBtn',
    'editCopyDriveEnBtn',
    'accessoryStockCard',
    'accessoriesTable',
    'accessoryAddForm',
    'rentalCapexRoiCard',
    'rentalCapexRoiBody'
  ]) {
    assert.ok(html.includes(`id="${id}"`), `Missing Admin HTML element #${id}`);
  }
  for (const name of ['return_status', 'file_transfer_status', 'drive_link', 'damage_fee']) {
    assert.ok(html.includes(`name="${name}"`), `Missing Edit Booking field ${name}`);
  }
  assert.match(adminJs, /function crmLineMessage\(b, type, lang\)/);
  assert.match(adminJs, /window\.__kkAdminPrefillBookingFromInbox/);
  assert.match(adminJs, /renderCapexRoiCard/);
  assert.match(adminJs, /loadAccessories/);
  assert.match(inboxJs, /__kkAdminPrefillBookingFromInbox/);
  assert.match(webhookJs, /SmartFaq\.handleFaqQuery/);
  assert.match(proxyJs, /'listAccessories'/);
});
