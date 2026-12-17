---
name: kk-ops-resilience-patterns
description: Recurring backend, zero-cost publishing, Drive folder hygiene, and fail-closed operational guardrails learned from KK Phone Rental production commits.
---

# KK Phone Rental — Ops Resilience & Zero-Cost Patterns

Use this skill when modifying `server/*`, `api/*`, `apps-script/*`, Telegram/Growth Studio publishers, Drive folder automation, or live stock/date pipelines.

## Negative Trigger (Do NOT Activate)
- Do **not** trigger for pure CSS/typography styling, static copy edits, or marketing creative brainstorming with no runtime/backend changes.

## Recurring Production Guardrails (Verified 7-Day Retro)
1. **Zero-Cost External Publishing (`BUFFER_API_KEY`):**
   - Prefer Buffer GraphQL API (`https://api.buffer.com`) + tus media upload (`https://uploads.buffer.com/uploads`) with `mode: shareNow` and cached X `channelId` auto-discovery so X posting stays at `฿0/month` (never paywall-fail on X API `402 credits depleted`).
   - Always persist provider receipts (`x_post_id`, `x_post_url`) **before** sending Telegram/UI success messages so retries never double-post.
2. **Fail-Closed Automation & Locks:**
   - If pause-state or queue storage errors on read, fail closed (halt automated writes/posts) rather than proceeding blindly.
   - Validate external URLs server-side and cap serverless handler duration (`maxDuration: 60` where needed) with truthful `/status` health probes.
3. **Canonical Google Drive Folders & Lifecycle Hygiene:**
   - Route posters and customer files strictly to canonical Drive folder IDs; auto-create customer folders idempotently and honor the 31-day auto-trash retention rule.
4. **Live Stock Freshness & Date Normalization:**
   - Never serve stale cached `Web_Ready` / `Web_Packages` stock; bypass GAS cache on live stock reads and keep Apps Script parity verified.
   - Always normalize Google Sheets serial dates and Bangkok (`+07:00`) date keys before rendering in `/portal/`, Telegram date lookups, or captions.
5. **Vercel Hobby Hard Architecture Cap:**
   - Keep `api/*.js` at `<= 12` serverless functions (place new modules under `server/`), Node `24.x`, zero new paid services, and zero unapproved npm dependencies.
