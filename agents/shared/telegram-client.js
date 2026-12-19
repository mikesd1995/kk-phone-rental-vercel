'use strict';

// Telegram War Room client with Forum Topic (message_thread_id) routing and inline keyboard builders.
// Zero external dependencies; uses Node 24 built-in fetch.

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_MESSAGE_LENGTH = 4000;

const TOPIC_ENV_MAP = Object.freeze({
  copilot: 'TG_TOPIC_COPILOT',
  approvals: 'TG_TOPIC_APPROVALS',
  brief: 'TG_TOPIC_BRIEF',
  marketing: 'TG_TOPIC_MARKETING',
  design: 'TG_TOPIC_DESIGN',
  x_queue: 'TG_TOPIC_X_QUEUE',
  sales: 'TG_TOPIC_SALES',
  ops: 'TG_TOPIC_OPS',
  alerts: 'TG_TOPIC_ALERTS'
});

function text(value) {
  return String(value == null ? '' : value).trim();
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseOptionalInt(value) {
  const s = text(value);
  if (!s) return null;
  if (!/^-?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function resolveTopicId(topicKey, env = process.env) {
  const key = text(topicKey).toLowerCase();
  const envName = TOPIC_ENV_MAP[key];
  if (!envName) return null;
  return parseOptionalInt(env[envName]);
}

function resolveTopicKeyByThreadId(threadId, env = process.env) {
  const id = parseOptionalInt(threadId);
  if (id == null) return null;
  for (const [key, envName] of Object.entries(TOPIC_ENV_MAP)) {
    const configured = parseOptionalInt(env[envName]);
    if (configured != null && configured === id) return key;
  }
  return null;
}

function buildApprovalKeyboard(approvalId) {
  const id = text(approvalId);
  return {
    inline_keyboard: [[
      { text: 'Approve', callback_data: `appr:ok:${id}` },
      { text: 'Edit', callback_data: `appr:edit:${id}` },
      { text: 'Reject', callback_data: `appr:no:${id}` }
    ]]
  };
}

function buildCircuitBreakerKeyboard({ jobId = null, agentName } = {}) {
  const row = [];
  if (text(jobId)) {
    row.push({ text: 'Retry Job', callback_data: `cb:retry:${text(jobId)}` });
  }
  if (text(agentName)) {
    row.push({ text: 'Resume Agent', callback_data: `cb:resume:${text(agentName)}` });
  }
  return row.length ? { inline_keyboard: [row] } : undefined;
}

function buildOsControlKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🤖 สถานะ 16 Agents', callback_data: 'os:status' },
        { text: '🩺 ตรวจ Watchdog', callback_data: 'os:watchdog' }
      ],
      [
        { text: '🧪 Growth (Dry Run)', callback_data: 'os:growth_dry' },
        { text: '🚀 Growth ส่งอนุมัติ', callback_data: 'os:growth_live' }
      ],
      [
        { text: '📋 คิวรออนุมัติ', callback_data: 'os:approvals' },
        { text: '💰 ยอดใช้จ่าย AI', callback_data: 'os:cost' }
      ],
      [
        { text: '📦 เช็กลิสต์ Ops', callback_data: 'os:ops' },
        { text: '🔧 ตรวจเครื่อง & เลนส์', callback_data: 'os:assets' }
      ],
      [
        { text: '💵 สรุปการเงิน/สลิป', callback_data: 'os:finance' },
        { text: '📚 Sync คู่มือ/แพ็กเกจ', callback_data: 'os:sync_kb' }
      ],
      [
        { text: '💬 ตรวจ Sales/CS', callback_data: 'os:sales' },
        { text: '📅 สรุปคิวเช่า 7 วัน', callback_data: 'os:ask_week' }
      ],
      [
        { text: '📊 ภาพรวมร้านวันนี้', callback_data: 'os:ask_overview' }
      ]
    ]
  };
}

function truncateText(input, maxLen = MAX_MESSAGE_LENGTH) {
  const s = String(input == null ? '' : input);
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 14) + '\n...(truncated)';
}

function createTelegramClient(options = {}) {
  const env = options.env || process.env;
  const token = text(options.botToken || env.KK_TELEGRAM_BOT_TOKEN);
  const defaultChatId = text(
    options.warRoomChatId ||
    env.KK_TELEGRAM_WAR_ROOM_CHAT_ID ||
    env.KK_OWNER_TELEGRAM_CHAT_ID
  );
  const fetchImpl = options.fetchImpl || global.fetch;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const apiBase = text(options.apiBase || 'https://api.telegram.org').replace(/\/+$/, '');

  function isConfigured() {
    return Boolean(token);
  }

  async function callApi(method, payload = {}) {
    if (!token) {
      throw Object.assign(new Error('KK_TELEGRAM_BOT_TOKEN is required'), {
        code: 'TELEGRAM_BOT_TOKEN_REQUIRED'
      });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(payload)
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw Object.assign(new Error(`Telegram ${method} timed out after ${timeoutMs}ms`), {
          code: 'TELEGRAM_TIMEOUT'
        });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const raw = await res.text();
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch (_) { parsed = null; }
    if (!res.ok || !parsed || parsed.ok !== true) {
      throw Object.assign(
        new Error(`Telegram ${method} failed (${res.status}): ${parsed && parsed.description ? parsed.description : raw.slice(0, 200)}`),
        { code: 'TELEGRAM_API_ERROR', status: res.status }
      );
    }
    return parsed.result;
  }

  async function sendMessage({
    chatId = defaultChatId,
    topicKey = null,
    messageThreadId = null,
    text: messageText,
    parseMode = 'HTML',
    replyMarkup = undefined,
    disableWebPagePreview = true
  } = {}) {
    const resolvedChatId = text(chatId || defaultChatId);
    if (!resolvedChatId) {
      throw Object.assign(new Error('chatId or KK_TELEGRAM_WAR_ROOM_CHAT_ID is required'), {
        code: 'TELEGRAM_CHAT_ID_REQUIRED'
      });
    }
    const threadId = messageThreadId != null
      ? parseOptionalInt(messageThreadId)
      : (topicKey ? resolveTopicId(topicKey, env) : null);

    const payload = {
      chat_id: resolvedChatId,
      text: truncateText(messageText),
      disable_web_page_preview: Boolean(disableWebPagePreview)
    };
    if (parseMode) payload.parse_mode = parseMode;
    if (threadId != null) payload.message_thread_id = threadId;
    if (replyMarkup) payload.reply_markup = replyMarkup;

    try {
      return await callApi('sendMessage', payload);
    } catch (err) {
      if (parseMode && err && err.status === 400 && /parse entities/i.test(String(err.message || ''))) {
        const plainPayload = Object.assign({}, payload);
        delete plainPayload.parse_mode;
        return callApi('sendMessage', plainPayload);
      }
      throw err;
    }
  }

  async function sendTopicMessage(topicKey, messageText, opts = {}) {
    return sendMessage(Object.assign({}, opts, { topicKey, text: messageText }));
  }

  async function answerCallbackQuery(callbackQueryId, { text: alertText = '', showAlert = false } = {}) {
    const id = text(callbackQueryId);
    if (!id) return null;
    return callApi('answerCallbackQuery', {
      callback_query_id: id,
      text: truncateText(alertText, 180),
      show_alert: Boolean(showAlert)
    });
  }

  async function editMessageText({
    chatId = defaultChatId,
    messageId,
    text: messageText,
    parseMode = 'HTML',
    replyMarkup = undefined
  } = {}) {
    const payload = {
      chat_id: text(chatId || defaultChatId),
      message_id: Number(messageId),
      text: truncateText(messageText)
    };
    if (parseMode) payload.parse_mode = parseMode;
    if (replyMarkup !== undefined) payload.reply_markup = replyMarkup;
    return callApi('editMessageText', payload);
  }

  return {
    isConfigured,
    callApi,
    sendMessage,
    sendTopicMessage,
    answerCallbackQuery,
    editMessageText,
    resolveTopicId: (k) => resolveTopicId(k, env),
    resolveTopicKeyByThreadId: (id) => resolveTopicKeyByThreadId(id, env)
  };
}

module.exports = {
  TOPIC_ENV_MAP,
  escapeHtml,
  parseOptionalInt,
  resolveTopicId,
  resolveTopicKeyByThreadId,
  buildApprovalKeyboard,
  buildCircuitBreakerKeyboard,
  buildOsControlKeyboard,
  truncateText,
  createTelegramClient
};
