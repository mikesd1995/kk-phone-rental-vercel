# KK Phone Rental — Central Ops Sites (`/admin/ops-hub.html`)

- **Date:** 2026-12-18 (ICT)
- **Route:** `/admin/ops-hub.html` (authenticated behind signed Admin PIN cookie via `/admin/:path*`, `noindex,nofollow,noarchive`, strict CSP `script-src 'self'; style-src 'self'`).
- **Vercel API Budget Impact:** `0` new serverless functions (reuses existing `/api/kk-admin` endpoint `api/kk-admin-snapshot-v6.js` with signed-session actions `GET ?action=opsHubSnapshot` and `POST ?action=opsHubRecord`, preserving `10/12` budget and `฿0` cost).

## Capabilities Unified in One Sites Control Plane
1. **6 Workstreams in One Board:** Technical backlog (`tech_backlog`), Release Gates (`release_gate`), Booking Ops (`booking_ops`), Storefront QA (`storefront_qa`), New Event Scanner (`event_scanner`), Competitor Pricing (`competitor_pricing`).
2. **4 Standard Statuses & Filters:** `passed` (ผ่านแล้ว), `checking` (กำลังตรวจ), `blocked` (ติดปัญหา), `awaiting_evidence` (รอหลักฐาน) with simultaneous search, date range, category, status, and platform filters.
3. **Closeout Board & Next Actions:** Prioritized view of `P0/P1` items that must be closed plus actionable next steps.
4. **Fail-Closed Pre-Edit Safety Gate:** Live read-only check over `/api/kk-admin?action=operationsSnapshot` verifying `Owner Locks` (`SEEN_CORE` / `REOPENED` vs `HOLD`), `Active Bookings` (including unknown/orphan fail-closed), snapshot freshness, and storefront `08_Web_Ready` / `thum.io` poster hygiene before navigating to the Production Write Zone (`/admin/app`).
5. **6-Platform Tracking:** Secret-free readiness signals and links for GitHub, Vercel, LINE, Make, Telegram, and Supabase.
6. **Evidence, Links & Audit History:** Append-only non-PII record logging (`POST /api/kk-admin?action=opsHubRecord`) to Supabase `kk_project_memory_events` when direct write is configured, or clean `Local Draft` + JSON Export/Import fallback without faking production persistence.

## Safety Boundaries (Hard Invariants)
- **Read-Only Control Plane:** Zero Google Sheet writes (`business_writes: 0`, `google_sheet_writes: 0`), zero storefront edits, zero auto-merge, zero auto-deploy.
- **Session & CSRF Protection:** `opsHubSnapshot` and `opsHubRecord` require signed Admin session cookies (legacy PIN header alone returns `401 OPS_SESSION_REQUIRED`); `POST opsHubRecord` additionally enforces `sameOrigin(req)` (`403 OPS_HUB_ORIGIN_REJECTED`) and rejects PII/secrets/non-HTTPS links.
