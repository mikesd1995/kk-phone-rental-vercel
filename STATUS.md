# KK Phone Rental — Cross-Agent Handoff Board (`STATUS.md`)

Read before starting; overwrite stale lines at end of every task (keep `< 50` lines).

## Active Workstreams (Updated 2026-12-18 ICT · `฿0` Cost · `10/12` Vercel APIs)

| Task | Owner | Branch/PR | Status | Weighted % | Next Step |
| :--- | :--- | :--- | :--- | :---: | :--- |
| Custom Domain Cutover (Vercel + DNS + `KK_SITE_ORIGIN` + LINE/GSC/Make) | Owner + Agents | Production | `DEFERRED_BY_OWNER` | 40% | Execute last when ready; see `config/env-contract.md` |
| Persistent Admin PIN Rate Store (`kv` or `supabase` RPC `kk_admin_pin_attempt_v1`) | Owner + Agents | Production | `OPTIONAL_UPGRADE` | 50% | Provision `KK_ADMIN_PIN_RATE_STORE` (`kv`/`supabase`) to persist locks across cold starts |
| Growth Queue Fencing (`CDX-08` Postgres fencing SQL + runtime) | Owner + Agents | `codex/CDX-08-growth-fence-907` | `WAITING_FOR_OWNER` | 70% | Review & approve `supabase/kk_growth_fencing_v1.sql` before PR/merge |
| Google Login Enablement (`AG-06` / `CDX-03`, Optional) | Owner + Agents | `codex/CDX-03-protected-google` | `WAITING_FOR_OWNER` | 45% | Owner creates Google OAuth Client ID & approves `supabase/kk_customer_google_link_v2.sql` |
| Private Core Reader Final Cutover (disable Drive `anyone/reader`) | Owner + Agents | Production | `WAITING_FOR_OWNER` | 60% | Verify private readback parity before tightening Drive ACL |
| Repo Hygiene: Stale Remote Branches & Legacy Worktrees | Owner + Agents | Repo-wide | `BACKLOG` | 10% | Audit merged/owned branches before any bulk pruning (Governance §07) |

## Recently Completed on `main` (2026-12-18)
- **Phase 4 SEO Event Page & Resilience:** Upgraded `/event/:id` (`api/kk-data.js` + `assets/kk-event-share.css`) to a CSP-safe branded bilingual Event Preview Card with Schema.org `Event` JSON-LD, added dual-batch upstream timeout fail-fast guard on `/api/kk-data` to eliminate 30s Vercel timeouts, and polished Admin Bulk Checklist touch/focus states & Ops Hub sticky headers.
- **UX/UI Wave 3 Audit Closure (`PR #918`, `5150177`):** Fixed `/en` & `/en/` 404 → `/?lang=en` redirect, eliminated mobile search-count overlap & restored all mobile venue chips, switched mobile Event Modal to smooth unified scroll + equal-height 2-col cards, translated EN lens guide/venue aria/portal title, upgraded LINE CTA buttons to WCAG AA (`#047835`), and added `/admin` CSS loading spinner + accessible heading/back-link.
- **Central Ops Sites + Ultra Deep Scan Trigger + Bulk Customer Checklist (`PR #914` + `#916`):** Launched PIN-protected `/admin/ops-hub.html` read-only control plane (6 workstreams, 4 statuses, Owner Locks/Bookings fail-closed gate, 6-platform tracking, competitor pricing, audit log), added 1-click Read-Only Ultra Deep Scan (`POST /api/kk-admin?action=opsHubUltraDeepScan`, `production_writes=0`) on Ops Sites & Admin Overview, and added multi-row Bulk Customer Handover/Upload Checklist table in `/admin/app` (`#tab-customers`).
- **Portal Header Logout & PR `#905` Safety Closure:** Added prominent authenticated Logout button in `/portal/` header + upgraded toolbar logout contrast; reconciled PR `#905` (LINE quota reserve + opt-in Telegram digest transport following `KK_SITE_ORIGIN`, self-hosted Thai fonts on legal pages, removed `noindex` on public `/event/:id` share pages, gated legacy public GViz CI probe).
- **Phase 1B (`fe0116f`, PR `#912`):** Centralized backend `KK_SITE_ORIGIN` + `KK_EXTRA_ALLOWED_HOSTS`, hardened Admin PIN 5-attempt lockout + pluggable store contract, pinned Node `24`, added `config/env-contract.md`.
- **Phase 1A / 2A / 2B (`dba8871`..`3d479b6`, PRs `#909`–`#911`):** Edge exposure lock (`404` on internal paths), storefront HSTS/CSP, GA4 privacy sync, 1:1 poster backdrop fix, mobile hero overlap & `>=44px` touch targets, bilingual modal labels, and live `01_Events` (`E306`, `E309`) official portrait posters (`0` visible `thum.io` rows).
- **Owner Ops Complete:** Deployed AG-30 `apps-script/Code.gs`, completed `/portal/` LINE Login UAT, and published LINE OA Rich Menu v3 (`A+BCD`).
## Telegram event queue de-duplication (2026-12-18)
- **Fixed end-to-end (scanner + bot + queue reconciliation):** ThaiTicketMajor Coming Soon parser now extracts ONLY `วันแสดง` show dates (eliminating `Pre-sale`/`Public Sale` date leaks), preserves `&lt;...&gt;` title entities (`<RUN IT BANGKOK>`), expands Thai multi-day lists, and dedupes cross-source variants; `kk-telegram-growth-bot.js` now matches same-date live `01_Events` across sponsor prefixes (`... presents`), lineup suffixes (`— ...`), and subtitles, dedupes across `pending`/`published`/`skipped` history, auto-reconciles idle obsolete pending rows, and filters `/queue` against live catalog.
- **Live Sheet item flagged for Owner:** `01_Events` Row 22 (`EVT-20261222-CHO-TOKIMEKI-SENDENBU-TOKISE`, `22/12/2026`) is a legacy Pre-sale date duplicate of Row 18 (`19/02/2027`); left untouched pending owner hide/close confirmation.
