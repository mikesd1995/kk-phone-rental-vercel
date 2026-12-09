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
        { command: 'menu', description: 'เปิดเมนู KK Growth Studio' },
        { command: 'promo', description: 'สร้างรูปโพสต์โปรโมต + แคปชันงานคิวว่าง' },
        { command: 'queue', description: 'ดูคิวรอโพสต์ X และงานใหม่รออนุมัติ' },
        { command: 'xstatus', description: 'เช็กสถานะการเชื่อมต่อ X API' }
      ]
    })
  });
  const cmdJson = await cmdRes.json();

  console.log(JSON.stringify({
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
