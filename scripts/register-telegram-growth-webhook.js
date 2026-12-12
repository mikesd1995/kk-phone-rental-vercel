#!/usr/bin/env node
'use strict';

// One-command helper to register Telegram Growth Studio webhook + bot slash menu commands
// directly against https://kk-phone-rental.vercel.app/api/kk-telegram-growth (zero Make.com).
// Usage:
//   $env:KK_TELEGRAM_BOT_TOKEN = "<bot token>"
//   node scripts/register-telegram-growth-webhook.js

const GrowthBot = require('../server/kk-telegram-growth-bot');

const WEBHOOK_URL = 'https://kk-phone-rental.vercel.app/api/kk-telegram-growth';

async function main() {
  const token = GrowthBot.resolveBotToken(process.env);
  if (!token) {
    console.error('Missing KK_TELEGRAM_BOT_TOKEN environment variable.');
    process.exit(1);
  }
  const secretToken = GrowthBot.expectedWebhookSecret(process.env);
  const base = `https://api.telegram.org/bot${token}`;

  const meRes = await fetch(`${base}/getMe`);
  const meJson = await meRes.json().catch(() => ({}));
  if (!meRes.ok || !meJson.ok) {
    console.error('Telegram getMe verification failed:', meJson.description || meRes.status);
    process.exit(1);
  }

  const hookRes = await fetch(`${base}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: WEBHOOK_URL,
      secret_token: secretToken,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: true
    })
  });
  const hookJson = await hookRes.json();

  const cmdRes = await fetch(`${base}/setMyCommands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      commands: [
        { command: 'menu', description: 'เปิดเมนู KK Owner Command Center' },
        { command: 'status', description: 'ตรวจสุขภาพระบบ คิวรออนุมัติ และสถานะ Pause' },
        { command: 'promo', description: 'สร้างรูปการ์ดโปรโมต 1080x1350 + แคปชันงานคิวว่าง' },
        { command: 'calendar', description: 'สร้างรูปปฏิทินงานคิวว่างประจำสัปดาห์ + แคปชัน X' },
        { command: 'scans', description: 'ดูและอนุมัติงานคอนเสิร์ตใหม่ที่สแกนพบ' },
        { command: 'pricing', description: 'วิเคราะห์ราคาคู่แข่ง + การ์ดอนุมัติปรับราคา' },
        { command: 'schedule', description: 'จัดตารางโพสต์ X เวลาทองอัตโนมัติ' },
        { command: 'queue', description: 'ดูคิวรอโพสต์ X และงานรออนุมัติทั้งหมด' },
        { command: 'revenue', description: 'สรุปรายได้ กำไร สต็อกเครื่องจริง และ ROI เดือนนี้' },
        { command: 'bookings', description: 'ตรวจคิวเสี่ยงและสถานะงานใกล้ถึง (ปิดบัง PII)' },
        { command: 'inventory', description: 'สรุปเครื่อง/เลนส์ว่าง 14 วัน & Drive 30 วัน' },
        { command: 'xstatus', description: 'เช็กสถานะการเชื่อมต่อ X API' },
        { command: 'pause', description: 'หยุดส่งออกอัตโนมัติชั่วคราว (Emergency Pause)' },
        { command: 'resume', description: 'เปิดระบบอัตโนมัติต่อหลังจาก Pause' }
      ]
    })
  });
  const cmdJson = await cmdRes.json();

  console.log(JSON.stringify({
    bot_verified: true,
    bot_id: meJson.result && meJson.result.id,
    bot_username: meJson.result && meJson.result.username,
    webhook_ok: Boolean(hookJson.ok),
    webhook_description: hookJson.description || '',
    commands_ok: Boolean(cmdJson.ok),
    webhook_url: WEBHOOK_URL
  }, null, 2));

  if (!hookJson.ok) process.exit(1);
}

main().catch(err => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});
