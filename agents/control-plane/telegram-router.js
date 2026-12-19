'use strict';

// Telegram War Room Router for KK Phone Rental Agents OS.
// Routes:
//   - Webhook secret verification (KK_TELEGRAM_WEBHOOK_SECRET)
//   - CEO Control Commands (/status, /pause, /resume, /retry, /cost) -> kill-switch.js (Owner ID gated)
//   - Inline Approval Callbacks (appr:ok:<id>, appr:no:<id>, appr:edit:<id>) -> agent_approvals + agent_jobs (Owner ID gated)
//   - Circuit Breaker Alert Callbacks (cb:retry:<job_id>, cb:resume:<agent_name>) (Owner ID gated)
//   - #ceo-copilot topic messages -> copilot-agent.js (Owner ID gated)

const crypto = require('node:crypto');
const { isUuid } = require('../shared/supabase-client');
const { escapeHtml, resolveTopicKeyByThreadId } = require('../shared/telegram-client');
const { isOwnerUser, parseCommand } = require('./kill-switch');

function text(value) {
  return String(value == null ? '' : value).trim();
}

function verifyWebhookSecret(req, env = process.env) {
  const expected = text(env.KK_TELEGRAM_WEBHOOK_SECRET);
  if (!expected) return { ok: false, reason: 'WEBHOOK_SECRET_NOT_CONFIGURED' };
  const headers = (req && req.headers) || {};
  const supplied = text(
    headers['x-telegram-bot-api-secret-token'] ||
    headers['X-Telegram-Bot-Api-Secret-Token']
  );
  if (!supplied) return { ok: false, reason: 'WEBHOOK_SECRET_MISSING' };
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(supplied, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'WEBHOOK_SECRET_INVALID' };
  }
  return { ok: true };
}

function isAllowedChat(chatId, userId, env = process.env) {
  const warRoomChatId = text(env.KK_TELEGRAM_WAR_ROOM_CHAT_ID);
  const ownerChatId = text(env.KK_OWNER_TELEGRAM_CHAT_ID);
  const actualChatId = text(chatId);
  if (warRoomChatId && actualChatId === warRoomChatId) return true;
  // Allow existing owner operations group/chat when triggered by the verified owner user.
  if (ownerChatId && actualChatId === ownerChatId && isOwnerUser(userId, env)) return true;
  // Also allow private DM directly with the owner.
  if (actualChatId && actualChatId === text(userId) && isOwnerUser(userId, env)) return true;
  return false;
}

function createTelegramRouter({
  supabase,
  telegram,
  killSwitch,
  copilotAgent = null,
  env = process.env
} = {}) {
  if (!supabase) throw new Error('createTelegramRouter requires supabase');
  if (!telegram) throw new Error('createTelegramRouter requires telegram');
  if (!killSwitch) throw new Error('createTelegramRouter requires killSwitch');

  async function handleCallbackQuery(callbackQuery) {
    const userId = callbackQuery && callbackQuery.from && callbackQuery.from.id;
    const data = text(callbackQuery && callbackQuery.data);
    const cbId = text(callbackQuery && callbackQuery.id);
    const msg = callbackQuery && callbackQuery.message;
    const chatId = msg && msg.chat && msg.chat.id;
    const threadId = msg && msg.message_thread_id;

    if (!isOwnerUser(userId, env)) {
      await telegram.answerCallbackQuery(cbId, {
        text: 'Unauthorized: CEO approval requires KK_TELEGRAM_OWNER_ID.',
        showAlert: true
      });
      return { ok: false, status: 'FORBIDDEN', type: 'callback_query' };
    }

    // Approval callbacks: appr:ok:<id>, appr:no:<id>, appr:edit:<id>
    const apprMatch = data.match(/^appr:(ok|no|edit):([0-9a-f-]{36})$/i);
    if (apprMatch) {
      const action = apprMatch[1].toLowerCase();
      const approvalId = apprMatch[2];
      const decisionMap = { ok: 'APPROVED', no: 'REJECTED', edit: 'EDITED' };
      const decision = decisionMap[action];

      try {
        const result = await supabase.decideApproval(approvalId, {
          decision,
          decidedBy: text(userId)
        });
        await supabase.appendAuditLog({
          agentName: 'telegram-router',
          jobId: result.approval ? result.approval.job_id : null,
          action: `approval_${decision.toLowerCase()}`,
          metadata: { approval_id: approvalId, decided_by: text(userId) }
        });
        await telegram.answerCallbackQuery(cbId, { text: `Marked ${decision}` });
        const notice = action === 'edit'
          ? `Approval <code>${escapeHtml(approvalId)}</code> marked <b>EDITED</b>. Reply with corrected copy/instructions to re-queue through Manager QC.`
          : `Approval <code>${escapeHtml(approvalId)}</code> marked <b>${decision}</b>.`;
        if (chatId) {
          await telegram.sendMessage({ chatId, messageThreadId: threadId, text: notice });
        }
        return { ok: true, status: decision, type: 'approval_callback', data: result };
      } catch (err) {
        await telegram.answerCallbackQuery(cbId, {
          text: `Approval update failed: ${text(err && err.message).slice(0, 120)}`,
          showAlert: true
        });
        return { ok: false, status: 'APPROVAL_ERROR', error: text(err && err.message) };
      }
    }

    // Circuit-breaker alert callbacks: cb:retry:<job_id> | cb:resume:<agent_name>
    const cbRetry = data.match(/^cb:retry:([0-9a-f-]{36})$/i);
    if (cbRetry && isUuid(cbRetry[1])) {
      const res = await killSwitch.handleCommand({ userId, rawText: `/retry ${cbRetry[1]}` });
      await telegram.answerCallbackQuery(cbId, { text: res.status === 'OK' ? 'Job re-queued' : res.status });
      if (chatId && res.replyText) {
        await telegram.sendMessage({ chatId, messageThreadId: threadId, text: res.replyText });
      }
      return { ok: res.status === 'OK', status: res.status, type: 'cb_retry' };
    }

    const cbResume = data.match(/^cb:resume:([a-z0-9_-]{1,64})$/i);
    if (cbResume) {
      const res = await killSwitch.handleCommand({ userId, rawText: `/resume ${cbResume[1]}` });
      await telegram.answerCallbackQuery(cbId, { text: res.status === 'OK' ? 'Agent resumed' : res.status });
      if (chatId && res.replyText) {
        await telegram.sendMessage({ chatId, messageThreadId: threadId, text: res.replyText });
      }
      return { ok: res.status === 'OK', status: res.status, type: 'cb_resume' };
    }

    // Agents OS quick-action panel callbacks: os:<action>
    const osMatch = data.match(/^os:([a-z0-9_]{2,32})$/i);
    if (osMatch) {
      const action = osMatch[1].toLowerCase();
      const cmdMap = {
        status: '/os',
        watchdog: '/watchdog',
        growth_dry: '/growth dry',
        growth_live: '/growth',
        approvals: '/approvals',
        cost: '/cost',
        ops: '/ops dry',
        assets: '/assets dry',
        finance: '/finance dry',
        sync_kb: '/sync-kb',
        sales: '/sales dry'
      };
      if (cmdMap[action]) {
        await telegram.answerCallbackQuery(cbId, { text: 'กำลังดำเนินการ...' });
        const res = await killSwitch.handleCommand({ userId, rawText: cmdMap[action] });
        if (chatId && res.replyText) {
          await telegram.sendMessage({
            chatId,
            messageThreadId: threadId,
            text: res.replyText,
            replyMarkup: res.replyMarkup
          });
        }
        return { ok: res.status === 'OK', status: res.status, type: `os_${action}` };
      }
      if (action === 'ask_week' || action === 'ask_overview') {
        await telegram.answerCallbackQuery(cbId, { text: 'กำลังให้ Chief of Staff วิเคราะห์...' });
        if (!copilotAgent) {
          if (chatId) await telegram.sendMessage({ chatId, messageThreadId: threadId, text: 'Chief of Staff agent is not attached.' });
          return { ok: false, status: 'COPILOT_NOT_ATTACHED', type: `os_${action}` };
        }
        const q = action === 'ask_week'
          ? 'สรุปคิวเช่า 7-14 วันข้างหน้า แยกตามวัน งาน สถานะการจ่ายเงิน และจุดที่ต้องระวัง'
          : 'สรุปภาพรวมร้าน KK Phone Rental วันนี้: สุขภาพระบบ คิวเช่าที่ใกล้ถึง งานคอนเสิร์ตที่ยังเปิดว่าง และคิวรออนุมัติ';
        const reply = await copilotAgent.answer({ question: q });
        if (chatId) {
          await telegram.sendMessage({ chatId, messageThreadId: threadId, text: reply.replyText || 'No response generated.' });
        }
        return { ok: reply.ok, status: reply.ok ? 'OK' : 'COPILOT_ERROR', type: `os_${action}` };
      }
    }

    await telegram.answerCallbackQuery(cbId, { text: 'Unsupported callback action.' });
    return { ok: false, status: 'UNKNOWN_CALLBACK', type: 'callback_query' };
  }

  async function handleMessage(message) {
    const userId = message && message.from && message.from.id;
    const chatId = message && message.chat && message.chat.id;
    const threadId = message && message.message_thread_id;
    const bodyText = text(message && message.text);
    if (!bodyText) return { ok: true, status: 'IGNORED_EMPTY' };

    if (!isAllowedChat(chatId, userId, env)) {
      return { ok: false, status: 'IGNORED_CHAT' };
    }

    // 1. Slash commands -> Kill-Switch (owner-ID gated inside handleCommand)
    if (parseCommand(bodyText)) {
      const cmdResult = await killSwitch.handleCommand({ userId, rawText: bodyText });
      if (cmdResult.replyText) {
        await telegram.sendMessage({
          chatId,
          messageThreadId: threadId,
          text: cmdResult.replyText,
          replyMarkup: cmdResult.replyMarkup
        });
      }
      return {
        ok: cmdResult.authorized && cmdResult.status === 'OK',
        status: cmdResult.status,
        type: 'command',
        command: cmdResult.command || null
      };
    }

    // 1b. Explicit /ask <question> -> Agent 01 Chief of Staff (works in DM or any War Room topic)
    const askMatch = bodyText.match(/^\/ask(?:@[a-z0-9_]+)?(?:\s+([\s\S]+))?$/i);
    if (askMatch) {
      if (!isOwnerUser(userId, env)) {
        await telegram.sendMessage({
          chatId,
          messageThreadId: threadId,
          text: 'Unauthorized: /ask is restricted to KK_TELEGRAM_OWNER_ID.'
        });
        return { ok: false, status: 'FORBIDDEN', type: 'copilot' };
      }
      if (!copilotAgent) {
        await telegram.sendMessage({
          chatId,
          messageThreadId: threadId,
          text: 'Chief of Staff agent is not attached.'
        });
        return { ok: false, status: 'COPILOT_NOT_ATTACHED', type: 'copilot' };
      }
      const q = text(askMatch[1]) || 'สรุปสถานะร้านและระบบ Agent ตอนนี้ให้หน่อย';
      const reply = await copilotAgent.answer({ question: q });
      await telegram.sendMessage({
        chatId,
        messageThreadId: threadId,
        text: reply.replyText || 'No response generated.'
      });
      return { ok: reply.ok, status: reply.ok ? 'OK' : 'COPILOT_ERROR', type: 'copilot' };
    }

    // 2. #ceo-copilot topic (or private owner DM) -> Agent 01 Chief of Staff
    const topicKey = resolveTopicKeyByThreadId(threadId, env);
    const isPrivateOwnerDm = text(chatId) === text(userId) && isOwnerUser(userId, env);
    if (topicKey === 'copilot' || isPrivateOwnerDm) {
      if (!isOwnerUser(userId, env)) {
        await telegram.sendMessage({
          chatId,
          messageThreadId: threadId,
          text: 'Unauthorized: #ceo-copilot is restricted to KK_TELEGRAM_OWNER_ID.'
        });
        return { ok: false, status: 'FORBIDDEN', type: 'copilot' };
      }
      if (!copilotAgent) {
        await telegram.sendMessage({
          chatId,
          messageThreadId: threadId,
          text: 'Chief of Staff agent is not attached.'
        });
        return { ok: false, status: 'COPILOT_NOT_ATTACHED', type: 'copilot' };
      }
      const reply = await copilotAgent.answer({ question: bodyText });
      await telegram.sendMessage({
        chatId,
        messageThreadId: threadId,
        text: reply.replyText || 'No response generated.'
      });
      return { ok: reply.ok, status: reply.ok ? 'OK' : 'COPILOT_ERROR', type: 'copilot' };
    }

    return { ok: true, status: 'IGNORED_TOPIC', topicKey };
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== 'object') {
      return { ok: false, status: 'INVALID_UPDATE' };
    }
    if (update.callback_query) {
      return handleCallbackQuery(update.callback_query);
    }
    if (update.message) {
      return handleMessage(update.message);
    }
    return { ok: true, status: 'IGNORED_UPDATE_TYPE' };
  }

  async function handleWebhookRequest(req, res, { parsedBody = null } = {}) {
    if (String(req && req.method || '').toUpperCase() !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'METHOD_NOT_ALLOWED' }));
      return;
    }
    const secretCheck = verifyWebhookSecret(req, env);
    if (!secretCheck.ok) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: secretCheck.reason }));
      return;
    }
    const update = parsedBody || (req && req.body) || {};
    const outcome = await handleUpdate(update);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true, outcome }));
  }

  return {
    verifyWebhookSecret: (req) => verifyWebhookSecret(req, env),
    handleUpdate,
    handleWebhookRequest
  };
}

module.exports = {
  verifyWebhookSecret,
  isAllowedChat,
  createTelegramRouter
};
