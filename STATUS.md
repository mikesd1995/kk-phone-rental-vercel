# KK Phone Rental — Cross-Agent Handoff Board (`STATUS.md`)

Read before starting; overwrite stale lines at end of every task (keep `< 50` lines).

## Active Workstreams (Governance V6.2 FINAL)

| Task | Owner | Branch/PR | Lifecycle Status | Weighted % | Next Step |
| :--- | :--- | :--- | :--- | :---: | :--- |
| `AG-23`..`AG-26` Full Closure (Storefront + Portal OAuth/UX + Growth Studio + Creative/X-Copy/Telegram/UDS-75 + Atomic Lock Infra + Google OAuth/Linking Prep + Static PWA SW + Admin Drive Upload Assistant) | Antigravity (Owner-authorized while Codex rate-limited) | `feat/kk-product-excellence-wave-20261215` (local) | `RELEASE_READY` | 40% | Commit & push on isolated branch, merge/deploy to Prod, then run live Prod readback (`40% -> 100%`) |
| Customer Portal Live LINE Login E2E UAT (`/portal/` -> LINE OAuth -> `/portal/`) | Owner + Antigravity | Production (after deploy) | `WAITING_FOR_OWNER` | 40% | After deploy, Owner tests live LINE Login round-trip on `/portal/` (`KK_CUSTOMER_LOGIN_ENABLED=true` confirmed live) |
| Google Login Enablement (`AG-06` live OAuth credentials + SQL apply) | Owner + Codex | Production (optional) | `WAITING_FOR_OWNER` | 40% | Owner creates Google OAuth Client ID & approves `supabase/kk_customer_google_link_v2.sql` before flipping flag ON |
| Private Ticket Resell internal tooling (strictly non-storefront) | Codex / Antigravity | `private/ticket-resell-<date>` | `BACKLOG` | 0% | Follow `kk-ticket-resell-private`; keep out of public routes/bundles |

## Buffer X publisher — 2026-12-18 (isolated change)
- Branch `fix/buffer-x-publisher-reconciled-20261218`; base `c7a53097e6557d7c5f02abd65ac6d4cb2572df78`; implementation + mock tests committed. Owner authorized merge after tests; exact-head verification evidence in PR #906.
- Buffer `shareNow` + binary PNG upload (assets:write), cached channel discovery/override, no new API routes or npm dependencies; direct X fallback only without key. Manual/scheduled/Admin approval gates retained; unconfirmed mutation fenced pending manual reconciliation; no live post attempted.
- Prior head `410afb7` passed Node 24 syntax (595 files), Buffer tests (7/7), targeted regression and full regression (3371 + 29 poster ACL); Vercel verification build deliberately stopped before deployment after restoring Git-only test inputs. Production Buffer key/channel env metadata and connected unlocked @KK_PhoneRental verified read-only; live key scopes and publishing not yet exercised. PR #906 head `74e9bf9c` passed 3372 + 29 tests and ordinary preview READY. Concurrent direct main Buffer commit `c7a53097` caused merge conflict; reconcile one authoritative implementation and preserve legacy env aliases. Re-run exact-head tests before merge. Final head adds 1254×1254 default Canva poster + regression. Alternative editorial/weekly layouts retain their aspect ratio.

## Latest Session Handoff (V6.2 Compliant)
- **Agent**: Antigravity (Session `d879d7e1-599b-4e01-adec-ed23c0918375`) · **Zero Additional Cost (`฿0`)** · **Vercel `api/*.js`: `10/12`**
- **Base / Prod SHA**: `c6244537ba4b51cce14e457410e5d7de57fb848c` (`dpl_BqMZKXzDKVH4JbnkNc4QsgGtzAYp`, `READY`; live `/api/kk-customer-auth?action=session` `HTTP 200`)
- **Completed Waves (`AG-23` + `AG-24` + `AG-25` + `AG-26`)**:
  1. **Wave 1–2 (`AG-23`/`AG-24`)**: Storefront `320/390/768px` polish, EN `−\u2060฿`, Portal `<nav>`, guest helper, 7-step Timeline, 30d Drive retention, Benefits, Help Center FAQ, `44px` Copy ID & Retry; Growth Studio zero-crop `1:1`/`4:5` preview, Scheduled Content Calendar, Thai+EN Hashtag pills & Copy Caption (`storefront_visual_qa` 5/5 PASS).
  2. **Wave 3 (`AG-25`)**: Portal OAuth AEAD-sealed `return_to` allowlist (`/` vs `/portal/`), clean `/portal/?auth_error=cancelled|denied` UX, Buddhist Era sort; Creative/X-Copy/Telegram QA fixes (data-driven packages, standalone Jan 2027 X300 sunset, pure EN editorial card, code-point Thai clippers, owner live stock summary, readable pricing labels); Ultra Deep Scan expanded `65 -> 75` required sources (`production_writes: 0`).
  3. **Wave 4 (`AG-26` — Codex Infra + Wave C Closure)**:
     - **Atomic Coordination Lock (`Governance §03/§06`)**: `server/kk-agent-coordination-lock.js` + `scripts/kk-agent-lock.js` (OS-atomic `wx` mutex with owner token & atomic stale-reclaim rename, monotonic `fencing_token`, canonical path normalization, redacted `status()`, concurrent race & stale-writer tests).
     - **Google OIDC & Account Linking Prep (`AG-06`)**: `server/kk-customer-google-oauth.js` (default-OFF, PKCE S256, finite `iat`, HMAC-SHA256 `email_hash`, `BOOKING_ID_ALONE_FORBIDDEN`) + `supabase/kk_customer_google_link_v2.sql` (RLS, `service_role`-only, partial active `google_sub` unique index, `NULL` guards).
     - **Static PWA Service Worker (`AG-10`)**: `sw.js` + `offline.html` + `manifest.json` (`/portal/` shortcut) + `vercel.json` (`no-store` on `/sw.js`) + `script.js` registration — strictly NEVER caches `/api/*`, `/portal*`, `/admin*`, or live stock/pricing.
     - **Admin Drive Upload Assistant (`AG-09`)**: `admin/index.html`, `admin/admin.css`, `admin/admin.js` — live HTTPS Google Drive allowlist validator, local browser-side drag-and-drop photo/video/size/duplicate pre-flight counter, 1-click `uploaded` sync & auto-reset on booking switch (`0` inline CSP sinks).
  4. **Verification**: **591 syntax checks OK**, **3,377/3,377 full regression PASS** (`3,348` main + `29` poster ACL, `0` fail, `0` skip), Local Browser & PNG Visual QA PASS, Independent Adversarial Security & Code Reviews (`f88cbd3e`, `807a2319`, `9e7d894c`, `37cec186`) ALL **`VERDICT: ACCEPTABLE` (`0` P0–P3)**.
- **Next Steps**:
  1. Commit & push all `AG-23`..`AG-26` files (excluding prior uncommitted `AGENTS.md`, `GEMINI.md`, `docs/SKILL_RADAR.md`, `.agents/skills/*`), merge/deploy to Production, then run live Production readback + Owner real LINE Login UAT on `/portal/`.
  2. Owner provides Admin PIN/staging fixture for authenticated 13-tab Admin E2E (`AG-02`) and optionally provides Google OAuth Client ID to enable `AG-06`.
