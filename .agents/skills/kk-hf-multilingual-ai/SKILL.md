---
name: kk-hf-multilingual-ai
description: Hugging Face Inference Providers, Thai/English hybrid retrieval (BGE-M3 + BGE-Reranker-v2-M3), Qwen structured JSON extraction, and smolagents patterns for KK Phone Rental under zero-cost and fail-closed boundaries.
---

# KK Phone Rental — Hugging Face Multilingual AI Skill

Use this skill when upgrading Discovery Scanner deduplication, Thai/English concert/fanmeet extraction, venue alias matching, or semantic reranking using Hugging Face models.

## Negative Trigger (Do NOT Activate)
- Do **not** trigger for storefront CSS/UI changes, LINE/Telegram webhook plumbing, Buffer X publishing, or Supabase schema migrations unrelated to Hugging Face inference.

## 1. Recommended Hugging Face Stack (Thai + English)

| Task | Endpoint | Recommended Model | KK Module |
| :--- | :--- | :--- | :--- |
| **Zero-Shot Event Type Classification** | `https://router.huggingface.co/hf-inference/models/<model>` | `MoritzLaurer/bge-m3-zeroshot-v2.0` | `server/hf-event-assist.js` |
| **Multilingual Embeddings (Dense)** | `https://router.huggingface.co/hf-inference/models/<model>` | `intfloat/multilingual-e5-large` or `BAAI/bge-m3` | `server/hf-event-assist.js` |
| **Cross-Encoder Reranking (Thai/EN Pairs)** | `https://router.huggingface.co/hf-inference/models/<model>` | `BAAI/bge-reranker-v2-m3` | `server/hf-thai-reranker-assist.js` |
| **Structured JSON Extraction (`json_schema`)** | `https://router.huggingface.co/v1/chat/completions` | `Qwen/Qwen2.5-72B-Instruct` or `Qwen/Qwen3-32B` | `server/hf-thai-reranker-assist.js` |
| **Sandboxed Code Agents (Offline R&D)** | Hugging Face `smolagents` (`CodeAgent`) + Inference Providers | Model-agnostic via `InferenceClientModel` | Offline research / benchmarks only |

## 2. Endpoint Compatibility Rules

- **Never** send `BAAI/bge-reranker-v2-m3` or embedding models to `/v1/chat/completions`; use the `/hf-inference/models/<model>` task endpoint.
- Use `https://router.huggingface.co/v1/chat/completions` with `response_format: { type: "json_schema", json_schema: { strict: true, ... } }` only for instruction-tuned chat models (`Qwen`, `Llama`, etc.).
- Always bound payload sizes, enforce request timeouts, and redact `HF_TOKEN` / `Bearer ...` from every error message.

## 3. KK Phone Rental Governance Invariants

1. **Zero-Cost Local Hybrid Default:** `server/hf-thai-reranker-assist.js` must always work locally at zero cost when `HF_EVENT_ASSIST_ENABLED !== 'true'` or `HF_TOKEN` is absent (Thai Buddhist Era year conversion + Bangkok venue alias normalization + token/trigram hybrid scoring).
2. **Advisory Only:** Every Hugging Face output MUST return `authoritative: false` and `production_writes: 0`. Verifier and governed Admin/GAS paths remain the sole business authority.
3. **Hard Identity Conflicts Never Merge:** Never allow semantic or reranker similarity scores to override mismatched `show_id` or mismatched ISO event dates.
4. **Benchmark Before Switching Defaults:** Run `npm run hf:assist:readiness` and `node --test tests/hf-thai-reranker-assist.test.js` after any change.
