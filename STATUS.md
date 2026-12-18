# KK Phone Rental — Cross-Agent Handoff Board (`STATUS.md`)

Read before starting; overwrite stale lines at end of every task (keep `< 50` lines).

## Active Workstreams (Updated 2026-12-19 ICT · `฿0` Cost · `10/12` Vercel APIs)

| Task | Owner | Branch/PR | Status | Weighted % | Next Step |
| :--- | :--- | :--- | :--- | :---: | :--- |
| Custom Domain Cutover (Vercel + DNS + `KK_SITE_ORIGIN` + LINE/GSC/Make) | Owner + Agents | Production | `DEFERRED_BY_OWNER` | 40% | Execute last when ready; see `config/env-contract.md` |
| Persistent Admin PIN Rate Store (`kv` or `supabase` RPC `kk_admin_pin_attempt_v1`) | Owner + Agents | Production | `OPTIONAL_UPGRADE` | 50% | Provision `KK_ADMIN_PIN_RATE_STORE` (`kv`/`supabase`) to persist locks across cold starts |
| Growth Queue Fencing (`CDX-08` Postgres fencing SQL + runtime) | Owner + Agents | `codex/CDX-08-growth-fence-907` | `WAITING_FOR_OWNER` | 70% | Review & approve `supabase/kk_growth_fencing_v1.sql` before PR/merge |
| Google Login Enablement (`AG-06` / `CDX-03`, Optional) | Owner + Agents | `codex/CDX-03-protected-google` | `WAITING_FOR_OWNER` | 45% | Owner creates Google OAuth Client ID & approves `supabase/kk_customer_google_link_v2.sql` |
| Private Core Reader Final Cutover (disable Drive `anyone/reader`) | Owner + Agents | Production | `WAITING_FOR_OWNER` | 60% | Verify private readback parity before tightening Drive ACL |
| Repo Hygiene: Stale Remote Branches & Legacy Worktrees | Owner + Agents | Repo-wide | `BACKLOG` | 10% | Audit merged/owned branches before any bulk pruning (Governance §07) |

## Recently Completed on `main` (2026-12-18..19 — For Codex & Antigravity Alignment)
- **Wave 5–9 Unified Brand System ("Nocturne Obsidian & Gallery Alabaster", PRs `#920`–`#925`):**
  - **Tokens (DO NOT REVERT TO LEGACY COBALT BLUE/GRIDLINES):** Dark `#07080A` bg / `#101217` surface / `#F5F5F3` ink & primary CTA / `#DEC392` champagne accent; Light `#F6F5F1` bg / `#FFFFFF` surface / `#0D0F14` ink & primary CTA / `#7C5E2A` bronze accent; WCAG AA LINE emerald `#047835`/`#03632b` reserved for LINE/live status. Typography: `Plus Jakarta Sans` + `IBM Plex Sans Thai` (+ `Noto Sans Thai` fallback).
  - **All public & admin surfaces unified:** Storefront (`index.html`, `assets/kk-storefront-polish-20261209.css` Sections 18–21, studio hero photos), Event Modal + Lens Viewfinder Grid + FAQ, First-Visit Agreement, Customer Portal (`/portal/`), `/event/:id`, Legal pages (`/terms/`, `/privacy/`, `/en/*`), `/admin-login.html`, `offline.html`, **plus Wave 9 (`PR #925`) Admin CRM (`/admin/app`), Ops Sites (`/admin/ops-hub.html`), Operations Audit (`/admin/operations-dashboard.html`), and Rental Analytics (`/admin/rental-analytics.html`)** with Nocturne Obsidian sidebar & A4 light-mode print preservation.
  - **Batch Drive Poster Mirror (2026-12-19):** Mirrored 118/120 upcoming active external poster rows (83 unique images) into shared Drive folder `1rROjT8kPfYw-u2v4PcgMuJdR_CkRXywt` (`drive.google.com/thumbnail?id=...&sz=w1200`), bringing `01_Events` to **137/139 (98.6%)** permanent Drive-hosted posters (only 2 `img.ihaveticket.com` HTTP 403 rows remain untouched). 3 sample zoom comparison photos (`1×`/`200mm`/`400mm`) generated and awaiting owner approval before storefront integration.
  - **Storefront UX:** Venue chips removed, `ใกล้ถึงวันงาน 14 วัน` hides numeric count, readability scale boosted (`19px` desktop cards, `16.5px` hero copy, `16px` iOS form controls), monochrome SVG filter icons.
- **Customer Portal Status Sync (`PR #924`):** `server/kk-customer-portal-bookings.js` now reads `return_status` + `file_transfer_status` and promotes completed rentals (`return_status=complete` + `file_transfer_status=uploaded`) to `completed` (green 7-step timeline + `✓ เสร็จสิ้นแล้ว` badge + auto-focus `past` tab when no active rentals remain).
- **3-Layer Duplicate Event Guard + LiveNation Repair + Batch Drive Mirror (`PR #917`, `#922`, `#923`):** Scanner/Telegram dedup + LiveNation `siteId=www.livenationtero.co.th` & relative URL fix (15 live BKK shows), Admin `createEvent` HTTP `409 DUPLICATE_EVENT_DETECTED` guard (`server/kk-event-dedup-guard.js`), Storefront `deduplicateStorefrontEvents()` safety net, Admin CRM explicit 5-item Batch Drive Poster Mirror (`mirrorExternalPoster`), `01_Events!G22` hidden (`FALSE`), and Vercel Production env `KK_OWNER_DIGEST_TRANSPORT=telegram` + `KK_LINE_NONCRITICAL_QUOTA_GUARD=true` enabled.
- **Phase 4 / Ops Sites / Bulk Checklist / Phase 1A–2B (`PRs #909`–`#919`):** Branded `/event/:id` SEO card + `/api/kk-data` 18s budget & late-write guard, `/admin/ops-hub.html` read-only control plane + Ultra Deep Scan trigger, Bulk Customer Status Checklist table, `/en` redirect, edge exposure lock, and AG-30 `Code.gs` + Rich Menu v3 deployed.
