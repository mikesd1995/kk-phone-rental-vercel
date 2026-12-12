# KK Phone Rental — Master Baseline Audit & Growth Studio Hardening (v4.0 Execution Record)

- **Date:** 2026-12-11 (Asia/Bangkok)
- **Evaluated Production / Main SHA:** `67e3247d7f74b212fd4f4de949c54b6602325563`
- **Active Engineering Worktree:** `fix/p0-private-reader-off-20261207` (based on `67e3247d7f74b212fd4f4de949c54b6602325563`)
- **Rollback Target:** `67e3247d7f74b212fd4f4de949c54b6602325563` (`dpl_71Z4o5etq3mUVz4c1371uuQF29zB`, Bound GAS `@70`)
- **Cost Impact:** `฿0` (Zero new paid services, zero new runtime npm dependencies, 10/12 Vercel Hobby serverless functions preserved)

---

## 1. WP01 — Fresh Baseline Evidence Matrix (2026-12-11)

| Area | Classification | Evidence & Findings |
|---|---|---|
| GitHub `main` & Vercel Production | **VERIFIED** | `67e3247d7f74b212fd4f4de949c54b6602325563` (0 open issues, 0 open PRs; 10 `api/*.js` functions within 12-function Hobby budget). |
| Delta `ff33bf6...67e3247d` (P-010) | **VERIFIED** | 26 commits ahead, 0 behind. `Main Regression CI` (`48347791877`), `Rental Analytics Production Watch` (`48723878979` on 2026-12-11), and `Daily Owner LINE Rental Digest` (`48575349608` on 2026-12-10) all **SUCCESS**. |
| PR Parity (#886, #829, #889, #890) | **VERIFIED** | `#886` & `#829` merged. `#889` & `#890` closed unmerged (diverged 121 commits behind `main`); semantic comparison confirms their core docs/verifier/LINE safety artifacts are already integrated on `main`. Do not merge old branches. |
| Core Closure (#49, #489) | **HISTORICAL / VERIFIED** | Closed 2026-12-09 at `ff33bf6` / GAS `@70` (3,282/3,282 PASS, 0 formula errors, 0 ghost overlaps, 0 visibility lock violations). Live `/api/kk-data` headers today confirm `x-kk-private-reader-strict: 1`, `x-kk-sheet-source: private-owner-apps-script`, `x-kk-public-fields-redacted: 192`, and `x300OpenIn2027: 0` across 96 events in 2027. |
| Live Growth Studio Health Probe | **VERIFIED** | `GET /api/kk-telegram-growth?mode=health` returns HTTP 200: `telegram_bot_configured: false`, `owner_chat_configured: true`, `x_oauth_configured: true`, `supabase_queue_configured: true`. |
| Growth Studio Cron Failures (P-001, P-002) | **VERIFIED** | Runs `48593351774`, `48708242445`, `48724929526`, `48732541026` passed GitHub OIDC auth into Vercel `/api/kk-telegram-growth?mode=cron` (and Run `48593351774` passed Step 5 event scanning), failing only at `makeTelegramClient` (`TELEGRAM_TOKEN_MISSING`). Historically Make Scenario `6176241` held Connection `10356915`, so `KK_TELEGRAM_BOT_TOKEN` was never copied into Vercel Production env. |
| Live Promo Card 1080×1350 PNG (P-007) | **VERIFIED** | `GET /api/kk-telegram-growth?mode=card&event_id=EVT-20261212-MAHIRU-AURALISIA-BANGKOK` returned HTTP 200 (`191,619` bytes valid PNG `89504e47`). |
| Live Event Scanner Dry-Run (P-005) | **VERIFIED** | `node scripts/kk-growth-event-scanner.js --dry-run` returned **63 live Bangkok concert/fanmeet candidates** from public ticketing sources with valid dates, venues, and high-res posters. |
| Storefront Cold vs Warm Latency (P-009) | **VERIFIED** | Storefront HTML: `190ms` (CDN `HIT`). `/api/kk-data` `08_Web_Ready`: warm SWR `285ms`, **cold `6,267ms`** (`150.8 KB`). `09_Web_Packages`: **cold `13,785ms`** (`287.3 KB`) due to cold GAS `privateCoreRead` round-trips and `Cache-Control: no-store`. `mode=card` took `8,092ms` because it read 4 sheets instead of 2. |
| Hosted Supabase `kk_growth_queue` Schema (P-004) | **UNVERIFIED (Connector Sign-In Needed)** | `supabase_queue_configured: true` on Vercel, and SQL migrations exist in `supabase/migrations/`, but hosted catalog/RLS readback on `mxjnjujqjybqughsnqbz` awaits Supabase MCP sign-in or first PostgREST call after deploy. |

---

## 2. Root Causes Identified & Source Fixes Implemented (WP02–WP10, WP13)

1. **Scenario C Failure-Recovery Defect (`server/kk-telegram-growth-bot.js`, `api/kk-telegram-growth.js`):**
   - *Root Cause:* `handleCronTask` called `makeTelegramClient()` at function entry before `scan_events` persisted candidates to `kk_growth_queue`, causing 100% candidate loss whenever `KK_TELEGRAM_BOT_TOKEN` was missing or Telegram returned 429/5xx.
   - *Fix:* Decoupled persistence from delivery. `scan_events` now validates against `01_Events` & `00_Master_Booking` and persists candidates (`status: 'pending'`, `telegram_message_id: null`) **before** instantiating Telegram. On Telegram failure, persisted count is preserved and reported (`persisted_to_queue`), and subsequent runs automatically deliver unsent backlog via `listUnsentPending` without duplicating.
2. **Promo Card Live Slot Bug & 4-Tab Latency Bottleneck (`server/kk-agent-alert-hub.js`, `api/kk-telegram-growth.js`, `server/kk-telegram-growth-bot.js`, `server/kk-promo-card-renderer.js`):**
   - *Root Cause:* `AlertHub.extractSocialPromoCandidates` returned `available_phones` / `available_lenses`, while `kk-telegram-growth.js` and `kk-telegram-growth-bot.js` read `phones` / `lenses` (`undefined -> 0`), hiding live slot counts on every Promo Card. In addition, `mode=card` read 4 sheets (including private `00_Master_Booking`).
   - *Fix:* Normalized `phones`/`lenses` aliases alongside `available_phones`/`available_lenses`, added urgency badges (`เหลือคิวสุดท้าย`, `งานวันนี้`, `SOLD OUT`), and added `AlertHub.fetchPublicPromoDataset` (2 public tabs in 1 batch RPC, zero PII read).
3. **Supabase Key Header & Atomic Duplicate-Callback Fencing (`server/kk-growth-store.js`, `supabase/migrations/20261211153000_kk_growth_queue_state_hardening.sql`):**
   - *Root Cause:* `kk-growth-store.js` sent `Authorization: Bearer sb_secret_...` even for opaque Supabase keys, had no fetch timeout, and had no atomic row-level claim against double-tapped Telegram callbacks.
   - *Fix:* Omitted JWT `Bearer` header for `sb_secret_` keys (matching `kk-make-owner-notify.js`), added `8000ms` `AbortController` timeout, added `claimForExecution` (`PATCH ... &meta->>executing_lock=is.null` atomic Postgres row lock), append-only `meta.audit_trail`, and durable Emergency Pause (`control:growth_studio_pause`).
4. **Scenario A & D Governance — Owner Lock, Booking Conflicts, Post-Create Readback & Pre-Publish X Revalidation (`server/kk-telegram-growth-bot.js`):**
   - *Fix:* `scan_events` and `s:approve` enforce `EventVisibilityGuard` (never re-proposing or reopening Owner-Locked/Hidden events), require explicit `s:force` confirmation when active bookings exist on the event date, and read back `01_Events` after GAS `createEvent`. `p:post` and `post_scheduled` revalidate live Storefront visibility, stock, booking conflicts, and price drift before calling X API, persisting `x_post_id` immediately before Telegram notification.
5. **WP06/WP07 Owner-Approved X Post Format, Jan 2027 X300 Sunset, <=280 Weighted Char Fitter & Prime Time Planner (`server/kk-x-publisher.js`):**
   - *Fix:* Implemented `formatOpenPackagePriceLines` (suppressing `vivo X300 Pro` for all dates `>= 2027-01-01`), deterministic `estimateXWeightedLength <= 280` multi-tier caption fitter, and `buildDailyPostingPlan` bridging `server/kk-x-posting-plan.js` (`19:30 / 21:00 / 22:30 / 00:00` ICT, excluding dates with active bookings).
6. **WP04/WP08 Truthful Scanner Source Registry & Run Manifest (`scripts/kk-growth-event-scanner.js`):**
   - *Fix:* Added `SOURCE_REGISTRY`, `classifyEventType`, `recommendPackagePricing` (respecting Jan 2027 X300 sunset & Dec 6 X500 tiers), and `scanWithManifest` (`KK_GROWTH_SCAN_MANIFEST_V2` with bounded coverage status — never claiming false `FULL_COVERAGE`).
7. **WP02/WP10 Expanded Telegram Command Center, Emergency Pause & PII Redaction (`server/kk-telegram-growth-bot.js`, `scripts/register-telegram-growth-webhook.js`):**
   - *Fix:* Added `/status`, `/health`, `/scans`, `/events`, `/schedule`, `/plan`, `/bookings`, `/risk`, `/inventory`, `/drive`, `/pause`, `/resume`, plus Thai natural-language intent routing, with strict customer PII redaction on `/bookings` & `/inventory` and `getMe` verification in webhook registration.
8. **P-013 Multi-Agent Static `sitemap.xml` Collision & Code Intelligence Route (`config/kk-code-context-routes.json`, `tests/kk-seo-geo-assets.test.js`):**
   - *Fix:* Removed untracked static `sitemap.xml` that shadowed Vercel's dynamic `/sitemap.xml -> /api/kk-data?mode=sitemap` rewrite, aligned `tests/kk-seo-geo-assets.test.js`, and added the `growth_studio` route to `kk-code-context-routes.json`.

---

## 3. Weighted Project Readiness Calculation (Wave 1 + Wave 2 Verified — 2026-12-12)

Formula per workstream: `Implementation (20) + Automated Testing (20) + Deployment (15) + Runtime Verification (25) + Business Acceptance (20) = 100`.

| Workstream | Weight | Impl (20) | Tests (20) | Deploy (15) | Runtime (25) | Business (20) | Score | Weighted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Core Rental Management | 15% | 20 | 20 | 15 | 24 | 19 | 98 | **14.70%** |
| Storefront & Admin Performance | 10% | 20 | 20 | 14 | 14 | 13 | 81 | **8.10%** |
| Infrastructure & Technical Debt | 10% | 20 | 20 | 14 | 20 | 17 | 91 | **9.10%** |
| Security & Data Integrity | 10% | 20 | 20 | 14 | 21 | 18 | 93 | **9.30%** |
| Ultra Deep Scan | 15% | 20 | 20 | 13 | 15 | 10 | 78 | **11.70%** |
| Telegram Command Center | 10% | 20 | 20 | 11 | 5 | 0 | 56 | **5.60%** |
| AI Growth Studio | 15% | 20 | 20 | 13 | 13 | 6 | 72 | **10.80%** |
| Pricing Intelligence | 5% | 20 | 20 | 13 | 14 | 13 | 80 | **4.00%** |
| LINE & Customer Operations | 5% | 20 | 20 | 15 | 23 | 19 | 97 | **4.85%** |
| Monitoring & Recovery | 5% | 19 | 19 | 14 | 17 | 14 | 83 | **4.15%** |
| **Total** | **100%** | | | | | | | **82.30%** |

---

## 4. Owner Action Required (Single External Blocker) & Verification Runbook

1. **Add `KK_TELEGRAM_BOT_TOKEN` to Vercel Production Environment** for `kk-phone-rental-vercel` (from `@BotFather` or the existing bot credential used in Make Connection `10356915`), then redeploy Production with this hardened branch.
2. **Verify/Apply Supabase Growth Queue Migrations** on project `mxjnjujqjybqughsnqbz`:
   - `supabase/migrations/20261209162000_kk_growth_studio_queue.sql`
   - `supabase/migrations/20261211153000_kk_growth_queue_state_hardening.sql`
3. **Register Direct Telegram Webhook & Slash Commands (one time):**
   ```powershell
   $env:KK_TELEGRAM_BOT_TOKEN = "<BOTFATHER_TOKEN>"
   node scripts/register-telegram-growth-webhook.js
   ```
4. **Verify Production Readback:**
   - `GET https://kk-phone-rental.vercel.app/api/kk-telegram-growth?mode=health` -> all 4 booleans `true`.
   - Send `/status`, `/promo`, `/scans`, `/schedule` in the Owner Telegram chat and dispatch `kk-growth-studio-cron.yml` (`scan_events` & `promo_radar`).
