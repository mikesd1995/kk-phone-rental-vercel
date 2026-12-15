# KK Phone Rental — Living Product Excellence Backlog

Updated: `2026-12-15 ICT` | Guardrails: `฿0` extra cost · `<=12` Vercel `api/*.js` (currently `10/12`) · Fail-closed security · Zero live customer mutations during QA.

## Shipped Highlights (Verified Live on Production)
- **Storefront Foundation & Polish (`AG-01`–`AG-04`, `AG-07`–`AG-09`):** Crisp mobile/dark footer, `-50%` duplicate `/api/kk-data` fetch elimination, `54.1 KB` dead legacy CSS removed, non-render-blocking Google Fonts, valid `180×180` `apple-touch-icon.png`, legal pages light/dark `theme-color`.
- **Stock Freshness & GAS Parity (`CX-01`, `CX-02`):** Cancelled bookings reflect immediately on Storefront (`api/kk-data.js` + bound Apps Script `@75` bit-for-bit SHA-256 parity).
- **Admin CRM, Rental Analytics, Operations & AI Content Studio (`AG-05`, `AG-06`, `AG-10`–`AG-12`):** 13th tab `AI Content Studio`, fixed `POST /api/kk-rental-dashboard` `503 -> 200` (`OWNER-INTERNAL` 0-price holds), `top_package` Thai label, cookie-session SSO, unified `System/Light/Dark` theme switcher + dynamic `theme-color` across all 3 Admin surfaces, single-line Operations QA buttons, 1-click Reset Filters, top Details drawer + `Esc` close, `0` console/CSP errors.
- **Customer Portal (`/portal/`, `AG-13`):** Isolated read-only bookings & Google Drive delivery portal + `GET /api/kk-customer-auth?action=bookings` with server-side `AcceptOnce` Terms gate, cross-customer isolation, strict CSP, TH/EN & Light/Dark parity.
- **Self-Service & Operator Speed Wave (`AG-14`):**
  - 1-tap pre-filled LINE OA status check (`oaMessage`) + optional Booking ID lookup on `/portal/` + 3-step self-service guide.
  - Desktop/tablet Storefront header `"เช็กคิว"` / `"My Bookings"` button linking directly to `/portal/`.
  - Admin CRM `Ctrl+K` Command Palette upgraded with instant quick-jump actions to all key tabs & subpages + `Enter` shortcut.

## Autonomous Next Candidates (Zero Owner Secrets Needed)
1. **Storefront Calendar Export (`.ics`) on Event Modal:** Let customers tap "เพิ่มลงปฏิทิน (Add to Calendar)" from any event modal so they never forget their concert date & pick-up reminder (`฿0`, pure client-side `.ics` Blob download, zero PII).
2. **Storefront "ใกล้ถึงวันงาน / สัปดาห์นี้" Smart Quick-Filter & Copy Event Details:** Let customers filter concerts happening within 7–14 days with 1 tap and copy clean formatted TH/EN event/price summary to share with friends.
3. **Admin CRM Daily Handover Print / Checklist Sheet (`#today`):** Clean `@media print` / compact handover view on `#today` for staff at concert venues (device ID, lens ID, pickup time, checklist — zero extra API).
4. **Core Web Vitals Real Audit & Asset Optimization:** Measure live mobile LCP/INP/CLS via Chrome DevTools / Lighthouse and trim any remaining render-blocking weight on Storefront & Admin.

## Owner-Gated Milestones (Require Owner Login / Env Setup)
1. **Renew X OAuth via Telegram `/xauth`:** Unlocks publishing the 23 queued drafts in `AI Content Studio`.
2. **Activate Web LINE Login on `/portal/`:** Create LINE Login Channel + run `supabase/kk_customer_auth_v1.sql` + set `KK_CUSTOMER_LOGIN_ENABLED=true` & verified env vars on Vercel.
3. **LINE OA Rich Menu (3 Tiles on `manager.line.biz`):** Browse events (`/`), Check status (`เช็คสถานะ`), Customer Portal / Contact staff (`/portal/`).
4. **GA4 Measurement ID (`config.js`):** Real-user booking conversion funnel tracking.
