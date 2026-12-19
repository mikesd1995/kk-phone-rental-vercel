# KK Phone Rental — Cross-Agent Handoff Board (`STATUS.md`)

Read before starting; overwrite stale lines at end of every task (keep `< 50` lines).

## Active Workstreams (Updated 2026-12-20 ICT · `฿0` Cost · `11/12` Vercel APIs)

| Task | Owner | Branch/PR | Status | Weighted % | Next Step |
| :--- | :--- | :--- | :--- | :---: | :--- |
| Codex P0–P2 Full Audit Remediation (Admin Guard, Consent/Drive Invariants, Fencing SQL + Edge Function, Growth/X/LINE Safety, Portal Stale-Fetch & UI Polish) | Owner + Codex + Antigravity | `fix/codex-p0-p2-audit-remediation-20261220` | `DONE` | 100% | Rebased onto `main` (`#946`), Supabase SQL + `kk-admin-write-control` Edge Function deployed on `mxjnjujqjybqughsnqbz`, `3,551/3,551` tests + `29/29` ACL pass |
| Portal 4K+1080p Drive Media Gallery + Local Windows FFmpeg Transcoder (`api/portal/media.js`, `portal/*`, `scripts/local-media-transcoder.ps1`, `vercel.json`, `tests/portal-media-gallery.test.js`) | Owner + Antigravity | PR `#939` (Merged) | `DONE` | 100% | Merged to `main`; add Service Account Drive Viewer credentials in Vercel Production + run `scripts/local-media-transcoder.ps1 -WatchDir "<DriveSyncFolder>"` locally |
| Agents OS Phase 1–4 (All 15 Cloud Agents: Command/SRE + Phase 2 Growth + Phase 3 Ops/Assets/Finance + Phase 4 `sales-inquiry` / `booking-onboarding` / `after-sales-review`) | Owner + Antigravity | PR `#936`–`#945` + Phase 4 | `DONE` | 100% | All 15 cloud agents complete (`0` extra Vercel API slots, `11/12` budget); Phase 2 X publish (`USE_MODULAR_X_WORKERS`) & Phase 4 live LINE sends (`USE_LIVE_SALES_AGENTS`) safely guarded in shadow mode until 7-day stability sign-off |
| Persistent Admin PIN Rate Store (`supabase` RPC `kk_admin_pin_attempt_v1`) | Owner + Antigravity | Phase 2 Wave 1 | `DONE` | 100% | Live on Vercel Production (`dpl_4EKkQRd23aQdjMfGGDkuyWiEeUeU`) + Supabase `mxjnjujqjybqughsnqbz` (5/5 `catalog_verify` pass); `/api/health` verified `"adminPinRateStore":"supabase"` |
| Growth Queue Fencing (`CDX-08` Postgres fencing SQL + runtime + Studio V2) | Owner + Antigravity + Codex | `PR #934` | `DONE` | 100% | Live on `mxjnjujqjybqughsnqbz` (5/5 `catalog_verify` pass + `control:growth_studio_pause` initialized) & `admin/growth-studio.js` V2 revision fencing |
| Google Login Enablement (`AG-06` / `CDX-03`, Optional) | Owner + Codex | `codex/CDX-03-protected-google` | `WAITING_FOR_OWNER` | 45% | Owner creates Google OAuth Client ID & approves `supabase/kk_customer_google_link_v2.sql` (booking/Drive fencing commits ready to isolate) |
| Real Concert Lens Gallery (`200mm / 400mm` Top Menu Bar) | Owner + Antigravity | Deferred | `DEFERRED_BY_OWNER` | 15% | Waiting for real shop/customer photos (no AI mockups on storefront) |
| Custom Domain Cutover (Vercel + DNS + `KK_SITE_ORIGIN` + LINE/GSC/Make) | Owner + Agents | Production | `DEFERRED_BY_OWNER` | 40% | Execute last when ready; see `config/env-contract.md` |
| Repo Hygiene: Stale Remote Branches & Legacy Worktrees | Owner + Agents | Repo-wide | `BACKLOG` | 10% | Audit merged/owned branches before any bulk pruning (Governance §07) |

## Recently Completed on `main` (2026-12-18..19 — For Codex & Antigravity Alignment)
- **Phase 2 Wave 1 — Security & Durability Foundation (2026-12-19):**
  - **Private Core Reader Cutover VERIFIED DONE:** Core Sheet `12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU` Drive ACL has 0 `anyone/reader` (owner + writer only), public GViz returns HTTP `401`, Vercel strict private reader is live, and `/api/kk-data` serves `08_Web_Ready` + `09_Web_Packages` HTTP `200`.
  - **Persistent Admin PIN Rate Store SQL Authored:** Added `supabase/kk_admin_pin_rate_limit_v1.sql` (advisory + row lock, RLS, `service_role`-only, 1:1 `PIN_ATTEMPT_LUA` parity) and read-only `supabase/kk_admin_pin_rate_limit_catalog_verify.sql`.
  - **`/api/health` Canonical Checks & 10/12 Budget (`PR #928` + Phase 2):** Consolidated `/api/health` into `api/kk-intelligence-health.js?probe=health` (keeping `10/12` Hobby API slots) and aligned `checks` with canonical `KK_*` env vars + `CorePrivacy.state()` + `adminPinRateStore`.
- **Wave 5–9.1 Unified Brand System ("Nocturne Obsidian & Gallery Alabaster", PRs `#920`–`#927`):**
  - **Tokens (DO NOT REVERT TO LEGACY COBALT BLUE/GRIDLINES):** Dark `#07080A` bg / `#101217` surface / `#F5F5F3` ink & primary CTA / `#DEC392` champagne accent; Light `#F6F5F1` bg / `#FFFFFF` surface / `#0D0F14` ink & primary CTA / `#7C5E2A` bronze accent; WCAG AA LINE emerald `#047835`/`#03632b` for LINE/live status. Typography: `Plus Jakarta Sans` + `IBM Plex Sans Thai`.
  - **All public & admin surfaces unified:** Storefront, Event Modal, FAQ, Agreement, Customer Portal (`/portal/`), `/event/:id`, Legal (`/terms/`, `/privacy/`, `/en/*`), `/admin-login.html`, `offline.html`, Admin CRM (`/admin/app`), Ops Sites (`/admin/ops-hub.html`), Operations Audit, Rental Analytics, plus Dark Mode `-webkit-text-fill-color` CTA fix (`PR #926`).
  - **Batch Drive Poster Mirror:** 118/120 external posters mirrored into Drive `1rROjT8kPfYw-u2v4PcgMuJdR_CkRXywt` → **137/139 (98.6%)** Drive-hosted (`&sz=w1200`), `0 thum.io`, `0 empty`, `0 dupTitleDate`.
- **Portal CRM Sync + 3-Layer Event Dedup + Quota Guard + Ops Sites (`PRs #909`–`#924`):** Portal promotes `return_status=complete` + `file_transfer_status=uploaded` to `completed`, 3-layer event dedup + LiveNation fix, `KK_OWNER_DIGEST_TRANSPORT=telegram` + `KK_LINE_NONCRITICAL_QUOTA_GUARD=true` live on Production, `/admin/ops-hub.html` + Bulk Customer Checklist, Edge lock, and AG-30 `Code.gs` + Rich Menu v3 deployed.
