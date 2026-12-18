# KK Phone Rental — Cross-Agent Handoff Board (`STATUS.md`)

Read before starting; overwrite stale lines at end of every task (keep `< 50` lines).

## Active Workstreams (Updated 2026-12-18 ICT · `฿0` Cost · `10/12` Vercel APIs)

| Task | Owner | Branch/PR | Status | Weighted % | Next Step |
| :--- | :--- | :--- | :--- | :---: | :--- |
| **Phase 1B** Backend Site-Origin Centralization, Admin PIN Throttling, Node 24 Pin & Env Contract | Codex + Antigravity | `codex/phase-1b-site-origin-admin-pin-20261218` | `READY_FOR_MERGE` | 98% | Merge PR after CI (`Main Regression CI` + `visual-qa`) green & verify Prod `READY` |
| PR `#905` Targeted LINE Quota, Legal Font, Queue Date & GViz CI Fixes | Codex | `fix/kk-targeted-safety-20261217` (Draft) | `WAITING_FOR_REVIEW` | 50% | Keep isolated; review/reconcile after Phase 1B |
| Custom Domain Cutover (Vercel + DNS + `KK_SITE_ORIGIN` + LINE/GSC/Make) | Owner + Agents | Production | `DEFERRED_BY_OWNER` | 30% | Execute last after all app/ops hardening is verified; see `config/env-contract.md` |
| Persistent Admin PIN Rate Store (`kv` or `supabase` RPC `kk_admin_pin_attempt_v1`) | Owner + Codex | Production | `OPTIONAL_UPGRADE` | 50% | Provision `KK_ADMIN_PIN_RATE_STORE` (`kv`/`supabase`) when ready to persist locks across cold starts |
| Google Login Enablement (`AG-06`, Optional) | Owner + Codex | Production | `WAITING_FOR_OWNER` | 40% | Owner creates Google OAuth Client ID & approves `supabase/kk_customer_google_link_v2.sql` |
| Repo Hygiene: Stale Remote Branches & Legacy Worktrees | Owner + Codex | Repo-wide | `BACKLOG` | 10% | Audit merged/owned branches before any bulk pruning (Governance §07) |

## Phase 1B Closure Notes (2026-12-18)
- Rebased cleanly onto `origin/main` (`3d479b6`) with zero conflicts; resolved `tests/kk-customer-drive-automation.test.js:384` to assert dynamic `${siteOrigin}/portal/` wiring; tightened CTA/host/Telegram origin guards (`25/25` Phase 1B tests, `7/7` Drive automation tests, full `npm run check` `598` files + `npm test` `0` failures on Node `v24.13.1`).
- GAS `apps-script/Code.gs` kept feature-frozen; mirror `KK_SITE_ORIGIN` in `apps-script/kk-agent/OwnerLedgerBridge.gs` Script Properties at domain cutover.
- Complete Private Core Reader cutover & readback parity **before** disabling Drive `anyone/reader`; no ACL change in Phase 1B.

## Recently Completed on `main` (2026-12-17..18)
- **Phase 2B (`3d479b6`, PR `#911`):** Deduplicated desktop Hero LINE Login CTA, refined event card hierarchy, added bilingual TH/EN modal labels; replaced 2 live `image.thum.io` rows in `01_Events` (`E306`, `E309`) with verified portrait official posters (`0` visible `thum.io` rows).
- **Phase 2A (`cf381d5`, PR `#910`):** Eliminated 1:1 poster white bars, fixed mobile hero overlap, restored dark-mode month chevron, fixed `>=44px` touch targets (`visual-qa` 100% green).
- **Phase 1A (`dba8871`, PR `#909`):** Locked internal edge paths (`.vercelignore` + `middleware.ts`), added Storefront HSTS/CSP/security headers, aligned GA4 privacy pages, added `KK_SITE_ORIGIN` frontend config.
- **Owner Ops Complete (2026-12-18):** Deployed AG-30 `apps-script/Code.gs` in Google Sheet, ran live `/portal/` LINE Login UAT, and published LINE OA Rich Menu v3 (`A+BCD`).
- **AG-30..31 (`aeec99f`, `39eb4e0`, PRs `#904`, `#908`):** Canonical Poster/Customer Drive folders, Telegram poster mirror, Growth Studio `1024`-char + Buffer status, and `Main Regression CI` recovery.
