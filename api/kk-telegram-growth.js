'use strict';

// Single Vercel Serverless Function for KK Phone Rental Telegram Growth Studio:
//   - GET  /api/kk-telegram-growth?mode=health                 (non-secret readiness check)
//   - GET  /api/kk-telegram-growth?mode=card&event_id=EVT-...  (renders branded 1080x1350 Promo Card PNG)
//   - POST /api/kk-telegram-growth                             (Telegram Bot Webhook — secret header + owner chat locked)
//   - POST /api/kk-telegram-growth?mode=cron                   (GitHub Actions OIDC cron — promo_radar / post_scheduled / scan_events)

const crypto = require('node:crypto');
const GrowthBot = require('../server/kk-telegram-growth-bot');
const PromoCard = require('../server/kk-promo-card-renderer');
const GrowthStore = require('../server/kk-growth-store');
const XOAuth = require('../server/kk-x-oauth');
const AlertHub = require('../server/kk-agent-alert-hub');
const UltraDeepOIDC = require('../server/kk-github-oidc');
const { formatDateDisplay } = require('../server/kk-bangkok-date-utils');

const CRON_REPOSITORY = 'mikesd1995/kk-phone-rental-vercel';
const CRON_OWNER = 'mikesd1995';
const CRON_WORKFLOW_REF = 'mikesd1995/kk-phone-rental-vercel/.github/workflows/kk-growth-studio-cron.yml@';

function text(v) {
  return String(v == null ? '' : v).trim();
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

function bearerToken(req) {
  const h = text(req && req.headers && (req.headers.authorization || req.headers.Authorization));
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? text(m[1]) : '';
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string' && req.body.trim()) return JSON.parse(req.body);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw Object.assign(new Error('Payload too large'), { code: 'PAYLOAD_TOO_LARGE' });
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

module.exports = async function handler(req, res) {
  const env = process.env;
  const parsedUrl = new URL(String(req.url || '/api/kk-telegram-growth'), 'https://kk-local.invalid');
  const mode = text(parsedUrl.searchParams.get('mode')).toLowerCase();

  // 1) Non-secret readiness health probe (?mode=health, optional &probe=1 checks live Supabase queue table reachability)
  if (req.method === 'GET' && mode === 'health') {
    const body = {
      ok: true,
      service: 'kk-telegram-growth-studio',
      telegram_bot_configured: Boolean(GrowthBot.resolveBotToken(env)),
      owner_chat_configured: Boolean(GrowthBot.resolveOwnerChatId(env)),
      x_oauth_configured: Boolean(XOAuth.config(env)),
      supabase_queue_configured: GrowthStore.resolveConfig(env).configured
    };
    if (text(parsedUrl.searchParams.get('probe')) === '1' && body.supabase_queue_configured) {
      try {
        const store = GrowthStore.createGrowthStore({ env, timeoutMs: 5000 });
        await store.listQueue({ limit: 1 });
        body.supabase_queue_reachable = true;
        body.supabase_queue_status = 200;
      } catch (err) {
        body.supabase_queue_reachable = false;
        body.supabase_queue_status = Number(err && err.status) || 0;
        body.supabase_queue_error_code = text(err && err.code) || 'QUEUE_PROBE_FAILED';
      }
    }
    return json(res, 200, body);
  }

  // 2) Public Promo Card PNG renderer for any visible event
  if ((req.method === 'GET' || req.method === 'HEAD') && mode === 'card') {
    const eventId = text(parsedUrl.searchParams.get('event_id'));
    const lang = text(parsedUrl.searchParams.get('lang')).toLowerCase() === 'en' ? 'en' : 'th';
    if (!/^EVT-[A-Z0-9-]{3,180}$/i.test(eventId)) {
      return json(res, 400, { ok: false, error: 'Invalid event_id' });
    }
    try {
      const ds = await AlertHub.fetchPublicPromoDataset({ env });
      const found = (ds.social_candidates || []).find(c => c.event_id === eventId);
      if (!found) {
        return json(res, 404, { ok: false, error: 'Event not available for promotion' });
      }
      const png = await PromoCard.renderPromoCardPng({
        eventId,
        posterUrl: (found && found.poster_url) || '',
        eventName: (found && found.event_name) || eventId,
        eventDate: found ? formatDateDisplay(found.event_date) : '',
        venue: (found && found.venue) || 'Bangkok',
        minPrice: Number(found && found.min_price) || 0,
        phones: Number(found && (found.available_phones ?? found.phones)) || 0,
        lenses: Number(found && (found.available_lenses ?? found.lenses)) || 0,
        daysAway: found && Number.isFinite(Number(found.days_away)) ? Number(found.days_away) : null,
        lang,
        env
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', String(png.length));
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.method === 'HEAD') return res.end();
      return res.end(png);
    } catch (err) {
      console.error('[kk-telegram-growth:card]', err && err.message ? err.message : 'failed');
      return json(res, 502, { ok: false, error: 'Card render unavailable' });
    }
  }

  if (req.method !== 'POST') {
    return json(res, 405, { ok: false, error: 'Method Not Allowed' });
  }

  // 3) Cron dispatch mode (GitHub Actions OIDC OR explicit CRON secret)
  if (mode === 'cron') {
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { ok: false, error: 'Invalid JSON body' });
    }
    const token = bearerToken(req);
    const cronSecret = text(env.KK_TELEGRAM_GROWTH_CRON_SECRET);
    let authorized = false;
    if (cronSecret && timingSafeEqualStr(token, cronSecret)) {
      authorized = true;
    } else if (token) {
      const runId = text(payload.run_id);
      const eventName = text(payload.event_name);
      if (!/^\d+$/.test(runId) || !['schedule', 'workflow_dispatch'].includes(eventName)) {
        return json(res, 400, { ok: false, error_code: 'CRON_IDENTITY_INVALID' });
      }
      try {
        await UltraDeepOIDC.verifyToken(token, {
          audience: 'kk-growth-studio',
          repository: CRON_REPOSITORY,
          owner: CRON_OWNER,
          ref: 'refs/heads/main',
          workflow_ref: CRON_WORKFLOW_REF,
          run_id: runId,
          event_name: eventName
        });
        authorized = true;
      } catch (err) {
        return json(res, 403, { ok: false, error_code: text(err && err.code) || 'OIDC_VERIFY_FAILED' });
      }
    }
    if (!authorized) {
      return json(res, 401, { ok: false, error_code: 'CRON_AUTH_REQUIRED' });
    }
    try {
      const result = await GrowthBot.handleCronTask(payload, { env });
      return json(res, 200, Object.assign({ ok: true }, result));
    } catch (err) {
      console.error('[kk-telegram-growth:cron]', err && err.message ? err.message : 'failed');
      const errBody = {
        ok: false,
        error_code: text(err && err.code) || 'CRON_TASK_FAILED',
        error: text(err && err.message).slice(0, 220)
      };
      if (Number.isFinite(err && err.persisted_count)) errBody.persisted_to_queue = err.persisted_count;
      if (Number.isFinite(err && err.pending_delivery_count)) errBody.pending_delivery = err.pending_delivery_count;
      return json(res, 500, errBody);
    }
  }

  // 4) Telegram Bot Webhook (secret-token header + owner-locked chat ID)
  if (!GrowthBot.resolveBotToken(env) || !GrowthBot.resolveOwnerChatId(env)) {
    return json(res, 503, { ok: false, error_code: 'TELEGRAM_GROWTH_BOT_NOT_CONFIGURED' });
  }
  const secretHeader = text(req.headers && (req.headers['x-telegram-bot-api-secret-token'] || req.headers['X-Telegram-Bot-Api-Secret-Token']));
  if (!GrowthBot.verifyWebhookSecret(secretHeader, env)) {
    return json(res, 401, { ok: false, error_code: 'INVALID_TELEGRAM_SECRET' });
  }

  let update;
  try {
    update = await readJsonBody(req);
  } catch (_) {
    return json(res, 400, { ok: false, error_code: 'INVALID_JSON' });
  }
  try {
    const out = await GrowthBot.handleTelegramUpdate(update, { env });
    return json(res, 200, Object.assign({ ok: true }, out));
  } catch (err) {
    const errCode = text(err && err.code) || 'WEBHOOK_HANDLER_ERROR';
    const errStatus = Number(err && err.status) || 0;
    console.error('[kk-telegram-growth:webhook]', errCode, errStatus || '', err && err.message ? err.message : 'failed');
    // Never silently ghost the verified owner when an internal handler throws; emit sanitized notice only.
    const chatId = (update && update.message && update.message.chat && update.message.chat.id) ||
      (update && update.callback_query && update.callback_query.message && update.callback_query.message.chat && update.callback_query.message.chat.id);
    if (chatId && GrowthBot.isOwnerChat(chatId, env)) {
      try {
        const tg = GrowthBot.makeTelegramClient({ env });
        const hint = (errCode === 'GROWTH_STORE_HTTP_ERROR' && errStatus === 404)
          ? '⚠️ ยังไม่พบตาราง public.kk_growth_queue ใน Supabase กรุณารัน SQL migration ใน Supabase SQL Editor ก่อนใช้งานคิวครับ'
          : `⚠️ คำสั่งขัดข้องชั่วคราว (${errCode}${errStatus ? `:${errStatus}` : ''}) กรุณาลองอีกครั้งหรือกด /status ครับ`;
        await tg.sendMessage(chatId, hint);
      } catch (_) {
        // Best-effort owner error notice only.
      }
    }
    return json(res, 200, { ok: false, handled: false, error_code: errCode });
  }
};
