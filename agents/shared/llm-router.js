'use strict';

// Unified Gemini / OpenAI LLM Router with tier selection, automatic Gemini model fallback
// & /v1beta/models auto-discovery on 404 deprecation, and deterministic token cost tracking.
// Zero external dependencies; uses Node 24 built-in fetch.

const DEFAULT_TIMEOUT_MS = 25000;

const TIER_DEFAULTS = Object.freeze({
  fast: Object.freeze({
    gemini: 'gemini-3.8-flash',
    openai: 'gpt-4o-mini'
  }),
  reasoning: Object.freeze({
    gemini: 'gemini-3.8-flash',
    openai: 'gpt-4o'
  })
});

const GEMINI_FALLBACK_MODELS = Object.freeze({
  fast: Object.freeze(['gemini-3.8-flash', 'gemini-2.5-flash']),
  reasoning: Object.freeze(['gemini-3.8-flash', 'gemini-2.5-flash'])
});

// Indicative per-1M-token USD pricing for internal budget guardrails (conservative estimates).
const MODEL_PRICING_PER_MILLION = Object.freeze({
  'gemini-3.8-flash': { input: 0.15, output: 0.60 },
  'gemini-2.5-flash': { input: 0.15, output: 0.60 },
  'gemini-2.5-pro': { input: 1.25, output: 10.00 },
  'gpt-4o-mini': { input: 0.15, output: 0.60 },
  'gpt-4o': { input: 2.50, output: 10.00 }
});

function text(value) {
  return String(value == null ? '' : value).trim();
}

function estimateCostUsd(model, tokensIn = 0, tokensOut = 0) {
  const clean = text(model).replace(/^models\//i, '');
  const pricing = MODEL_PRICING_PER_MILLION[clean] || { input: 0.50, output: 2.00 };
  const inCost = (Math.max(0, Number(tokensIn) || 0) / 1_000_000) * pricing.input;
  const outCost = (Math.max(0, Number(tokensOut) || 0) / 1_000_000) * pricing.output;
  return Number((inCost + outCost).toFixed(6));
}

function isModelUnavailableError(err) {
  if (!err) return false;
  const status = Number(err.status) || 0;
  const msg = String(err.message || '').toLowerCase();
  if (status === 404) return true;
  if (status === 400 && /(no longer available|not found|not supported for generatecontent|deprecated)/i.test(msg)) {
    return true;
  }
  return false;
}

function scoreDiscoveredGeminiModel(name, tier = 'fast') {
  const id = text(name).replace(/^models\//i, '').toLowerCase();
  if (!id.startsWith('gemini-')) return -1;
  if (/(embedding|imagen|veo|tts|audio|live|aqa|robotics|computer-use|image-generation|vision)/i.test(id)) {
    return -1;
  }
  let score = 100;
  const verMatch = id.match(/^gemini-(\d+)(?:\.(\d+))?/);
  if (verMatch) {
    score += Number(verMatch[1]) * 100 + Number(verMatch[2] || 0) * 10;
  }
  if (id.includes('flash')) score += tier === 'fast' ? 30 : 20;
  if (id.includes('pro')) score += tier === 'reasoning' ? 25 : 10;
  if (id.includes('lite')) score -= 15;
  if (id.includes('exp') || id.includes('preview')) score -= 8;
  return score;
}

function createLlmRouter(options = {}) {
  const env = options.env || process.env;
  const geminiApiKey = text(options.geminiApiKey || env.GEMINI_API_KEY);
  const openaiApiKey = text(options.openaiApiKey || env.OPENAI_API_KEY);
  const fetchImpl = options.fetchImpl || global.fetch;
  const timeoutMs = Math.max(2000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);

  let discoveredModelsCache = null;
  let discoveredModelsAt = 0;

  function availableProviders() {
    const list = [];
    if (geminiApiKey) list.push('gemini');
    if (openaiApiKey) list.push('openai');
    return list;
  }

  function resolveGeminiCandidates(tierKey, explicitModel = '') {
    const envOverride = tierKey === 'reasoning'
      ? text(env.GEMINI_MODEL_REASONING || env.GEMINI_MODEL)
      : text(env.GEMINI_MODEL_FAST || env.GEMINI_MODEL);
    const raw = [
      text(explicitModel),
      envOverride,
      ...(GEMINI_FALLBACK_MODELS[tierKey] || GEMINI_FALLBACK_MODELS.fast)
    ].map(m => m.replace(/^models\//i, '')).filter(Boolean);
    return Array.from(new Set(raw));
  }

  async function discoverGeminiModels(tierKey) {
    const nowMs = Date.now();
    if (Array.isArray(discoveredModelsCache) && (nowMs - discoveredModelsAt) < 3600000) {
      return discoveredModelsCache;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 8000));
    try {
      const res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(geminiApiKey)}`,
        { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal }
      );
      if (!res.ok) return [];
      const data = await res.json();
      const models = Array.isArray(data && data.models) ? data.models : [];
      const ranked = models
        .filter(m => Array.isArray(m && m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => ({
          id: text(m.name).replace(/^models\//i, ''),
          score: scoreDiscoveredGeminiModel(m.name, tierKey)
        }))
        .filter(x => x.id && x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map(x => x.id);
      discoveredModelsCache = ranked;
      discoveredModelsAt = nowMs;
      return ranked;
    } catch (_) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async function callGemini({ model, systemPrompt, userPrompt, temperature = 0.2, maxOutputTokens = 1024 }) {
    const cleanModel = text(model).replace(/^models\//i, '');
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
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
      const apiMsg = parsed && parsed.error && parsed.error.message ? parsed.error.message : raw.slice(0, 200);
      throw Object.assign(new Error(`Gemini HTTP ${res.status} (${cleanModel}): ${apiMsg}`), {
        code: 'LLM_GEMINI_HTTP_ERROR',
        status: res.status,
        model: cleanModel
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
      modelUsed: cleanModel,
      text: outputText,
      tokensIn,
      tokensOut,
      estimatedCostUsd: estimateCostUsd(cleanModel, tokensIn, tokensOut)
    };
  }

  async function callGeminiWithFallback({ tierKey, explicitModel, systemPrompt, userPrompt, temperature, maxOutputTokens }) {
    const tried = new Set();
    const candidates = resolveGeminiCandidates(tierKey, explicitModel);
    let lastError = null;

    for (const m of candidates) {
      tried.add(m);
      try {
        return await callGemini({ model: m, systemPrompt, userPrompt, temperature, maxOutputTokens });
      } catch (err) {
        lastError = err;
        if (!isModelUnavailableError(err)) throw err;
      }
    }

    // All static candidates returned 404/unavailable -> dynamically discover live models for this key.
    const discovered = await discoverGeminiModels(tierKey);
    for (const m of discovered.slice(0, 3)) {
      if (tried.has(m)) continue;
      tried.add(m);
      try {
        return await callGemini({ model: m, systemPrompt, userPrompt, temperature, maxOutputTokens });
      } catch (err) {
        lastError = err;
        if (!isModelUnavailableError(err)) throw err;
      }
    }

    throw lastError;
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
    const tierKey = tier === 'reasoning' ? 'reasoning' : 'fast';
    const tierSpec = TIER_DEFAULTS[tierKey];
    const providers = availableProviders();
    if (!providers.length) {
      throw Object.assign(new Error('No LLM API key configured (GEMINI_API_KEY or OPENAI_API_KEY)'), {
        code: 'LLM_PROVIDER_UNCONFIGURED'
      });
    }

    let lastError = null;
    for (const provider of providers) {
      try {
        if (provider === 'gemini') {
          return await callGeminiWithFallback({
            tierKey,
            explicitModel: text(model),
            systemPrompt,
            userPrompt,
            temperature,
            maxOutputTokens
          });
        }
        const targetModel = text(model) || tierSpec[provider];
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
  GEMINI_FALLBACK_MODELS,
  MODEL_PRICING_PER_MILLION,
  estimateCostUsd,
  isModelUnavailableError,
  scoreDiscoveredGeminiModel,
  createLlmRouter
};
