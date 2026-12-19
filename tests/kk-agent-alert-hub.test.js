'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const AlertHub = require('../server/kk-agent-alert-hub.js');
const DailyDigest = require('../server/line-daily-owner-digest.js');

const NOW_BKK = new Date('2026-12-09T01:00:00Z'); // 2026-12-09 08:00 ICT
const AGENT_OWNER_ID = 'U33333333333333333333333333333333';
const OTHER_ID = 'U22222222222222222222222222222222';

function sampleAlertTables() {
  return [
    // 00_Master_Booking!A4:X
    [
      ['booking_id','created_at','booking_status','event_id','customer_name','customer_contact','customer_phone','channel','package_type','phone_asset_id','lens_asset_id','pickup_time','return_time','payment_status','amount_received','return_status','file_transfer_status','drive_link','damage_fee','staff_note','event_name','event_date','customer_id','package_price'],
      // Missing contact + TBD pickup <=7d + missing phone asset
      ['BK-20261212-001','2026-12-01','confirmed','EVT-1','Ploy','','','LINE','phone_lens_bundle','','','','','unpaid','0','','','','','','Concert Near','2026-12-12','C1','1290'],
      // Returned without drive_link
      ['BK-20261208-001','2026-12-01','returned','EVT-2','Mint','@mint','081','LINE','phone_only','PHONE-001','','16:00','','paid','690','complete','pending','','','','Yesterday Show','2026-12-08','C2','690'],
      // Completed 27 days ago with drive_link (approaching 30d)
      ['BK-20261112-001','2026-11-01','completed','EVT-3','Beam','@beam','082','LINE','phone_only','PHONE-001','','15:00','','paid','690','complete','sent','https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp','','','Nov Concert','2026-11-12','C3','690'],
      // Completed 35 days ago with drive_link (expired >30d)
      ['BK-20261104-001','2026-10-20','completed','EVT-4','Nok','@nok','083','LINE','phone_only','PHONE-001','','15:00','','paid','690','complete','sent','https://drive.google.com/drive/folders/2ZyXwVuTsRqPoNmLk','','','Early Nov Show','2026-11-04','C4','690']
    ],
    // 01_Events!A4:I
    [
      ['event_id','event_name','event_date','venue','poster_image_url','event_status','active_on_web','event_note','data_health'],
      ['EVT-1','Concert Near','2026-12-12','IMPACT Arena','','open','TRUE','','OK'],
      ['EVT-2','Yesterday Show','2026-12-08','Union Hall','','closed','FALSE','','OK'],
      ['EVT-3','Nov Concert','2026-11-12','Paragon Hall','','closed','FALSE','','OK'],
      ['EVT-4','Early Nov Show','2026-11-04','Thunder Dome','','closed','FALSE','','OK']
    ],
    // 08_Web_Ready!A4:K
    [
      ['event_id','event_name','event_date_text','venue','poster_image_url','event_note','available_phone_count','available_lens_count','booking_status_for_web','action_for_web','line_message_template'],
      ['EVT-20261215-OPEN','Open Concert 15 Dec','15/12/2026','IMPACT Arena','','','2','1','open','show',''],
      ['EVT-20261216-FULL','Full Concert 16 Dec','16/12/2026','IMPACT Arena','','','0','0','full','show',''],
      ['EVT-20261217-HIDE','Hidden Concert 17 Dec','17/12/2026','IMPACT Arena','','','2','2','open','hide',''],
      ['EVT-20270120-FAR','Far Future Concert','20/01/2027','IMPACT Arena','','','2','2','open','show','']
    ],
    // 09_Web_Packages!A4:N
    [
      ['package_id','event_id','package_type','model_group','model_display','lens_group','lens_display','price','available_count','package_status','sort_order','web_note','raw_available_count','use_case'],
      ['PKG-1','EVT-20261215-OPEN','phone_only','VIVO_X300_PRO','Vivo X300 Pro','NONE','','590','2','available','1','','2',''],
      ['PKG-2','EVT-20261215-OPEN','phone_lens_bundle','VIVO_X500_PRO_MAX','Vivo X500 Pro Max','LENS_400MM','Lens 400mm','990','1','available','2','','1','']
    ]
  ];
}

test('AlertHub extracts Social Promo candidates (<=14d open with stock), Risk Bookings, and Drive 30-day expiry items accurately', () => {
  const [bookingsValues, eventsValues, webReadyValues, webPackagesValues] = sampleAlertTables();

  const social = AlertHub.extractSocialPromoCandidates({ webReadyValues, webPackagesValues, now: NOW_BKK });
  assert.equal(social.length, 1);
  assert.equal(social[0].event_id, 'EVT-20261215-OPEN');
  assert.equal(social[0].min_price, 590);
  assert.equal(social[0].share_url, 'https://kk-phone-rental.vercel.app/event/EVT-20261215-OPEN');

  const risks = AlertHub.extractRiskBookings({ bookingsValues, eventsValues, now: NOW_BKK });
  assert.equal(risks.length, 2);
  const ployRisk = risks.find(r => r.booking_id === 'BK-20261212-001');
  assert.ok(ployRisk);
  assert.ok(ployRisk.flags.some(f => f.includes('ขาดชื่อ/ช่องทางติดต่อ')));
  assert.ok(ployRisk.flags.some(f => f.includes('ยังไม่ระบุเวลารับ')));
  assert.ok(ployRisk.flags.some(f => f.includes('ยังไม่ล็อก Asset')));
  const mintRisk = risks.find(r => r.booking_id === 'BK-20261208-001');
  assert.ok(mintRisk);
  assert.ok(mintRisk.flags.some(f => f.includes('drive') || f.includes('Drive')));

  const drive = AlertHub.extractDriveExpiryItems({ bookingsValues, eventsValues, now: NOW_BKK });
  assert.equal(drive.length, 2);
  assert.equal(drive[0].booking_id, 'BK-20261104-001'); // oldest first (35d)
  assert.equal(drive[0].expired, true);
  assert.equal(drive[0].age_days, 35);
  assert.equal(drive[1].booking_id, 'BK-20261112-001'); // 27d approaching
  assert.equal(drive[1].expired, false);
  assert.equal(drive[1].age_days, 27);
});

test('KKPhoneAgent webhook serves social, risk, and drive Flex Cards ONLY to verified owner', async () => {
  const secret = 'agent-hub-secret';
  const env = {
    KK_AGENT_LINE_CHANNEL_SECRET: secret,
    KK_AGENT_LINE_CHANNEL_ACCESS_TOKEN: 'agent-tok',
    KK_AGENT_LINE_OWNER_USER_ID: AGENT_OWNER_ID,
    GOOGLE_SHEET_ID: 'sheet-1'
  };
  const bodyObj = {
    events: [
      { type: 'message', replyToken: 'tok-unauth', source: { type: 'user', userId: OTHER_ID }, message: { type: 'text', text: 'คิวเสี่ยง' } },
      { type: 'message', replyToken: 'tok-social', source: { type: 'user', userId: AGENT_OWNER_ID }, message: { type: 'text', text: 'งานว่างโปรโมต' } },
      { type: 'message', replyToken: 'tok-risk', source: { type: 'user', userId: AGENT_OWNER_ID }, message: { type: 'text', text: 'คิวเสี่ยง' } },
      { type: 'message', replyToken: 'tok-drive', source: { type: 'user', userId: AGENT_OWNER_ID }, message: { type: 'text', text: 'ไดรฟ์' } }
    ]
  };
  const rawBody = Buffer.from(JSON.stringify(bodyObj), 'utf8');
  const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
  const replies = [];
  const res = { statusCode: 0, setHeader() {}, end() {} };

  await DailyDigest.handleAgentWebhook(
    { method: 'POST', url: '/api/line-webhook?bot=agent', rawBody, headers: { 'x-line-signature': sig } },
    res,
    {
      env,
      now: NOW_BKK,
      alertReadValuesBatchFn: async () => sampleAlertTables(),
      fetchImpl: async (_url, opts) => {
        replies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, text: async () => '{}' };
      }
    }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(replies.length, 3); // non-owner ignored; 3 owner alert cards replied!
  assert.equal(replies[0].replyToken, 'tok-social');
  assert.match(replies[0].messages[0].altText, /งานใกล้ถึงที่ยังมีคิวว่าง \(1 งานใน 14 วัน\)/);
  assert.equal(replies[1].replyToken, 'tok-risk');
  assert.match(replies[1].messages[0].altText, /คิวเสี่ยง \/ ข้อมูลไม่ครบ \(2 รายการ\)/);
  assert.equal(replies[2].replyToken, 'tok-drive');
  assert.match(replies[2].messages[0].altText, /Google Drive ครบ 30 วัน \(2 โฟลเดอร์\)/);
});

test('Technical Debt Zero: api/ contains <= 11 real endpoints (1 Hobby slot spare) and package.json pins Node 24.x', () => {
  const apiEntries = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(js|mjs|cjs|ts)$/.test(e.name)) apiEntries.push(path.relative(ROOT, full));
    }
  })(path.join(ROOT, 'api'));
  assert.ok(apiEntries.length <= 11, `Expected <= 11 functions in api/ (<=12 Vercel Hobby limit), found ${apiEntries.length}: ${apiEntries.join(', ')}`);
  assert.equal(fs.existsSync(path.join(ROOT, 'api', 'lib')), false, 'api/lib must be removed so Vercel does not count helpers as Serverless Functions');
  assert.equal(fs.existsSync(path.join(ROOT, 'server', 'lib', 'private-google-sheets.js')), true);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.engines.node, '24.x');

  const mw = fs.readFileSync(path.join(ROOT, 'middleware.ts'), 'utf8');
  assert.match(mw, /runtime:\s*'nodejs'/);

  const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const healthRewrite = (vercelCfg.rewrites || []).find((r) => r.source === '/api/health');
  assert.ok(healthRewrite && healthRewrite.destination === '/api/kk-intelligence-health?probe=health', '/api/health must rewrite to kk-intelligence-health?probe=health without consuming an extra serverless slot');
});

test('Dynamic sitemap.xml renders valid XML with core TH/EN routes and visible events only, plus Admin Drive 30d card contract', () => {
  const PublicData = require('../api/kk-data.js');
  const csv = [
    'event_id,event_name,event_date_text,venue,poster_image_url,event_note,available_phone_count,available_lens_count,booking_status_for_web,action_for_web,line_message_template',
    'EVT-20261226-SHOW-A,Show A,26/12/2026,IMPACT,,,2,2,open,show,',
    'EVT-20261227-HIDE-B,Hidden B,27/12/2026,IMPACT,,,2,2,open,hide,'
  ].join('\n');
  const xml = PublicData._test.renderSitemapXml(csv);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<loc>https:\/\/kk-phone-rental\.vercel\.app\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/kk-phone-rental\.vercel\.app\/\?lang=en<\/loc>/);
  assert.match(xml, /<loc>https:\/\/kk-phone-rental\.vercel\.app\/en\/terms\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/kk-phone-rental\.vercel\.app\/\?event=EVT-20261226-SHOW-A<\/loc>/);
  assert.doesNotMatch(xml, /EVT-20261227-HIDE-B/);

  assert.equal(fs.existsSync(path.join(ROOT, 'sitemap.xml')), false, 'static sitemap.xml must not shadow dynamic rewrite');
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.ok(vercel.rewrites.some(r => r.source === '/sitemap.xml' && r.destination === '/api/kk-data?mode=sitemap'));

  const adminHtml = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'admin.js'), 'utf8');
  assert.ok(adminHtml.includes('id="adminDriveExpiryCard"'));
  assert.ok(adminHtml.includes('id="adminSocialPromoCard"'));
  assert.ok(adminHtml.includes('id="adminSendSocialAgentBtn"'));
  assert.ok(adminHtml.includes('id="editCopyHandoverThBtn"'));
  assert.ok(adminHtml.includes('id="editCopyHandoverEnBtn"'));
  assert.match(adminJs, /function renderDriveExpiryCard\(d\)/);
  assert.match(adminJs, /function renderSocialPromoCard\(d\)/);
  assert.match(adminJs, /const rawDate=ev\.event_date \|\| ev\.event_date_text \|\| ""/);
  assert.match(adminJs, /function crmHandoverChecklist\(b, lang, netAmount\)/);
});

test('Deep Technical Debt Zero: GAS payment_status index, zero phantom package.json scripts, robots.txt disallow, and deduplicated date utils', () => {
  const codeGs = fs.readFileSync(path.join(ROOT, 'apps-script', 'Code.gs'), 'utf8');
  assert.match(codeGs, /const status = String\(r\[2\] \|\| ''\)\.toLowerCase\(\)\.trim\(\);\s*\n\s*const payment = String\(r\[13\] \|\| ''\)\.toLowerCase\(\)\.trim\(\);/);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
    for (const m of cmd.matchAll(/(?:scripts|tests|ops)\/[A-Za-z0-9_.\-\/]+\.(?:js|cjs|mjs)/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, m[0])), `Broken package.json script "${name}" references missing file ${m[0]}`);
    }
  }

  const robots = fs.readFileSync(path.join(ROOT, 'robots.txt'), 'utf8');
  assert.match(robots, /Disallow:\s*\/admin\//);
  assert.match(robots, /Disallow:\s*\/api\//);
  assert.match(robots, /Sitemap:\s*https:\/\/kk-phone-rental\.vercel\.app\/sitemap\.xml/);

  const digestSrc = fs.readFileSync(path.join(ROOT, 'server', 'line-daily-owner-digest.js'), 'utf8');
  const hubSrc = fs.readFileSync(path.join(ROOT, 'server', 'kk-agent-alert-hub.js'), 'utf8');
  assert.match(digestSrc, /require\('\.\/kk-bangkok-date-utils'\)/);
  assert.match(hubSrc, /require\('\.\/kk-bangkok-date-utils'\)/);
});
