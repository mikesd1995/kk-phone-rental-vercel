# KK Phone Rental — Living Product Excellence Backlog

Updated: `2026-12-15 ICT` | Guardrails: `฿0` extra cost · `<=12` Vercel `api/*.js` (currently `10/12`) · Fail-closed security · Zero live customer mutations during QA.

## Shipped Highlights (Verified Live on Production)
- **Storefront Foundation & Polish (`AG-01`–`AG-04`, `AG-07`–`AG-09`):** Crisp mobile/dark footer, `-50%` duplicate `/api/kk-data` fetch elimination, `54.1 KB` dead legacy CSS removed, non-render-blocking Google Fonts, valid `180×180` `apple-touch-icon.png`, legal pages light/dark `theme-color`.
- **Stock Freshness & GAS Parity (`CX-01`, `CX-02`):** Cancelled bookings reflect immediately on Storefront (`api/kk-data.js` + bound Apps Script `@75` bit-for-bit SHA-256 parity).
- **Admin CRM, Rental Analytics, Operations & AI Content Studio (`AG-05`, `AG-06`, `AG-10`–`AG-12`):** 13th tab `AI Content Studio`, fixed `POST /api/kk-rental-dashboard` `503 -> 200` (`OWNER-INTERNAL` 0-price holds), `top_package` Thai label, cookie-session SSO, unified `System/Light/Dark` theme switcher + dynamic `theme-color` across all 3 Admin surfaces, single-line Operations QA buttons, 1-click Reset Filters, top Details drawer + `Esc` close, `0` console/CSP errors.
- **Customer Portal (`/portal/`, `AG-13`):** Isolated read-only bookings & Google Drive delivery portal + `GET /api/kk-customer-auth?action=bookings` with server-side `AcceptOnce` Terms gate, cross-customer isolation, strict CSP, TH/EN & Light/Dark parity.
- **Self-Service & Operator Speed Wave (`AG-14`–`AG-18`):**
  - 1-tap pre-filled LINE OA status check (`oaMessage`) + optional Booking ID lookup on `/portal/` + 3-step self-service guide + 390px mobile placeholder & inline command-chip polish.
  - Desktop/tablet Storefront header `"เช็กคิว"` / `"My Bookings"` button linking directly to `/portal/`.
  - Admin CRM `Ctrl+K` Command Palette upgraded with instant quick-jump actions to all key tabs & subpages + `Enter` shortcut + exact allowlist guard.
  - Storefront Event Modal 1-tap **"เพิ่มลงปฏิทิน / Add to Calendar" (`.ics`)** download with 1-day-before reminder (`VALARM -P1D`), zero PII, `฿0`, plus symmetrical mobile modal footer (`<=480px`) and **Rich TH/EN Share Summary** (formatted Event/Date/Venue/Starting Price/Zero-Deposit highlight + canonical `/event/` link, sanitized against internal tokens).
  - Storefront **"เร็วๆ นี้ (14 วัน) / Next 14 days"** quick-filter in month selector (`?month=__soon14__`) + 1-tap **"⚡ ใกล้ถึงวันงาน 14 วัน"** composable chip (`#soon-filter-btn`, `?soon=1`, positioned outside sticky shell so mobile sticky height stays `<=126px`) + 390px mobile filter bar crowding fix.
  - Admin CRM `#today` **"พิมพ์ใบส่งมอบ"** (`#todayPrintBtn` + clean A4 `@media print`, hides `Action` column while preserving `Note`) AND **1-click "คัดลอกเช็กลิสต์"** (`#todayCopyChecklistBtn` — zero LINE Push quota, `฿0`, CSP-safe) for venue staff LINE groups / Notes.
  - Verified live Supabase `mxjnjujqjybqughsnqbz`: `kk_customer_line_sessions`, `kk_customer_terms_evidence`, and all 6 least-privilege `kk_customer_*` RPCs (`anon=false, authenticated=false, service_role=true`) are ALREADY deployed and verified!

## Autonomous Next Candidates (Zero Owner Secrets Needed)
1. **Storefront Cold-Cache Early-Feed Timeout Tuning (`index.html`):** Live Production audit observed GAS cold cache-miss taking `~10.8s`, causing the `8000ms` early prefetch abort (`net::ERR_ABORTED`) and a duplicate retry; evaluate raising the early-feed abort budget or SWR edge warm strategy (`฿0`).
2. **Core Web Vitals Real Audit & Asset Optimization:** Measure live mobile LCP/INP/CLS via Chrome DevTools / Lighthouse and trim any remaining render-blocking weight on Storefront & Admin.
3. **Admin CRM Booking & Customer Quick-Copy Polish:** Add 1-click Copy Pickup Reminder & Booking Summary helpers on upcoming booking cards / mobile CRM views (`฿0`, zero extra API).

## Owner-Gated Milestones (Require Owner Login / Env Setup)
1. **Renew X OAuth via Telegram `/xauth`:** Unlocks publishing the 23 queued drafts in `AI Content Studio` (`kk_x_oauth_tokens` currently `0` rows).
2. **Activate Web LINE Login on `/portal/`:** Supabase SQL & 6 RPCs are ALREADY verified live! Only need LINE Login Channel ID/Secret from LINE Developers Console + Vercel env vars (`KK_CUSTOMER_LOGIN_ENABLED=true`, `KK_LINE_LOGIN_*`, `KK_CUSTOMER_AUTH_*`).
3. **LINE OA Rich Menu (3 Tiles on `manager.line.biz`):** Browse events (`/`), Check status (`เช็คสถานะ`), Customer Portal / Contact staff (`/portal/`).
4. **GA4 Measurement ID (`config.js`):** Real-user booking conversion funnel tracking.
