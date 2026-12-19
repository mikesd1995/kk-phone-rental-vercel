'use strict';

// Unified Gemini / OpenAI LLM Router with tier selection and deterministic token cost tracking.
// Zero external dependencies; uses Node 24 built-in fetch.

const DEFAULT_TIMEOUT_MS = 25000;

const TIER_DEFAULTS = Object.freeze({
  fast: Object.freeze({
    gemini: 'gemini-2.5-flash',
    openai: 'gpt-4o-mini'
  }),
  reasoning: Object.freeze({
    gemini: 'gemini-2.5-pro',
    openai: 'gpt-4o'
  })
});

// Indicative per-1M-token USD pricing for internal budget guardrails (updated conservative rates).
const MODEL_PRICING_PER_MILLION = Object.freeze({
  'gemini-2.5-flash': { input: 0.15, output: 0.60 },
  'gemini-2.5-pro': { input: 1.25, output: 10.00 },
  'gpt-4o-mini': { input: 0.15, output: 0.60 },
  'gpt-4o': { input: 2.50, output: 10.00 }
});

function text(value) {
  return String(value == null ? '' : value).trim();
}

function estimateCostUsd(model, tokensIn = 0, tokensOut = 0) {
  const pricing = MODEL_PRICING_PER_MILLION[text(model)] || { input: 1.0, output: 4.0 };
  const inCost = (Math.max(0, Number(tokensIn) || 0) / 1_000_000) * pricing.input;
  const outCost = (Math.max(0, Number(tokensOut) || 0) / 1_000_000) * pricing.output;
  return Number((inCost + outCost).toFixed(6));
}

function createLlmRouter(options = {}) {
  const env = options.env || process.env;
  const geminiApiKey = text(options.geminiApiKey || env.GEMINI_API_KEY);
  const openaiApiKey = text(options.openaiApiKey || env.OPENAI_API_KEY);
  const fetchImpl = options.fetchImpl || global.fetch;
  const timeoutMs = Math.max(2000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);

  function availableProviders() {
    const list = [];
    if (geminiApiKey) list.push('gemini');
    if (openaiApiKey) list.push('openai');
    return list;
  }

  async function callGemini({ model, systemPrompt, userPrompt, temperature = 0.2, maxOutputTokens = 1024 }) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
    const body = {
      contents: [{ role: 'user', parts: [{ text: String(userPrompt || '') }] }],
      generationConfig: {
        temperature,
        maxOutputTokens
      }
    };
    if (text(systemPrompt)) {
      body.systemInstruction = { parts: [{ text: String(systemPrompt) }] };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(body)
      });
    } finally {
      clearTimeout(timer);
    }

    const raw = await res.text();
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch (_) { parsed = null; }
    if (!res.ok || !parsed) {
      throw Object.assign(new Error(`Gemini HTTP ${res.status}: ${raw.slice(0, 200)}`), {
        code: 'LLM_GEMINI_HTTP_ERROR',
        status: res.status
      });
    }

    const candidate = parsed.candidates && parsed.candidates[0];
    const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : [];
    const outputText = parts.map(p => (p && typeof p.text === 'string' ? p.text : '')).join('').trim();
    const usage = parsed.usageMetadata || {};
    const tokensIn = Number(usage.promptTokenCount) || 0;
    const tokensOut = Number(usage.candidatesTokenCount) || 0;

    return {
      provider: 'gemini',
      modelUsed: model,
      text: outputText,
      tokensIn,
      tokensOut,
      estimatedCostUsd: estimateCostUsd(model, tokensIn, tokensOut)
    };
  }

  async function callOpenAI({ model, systemPrompt, userPrompt, temperature = 0.2, maxOutputTokens = 1024 }) {
    const messages = [];
    if (text(systemPrompt)) messages.push({ role: 'system', content: String(systemPrompt) });
    messages.push({ role: 'user', content: String(userPrompt || '') });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiApiKey}`
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: maxOutputTokens
        })
      });
    } finally {
      clearTimeout(timer);
    }

    const raw = await res.text();
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch (_) { parsed = null; }
    if (!res.ok || !parsed) {
      throw Object.assign(new Error(`OpenAI HTTP ${res.status}: ${raw.slice(0, 200)}`), {
        code: 'LLM_OPENAI_HTTP_ERROR',
        status: res.status
      });
    }

    const outputText = text(parsed.choices && parsed.choices[0] && parsed.choices[0].message && parsed.choices[0].message.content);
    const usage = parsed.usage || {};
    const tokensIn = Number(usage.prompt_tokens) || 0;
    const tokensOut = Number(usage.completion_tokens) || 0;

    return {
      provider: 'openai',
      modelUsed: model,
      text: outputText,
      tokensIn,
      tokensOut,
      estimatedCostUsd: estimateCostUsd(model, tokensIn, tokensOut)
    };
  }

  async function generate({
    tier = 'fast',
    model = null,
    systemPrompt = '',
    userPrompt = '',
    temperature = 0.2,
    maxOutputTokens = 1024
  } = {}) {
    const tierSpec = TIER_DEFAULTS[tier === 'reasoning' ? 'reasoning' : 'fast'];
    const providers = availableProviders();
    if (!providers.length) {
      throw Object.assign(new Error('No LLM API key configured (GEMINI_API_KEY or OPENAI_API_KEY)'), {
        code: 'LLM_PROVIDER_UNCONFIGURED'
      });
    }

    let lastError = null;
    for (const provider of providers) {
      const targetModel = text(model) || tierSpec[provider];
      try {
        if (provider === 'gemini') {
          return await callGemini({ model: targetModel, systemPrompt, userPrompt, temperature, maxOutputTokens });
        }
        return await callOpenAI({ model: targetModel, systemPrompt, userPrompt, temperature, maxOutputTokens });
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }

  return {
    availableProviders,
    generate,
    estimateCostUsd
  };
}

module.exports = {
  TIER_DEFAULTS,
  MODEL_PRICING_PER_MILLION,
  estimateCostUsd,
  createLlmRouter
};
