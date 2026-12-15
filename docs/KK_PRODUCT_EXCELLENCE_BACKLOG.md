# KK Phone Rental — Living Product Excellence Backlog

Updated: `2026-12-16 ICT` | Guardrails: `฿0` extra cost · `<=12` Vercel `api/*.js` (currently `10/12`) · Fail-closed security · Zero live customer mutations during QA.

## Shipped Highlights (Verified Live on Production)
- **Storefront Foundation & Polish (`AG-01`–`AG-04`, `AG-07`–`AG-09`):** Crisp mobile/dark footer, `-50%` duplicate `/api/kk-data` fetch elimination, `54.1 KB` dead legacy CSS removed, non-render-blocking Google Fonts, valid `180×180` `apple-touch-icon.png`, legal pages light/dark `theme-color`.
- **Stock Freshness & GAS Parity (`CX-01`, `CX-02`):** Cancelled bookings reflect immediately on Storefront (`api/kk-data.js` + bound Apps Script `@75` bit-for-bit SHA-256 parity).
- **Admin CRM, Rental Analytics, Operations & AI Content Studio (`AG-05`, `AG-06`, `AG-10`–`AG-12`):** 13th tab `AI Content Studio`, fixed `POST /api/kk-rental-dashboard` `503 -> 200` (`OWNER-INTERNAL` 0-price holds), `top_package` Thai label, cookie-session SSO, unified `System/Light/Dark` theme switcher + dynamic `theme-color` across all 3 Admin surfaces, single-line Operations QA buttons, 1-click Reset Filters, top Details drawer + `Esc` close, `0` console/CSP errors.
- **Customer Portal (`/portal/`, `AG-13`):** Isolated read-only bookings & Google Drive delivery portal + `GET /api/kk-customer-auth?action=bookings` with server-side `AcceptOnce` Terms gate, cross-customer isolation, strict CSP, TH/EN & Light/Dark parity.
- **Self-Service, CWV, Operator Speed & Owner-Activation Wave (`AG-14`–`AG-21`):**
  - 1-tap pre-filled LINE OA status check (`oaMessage`) + optional Booking ID lookup on `/portal/` + 3-step self-service guide + 390px mobile placeholder & inline command-chip polish.
  - Desktop/tablet Storefront header `"เช็กคิว"` / `"My Bookings"` button linking directly to `/portal/`.
  - Admin CRM `Ctrl+K` Command Palette upgraded with instant quick-jump actions to all key tabs & subpages + `Enter` shortcut + exact allowlist guard.
  - Storefront Event Modal 1-tap **"เพิ่มลงปฏิทิน / Add to Calendar" (`.ics`)** download with 1-day-before reminder (`VALARM -P1D`), zero PII, `฿0`, plus symmetrical mobile modal footer (`<=480px`) and **Rich TH/EN Share Summary** (formatted Event/Date/Venue/Starting Price/Zero-Deposit highlight + canonical `/event/` link, sanitized against internal tokens).
  - Storefront **"เร็วๆ นี้ (14 วัน) / Next 14 days"** quick-filter in month selector (`?month=__soon14__`) + 1-tap **"⚡ ใกล้ถึงวันงาน 14 วัน"** composable chip (`#soon-filter-btn`, `?soon=1`, positioned outside sticky shell so mobile sticky height stays `<=170px`) + 390px mobile filter bar crowding fix.
  - **Storefront Cold-Cache & Core Web Vitals Wave (`AG-19`):** Aligned early-feed bounded AbortController timeout (`8000ms -> 15000ms`, matching `script.js:fetchSheetCsv`) to eliminate premature GAS cold-cache aborts, added `<link rel="preload" as="image" fetchpriority="high">` on hero SVG + `fetchPriority="high"` on first poster preload, added explicit `400×500` poster dimensions (0 CLS), and added `content-visibility: auto` on off-screen cards (`nth-child(n+7)`).
  - Admin CRM `#today` **"พิมพ์ใบส่งมอบ"** (`#todayPrintBtn` + clean A4 `@media print`, hides `Action` column while preserving `Note`) + **1-click "คัดลอกเช็กลิสต์"** (`#todayCopyChecklistBtn`), PLUS `#bookingsTable` & `#bookingEditForm` **1-click "สรุปคิว" & "นัดรับ"** quick-copy helpers (`฿0`, zero LINE Push quota, CSP-safe).
  - **Owner-Activation Readiness Wave (`AG-20`):** Built LINE OA 3-tile Rich Menu artwork (`2500×843`, `206.9 KB`, LINE API 14/20-char validated) + dry-run/apply deployer (`scripts/kk-line-richmenu-deploy.js`), unified validated/idempotent GA4 auto-loader in `script.js` (removing duplicate legacy `config.js` loader), added `KK_X_OAUTH_SCOPES` env override in `server/kk-x-token-store.js`, added `scripts/kk-customer-auth-preflight.js` 1:1 with runtime gates, and pre-staged non-secret `KK_LINE_LOGIN_CALLBACK_URL` + `KK_CUSTOMER_AUTH_MIGRATION_VERIFIED=true` in Vercel (login remains default-OFF).
  - **Front-Door LINE Login + Brand-Matched 4-Tile LINE OA Rich Menu v2 (`AG-21`):**
    - Activated Production Web LINE Login (`KK_CUSTOMER_LOGIN_ENABLED=true`, Channel `2013205517`, Provider `2005383568`) — verified live by owner & HTTP readback.
    - Added non-blocking Storefront front-door LINE Login button (`#hero-line-login-btn` + `#header-portal-btn`, `frontDoorLineLoginEnabled: true`, `?login=1` auto-login trigger for Rich Menu Tile 1, switches automatically to `✓ คิวของฉัน` -> `/portal/` when signed in, 320px–1440px overflow-safe, Light/Dark safe).
    - Designed & rendered brand-matched 4-tile LINE OA Rich Menu v2 (`ops/line-richmenu/kk-richmenu-v2.png`, `2500×1686`, `784 KB`, sky-blue frosted-glass KK aesthetic): `จองคิว` (`/?login=1`), `ติดต่อแอดมิน`, `คำถามที่พบบ่อย` (wired to ฿0 LINE Smart FAQ), `รีวิวร้าน` (`#รีวิวkkphone` on X).
  - **GA4 Live Activation + Brand-Matched LINE OA Rich Menu v3 (`AG-22`):**
    - Activated owner's live GA4 Measurement ID `G-ZYRHVW1RSB` in `config.js` (loaded & validated exclusively by `script.js:initGa4`, zero duplicate loader, zero CSP conflicts).
    - Designed & visually verified **Brand-Matched LINE OA Rich Menu v3** (`ops/line-richmenu/kk-richmenu-v3.jpg`, `2500×1686`, `484 KB <= 1 MB`, dreamy sky-blue & pearlescent-white concert artwork matching official KK X banner + existing frosted 3-card LINE style) in exact `A + BCD` template layout: **A** (`2500×843`, full-width top) = `รีวิวจากลูกค้าจริง #รีวิวkkphone` on X, **B** = `จองคิว` (`/?login=1`), **C** = `ติดต่อแอดมิน`, **D** = `คำถามที่พบบ่อย` (`ops/line-richmenu/kk-richmenu-v3.json` + JPEG/PNG auto-validated `scripts/kk-line-richmenu-deploy.js`).
  - Verified live Supabase `mxjnjujqjybqughsnqbz`: `kk_customer_line_sessions`, `kk_customer_terms_evidence`, and all 6 least-privilege `kk_customer_*` RPCs (`anon=false, authenticated=false, service_role=true`) are ALREADY deployed and verified!

## Autonomous Next Candidates (Zero Owner Secrets Needed)
- All scheduled `฿0` autonomous product-excellence items (`AG-01`–`AG-22`) are completed! Next wave ideas when ready:
  1. **Customer Portal Phase 2 (after first live customer test booking):** Optional saved customer display name/phone autofill (bound to LINE `user_id` with PDPA masking) + self-service pickup-time request workflow with owner-approval guard (wait for real live test booking feedback first).
  2. **Storefront Multi-Day / Venue Quick-Chips:** Optional 1-tap top venue quick-chips (Impact / Thunder Dome / Rajamangala) derived dynamically from live future events (`฿0`, zero extra API).
  3. **Lighthouse CI / Synthetic CWV Budget Check:** Add a scheduled GitHub Actions Lighthouse mobile check against Production URL to catch LCP/CLS regressions automatically (`฿0`).

## Owner-Gated Milestones (Require Owner Login / Env Setup)
1. ~~**Renew X OAuth via Telegram `/xauth`:**~~ **DONE** (Owner verified connected in Telegram!).
2. ~~**Activate Web LINE Login on `/portal/` & Storefront:**~~ **DONE** (Owner verified live login on Production!).
3. ~~**Activate GA4 Measurement ID (`G-ZYRHVW1RSB`):**~~ **DONE** (`config.js` live!).
4. **Apply LINE OA Rich Menu v3 (`A+BCD` on `manager.line.biz` or `--apply`):** Upload `ops/line-richmenu/kk-richmenu-v3.jpg` (`484 KB`, `2500×1686`) with `A = รีวิวร้าน`, `B = จองคิว`, `C = ติดต่อแอดมิน`, `D = คำถามที่พบบ่อย` (`ops/line-richmenu/kk-richmenu-v3.json`).
