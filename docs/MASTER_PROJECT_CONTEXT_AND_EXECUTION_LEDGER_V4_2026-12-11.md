# KK Phone Rental — Master Project Context, Audit & Execution Ledger (v4.0)

- **Document Version:** 4.0-EXECUTION-LEDGER  
- **Last Updated:** 2026-12-12 (Asia/Bangkok)  
- **Canonical Production / Main Baseline SHA:** `67e3247d7f74b212fd4f4de949c54b6602325563` (`dpl_71Z4o5etq3mUVz4c1371uuQF29zB`)  
- **Core Closure Baseline SHA:** `ff33bf6` (Issues `#49` & `#489` closed 2026-12-09, Bound GAS `@70`, 3,282/3,282 PASS)  
- **Active Engineering Branch / Worktree:** `fix/p0-private-reader-off-20261207`  
- **Cost Policy Compliance:** `฿0` Additional Cost (Zero new paid services, zero new npm runtime dependencies, `10/12` Vercel Hobby `api/*.js` functions preserved)

---

## 1. Repository vs Live Production Reconciliation (Directive #1 & #2)

| Dimension | Report v4.0 Claim | Live Verification Result | Status |
|---|---|---|---|
| GitHub `main` & Vercel Production Parity | `67e3247d7f74b212fd4f4de949c54b6602325563` (`READY`, `dpl_71Z4o5etq3mUVz4c1371uuQF29zB`) | `main` SHA matches Production deployment; 0 open issues, 0 open PRs; 10 serverless endpoints in `api/` (2 slots spare under Hobby 12-function limit). | **VERIFIED** |
| Delta Since Core Closure (`ff33bf6...67e3247d`) | Delta review required without reopening closed issues | 26 commits ahead, 0 behind. `Main Regression CI` (`48347791877`), `Rental Analytics Production Watch` (`48723878979`), and `Daily Owner LINE Rental Digest` (`48575349608`) all **SUCCESS**. | **VERIFIED** |
| Historical PRs (`#886`, `#829`, `#889`, `#890`) | Do not auto-merge closed PRs; verify semantic parity | `#886` & `#829` merged. `#889` & `#890` closed unmerged (121 commits behind `main`), and semantic audit confirms their core verifier/consent/LINE safety artifacts already reside on `main`. | **VERIFIED** |
| Storefront Privacy & `vivo X300 Pro` Sunset Policy | Remove `vivo X300 Pro` after Dec 2026 while preserving historical records | Live `/api/kk-data` serves via `x-kk-private-reader-strict: 1` (`private-owner-apps-script`), redacts internal operational notes (`x-kk-public-fields-redacted: 192`), and has **`0` open X300 packages across all 96 Jan+ 2027 events**. | **VERIFIED** |
| Storefront Latency (Cold vs Warm) | Maintain fast, reliable customer storefront | HTML CDN `HIT` `190ms`; warm `/api/kk-data` `285ms`; cold `08_Web_Ready` `6,267ms` and cold `09_Web_Packages` `13,785ms` due to 2 competing cold GAS `privateCoreRead` calls. Fixed in code via dual-tab `CorePrivacy.readCsvBatch` single-flight coalescing. | **FIXED IN CODE (PENDING DEPLOY)** |
| Telegram Growth Studio Runtime Blocker | 4 failed cron runs (`48732541026`: `TELEGRAM_TOKEN_MISSING`) | Live `GET /api/kk-telegram-growth?mode=health` returns `telegram_bot_configured: false`, while `owner_chat_configured: true`, `x_oauth_configured: true`, `supabase_queue_configured: true`, and GitHub OIDC auth into `/api/kk-telegram-growth?mode=cron` succeeds. | **ROOT CAUSE CONFIRMED (EXTERNAL SECRET)** |
| Live Promo Card 1080×1350 PNG Renderer | Needs End-to-End verification | Live `GET /api/kk-telegram-growth?mode=card&event_id=EVT-20261212-MAHIRU-AURALISIA-BANGKOK` returns `200 OK` (`191,619` bytes valid PNG `89504e47`). Fixed live slot mapping bug (`phones`/`lenses`) + added Weekly Calendar & 3 creative styles in code. | **VERIFIED & UPGRADED** |
| Ultra Deep Scan Live Dry-Run | Multi-source recall, manifest & durable persistence unverified | Upgraded with IMPACT Official `.md` Concert Calendar (`impact.co.th/.../concert.md`) + 6-signal external demand scoring (`KK_ULTRA_DEEP_EXTERNAL_DEMAND_V2`). Live dry-run discovered **59 dated Bangkok concerts/fanmeets** (`22 PRIORITY`, `36 PUBLISH`, `1 WATCH`), recovering Dec 18–19 `JASP.ER TEMPTATION CONCERT` missed by ThaiTicketMajor. | **VERIFIED IN LOCAL LIVE RUN** |

---

## 2. Transparent Weighted Readiness Score (Directive #3 & Section 10)

Scoring rubric per workstream (100 pts max):  
`Implementation (20) + Automated Testing (20) + Deployment (15) + Runtime Verification (25) + Business Acceptance (20)`.  
*Strict Evidence Rule:* Runtime Verification and Business Acceptance are **never** awarded full points where production deployment or `KK_TELEGRAM_BOT_TOKEN` live owner round-trip is still pending.

| Workstream | Weight | Impl (20) | Tests (20) | Deploy (15) | Runtime (25) | Business (20) | Raw (/100) | Weighted |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1. Core Rental Management | 15% | 20 | 20 | 15 | 24 | 19 | 98 | **14.70%** |
| 2. Storefront & Admin Performance | 10% | 20 | 20 | 14 | 14 | 13 | 81 | **8.10%** |
| 3. Infrastructure & Technical Debt | 10% | 20 | 20 | 14 | 20 | 17 | 91 | **9.10%** |
| 4. Security & Data Integrity | 10% | 20 | 20 | 14 | 21 | 18 | 93 | **9.30%** |
| 5. Ultra Deep Scan | 15% | 20 | 20 | 13 | 15 | 10 | 78 | **11.70%** |
| 6. Telegram Command Center | 10% | 20 | 20 | 11 | 5 | 0 | 56 | **5.60%** |
| 7. AI Growth Studio | 15% | 20 | 20 | 13 | 13 | 6 | 72 | **10.80%** |
| 8. Pricing Intelligence | 5% | 20 | 20 | 13 | 14 | 13 | 80 | **4.00%** |
| 9. LINE & Customer Operations | 5% | 20 | 20 | 15 | 23 | 19 | 97 | **4.85%** |
| 10. Monitoring & Recovery | 5% | 19 | 19 | 14 | 17 | 14 | 83 | **4.15%** |
| **TOTAL PROJECT READINESS** | **100%** | | | | | | | **82.30%** |

- **Historical Baseline (Pre-Report v4.0):** `73.95%`
- **Fresh Audit Baseline of `67e3247d` (Before Wave 1/2 Fixes):** `76.85%`
- **Current Verified Engineering State (Wave 1 + Wave 2 Tested & Independently Reviewed):** **`82.30%`**
- **Projected Post-Cutover Readiness (Once `KK_TELEGRAM_BOT_TOKEN` is added + deployed + 1 live owner approval cycle verified):** **`~93.5%`**

---

## 3. Dependency, Root Cause & Technical Debt Analysis (Directive #4)

### 3.1 Critical Dependency Chain
1. **Google Sheets + Bound GAS `@70`** (`00_Master_Booking`, `01_Events`, `02_Assets`, `03_Packages`, `04_Event_Overrides`, `08_Web_Ready`, `09_Web_Packages`, `18_Event_Visibility_Locks`) -> Canonical Operational & Commercial Source of Truth.
2. **Strict Private Core Reader (`server/core-sheet-private-reader.js`)** -> Required fail-closed boundary for `/api/kk-data`, Admin Guard, Rental Analytics, LINE Daily Digest, and Growth Studio governance checks (`Owner Lock` + `Booking Conflict` + `04_Event_Overrides` column preservation).
3. **Supabase `kk_growth_queue` (`server/kk-growth-store.js`)** -> Durable Approval Queue, atomic execution row-locking (`claimForExecution`), audit trail, and `control:growth_studio_pause` state. Must persist discovered events **before** Telegram delivery.
4. **Telegram Bot API (`KK_TELEGRAM_BOT_TOKEN` + Webhook)** -> Human-on-the-loop Owner Command Center gating Storefront event creation (`createEvent`), price overrides (`upsertEventOverride`), and X publishing (`publishToX`).

### 3.2 Root Causes Found & Fixed in Code (`RC-01` through `RC-09`)
- **`RC-01` (External Config Gap — `TELEGRAM_TOKEN_MISSING`):** Historical owner Telegram alerts ran through Make.com Scenario `6176241` (Connection `10356915`), so `KK_TELEGRAM_BOT_TOKEN` was never copied to Vercel Production environment variables when direct `api/kk-telegram-growth.js` launched on Dec 9.
- **`RC-02` (Candidate Loss on Telegram Outage):** `handleCronTask('scan_events')` previously initialized Telegram *before* writing candidates to `kk_growth_queue`. **Fixed:** Candidates now persist durably with `telegram_message_id: null` first and auto-retry via `listUnsentPending` when Telegram recovers.
- **`RC-03` (Silent GAS Poster Drop on Event Approval):** `apps-script/Code.gs:2983` (`kkApiCreateEvent_`) reads `payload.poster_url`, while `createEventViaGas` previously sent only `payload.poster_image_url`. **Fixed:** Sends both `poster_url` and `poster_image_url`.
- **`RC-04` (`04_Event_Overrides` Column Wipe Risk on Price Update):** `kkApiUpsertEventOverride_` overwrote `active_override`, `sort_order_override`, and `use_case_override` with `''` when omitted. **Fixed on both sides:** `prc:approve:` reads `04_Event_Overrides!A4:G` via `CorePrivacy` and forwards existing values, and `apps-script/Code.gs` preserves omitted columns.
- **`RC-05` (Storefront `13.8s` Cold Load):** Concurrent cold requests for `08_Web_Ready` and `09_Web_Packages` fired 2 serialized GAS `privateCoreRead` calls. **Fixed:** `api/kk-data.js` coalesces concurrent cold storefront reads into 1 `CorePrivacy.readCsvBatch` (`privateCoreReadBatch`) RPC while keeping `Cache-Control: no-store`.
- **`RC-06` (Promo Card `0` Slot Bug & `8.1s` 4-Tab Card Render):** `AlertHub` emitted `available_phones`/`available_lenses` while callers read `phones`/`lenses`, and `?mode=card` read 4 tabs including `00_Master_Booking`. **Fixed:** Normalized `phones`/`lenses` aliases and introduced 2-tab PII-free `AlertHub.fetchPublicPromoDataset`.
- **`RC-07` (Single-Ticketing Recall Gap & Unweighted Demand Priors):** ThaiTicketMajor missed multi-day IMPACT Arena dates (e.g. Dec 18–19 `JASP.ER TEMPTATION CONCERT`). **Fixed:** Added official `impact.co.th` `.md` calendar adapter and wired all 6 external signals into `KK_ULTRA_DEEP_EXTERNAL_DEMAND_V2`.
- **`RC-08` (Duplicate Callback Race & Pre-Publish Drift):** Double-tapping inline buttons or price/stock changes between scheduling and X publish lacked row locks and revalidation. **Fixed:** Added Postgres CAS `claimForExecution` (`>5m` stale-lock recovery) and `revalidatePromoItemBeforePublish` (visibility, stock, booking conflict, price drift, and live calendar caption refresh).
- **`RC-09` (Static `sitemap.xml` Shadowing Dynamic Rewrite):** Untracked static `sitemap.xml` shadowed `/sitemap.xml -> /api/kk-data?mode=sitemap`. **Fixed:** Removed static file and locked regression test in `tests/kk-seo-geo-assets.test.js`.

---

## 4. Master Execution Plan & Gate Status (`WP01–WP12` / `MG01–MG20`, Directive #5)

| Phase / WP | Priority | Scope & Deliverables | Acceptance Gates | Current Status |
|---|---|---|---|---|
| **Phase 1–2 / WP01** | P0 | Baseline Reconciliation, Core Closure Delta Audit (`ff33bf6...67e3247d`), PR Parity | `MG01`, `MG02`, `MG03` | **DONE (VERIFIED)** |
| **Phase 4 / WP03** | P0 | Storefront Dual-Tab `readCsvBatch` Cold-Start Coalescing, 2-Tab Card Reader, Dynamic Sitemap Guard | `MG04`, `MG17` | **DONE IN CODE (TESTED & REVIEWED)** |
| **Phase 6 / WP02 & WP10** | P0 | Telegram Command Center (`/status`, `/promo`, `/calendar`, `/scans`, `/pricing`, `/schedule`, `/bookings`, `/inventory`, `/revenue`, `/pause`, `/resume`, Thai NL) + PII Redaction | `MG07`, `MG08`, `MG09`, `MG16` | **DONE IN CODE (AWAITING `KK_TELEGRAM_BOT_TOKEN` DEPLOY)** |
| **Phase 6 / WP04 & WP05** | P0 | Ultra Deep Scan Multi-Source (`TTM` + `IMPACT .md` + `LiveNation`), 6-Signal External Demand Scorer, Durable Pre-Telegram Queue Persistence, GAS `poster_url` Fix & Post-Create Readback | `MG05`, `MG06` | **DONE IN CODE (59 LIVE EVENTS VERIFIED IN DRY-RUN)** |
| **Phase 6 / WP06 & WP07** | P1 | AI Creative Agent (1080×1350 PNG, 3 Styles, Urgency Badges, Weekly Calendar Card) + AI Copywriting (`<=280` Weighted Chars TH/EN, Jan 2027 X300 Sunset) + Prime Time Planner & X Revalidation | `MG10`, `MG11`, `MG12`, `MG13` | **DONE IN CODE (TESTED & REVIEWED)** |
| **Phase 6 / WP08 & WP09** | P1 | Pricing Intelligence (`CompetitorScanner` + `>=3`-Shop Exact-Event Median + Preset Fallback + Telegram Pricing Approval Card + Reply Numeric Edit + Safe `04_Event_Overrides` Upsert) & `/revenue` Report | `MG14`, `MG15` | **DONE IN CODE (TESTED & REVIEWED)** |
| **Phase 5–6 / WP11 & WP12** | P0 | Full Automated Regression, Independent Adversarial Review, Continuity Docs (`docs/` + `config/kk-project-memory.json`), Production Cutover Runbook | `MG18`, `MG19`, `MG20` | **CODE & DOCS DONE; LIVE CUTOVER READY** |

---

## 5. Exact Handoff, Cutover & Rollback Runbook (Directive #12)

### 5.1 Files Modified / Added in This Engineering Execution
- **Runtime & Backend:** `api/kk-data.js`, `api/kk-telegram-growth.js`, `server/kk-growth-store.js`, `server/kk-telegram-growth-bot.js`, `server/kk-promo-card-renderer.js`, `server/kk-x-publisher.js`, `server/kk-agent-alert-hub.js`, `scripts/kk-growth-event-scanner.js`, `scripts/register-telegram-growth-webhook.js`, `apps-script/Code.gs`
- **Database & Intelligence Config:** `supabase/migrations/20261211153000_kk_growth_queue_state_hardening.sql`, `config/kk-code-context-routes.json`, `config/kk-project-memory.json`
- **Automated Tests & Continuity Docs:** `tests/kk-telegram-growth-studio.test.js`, `tests/public-data-proxy.test.js`, `tests/kk-seo-geo-assets.test.js`, `docs/GROWTH_STUDIO_HARDENING_AND_MASTER_BASELINE_2026-12-11.md`, `docs/MASTER_PROJECT_CONTEXT_AND_EXECUTION_LEDGER_V4_2026-12-11.md`

### 5.2 4-Step Zero-Cost Production Cutover Checklist (Owner / Next Session)
1. **Configure `KK_TELEGRAM_BOT_TOKEN` in Vercel Production** (`kk-phone-rental-vercel` -> Settings -> Environment Variables -> Production). Never commit the token to Git.
2. **Ensure Supabase Queue Hardening Index Is Applied** on project `mxjnjujqjybqughsnqbz`:
   - `supabase/migrations/20261209162000_kk_growth_studio_queue.sql`
   - `supabase/migrations/20261211153000_kk_growth_queue_state_hardening.sql`
3. **Merge & Deploy to `main`**, then register the direct Telegram webhook and slash-command menu once:
   ```powershell
   $env:KK_TELEGRAM_BOT_TOKEN = "<YOUR_BOTFATHER_TOKEN>"
   D:\nodejs\node.exe scripts/register-telegram-growth-webhook.js
   ```
4. **Verify Live Production Readback (`RELEASE_READBACK`):**
   - `GET https://kk-phone-rental.vercel.app/api/kk-telegram-growth?mode=health` -> verify `telegram_bot_configured: true`, `owner_chat_configured: true`, `x_oauth_configured: true`, `supabase_queue_configured: true`.
   - Test `/status`, `/promo`, `/calendar`, `/scans`, `/pricing`, `/revenue`, `/pause`, `/resume` in the Owner Telegram chat and trigger `.github/workflows/kk-growth-studio-cron.yml` (`workflow_dispatch`).

### 5.3 Instant Rollback Plan
- **Vercel Production:** Instant alias rollback to `dpl_71Z4o5etq3mUVz4c1371uuQF29zB` (`67e3247d7f74b212fd4f4de949c54b6602325563`).
- **Telegram Operations:** Send `/pause` in Telegram (halts all automated outbound X posts and GAS writes immediately without losing queued candidates).
- **Apps Script:** Bound GAS `@70` remains backward-compatible with all Node callers (`createEventViaGas` and `upsertEventOverrideViaGas` explicitly preserve columns even before pushing updated `apps-script/Code.gs`).
