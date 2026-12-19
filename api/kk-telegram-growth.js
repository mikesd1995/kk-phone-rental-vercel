'use strict';

// Single Vercel Serverless Function for KK Phone Rental Telegram Growth Studio:
//   - GET  /api/kk-telegram-growth?mode=health                 (non-secret readiness check)
//   - GET  /api/kk-telegram-growth?mode=card&event_id=EVT-...  (renders branded 1080x1350 Promo Card PNG)
//   - POST /api/kk-telegram-growth?mode=admin                  (Admin AI Content Studio — signed session / PIN locked)
//   - POST /api/kk-telegram-growth                             (Telegram Bot Webhook — secret header + owner chat locked)
//   - POST /api/kk-telegram-growth?mode=cron                   (GitHub Actions OIDC cron — promo_radar / post_scheduled / scan_events)

const crypto = require('node:crypto');
const GrowthBot = require('../server/kk-telegram-growth-bot');
const GrowthAdminStudio = require('../server/kk-growth-admin-studio');
const AdminSecurity = require('../server/admin-session');
const PromoCard = require('../server/kk-promo-card-renderer');
const GrowthStore = require('../server/kk-growth-store');
const XOAuth = require('../server/kk-x-oauth');
const XTokenStore = require('../server/kk-x-token-store');
const XPublisher = require('../server/kk-x-publisher');
const AlertHub = require('../server/kk-agent-alert-hub');
const UltraDeepOIDC = require('../server/kk-github-oidc');
const { formatDateDisplay } = require('../server/kk-bangkok-date-utils');
const AgentsOsRuntime = require('../agents/control-plane/runtime');

const CRON_REPOSITORY = 'mikesd1995/kk-phone-rental-vercel';
const CRON_OWNER = 'mikesd1995';
const CRON_WORKFLOW_REF = 'mikesd1995/kk-phone-rental-vercel/.github/workflows/kk-growth-studio-cron.yml@';
const WATCHDOG_WORKFLOW_REF = 'mikesd1995/kk-phone-rental-vercel/.github/workflows/kk-agents-os-watchdog.yml@';
const OPS_WORKFLOW_REF = 'mikesd1995/kk-phone-rental-vercel/.github/workflows/kk-agents-os-ops.yml@';
const SALES_WORKFLOW_REF = 'mikesd1995/kk-phone-rental-vercel/.github/workflows/kk-agents-os-sales.yml@';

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

function htmlPage(res, status, title, bodyHtml) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.end(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#070d1b;color:#f1f5f9;font-family:system-ui,-apple-system,sans-serif;padding:24px}.card{max-width:480px;width:100%;background:#0f172a;border:1px solid #334155;border-radius:18px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.45)}h1{margin:0 0 12px;font-size:22px}p{margin:8px 0;line-height:1.6;color:#cbd5e1}code{background:#1e293b;padding:2px 6px;border-radius:6px;color:#93c5fd;font-size:13px}.ok{color:#4ade80}.bad{color:#f87171}</style></head><body><div class="card">${bodyHtml}</div></body></html>`);
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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
    const probe = text(parsedUrl.searchParams.get('probe')) === '1';
    if (probe && !AdminSecurity.authorizeApi(req, res)) return;
    if (probe && body.supabase_queue_configured) {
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
      try {
        const xStored = await XTokenStore.loadTokens({ env });
        body.x_durable_tokens_stored = Boolean(xStored && xStored.refreshToken);
        if (xStored && xStored.xUsername) body.x_username = xStored.xUsername;
      } catch (_) {
        body.x_durable_tokens_stored = false;
      }
    }
    return json(res, 200, body);
  }

  // 1a) Agents OS Phase 1 readiness probe (?mode=agents_os_health, rewritten from /api/kk-agents-os/health)
  if (req.method === 'GET' && mode === 'agents_os_health') {
    const runtime = AgentsOsRuntime.createAgentsOsRuntime({ env });
    const status = await runtime.readinessCheck();
    return json(res, 200, status);
  }

  // 1b) Owner-signed 1-click X OAuth 2.0 PKCE start (?mode=x_auth&exp=...&sig=...)
  if (req.method === 'GET' && mode === 'x_auth') {
    const exp = parsedUrl.searchParams.get('exp');
    const sig = parsedUrl.searchParams.get('sig');
    if (!XTokenStore.verifyOwnerAuthSignature({ exp, sig, env })) {
      return htmlPage(
        res,
        403,
        'ลิงก์หมดอายุ — KK Phone Rental',
        '<h1 class="bad">⛔ ลิงก์เชื่อมต่อ X ไม่ถูกต้องหรือหมดอายุ</h1><p>กรุณาพิมพ์คำสั่ง <code>/xauth</code> ใน Telegram Bot เพื่อขอลิงก์ใหม่ (มีอายุ 15 นาที) ครับ</p>'
      );
    }
    try {
      const pkce = await XTokenStore.createPkceSession({ env });
      const authUrl = XTokenStore.buildXAuthorizeUrl({
        state: pkce.state,
        codeChallenge: pkce.codeChallenge,
        env
      });
      res.statusCode = 302;
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.setHeader('Location', authUrl);
      return res.end();
    } catch (err) {
      console.error('[kk-telegram-growth:x_auth]', err && err.message ? err.message : 'failed');
      return htmlPage(
        res,
        500,
        'เกิดข้อผิดพลาด — KK Phone Rental',
        `<h1 class="bad">❌ เริ่มเชื่อมต่อ X ไม่สำเร็จ</h1><p>${escHtml(text(err && err.message).slice(0, 180))}</p>`
      );
    }
  }

  // 1c) X OAuth 2.0 PKCE Callback (/api/kk-x-callback -> ?mode=x_callback)
  if (req.method === 'GET' && mode === 'x_callback') {
    const oauthErr = text(parsedUrl.searchParams.get('error'));
    if (oauthErr) {
      return htmlPage(
        res,
        400,
        'ยกเลิกการเชื่อมต่อ X — KK Phone Rental',
        `<h1 class="bad">⚠️ การอนุญาต X ถูกยกเลิก</h1><p>สาเหตุ: <code>${escHtml(oauthErr)}</code></p><p>กลับไปพิมพ์ <code>/xauth</code> ใน Telegram เพื่อลองใหม่ได้ทุกเมื่อครับ</p>`
      );
    }
    const state = text(parsedUrl.searchParams.get('state'));
    const code = text(parsedUrl.searchParams.get('code'));
    if (!state || !code) {
      return htmlPage(
        res,
        400,
        'ข้อมูลไม่ครบ — KK Phone Rental',
        '<h1 class="bad">⚠️ ข้อมูล Callback ไม่ครบถ้วน</h1><p>กรุณาเริ่มใหม่จากคำสั่ง <code>/xauth</code> ใน Telegram ครับ</p>'
      );
    }
    try {
      const codeVerifier = await XTokenStore.consumePkceSession(state, { env });
      const exchanged = await XTokenStore.exchangeCodeForTokens({ code, codeVerifier, env });

      // Identify authenticated @username via /2/users/me
      let xUserId = '';
      let xUsername = '';
      try {
        const meRes = await fetch('https://api.x.com/2/users/me', {
          headers: { Authorization: `Bearer ${exchanged.accessToken}` }
        });
        const meJson = await meRes.json().catch(() => ({}));
        if (meRes.ok && meJson.data) {
          xUserId = text(meJson.data.id);
          xUsername = text(meJson.data.username);
        }
      } catch (_) {}

      await XTokenStore.saveTokens({
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken,
        expiresIn: exchanged.expiresIn,
        scope: exchanged.scope,
        xUserId,
        xUsername
      }, { env });
      XPublisher._clearTokenCache();

      // Best-effort instant confirmation in Owner Telegram
      const ownerChatId = GrowthBot.resolveOwnerChatId(env);
      if (ownerChatId && GrowthBot.resolveBotToken(env)) {
        try {
          const tg = GrowthBot.makeTelegramClient({ env });
          await tg.sendMessage(
            ownerChatId,
            [
              '✅ เชื่อมต่อบัญชี X สำเร็จและเข้ารหัสเก็บในฐานข้อมูลเรียบร้อย!',
              xUsername ? `บัญชี: @${xUsername}` : '',
              `สิทธิ์: ${exchanged.scope || 'tweet.write + media.write + offline.access'}`,
              'ระบบจะหมุนและบันทึก Refresh Token ใหม่อัตโนมัติทุกครั้ง ไม่หมดอายุซ้ำแล้วครับ กด /promo หรือปุ่มโพสต์ลง X ได้เลย!'
            ].filter(Boolean).join('\n')
          );
        } catch (_) {}
      }

      return htmlPage(
        res,
        200,
        'เชื่อมต่อ X สำเร็จ — KK Phone Rental',
        `<h1 class="ok">✅ เชื่อมต่อบัญชี X ${xUsername ? `(@${escHtml(xUsername)})` : ''} สำเร็จแล้ว!</h1><p>ระบบเข้ารหัสและบันทึก Token ถาวรเรียบร้อย (จะหมุน Refresh Token ให้อัตโนมัติทุกครั้ง)</p><p>สิทธิ์ที่ได้รับ: <code>${escHtml(exchanged.scope || 'authorized')}</code></p><p>ปิดหน้านี้แล้วกลับไปกดโพสต์ลง X ใน Telegram ได้ทันทีครับ</p>`
      );
    } catch (err) {
      console.error('[kk-telegram-growth:x_callback]', err && err.message ? err.message : 'failed');
      return htmlPage(
        res,
        400,
        'เชื่อมต่อ X ไม่สำเร็จ — KK Phone Rental',
        `<h1 class="bad">❌ เชื่อมต่อ X ไม่สำเร็จ</h1><p>${escHtml(text(err && err.message).slice(0, 220))}</p><p>กรุณาตรวจว่าใน X Developer Portal เพิ่ม Callback URI <code>${escHtml(XTokenStore.CALLBACK_URL)}</code> แล้ว และลองพิมพ์ <code>/xauth</code> ใน Telegram อีกครั้งครับ</p>`
      );
    }
  }

  // 2) Public Promo Card PNG renderer for any visible event
  if ((req.method === 'GET' || req.method === 'HEAD') && mode === 'card') {
    const eventId = text(parsedUrl.searchParams.get('event_id'));
    const lang = text(parsedUrl.searchParams.get('lang')).toLowerCase() === 'en' ? 'en' : 'th';
    const rawTemplate = text(parsedUrl.searchParams.get('template')).toLowerCase();
    const templateStyle = rawTemplate === 'editorial' ? 'editorial' : 'canva';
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
        templateStyle,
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

  // 2b) Authenticated Admin AI Content Studio & Approval UI API (?mode=admin)
  if (mode === 'admin') {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    if (typeof AdminSecurity.sameOrigin === 'function' && !AdminSecurity.sameOrigin(req)) {
      return json(res, 403, { ok: false, error_code: 'FORBIDDEN_ORIGIN', error: 'Cross-origin request rejected' });
    }
    if (!AdminSecurity.authorizeApi(req, res)) return;
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (err) {
      const isTooLarge = err && err.code === 'PAYLOAD_TOO_LARGE';
      return json(res, isTooLarge ? 413 : 400, {
        ok: false,
        error_code: isTooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
        error: isTooLarge ? 'Payload too large' : 'Invalid JSON body'
      });
    }
    try {
      const result = await GrowthAdminStudio.handleAdminAction(payload, { env });
      return json(res, result.httpStatus || 200, result.body);
    } catch (err) {
      console.error('[kk-telegram-growth:admin]', err && err.message ? err.message : 'failed');
      return json(res, 500, {
        ok: false,
        error_code: text(err && err.code) || 'GROWTH_STUDIO_ADMIN_ERROR',
        error: text(err && err.message).slice(0, 220) || 'Growth Studio internal error'
      });
    }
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

  // 3b) Agents OS Watchdog SRE Cron (?mode=agents_os_watchdog, GitHub Actions OIDC or CRON secret)
  if (mode === 'agents_os_watchdog') {
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (_) {
      payload = {};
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
        return json(res, 400, { ok: false, error_code: 'WATCHDOG_IDENTITY_INVALID' });
      }
      try {
        await UltraDeepOIDC.verifyToken(token, {
          audience: 'kk-agents-os',
          repository: CRON_REPOSITORY,
          owner: CRON_OWNER,
          ref: 'refs/heads/main',
          workflow_ref: WATCHDOG_WORKFLOW_REF,
          run_id: runId,
          event_name: eventName
        });
        authorized = true;
      } catch (err) {
        return json(res, 403, { ok: false, error_code: text(err && err.code) || 'OIDC_VERIFY_FAILED' });
      }
    }
    if (!authorized) {
      return json(res, 401, { ok: false, error_code: 'WATCHDOG_AUTH_REQUIRED' });
    }
    try {
      const runtime = AgentsOsRuntime.createAgentsOsRuntime({ env });
      const result = await runtime.watchdog.run();
      return json(res, 200, Object.assign({ ok: true }, result));
    } catch (err) {
      console.error('[kk-agents-os:watchdog]', err && err.message ? err.message : 'failed');
      return json(res, 500, {
        ok: false,
        error_code: text(err && err.code) || 'WATCHDOG_FAILED',
        error: text(err && err.message).slice(0, 220)
      });
    }
  }

  // 3b-ii) Agents OS Phase 3 Ops/Asset/Finance Cron (?mode=agents_os_ops, GitHub Actions OIDC or CRON secret)
  if (mode === 'agents_os_ops') {
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (_) {
      payload = {};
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
        return json(res, 400, { ok: false, error_code: 'OPS_IDENTITY_INVALID' });
      }
      try {
        await UltraDeepOIDC.verifyToken(token, {
          audience: 'kk-agents-os',
          repository: CRON_REPOSITORY,
          owner: CRON_OWNER,
          ref: 'refs/heads/main',
          workflow_ref: OPS_WORKFLOW_REF,
          run_id: runId,
          event_name: eventName
        });
        authorized = true;
      } catch (err) {
        return json(res, 403, { ok: false, error_code: text(err && err.code) || 'OIDC_VERIFY_FAILED' });
      }
    }
    if (!authorized) {
      return json(res, 401, { ok: false, error_code: 'OPS_AUTH_REQUIRED' });
    }
    try {
      const runtime = AgentsOsRuntime.createAgentsOsRuntime({ env });
      const task = text(payload.task || 'all').toLowerCase();
      const dryRun = Boolean(payload.dry_run === true || payload.dryRun === true);
      const sendDailyBrief = Boolean(payload.send_brief === true || payload.sendDailyBrief === true || task === 'evening');
      const result = await runtime.opsPipeline.run({ task, dryRun, sendDailyBrief });
      return json(res, 200, Object.assign({ ok: true }, result));
    } catch (err) {
      console.error('[kk-agents-os:ops]', err && err.message ? err.message : 'failed');
      return json(res, 500, {
        ok: false,
        error_code: text(err && err.code) || 'AGENTS_OS_OPS_FAILED',
        error: text(err && err.message).slice(0, 220)
      });
    }
  }

  // 3b-iii) Agents OS Phase 4 Sales & CS Cron (?mode=agents_os_sales, GitHub Actions OIDC or CRON secret)
  if (mode === 'agents_os_sales') {
    let payload;
    try {
      payload = await readJsonBody(req);
    } catch (_) {
      payload = {};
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
        return json(res, 400, { ok: false, error_code: 'SALES_IDENTITY_INVALID' });
      }
      try {
        await UltraDeepOIDC.verifyToken(token, {
          audience: 'kk-agents-os',
          repository: CRON_REPOSITORY,
          owner: CRON_OWNER,
          ref: 'refs/heads/main',
          workflow_ref: SALES_WORKFLOW_REF,
          run_id: runId,
          event_name: eventName
        });
        authorized = true;
      } catch (err) {
        return json(res, 403, { ok: false, error_code: text(err && err.code) || 'OIDC_VERIFY_FAILED' });
      }
    }
    if (!authorized) {
      return json(res, 401, { ok: false, error_code: 'SALES_AUTH_REQUIRED' });
    }
    try {
      const runtime = AgentsOsRuntime.createAgentsOsRuntime({ env });
      const task = text(payload.task || 'all').toLowerCase();
      const dryRun = Boolean(payload.dry_run === true || payload.dryRun === true);
      const result = await runtime.salesPipeline.run({ task, dryRun });
      return json(res, 200, Object.assign({ ok: true }, result));
    } catch (err) {
      console.error('[kk-agents-os:sales]', err && err.message ? err.message : 'failed');
      return json(res, 500, {
        ok: false,
        error_code: text(err && err.code) || 'AGENTS_OS_SALES_FAILED',
        error: text(err && err.message).slice(0, 220)
      });
    }
  }

  // 3c) Dedicated Agents OS Telegram War Room Webhook (?mode=agents_os, rewritten from /api/kk-agents-os)
  if (mode === 'agents_os') {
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
      const runtime = AgentsOsRuntime.createAgentsOsRuntime({ env });
      const outcome = await runtime.telegramRouter.handleUpdate(update);
      return json(res, 200, { ok: true, routed: 'agents_os', outcome });
    } catch (err) {
      console.error('[kk-agents-os:webhook]', err && err.message ? err.message : 'failed');
      return json(res, 200, {
        ok: false,
        routed: 'agents_os',
        error_code: text(err && err.code) || 'AGENTS_OS_WEBHOOK_ERROR'
      });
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
    // Route War Room supergroup, appr:/cb: callbacks, and explicit /os /agents /ask /pause /resume /retry /cost /watchdog commands to Agents OS.
    if (AgentsOsRuntime.shouldRouteUpdateToAgentsOs(update, env)) {
      const runtime = AgentsOsRuntime.createAgentsOsRuntime({ env });
      const outcome = await runtime.telegramRouter.handleUpdate(update);
      return json(res, 200, { ok: true, routed: 'agents_os', outcome });
    }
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
