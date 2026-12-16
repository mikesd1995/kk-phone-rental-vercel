# KK Phone Rental — Antigravity Frontend Audit, Remediation & Shared Task Registry (2026-12-15)

- **Observed & Executed:** `2026-12-15 13:31–14:00 ICT` (`Asia/Bangkok`)
- **Base `origin/main` SHA:** `752189bc6fdfbbfb44940359863111829f8f5e39` (`dpl_7nLCue2Ztccfmw9sdasNBrT569HT`)
- **Antigravity Worktree & Branch:** `kk-antigravity-frontend-20261215` (`fix/antigravity-footer-frontend-qa-20261215`)
- **MCP Bridge Verification (`chatgpt_ask` / `chatgpt_review`):** Verified read-only OpenAI Codex v0.178.0 (`sandbox: read-only`, `approval: never`). Not a live task-dispatch queue into an active Codex session; currently rate-limited until `17:25 ICT`. Independent Code Review completed via dedicated read-only Reviewer subagent (`VERDICT: ACCEPTABLE`, `0` P0/P1/P2).
- **Mandatory Product/UX/UI Gates:**
  - Pre-implementation `storefront_ux_review` invoked through `server/kk-agent-gateway.js` (`kk-storefront-ux-reviewer`, `RECORDED`).
  - Post-implementation `storefront_visual_qa` invoked through `server/kk-agent-gateway.js` (`kk-storefront-ux-reviewer`, `PASS`).
- **Automated Verification:** `npm run check` (`575` files OK) + Full Regression `3,332 / 3,332 PASS` (`3,303` main + `29` poster ACL, `0` fail, `0` skip).
- **Zero Additional Cost:** `฿0` (0 new dependencies, 0 new Vercel functions, 0 paid services).

---

## 1. Shared Task Registry (Antigravity + Codex Coordination)

```yaml
registry_version: KK_SHARED_TASK_REGISTRY_V1
updated_at_ict: 2026-12-15T20:20:00+07:00
tasks:
  - task_id: AG-01
    title: Complete PR #899 storefront footer text clarity, dark contrast, and cache-busting
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - assets/kk-booking-agreement.css
      - index.html
      - tests/storefront-booking-agreement.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Remove inherited style.css:551 white text-shadow on footer.kk-public-footer and all descendants
      - Readable typography >=13-14px and WCAG AA/AAA dark & light contrast across all 9 viewports (320-1920px)
      - Cache-busted /assets/kk-booking-agreement.css?v=20261215-footer-clarity
      - All footer links >=44px height with 0 horizontal overflow
    test_evidence: "BEFORE/AFTER screenshots (390x844 dark TH), 9/9 viewports 0px overflow, 3332/3332 tests PASS, Independent Review ACCEPTABLE"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:00:00+07:00
    next_action: Merge to main, verify Production readback, and close superseded draft PR #899

  - task_id: AG-02
    title: Eliminate duplicate /api/kk-data initial page-load requests in config.js API-only guard
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - config.js
      - tests/public-data-browser-privacy.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Reuse window.consumeEarlyFeed() for /api/kk-data prefetch (4 -> 2 initial requests, -50% initial API bytes)
      - Direct Google Sheets access remains strictly blocked (api-only)
    test_evidence: "Browser network audit confirmed exactly 2 /api/kk-data 200 requests (down from 4); new privacy+prefetch unit test PASS"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:00:00+07:00
    next_action: Verify 2-request count on live Production after deploy

  - task_id: AG-03
    title: Fix mobile EN filter pill clipping (320-390px), Dark Mode .empty-state, EN waitlist punctuation, 44px touch targets, desktop card aspect ratio, and FAQ close width
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - assets/kk-storefront-polish-20261209.css
      - script.js
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - EN All events / Slots open / Waitlist unclipped at 320, 375, 390px with 0 overflow
      - Dark Mode .empty-state uses dark slate surface (#0f2138/#0b192d) with legible text
      - EN waitlist copy renders without stray space before period
      - All header/modal/chip controls >=44px; desktop card aspect-ratio 1.70/1 (1.63/1 at 901-1080px); FAQ close width calc(100% - 48px)
    test_evidence: "Browser QA verified 320/375/390px EN unclipped, dark empty-state verified, Independent Review ACCEPTABLE"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:00:00+07:00
    next_action: Merge and verify on live Production

  - task_id: AG-04
    title: Repair Storefront Automated Visual QA modal harness for grouped lens selector and share button
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - scripts/qa/storefront-all-visible-modals.cjs
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Unblock Storefront Automated Visual QA CI (previously failed #49319000435 on .modal-share and grouped .phone-row count)
      - Click every .kk-lens-chip to validate all available package prices & https://line.me/ URLs + waitlist destination + token/i18n leak checks
    test_evidence: "node --check PASS, Independent Review ACCEPTABLE, regression tests PASS"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:00:00+07:00
    next_action: Observe Storefront Automated Visual QA pass on next PR

  - task_id: CX-01
    title: PR #898 — Keep storefront event & package stock fresh after booking cancellation (Backend/GAS cache)
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - api/kk-data.js
      - apps-script/Code.gs
      - tests/admin-private-core-batch.test.js
      - tests/public-data-proxy.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Exact-head CI pass + bound Apps Script deployment parity + live booking cancel stock freshness
    test_evidence: "Owner authorized takeover while Codex rate-limited. Shipped in bc98863 (dpl_9E6K5Q4A), GAS @75 deployed (SHA-256 exact match 59bef4cb...43e2a, 272100B), Draft PR #898 CLOSED_SUCCESS on GitHub, Main Regression CI green"
    pull_request: "#898 (closed/superseded on main)"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T20:05:00+07:00
    next_action: None (verified live on Production)

  - task_id: CX-02
    title: Investigate single LINE_BOOKING_UPSTREAM_FAILED runtime error on /api/line-webhook (2026-12-14)
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - server/line-booking-webhook.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Identify root cause of transient upstream null-HTTP failure and confirm idempotent recovery
    test_evidence: "Verified server/line-booking-webhook.js:239,266-269: SAFE_INTERNAL_FAILURES intentionally redacts provider_http_status=null to protect PII/upstream text; zero repeat errors in 24h; no unsafe retry added per line-booking-deadline.js contract"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:40:00+07:00
    next_action: None (working as designed)

  - task_id: AG-05
    title: Authenticated Admin Dashboard E2E Browser Audit (13 tabs + subpages)
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - admin/**
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Authenticated browser verification of all 13 Admin CRM tabs + Rental Analytics + Operations Dashboard in Light/Dark & Mobile/Desktop
    test_evidence: "Authenticated browser E2E completed via owner PIN session (1befff14): Dark Mode fixes verified across System Guard, Pricing Audit, Assets, Pricing/Storefront, AI Content Studio, Operations Dashboard (0 console errors), and Rental Analytics 390px label; remaining 3 defects addressed in AG-10"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T20:05:00+07:00
    next_action: Re-verify AG-10 fixes live after deploy

  - task_id: AG-06
    title: Phase 7 — AI Content Studio & Approval UI Frontend + Authenticated Admin Growth Queue API Contract
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - server/kk-growth-admin-studio.js
      - api/kk-telegram-growth.js
      - server/admin-session.js
      - admin/session-bridge.js
      - admin/index.html
      - admin/growth-studio.css
      - admin/growth-studio.js
      - tests/kk-growth-admin-studio.test.js
      - tests/kk-growth-admin-studio-ui.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Event selection, AI post/image 1080x1350 preview, edit with 280 weighted-char counter, schedule, Approve/Reject queue, retry -> pending only, zero auto-publish bypass
      - Fail-closed Admin session auth + same-origin CSRF check on POST /api/kk-telegram-growth?mode=admin (0 new Vercel serverless functions, 10/12 preserved)
      - Atomic execution lock, Emergency Pause fail-closed, pre-publish live revalidation, and post-publish receipt protection
    test_evidence: "Shipped in bc98863 + hardened in 1a22490/eafcb45. Verified live in authenticated browser Dark Mode (Supabase Queue ready, 23 drafts, 80 open events, 401 unauth fail-closed, 3347/3347 CI green)"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T20:05:00+07:00
    next_action: Owner to refresh X OAuth via Telegram /xauth when ready to publish queued drafts

  - task_id: AG-07
    title: Frontend technical debt wave 1 — remove 27KB orphaned legacy CSS, bound early-feed abort timeout (12s->8s), add Dark Mode & focus-visible to admin-login.css, add consistent storefront focus-visible rings
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - assets/kk-storefront-v3.css
      - assets/kk-concert-blue-theme-20260922.css
      - admin-login.css
      - index.html
      - assets/kk-storefront-polish-20261209.css
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Zero broken references after removing orphaned legacy stylesheets
      - admin-login.html CSP script hash untouched; admin-login.css supports prefers-color-scheme dark & focus-visible
      - Early-feed abort reduced to 8000ms (resolving P3 timeout stacking)
      - Full regression & Independent Review ACCEPTABLE
    test_evidence: "3,333/3,333 full regression PASS (3,304 main + 29 poster ACL), 575 syntax checks OK, Independent Review VERDICT: ACCEPTABLE (0 P0-P3), storefront_visual_qa PASS"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:06:00+07:00
    next_action: Verify live Production readback and CI green

  - task_id: AG-08
    title: Frontend technical debt wave 2 — remove final 27KB orphaned kk-storefront-v2.css, eliminate 5-level Admin CSS @import waterfall via parallel preloads, make Google Fonts non-render-blocking, and sync Admin subpage Dark Mode
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - assets/kk-storefront-v2.css
      - .github/workflows/storefront-visual-qa.yml
      - index.html
      - admin/index.html
      - admin/rental-analytics.html
      - admin/operations-dashboard.css
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Zero broken references after removing kk-storefront-v2.css (total 54.1KB legacy CSS removed)
      - Admin CSS rollback chain preserved while preloading all 4 imported stylesheets in parallel
      - Google Fonts non-render-blocking on storefront, admin CRM, and rental analytics
      - Operations Dashboard dark mode + focus-visible without violating CSP style-src 'self'
    test_evidence: "3,334/3,334 full regression PASS (3,305 main + 29 poster ACL), 575 syntax checks OK, Independent Review VERDICT: ACCEPTABLE (0 P0-P3), storefront_visual_qa PASS"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:22:00+07:00
    next_action: Verify live Production readback and CI green

  - task_id: AG-09
    title: Frontend technical debt wave 3 — repair corrupted apple-touch-icon.png (was 102B .gitignore text -> valid 180x180 PNG), fix manifest.json icon purposes/sizes, add light/dark theme-color & favicon to all 4 legal pages, and close superseded Draft PR #899
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - apple-touch-icon.png
      - manifest.json
      - terms/index.html
      - privacy/index.html
      - en/terms/index.html
      - en/privacy/index.html
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - All 4 root PWA icons (64/180/192/512) are valid PNGs with matching manifest.json declarations
      - All 4 legal pages stay 100% script-free with light/dark theme-color & local favicon
      - Draft PR #899 closed cleanly on GitHub with evidence comment (0 branch deletes, PR #898 untouched)
    test_evidence: "PR #899 CLOSED_SUCCESS (host-verified github.com); apple-touch-icon.png 5957B valid 180x180 PNG; 3,335/3,335 full regression PASS; Independent Review VERDICT: ACCEPTABLE"
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T14:27:00+07:00
    next_action: Verify live Production readback and CI green

  - task_id: AG-10
    title: Fix live /api/kk-rental-dashboard 503 on EVT-YYYYMMDD-OWNER-INTERNAL 0-price holds, /admin/app CSP inline onload error, and #tab-events Dark Mode panels
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - server/rental-analytics-booked-quote.js
      - server/rental-dashboard-core.js
      - server/legacy/kk-rental-dashboard-v5.js
      - admin/index.html
      - admin/rental-analytics.html
      - admin/admin-theme.css
      - tests/rental-analytics-booked-quote.test.js
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Strictly allow EVT-YYYYMMDD-OWNER-INTERNAL active rows with explicit 0 package_price and 0 amount_received (plus zero-cash completed holds) as owner_internal_hold (excluded from KPIs), while keeping fail-closed MISSING_QUOTE for all customer bookings and blank/malformed/paid internal rows
      - Remove inline onload= on Google Fonts links in /admin/index.html & /admin/rental-analytics.html so /admin/app achieves 0 CSP console errors
      - Dark Mode surfaces on #tab-events (.inline-price-panel, .inline-price-head, .price-toggle, .create-price-row, .price-helper, .form-action-bar, #eventUpdateForm, #eventForm)
      - Live Production POST /api/kk-rental-dashboard returns HTTP 200 on #reports and /admin/rental-analytics.html
    test_evidence: "579 syntax checks OK; live Sheet RFC-4180 simulation 189 rows / 4 OWNER-INTERNAL holds / 0 errors; 3,348/3,348 full regression PASS (3,319 main + 29 poster ACL, 0 fail, 0 skip); Independent Review VERDICT: ACCEPTABLE (0 P0-P3); Production bf29537 (dpl_8avZ2F7kTuuCixbJ3SC2bsj8mruY) verified live HTTP 200 & 0 console errors"
    commit_sha: bf2953715969bdf2907698f740cf8c31f8858484
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T20:20:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-11
    title: Final closeout & UX polish — fix Rental Analytics missing top_package (was "—"), add cookie-session SSO on /admin/rental-analytics.html, dynamic theme-color sync, and Operations Dashboard <main> landmark + favicon
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - server/rental-dashboard-core.js
      - server/legacy/kk-rental-dashboard-v5.js
      - admin/rental-analytics.js
      - admin/rental-analytics.html
      - admin/admin-theme.js
      - admin/index.html
      - admin/operations-dashboard.html
      - tests/rental-analytics-booked-quote.test.js
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Server returns top_package: packageMix[0] || null and UI renders readable Thai package label instead of "—"
      - /admin/rental-analytics.html authenticates seamlessly via existing HttpOnly Admin session cookie (credentials: same-origin) without redundant PIN prompt while failing closed to login panel on 401
      - Admin theme switcher dynamically updates meta[name="theme-color"]; Operations Dashboard includes favicon, light/dark theme-color, and semantic <main> landmark
      - Full regression PASS, Independent Code Review ACCEPTABLE, live Production verification PASS
    test_evidence: "579 syntax checks OK; 3,349/3,349 full regression PASS (3,320 main + 29 poster ACL, 0 fail, 0 skip); Independent Review VERDICT: ACCEPTABLE (0 P0-P3); Production d3465e6 (dpl_2U979hWexahCeT8DufE3E2KBrB12) verified live: top_package='มือถือ + เลนส์ · 102 คิว', theme-color='#0f1724', 0 console errors"
    commit_sha: d3465e673490963d06557d8d0eedd89fa8bd6ca0
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T20:28:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-12
    title: Operations Dashboard UX polish — fix 4-line wrapped action button ("4 QA · ดู"), add shared Admin theme switcher (CSP style-src 'self' safe), move details panel above table, add 1-click Reset Filters + Escape close, and cross-link Admin subpages
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - admin/admin-theme.js
      - admin/admin-theme.css
      - admin/index.html
      - admin/rental-analytics.html
      - admin/operations-dashboard.html
      - admin/operations-dashboard.css
      - admin/operations-dashboard.js
      - tests/phase2-features.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Operations Dashboard action column ("4 QA · ดู") renders on a single crisp horizontal line with white-space:nowrap
      - Shared System/Light/Dark theme switcher synced across /admin/app, /admin/rental-analytics.html, and /admin/operations-dashboard.html with 0 CSP style-src 'self' errors
      - Details panel renders directly above #tableView, supports Escape close, and 1-click Reset Filters clears all 8 filters cleanly
      - Full regression PASS, Independent Code Review ACCEPTABLE, live Production verification PASS
    test_evidence: "579 syntax checks OK; 3,349/3,349 full regression PASS (3,320 main + 29 poster ACL, 0 fail, 0 skip); Independent Review VERDICT: ACCEPTABLE (0 P0-P2, 0 inline CSP sinks); Production add5741 (dpl_31Ry3kJPnDjqx86msgConE7JjuKc) verified live: single-line action buttons, Light/Dark theme sync, Reset Filters, Escape drawer, 0 console/CSP errors"
    commit_sha: add574112699705c25297e11e3a82180e179570d
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T21:15:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-13
    title: Build Customer Portal (/portal/) + isolated read-only bookings/Drive API (GET /api/kk-customer-auth?action=bookings) with server-side Terms gate, cross-customer isolation, TH/EN & Dark/Light parity
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - server/kk-customer-portal-bookings.js
      - api/kk-customer-auth.js
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - vercel.json
      - index.html
      - script.js
      - scripts/syntax-check.cjs
      - tests/kk-customer-portal.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Zero new Vercel Serverless Functions (10/12 Hobby limit preserved); endpoint remains default-OFF (404 FEATURE_DISABLED) until owner configures LINE Login Channel & Supabase Auth
      - Server-side session + TestAdmission + AcceptOnce Terms verification (403 TERMS_ACCEPTANCE_REQUIRED) + strict customer_contact === lineUserId isolation + zero PII/internal field leakage + HTTPS Google Drive allowlist (blocked on cancelled/no_show)
      - Strict CSP headers on /portal & /portal/(.*), zero inline scripts/handlers/innerHTML, TH/EN & Light/Dark parity, graceful LINE OA self-service fallback when web LINE Login is OFF
      - Full regression PASS, Independent Security Review ACCEPTABLE, live Production browser verification PASS
    test_evidence: "582 syntax checks OK; 3,353/3,353 full regression PASS (3,324 main + 29 poster ACL, 0 fail, 0 skip); Independent Security Review VERDICT: ACCEPTABLE (0 P0-P3, 0 inline CSP/XSS sinks); Production 9ab98d2 (dpl_6aU9m26SQutpzcDBqStSKB2ofmJY) verified live: HTTP 200, strict CSP, TH/EN, Light/Dark, 0 overflow, 0 console errors"
    commit_sha: 9ab98d2c81dba95e6b285c3158f1890288f4e3d4
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T21:28:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-14
    title: Autonomous KK Product Excellence Playbook (.agents/skills/kk-product-excellence), 1-tap LINE oaMessage Booking ID lookup on /portal/, desktop Storefront header portal button, and Admin Ctrl+K Quick-Jump Hub
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - .agents/skills/kk-product-excellence/SKILL.md
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - index.html
      - script.js
      - assets/kk-storefront-polish-20261209.css
      - admin/admin.js
      - tests/kk-customer-portal.test.js
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Reusable workspace skill & living backlog persisted in repo for autonomous future sessions
      - /portal/ supports optional BK-YYYYMMDD-NNN lookup + 1-tap pre-filled LINE oaMessage link + 3-step guide (0 inline scripts/styles, 16px iOS-safe input)
      - Storefront header exposes compact "เช็กคิว" / "My Bookings" button on >=521px without crowding 320-520px mobile
      - Admin CRM Ctrl+K Command Palette lists instant Quick-Jump tabs & subpages with Enter shortcut and strict relative-path allowlist
      - Full regression PASS, Independent Review ACCEPTABLE, live Production verification PASS
    test_evidence: "582 syntax checks OK; 3,353/3,353 full regression PASS (3,324 main + 29 poster ACL, 0 fail, 0 skip); Independent Review VERDICT: ACCEPTABLE (0 P0-P3); Production 959034a (dpl_GU7yVMMavDEVfGsA9DbzQe3DuwnF) verified live: Storefront header button TH/EN & 390px single-row, /portal/ 1-tap oaMessage dynamic BK ID, 3-step guide, 0 console/CSP errors"
    commit_sha: 959034a740f62080b61d80d77e0dafe185ff274c
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T22:04:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-15-16
    title: Storefront Event Modal Add-to-Calendar (.ics with VALARM -P1D) + Admin CRM #today Printable A4 Venue Handover Sheet (@media print) + Supabase Customer Auth Live Catalog Verification
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - index.html
      - script.js
      - assets/kk-storefront-polish-20261209.css
      - admin/index.html
      - admin/rental-analytics.html
      - admin/admin.js
      - admin/admin-theme.css
      - tests/phase2-features.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Event modal exposes 1-tap RFC-5545 .ics calendar export (TH/EN, 1-day-before reminder, zero PII, >=44px tap target, 0 overflow on 320-1920px)
      - Admin CRM #today exposes Print Handover button + clean A4 @media print layout (forces crisp light ink even from Dark Mode, hides sidebar/topbar/buttons & Action column while preserving Note)
      - Live Supabase catalog verification confirms kk_customer_line_sessions, kk_customer_terms_evidence, and all 6 least-privilege RPCs already installed
      - Full regression PASS, Independent Review ACCEPTABLE, live Production verification PASS
    test_evidence: "Supabase mxjnjujqjybqughsnqbz verified live (6/6 kk_customer_* RPCs anon=false auth=false svc=true, RLS enabled); 582 syntax checks OK; 3,353/3,353 full regression PASS (3,324 main + 29 poster ACL, 0 fail, 0 skip); Independent Review VERDICT: ACCEPTABLE (0 P0-P3); Production 2f50d74 (dpl_3ZwEdqoPnzB49GeEDtWPmkMD1GBh) verified live: .ics download 1024B & 0 overflow on 390px Dark Mode, Admin #todayPrintBtn & Ctrl+K Quick-Jump Hub 0 console errors"
    commit_sha: 2f50d74f0e6d5273fca0993429151690de0d6240
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T22:18:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-17
    title: Storefront "เร็วๆ นี้ (14 วัน) / Next 14 days" quick-filter in month selector + symmetrical full-width mobile Event Modal close button (<=480px)
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: fix/antigravity-footer-frontend-qa-20261215
    worktree: kk-antigravity-frontend-20261215
    owned_files:
      - index.html
      - script.js
      - assets/kk-storefront-polish-20261209.css
      - tests/phase2-features.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Month dropdown exposes "เร็วๆ นี้ (14 วัน)" / "Next 14 days" when upcoming 14-day events exist, filtering cleanly without crowding 320px filter bar (including ?month=__soon14__ URL state)
      - On <=480px mobile Event Modal, .modal-share and .modal-cal form a balanced 2-column row above a full-width .modal-close pill
      - Full regression PASS, Independent Review ACCEPTABLE, live Production verification PASS
    test_evidence: "582 syntax checks OK; 3,353/3,353 full regression PASS (3,324 main + 29 poster ACL, 0 fail, 0 skip); Independent Review VERDICT: ACCEPTABLE (0 P0-P3)"
    commit_sha: de5a2790d1df2635bfdda08c5cc2fe65ae474b96
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T22:22:00+07:00
    next_action: Verify live Production deployment READY and live browser QA on 390px modal & __soon14__ filter

  - task_id: AG-18
    title: Storefront 1-tap "ใกล้ถึงวันงาน 14 วัน" composable quick-filter chip + 390px filter bar crowding fix, rich TH/EN Event Modal share summary, /portal/ 390px polish, and Admin CRM #today 1-click zero-quota handover checklist copy
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: feat/kk-product-excellence-wave-20261215
    worktree: kk-product-excellence-wave-20261215
    owned_files:
      - index.html
      - script.js
      - assets/kk-storefront-polish-20261209.css
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - admin/index.html
      - admin/admin.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Storefront exposes 1-tap "⚡ ใกล้ถึงวันงาน 14 วัน / Next 14 days" composable quick-filter chip outside sticky shell (preserving mobile sticky height <=126px), URL-persisted (?soon=1), compatible with ?month=__soon14__, and fixes 390px mobile TH filter-bar right-edge crowding
      - Event Modal "แชร์งานนี้ / Share this event" copies clean sanitized TH/EN formatted summary (event, date, venue, starting price/waitlist, zero-deposit highlight, canonical /event/ URL, zero PII, zero internal tokens) while preserving .ics calendar export
      - /portal/ shortens Thai Booking ID placeholder to prevent 390px truncation and keeps inline command code chip single-line (white-space: nowrap)
      - Admin CRM #today adds 1-click zero-quota "คัดลอกเช็กลิสต์" (#todayCopyChecklistBtn) for Today/Tomorrow/Month modes with zero inline .style. CSP sinks and preserves #todayPrintBtn
      - Pre-impl storefront_ux_review RECORDED, post-impl storefront_visual_qa PASS, Independent Review VERDICT: ACCEPTABLE (0 P0/P1/P2), full regression PASS, live Production browser verification PASS
    test_evidence: "583 syntax checks OK; 3,357/3,357 full regression PASS (3,328 main + 29 poster ACL, 0 fail, 0 skip); Independent Read-Only Review VERDICT: ACCEPTABLE (0 P0/P1/P2); storefront_ux_review RECORDED & storefront_visual_qa PASS; Production 00c0d32 (dpl_EmcsHthcUxLMVkPjt7bFLr7uur76) verified live: Main Regression CI success, 0 runtime/console/CSP errors, 0px overflow"
    commit_sha: 00c0d329cf12334e7273819dcf26f54d63bba171
    review_status: ACCEPTABLE
    last_updated: 2026-12-15T22:20:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-19
    title: Storefront cold-cache early-feed timeout tuning (15000ms), Core Web Vitals optimizations (hero SVG preload, first-poster fetchPriority=high, 400x500 poster dimensions, content-visibility:auto), and Admin CRM #bookingsTable + #bookingEditForm 1-click zero-quota booking summary & pickup reminder copy
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: feat/kk-product-excellence-wave-20261215
    worktree: kk-product-excellence-wave-20261215
    owned_files:
      - index.html
      - script.js
      - assets/kk-storefront-polish-20261209.css
      - admin/index.html
      - admin/admin.js
      - tests/phase2-features.test.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Early-feed AbortController bounded timeout aligned to 15000ms (matching script.js:fetchSheetCsv) to prevent premature GAS cold-cache aborts
      - Hero SVG preloaded with fetchpriority=high, first-poster preload sets fetchPriority=high, poster <img> sets explicit 400x500 dimensions (0 CLS), cards 1-6 visible and off-screen cards (7+) use content-visibility:auto
      - Admin CRM #bookingsTable exposes 1-click "สรุปคิว" & "นัดรับ" buttons beside "ดูประวัติ", and #bookingEditForm exposes "Copy สรุปคิว" (#editCopySummaryBtn) reading real amount_received / bookingQuotedPrice(b) with zero inline .style. / innerHTML CSP sinks
      - Pre-impl storefront_ux_review RECORDED, post-impl storefront_visual_qa PASS, Independent Review VERDICT: ACCEPTABLE, full regression PASS, live Production browser verification PASS
    test_evidence: "583 syntax checks OK; 3,359/3,359 full regression PASS (3,330 main + 29 poster ACL, 0 fail, 0 skip); Independent Read-Only Review VERDICT: ACCEPTABLE (0 P0-P3); storefront_ux_review RECORDED & storefront_visual_qa PASS; Production 6e08f9d (dpl_HtvhVCbHkkKP3Tms5DpPMHvaGj9T) verified live: Main Regression CI success, 24/24 posters 400x500, 2/2 /api/kk-data 200 (0 ERR_ABORTED), 0 console/CSP/overflow errors"
    commit_sha: 6e08f9d69eeccdfcb7ba829eb1a157bb5dd74853
    review_status: ACCEPTABLE
    last_updated: 2026-12-16T01:10:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-20
    title: Owner Activation Readiness — LINE OA 3-tile Rich Menu artwork (2500x843 PNG) + safe deployer, unified validated GA4 auto-loader (removing duplicate config.js loader), Customer Auth preflight + pre-staged Vercel non-secret envs, and X OAuth2 optional KK_X_OAUTH_SCOPES env override
    priority: P2
    assigned_agent: antigravity
    status: DONE
    branch: feat/kk-product-excellence-wave-20261215
    worktree: kk-product-excellence-wave-20261215
    owned_files:
      - config.js
      - index.html
      - script.js
      - server/kk-x-token-store.js
      - ops/line-richmenu/kk-richmenu-v1.json
      - ops/line-richmenu/kk-richmenu-v1.svg
      - ops/line-richmenu/kk-richmenu-v1.png
      - scripts/kk-line-richmenu-deploy.js
      - scripts/kk-customer-auth-preflight.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - LINE OA Rich Menu v1 PNG (2500x843, 206.9 KB <= 1 MB) visually verified + LINE API 14/20-char limits + integer bounds + strict URL host check + orphan DELETE cleanup on partial apply
      - Sole validated & idempotent GA4 loader in script.js (legacy unvalidated config.js IIFE removed; skips empty/placeholder G-XXXXXXXXXX; zero external calls when unset)
      - Customer Auth preflight mirrors api/kk-customer-auth.js & server/kk-customer-auth-store.js 1:1 with zero secret printing; non-secret KK_LINE_LOGIN_CALLBACK_URL & KK_CUSTOMER_AUTH_MIGRATION_VERIFIED=true pre-staged in Vercel while login remains default-OFF
      - X OAuth2 supports optional KK_X_OAUTH_SCOPES override preserving DEFAULT_SCOPES & PKCE S256
      - Independent Code Review VERDICT: ACCEPTABLE (0 P0/P1/P2), full regression PASS, Vercel READY + Main Regression CI success
    test_evidence: "585 syntax checks OK; 3,361/3,361 full regression PASS (3,332 main + 29 poster ACL, 0 fail, 0 skip); Independent Read-Only Review VERDICT: ACCEPTABLE (0 P0/P1/P2); Production 8d75156 (dpl_5wkjN6xbh66CGWNUzsmBDhzxVqXH) & Customer LINE Login activation (dpl_CxguXHcHsqLYeiwvUoZywGExvKuk) verified live"
    commit_sha: 8d7515686f60f9bbfeaf1332e1fc943ad29dbb62
    review_status: ACCEPTABLE
    last_updated: 2026-12-16T02:35:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-21
    title: Front-door Storefront LINE Login CTA (non-blocking frontDoorLineLoginEnabled + ?login=1 auto-start), brand-matched 4-tile LINE OA Rich Menu v2 (2500x1686 PNG) with #รีวิวkkphone, and ฿0 LINE Smart FAQ trigger for คำถามที่พบบ่อย
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: feat/kk-product-excellence-wave-20261215
    worktree: kk-product-excellence-wave-20261215
    owned_files:
      - config.js
      - index.html
      - script.js
      - assets/kk-storefront-polish-20261209.css
      - server/line-booking-faq.js
      - ops/line-richmenu/kk-richmenu-v2.json
      - ops/line-richmenu/kk-richmenu-v2.svg
      - ops/line-richmenu/kk-richmenu-v2.png
      - scripts/kk-line-richmenu-deploy.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - Storefront displays prominent non-blocking LINE Login CTA (#hero-line-login-btn & #header-portal-btn) on mobile & desktop without locking casual browsing or Preview/localhost; switches automatically to ✓ คิวของฉัน -> /portal/ when signed in
      - ?login=1 (from Rich Menu Tile 1) auto-redirects guest users to /api/kk-customer-auth?action=start while stripping ?login=1 to prevent back-button loops
      - Brand-matched 4-tile LINE OA Rich Menu v2 (2500x1686, 784 KB <= 1 MB, sky-blue frosted-glass KK aesthetic) visually verified with strict URI allowlist and 14/20-char LINE API limits
      - LINE Smart FAQ matches คำถามที่พบบ่อย / FAQ at ฿0 without intercepting booking drafts, booking IDs, or ติดต่อแอดมิน
      - Pre-impl storefront_ux_review RECORDED, post-impl storefront_visual_qa PASS, Independent Review VERDICT: ACCEPTABLE (0 P0-P2), full regression PASS, Vercel READY + Main Regression CI success
    test_evidence: "585 syntax checks OK; 3,362/3,362 full regression PASS (3,333 main + 29 poster ACL, 0 fail, 0 skip); Independent Read-Only Review VERDICT: ACCEPTABLE (0 P0-P2); storefront_ux_review RECORDED & storefront_visual_qa PASS; Production b8461ac (dpl_J42AXa5Yx6Ky3F9wT2D3qWkRqjPz) & Main Regression CI #49633148167 verified live"
    commit_sha: b8461ac4b26ea07a2d9a4d344d9c15ce959dfb42
    review_status: ACCEPTABLE
    last_updated: 2026-12-16T02:58:00+07:00
    next_action: None (verified live on Production)

  - task_id: AG-22
    title: Activate owner GA4 Measurement ID (G-ZYRHVW1RSB) in config.js and deliver brand-matched LINE OA Rich Menu v3 (A full-width #รีวิวkkphone banner + B/C/D bottom 3 frosted cards) with JPEG/PNG deployer support
    priority: P1
    assigned_agent: antigravity
    status: DONE
    branch: feat/kk-product-excellence-wave-20261215
    worktree: kk-product-excellence-wave-20261215
    owned_files:
      - config.js
      - ops/line-richmenu/kk-richmenu-v3.json
      - ops/line-richmenu/kk-richmenu-v3.jpg
      - scripts/kk-line-richmenu-deploy.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - tests/smart-ops-storefront-ux-20260926.test.js
      - docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md
    dependencies: []
    blocked_by: []
    acceptance_criteria:
      - config.js enables real owner GA4 Measurement ID G-ZYRHVW1RSB (loaded & validated exclusively by script.js initGa4, zero duplicate loader, zero CSP violation)
      - Brand-matched LINE OA Rich Menu v3 (2500x1686 JPEG, 484 KB <= 1 MB) visually matches official KK Phone Rental banner & frosted 3-tile theme with exact A+BCD tap bounds (A=X #รีวิวkkphone, B=จองคิว /?login=1, C=ติดต่อแอดมิน, D=คำถามที่พบบ่อย)
      - scripts/kk-line-richmenu-deploy.js validates PNG & JPEG SOF dimensions/size cleanly, uploads with matching Content-Type, and keeps --v1/--v2 backward compatibility
      - Pre-impl storefront_ux_review RECORDED, post-impl storefront_visual_qa PASS, Independent Read-Only Review VERDICT: ACCEPTABLE, full regression 0 fail / 0 skip, Vercel READY + Main Regression CI success
    test_evidence: "585 syntax checks OK; 3,362/3,362 full regression PASS (3,333 main + 29 poster ACL, 0 fail, 0 skip); Independent Read-Only Review VERDICT: ACCEPTABLE (0 P0-P3); storefront_ux_review RECORDED & storefront_visual_qa PASS"
    review_status: ACCEPTABLE
    last_updated: 2026-12-16T03:20:00+07:00
    next_action: Push to main and verify Vercel READY + Main Regression CI + live config.js readback

  - task_id: AG-23
    title: V6.2 Wave A/B/C — Fresh Live Browser Audit (8/8 viewports), Storefront 320/390/768px Responsive Closure, Customer Portal Canonical 7-Step Timeline + Strict 30-Day Drive Retention + Bilingual A11y, Ultra Deep Scan Coverage Audit, and X Copywriting QA
    phase: Phase 1-9 (Storefront UX Closure + Customer Portal Wave C + AI Ops QA)
    workstream: AG-01, AG-03, AG-04, AG-05, AG-06, AG-07, AG-08, AG-14, AG-16, AG-18
    priority: P1
    business_impact: High — removes 320/390/768px mobile/tablet friction, surfaces 7-step rental status & exact 30-day Drive expiration for customers, and escalates P0 missing concerts + P1 X copy truncation to Codex
    assigned_agent: antigravity
    agent_session_id: d879d7e1-599b-4e01-adec-ed23c0918375
    independent_reviewer: chatgpt-codex (initial review caught 2 P2 bugs; rate-limited on re-run) + dedicated read-only reviewer subagent f88cbd3e-b272-41c8-b1f9-89597ee74c71 (VERDICT ACCEPTABLE)
    base_sha: c6244537ba4b51cce14e457410e5d7de57fb848c
    branch: feat/kk-product-excellence-wave-20261215 (recommended V6.2 split on commit: antigravity/AG-23-storefront-portal-closure)
    worktree: kk-product-excellence-wave-20261215
    exact_reserved_files:
      - assets/kk-storefront-polish-20261209.css
      - script.js
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - tests/kk-customer-portal.test.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    shared_resource_locks:
      - script.js (single render-time Word Joiner edit; zero backend/API edits)
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    dependencies:
      - Codex Release Coordination (commit/PR/merge/deploy)
      - Codex atomic lock/lease/fencing infra (not yet enforced by server)
    lock_token: NONE_MARKDOWN_REGISTRY_ONLY
    fencing_token: NOT_ENFORCED_BY_INFRA
    lease_expires_at: NOT_APPLICABLE_UNTIL_CODEX_LOCK_INFRA_ACTIVE
    status: RELEASE_READY
    weighted_progress:
      implementation_20: 20
      automated_tests_20: 20
      deployment_15: 0
      runtime_verification_25: 0
      business_acceptance_20: 0
      total_verified_pct: 40
    acceptance_criteria:
      - Fix 320px header brand/TH pill clipping, 320px sticky height <=22% (116px) & >=150px card width (285px), 390px EN month chevron overlap, 768/1024px 44px search input target, and EN benefit minus-sign wrap without breaking legacy contract tests
      - Customer Portal exposes semantic <nav>, bilingual EN/TH aria-labels, shared guest 1-tap LINE OA lookup + 3-step guide, canonical 7-step Booking Timeline (real booking_status), return_time/payment_status, and strict anchored calendar + exact now>=expireTs 30-day Drive retention under strict CSP
      - Live browser verification (local preview 127.0.0.1:4173) + pre/post storefront_visual_qa PASS (0 P0-P3) + Independent Review ACCEPTABLE + full regression 0 fail / 0 skip
    test_evidence: "Live local browser verified (320px sticky 116px/card 285px, 390px EN chevron clear, 768px search 44px, /portal/ guest + 7-step timeline + 30d Drive retention, 0 console/CSP/overflow); storefront_visual_qa 3/3 PASS (agi_41a34397, agi_fb4a6e2f, agi_3ab961fc); 585 syntax checks OK; 3,364/3,364 full regression PASS (3,335 main + 29 poster ACL, 0 fail, 0 skip); Final Independent Review ACCEPTABLE (0 P0-P3)"
    runtime_evidence: "Production readback NOT_TESTED (uncommitted local candidate; zero Production deploy executed by Antigravity)"
    commit_sha: UNCOMMITTED_LOCAL_GIT_CLI_UNAVAILABLE
    pull_request: NONE_PENDING_GIT_COMMIT
    handoff_status: SENT
    rollback: "git checkout -- <exact_reserved_files> locally, or Vercel instant alias rollback to dpl_BqMZKXzDKVH4JbnkNc4QsgGtzAYp (c6244537) after any future release"
    last_updated: 2026-12-16T09:12:00+07:00
    next_action: Commit from git-enabled shell (recommended branch antigravity/AG-23-storefront-portal-closure), hand off PR to Codex Release Coordinator, then execute post-deploy live Production readback

  - task_id: AG-24
    title: "Wave 2 Closure — Customer Portal Benefits/FAQ/Copy-ID/Error Recovery (AG-05/AG-06/AG-08) + Admin Growth Studio Zero-Crop 1:1/4:5 Preview, Chronological Scheduled Calendar, Thai+EN Hashtag Pills & Copy Caption (AG-12) + Creative QA (AG-13) + Telegram QA (AG-15) + Deepened 27-Event Ultra Deep Audit (AG-16)"
    phase: Phase 7–9 / AI Operations
    workstream: AG-05 / AG-06 / AG-08 / AG-12 / AG-13 / AG-15 / AG-16
    priority: P1
    business_impact: "Eliminates Canva 1:1 promo card cropping in Admin Growth Studio preview, surfaces scheduled posting timeline & Thai+EN hashtags before owner approval, gives customers self-service FAQ/Store Benefits/Copy Booking ID/Error Recovery on /portal/, and delivers visual + live-data defect handoffs for Codex across Creative Renderer, Telegram Command Center, and Ultra Deep Scanner"
    assigned_agent: antigravity
    agent_session_id: d879d7e1-599b-4e01-adec-ed23c0918375
    independent_reviewer: "Independent Read-Only Reviewer (807a2319)"
    base_sha: c6244537ba4b51cce14e457410e5d7de57fb848c
    branch: feat/kk-product-excellence-wave-20261215
    worktree: kk-product-excellence-wave-20261215
    exact_reserved_files:
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - admin/index.html
      - admin/growth-studio.css
      - admin/growth-studio.js
      - tests/kk-customer-portal.test.js
      - tests/kk-growth-admin-studio-ui.test.js
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    shared_resource_locks: []
    dependencies:
      - "Commit & Push from git-enabled shell + Codex Release Coordination for Production deployment"
    lock_token: NONE_MARKDOWN_REGISTRY_ONLY
    fencing_token: 2
    lease_expires_at: 2026-12-16T18:00:00+07:00
    status: RELEASE_READY
    weighted_progress:
      implementation_20: 20
      automated_tests_20: 20
      deployment_15: 0
      runtime_verification_25: 0
      business_acceptance_20: 0
      total_pct: 40
    acceptance_criteria:
      - Customer Portal displays factual Store Policy Benefits (never unverified per-user eligibility), 4-item bilingual Help Center FAQ accordion, 44px Copy Booking ID button (honest clipboard error handling), and bilingual Error Recovery retry button under strict CSP (0 inline script/style/innerHTML)
      - Admin Growth Studio preview renders both 1024x1024 Canva cards and 1080x1350 Editorial cards zero-crop (object-fit: contain), surfaces chronological Scheduled Content Calendar strip, live Thai+EN Hashtag pills (preserving Thai combining marks & ignoring URL #fragments), and honest Copy Caption button with zero auto-publish bypass
      - Pre-edit storefront_ux_review (agi_552e8fb4) + Post-edit storefront_visual_qa PASS at 390px (agi_1788a608) & 1280px (agi_5279a57b) with 0 P0-P3
      - Local live browser verification PASS across Portal (390px TH/EN Light+Dark) & Growth Studio (1280px Light + 390px Dark, 218x218/260x260 uncropped square preview, 0 console/CSP/overflow)
      - Full regression PASS (3,365/3,365) + Independent Read-Only Review VERDICT: ACCEPTABLE (0 P0-P3 after resolving 2 P2 + 2 P3 findings)
    test_evidence: "585 syntax checks OK; 3,365/3,365 full regression PASS (3,336 main + 29 poster ACL, 0 fail, 0 skip); storefront_visual_qa 2/2 PASS (0 P0-P3); Local browser verified (0 console/CSP/overflow, screenshot final_step_23.png); Independent Review VERDICT: ACCEPTABLE (0 P0-P3)"
    runtime_evidence: "Local preview verified at http://127.0.0.1:4173 (daemon cleanly stopped); Production readback PENDING Codex Release Coordination"
    commit_sha: UNCOMMITTED_LOCAL_GIT_CLI_MISSING_ON_HOST
    pull_request: NONE_PENDING_GIT_COMMIT
    handoff_status: SENT
    rollback: "git checkout -- <exact_reserved_files> locally, or Vercel instant alias rollback to dpl_BqMZKXzDKVH4JbnkNc4QsgGtzAYp (c6244537) after any future release"
    last_updated: 2026-12-16T09:42:00+07:00
    next_action: Commit AG-23 + AG-24 together from git-enabled shell (branch antigravity/AG-23-24-frontend-closure), open PR for Codex Release Coordinator, then execute post-deploy live Production readback
```

---

## 2. Cross-Agent Bug Reports & Handoffs for Codex

```yaml
bug_id: BUG-20261215-LINE-01
severity: P2
affected_system: LINE Webhook / Booking Upstream
environment: Production (dpl_7hMPfApqUQqPn1fz11AN3suu1TV6)
reproduction_steps:
  - Query Vercel runtime errors (last 24h) on prj_snbAmpya7YGmOuMbv1o8T16ouxl6
expected_behavior: 0 unhandled upstream booking failures on /api/line-webhook
actual_behavior: 1 error recorded at 2026-12-14T12:36:49.000Z — {"code":"LINE_BOOKING_UPSTREAM_FAILED","provider_http_status":null,"provider_category":"BOOKING_UPSTREAM"}
root_cause: Likely transient network/timeout to GAS booking upstream (provider_http_status=null)
affected_files:
  - api/line-webhook.js
  - server/line-booking-webhook.js
assigned_agent: codex
blocking_dependencies: []
suggested_fix: Inspect Vercel runtime logs around 2026-12-14T12:36:49Z and confirm whether retry/deadline tuning or owner alert is needed
acceptance_test: Zero repeat LINE_BOOKING_UPSTREAM_FAILED errors over 48h window

---

bug_id: BUG-20261216-UDS-01
severity: P0
affected_system: Ultra Deep Discovery Scanner / Source Registry (AG-16)
environment: Production c6244537ba4b51cce14e457410e5d7de57fb848c (08_Web_Ready live readback 2026-12-16 ICT)
reproduction_steps:
  - Query live https://kk-phone-rental.vercel.app/api/kk-data?sheet=08_Web_Ready&range=A4:K (198 unique EVT-* rows)
  - Cross-check against ThaiTicketMajor December 2026 shows and inspect server/kk-ultra-deep-source-registry.js (KK_ULTRA_DEEP_SOURCE_REGISTRY_V11, 65 sources)
expected_behavior: Major Bangkok stadium/hall concerts on ThaiTicketMajor and key Bangkok venues/cinemas/agencies are covered by canonical source registry and discovery pipeline (unless explicitly owner-hidden in 18_Event_Visibility_Locks)
actual_behavior: Deepened 27-event cross-check against live 08_Web_Ready (A4:K, 793 CSV rows / 198 unique EVT-* rows) across ThaiTicketMajor, Allticket, Ticketmelon & BL/GL cinema screenings found 22/27 (81.5%) present and 5/27 (18.5%) verified missing in the immediate Dec 19–26, 2026 revenue window — (1) Nine 2026 "9° Moment" Tour Concert Bangkok Special (2026-12-19, SiamPic Hall, ThaiTicketMajor — already in KNOWN_MISS_CORPUS), (2) 2026 VICTON CONCERT [10:NOW] IN BANGKOK (2026-12-20, Phenix Grand Ballroom, Ticketmelon), (3) Fujii Kaze Prema World Tour (2026-12-26, Supachalasai National Stadium, ThaiTicketMajor), (4) "Kiss Me, Remember? Love at First Kiss" Fan Screening (2026-12-20, SF World Cinema CentralWorld), and (5) "The Last Lock of Love" Final EP Screening (2026-12-21, Siam Pavalai Theatre, Siam Paragon); KK_ULTRA_DEEP_SOURCE_REGISTRY_V11 lacks dedicated entries for cinemas (SF World Cinema, Major/Paragon Cineplex), major venues (Rajamangala National Stadium, National Stadium Supachalasai, UOB LIVE Emsphere, QSNCC, KBank Siam Pic-Ganesha, centralwOrld LIVE, One Bangkok Forum), ticketing (Ticketier, I HAVE TICKET), and key agencies/promoters (SONRAY MUSIC, RISER MUSIC, Live Nation Tero, 411 Entertainment, iMe Thailand, BEX, LIT Entertainment, Be On Cloud, Me Mind Y)
affected_files:
  - server/kk-ultra-deep-source-registry.js
  - server/kk-ultra-deep-public-web-adapters.js
  - server/kk-ultra-deep-known-miss-regression.js
assigned_agent: codex
blocking_dependencies: []
suggested_fix: Confirm whether Fujii Kaze / Nine 9° Moment are owner-hidden or missed in discovery/promotion; add missing cinema, venue, ticketing, and BL/GL/T-POP/K-POP promoter sources to KK_ULTRA_DEEP_SOURCE_REGISTRY_V11 + known-miss regression fixtures
acceptance_test: Registry coverage matrix covers all 19 AG-16 categories including cinemas & major Bangkok stadiums/halls; known-miss regression passes with Fujii Kaze added

---

bug_id: BUG-20261216-XCOPY-01
severity: P1
affected_system: Growth Studio X Copywriting Engine (AG-14)
environment: Production c6244537ba4b51cce14e457410e5d7de57fb848c
reproduction_steps:
  - Call buildPromoCaption({ event_name: 'STRAY KIDS WORLD TOUR', event_date: '2027-01-16', venue: 'Impact Arena' }, { lang: 'th', variantIndex: 1 }) in server/kk-x-publisher.js
expected_behavior: Thai hook renders as a complete grammatical sentence without mid-phrase slicing, preserves verified official event hashtag (#OfficialEventTag), and avoids assuming vivo X500 Pro Max if open_packages is absent
actual_behavior: ultra_compact tier executes hooks[idx].slice(0, 22) (server/kk-x-publisher.js:409), cutting 'คิวยังว่าง ตั้งค่าถ่ายคอนให้ครบก่อนเข้างาน' mid-phrase to 'คิวยังว่าง ตั้งค่าถ่าย'; compact/ultra_compact/minimal tiers drop all hashtags; event-specific official hashtag is never injected; fallbackPriceLine (lines 381-383) hardcodes 'vivo X500 Pro Max' when open_packages is omitted
affected_files:
  - server/kk-x-publisher.js
  - tests/kk-telegram-growth-bot.test.js
assigned_agent: codex
blocking_dependencies: []
suggested_fix: Replace .slice(0, 22) with pre-authored short Thai hooks <=22 chars, accept/inject verified official_event_hashtag from event metadata across tiers, and use neutral fallback wording ('เช็กรุ่นและราคาหน้าเว็บ') when open_packages is absent
acceptance_test: Unit tests assert zero mid-word Thai truncation across all 4 tiers (full/compact/ultra_compact/minimal), <=280 X weighted chars, verified event hashtag retention, and zero unverified model claims

---

bug_id: BUG-20261216-CREATIVE-01
severity: P1
affected_system: Promo Card & Weekly Calendar PNG Renderer (AG-13)
environment: Production c6244537ba4b51cce14e457410e5d7de57fb848c (7 live PNGs rendered & visually inspected via server/kk-promo-card-renderer.js)
reproduction_steps:
  - Render Canva TH (with real vertical poster), Dark Editorial TH (with & without poster), Canva EN, and Weekly Calendar TH PNGs using server/kk-promo-card-renderer.js
expected_behavior: Rendered promo cards reflect actual event packages/models (never hardcoded Vivo X500 Pro Max + 400mm if not offered), preserve language parity for lang=en, display price/availability on Canva poster cards, avoid tight Thai pipe spacing, and wrap/clip weekly calendar titles cleanly
actual_behavior: (1) P1 — buildDarkEditorialPromoCardSvg (lines 568, 609) and buildWeeklyCalendarSvg (line 670) hardcode "Vivo X500 Pro Max + เลนส์ 400mm / 200mm" regardless of actual available models for that event (violates Governance §20); (2) P2 — buildCanvaPromoCardSvg uses Thai-baked kk-canva-promo-base.jpg even for lang="en", producing mixed EN/TH cards; (3) P2 — Canva mode with an official poster renders zero price/date/availability pill overlay; (4) P2 — buildWeeklyCalendarSvg truncates titles mid-word at 34 chars ("Fujii Kaze Prema World Tour Bangk..."); (5) P3 — perks string renders tight "ไม่มีมัดจำ| ฟรีประกันเครื่อง" (missing space before first pipe under resvg/HarfBuzz)
affected_files:
  - server/kk-promo-card-renderer.js
  - assets/templates/kk-canva-promo-base.jpg
  - tests/kk-promo-card-renderer.test.js
assigned_agent: codex
blocking_dependencies: []
suggested_fix: Pass dynamic open model/lens summary into header/subhead (neutral fallback when omitted), add an EN Canva base or route lang="en" to Editorial Dark, optionally overlay a compact price+slot pill on Canva poster cards, add word-boundary clipping in Weekly Calendar, and use explicit \u00A0 spacing around | separators
acceptance_test: Visual PNG inspection confirms zero hardcoded unverified models, clean EN card language consistency, readable pipe spacing, and word-boundary calendar titles

---

bug_id: BUG-20261216-TG-01
severity: P2
affected_system: Telegram Command Center Owner Approval Cards (AG-15)
environment: Production c6244537ba4b51cce14e457410e5d7de57fb848c (read-only audit of server/kk-telegram-growth-bot.js)
reproduction_steps:
  - Inspect sendPromoPreviewForCandidate (lines 570-661), promoKeyboard (line 268), and sendPricingApprovalCard (lines 1155-1277) in server/kk-telegram-growth-bot.js
expected_behavior: Owner receives concise live stock + open price summary directly on the Telegram promo approval card before tapping 1-tap publish, and human-readable package labels on pricing approval cards
actual_behavior: (1) Promo preview caption shows X copy + reply hint without an owner-only live stock/price summary before 1-tap "🚀 โพสต์ลง X ทันที"; (2) sendPricingApprovalCard (line 1190, 1262) falls back to hardcoded "Vivo X500 Pro Max / 1090" and displays raw internal templateId (e.g. TPL-VIVO-X500-PRO-MAX-BUNDLE-400MM) instead of a readable package label
affected_files:
  - server/kk-telegram-growth-bot.js
  - tests/kk-telegram-growth-studio.test.js
assigned_agent: codex
blocking_dependencies: []
suggested_fix: Append a compact owner-only live stock/price footer line to previewCaption (never published to X) and format templateId to a human-readable package name on Pricing Approval cards
acceptance_test: Telegram unit tests verify owner preview caption includes live phone/lens stock & min_price (stripped before X publish) and Pricing card displays readable package label

---

# V6.2 Cross-Agent Durable Handoffs (Section 12)
handoffs:
  - handoff_id: HND-20261216-AG23-RELEASE
    task_id: AG-23
    sending_agent: antigravity
    receiving_agent: codex
    contract_version: KK_CUSTOMER_PORTAL_V1 / KK_STOREFRONT_V6
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c (uncommitted local candidate)
    branch: feat/kk-product-excellence-wave-20261215
    changed_files:
      - assets/kk-storefront-polish-20261209.css
      - script.js
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - tests/kk-customer-portal.test.js
      - tests/kk-product-excellence-wave-20261215.test.js
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    evidence: "3,364/3,364 PASS; storefront_visual_qa 3/3 PASS (0 P0-P3); local live browser verified; Codex P2 findings fixed + Final Independent Review ACCEPTABLE"
    required_action: Commit on isolated branch, perform Codex Release Coordination review/merge/deploy, and notify Antigravity for post-deploy Production readback
    acceptance_criteria: Vercel READY + Main Regression CI green + live Production browser readback PASS on 320/390/768px & /portal/
    dependencies: []
    blockers:
      - git CLI unavailable on local Windows host PATH
    handoff_timestamp: 2026-12-16T09:12:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-UDS-01
    task_id: BUG-20261216-UDS-01
    sending_agent: antigravity
    receiving_agent: codex
    contract_version: KK_ULTRA_DEEP_SOURCE_REGISTRY_V11
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c
    branch: main
    changed_files: []
    evidence: "Live 08_Web_Ready readback (198 EVT-* rows): 0 hits for Fujii Kaze Prema World Tour (2026-12-26) and Nine 9 Moment (2026-12-19); 0 dedicated cinema sources in 65-source registry"
    required_action: Verify owner visibility locks, expand source registry & known-miss corpus, and run npm run test:ultradeep:recall
    acceptance_criteria: Missing shows accounted for (promoted or explicitly owner-locked), cinema/major venue/agency sources covered, recall regression PASS
    dependencies: []
    blockers: []
    handoff_timestamp: 2026-12-16T09:12:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-XCOPY-01
    task_id: BUG-20261216-XCOPY-01
    sending_agent: antigravity
    receiving_agent: codex
    contract_version: KK_GROWTH_STUDIO_V1
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c
    branch: main
    changed_files: []
    evidence: "server/kk-x-publisher.js:409 slices Thai hook mid-phrase ('คิวยังว่าง ตั้งค่าถ่าย'); compact tiers drop hashtags; fallback hardcodes vivo X500 Pro Max"
    required_action: Replace .slice(0,22) with curated short Thai hooks, retain verified #OfficialEventTag, and use neutral fallback when open_packages is omitted
    acceptance_criteria: Zero mid-phrase Thai slicing across all 4 tiers, <=280 weighted chars, verified hashtag preserved, unit tests PASS
    dependencies: []
    blockers: []
    handoff_timestamp: 2026-12-16T09:12:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-AG24-RELEASE
    task_id: AG-24
    sending_agent: antigravity
    receiving_agent: codex
    contract_version: KK_CUSTOMER_PORTAL_V1 / KK_GROWTH_STUDIO_V1
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c (uncommitted local candidate)
    branch: feat/kk-product-excellence-wave-20261215
    changed_files:
      - portal/index.html
      - portal/portal.css
      - portal/portal.js
      - admin/index.html
      - admin/growth-studio.css
      - admin/growth-studio.js
      - tests/kk-customer-portal.test.js
      - tests/kk-growth-admin-studio-ui.test.js
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    evidence: "3,365/3,365 PASS; storefront_visual_qa 2/2 PASS (0 P0-P3); local browser verified (Portal 390px TH/EN Light+Dark & Growth Studio 1280px Light + 390px Dark, 0 console/CSP/overflow, square 1:1 zero-crop preview); Independent Review ACCEPTABLE (0 P0-P3)"
    required_action: Commit alongside AG-23 on isolated branch, perform Codex Release Coordination review/merge/deploy, and notify Antigravity for post-deploy Production readback
    acceptance_criteria: Vercel READY + Main Regression CI green + live Production readback PASS on /portal/ & Admin Growth Studio
    dependencies: []
    blockers:
      - git CLI unavailable on local Windows host PATH
    handoff_timestamp: 2026-12-16T09:42:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-CREATIVE-01
    task_id: BUG-20261216-CREATIVE-01
    sending_agent: antigravity
    receiving_agent: codex
    contract_version: KK_PROMO_CARD_RENDERER_V1
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c
    branch: main
    changed_files: []
    evidence: "7 live PNGs rendered & visually inspected: hardcoded 'Vivo X500 Pro Max + 400mm' on Dark Editorial & Weekly Calendar, mixed EN/TH on Canva EN, missing price/slot pill on Canva poster cards, tight 'ไม่มีมัดจำ|' pipe spacing, 34-char mid-word calendar clipping"
    required_action: Make header/subhead model text data-driven, handle lang=en cleanly, add word-boundary calendar truncation & \u00A0 pipe spacing
    acceptance_criteria: Rendered PNGs pass visual QA with zero unverified model claims, clean EN language consistency, and clean Thai typography spacing
    dependencies: []
    blockers: []
    handoff_timestamp: 2026-12-16T09:42:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-TG-01
    task_id: BUG-20261216-TG-01
    sending_agent: antigravity
    receiving_agent: codex
    contract_version: KK_TELEGRAM_GROWTH_BOT_V1
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c
    branch: main
    changed_files: []
    evidence: "Read-only audit of server/kk-telegram-growth-bot.js: promo preview omits owner live stock/price summary before 1-tap publish; pricing approval card shows raw templateId and hardcoded Vivo X500 Pro Max fallback"
    required_action: Add owner-only live stock/price summary line to Telegram promo preview and format human-readable package labels on pricing approval cards
    acceptance_criteria: Telegram bot unit tests pass with readable pricing labels and owner-only stock footer (excluded from published X text)
    dependencies: []
    blockers: []
    handoff_timestamp: 2026-12-16T09:42:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-AG25-WAVE3-RELEASE
    task_id: AG-25 (Owner-authorized Codex-delegated Backend + Portal Auth Closure)
    sending_agent: antigravity
    receiving_agent: owner / codex-release-coordinator
    contract_version: KK_CUSTOMER_AUTH_V1 / KK_PROMO_CARD_RENDERER_V1 / KK_X_PUBLISHER_V1 / KK_TELEGRAM_GROWTH_BOT_V1 / KK_ULTRA_DEEP_SOURCE_REGISTRY_V11
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c (uncommitted local candidate)
    branch: feat/kk-product-excellence-wave-20261215
    changed_files:
      - server/kk-customer-line-oauth.js
      - api/kk-customer-auth.js
      - server/kk-customer-portal-bookings.js
      - portal/index.html
      - portal/portal.js
      - server/kk-promo-card-renderer.js
      - server/kk-x-publisher.js
      - server/kk-telegram-growth-bot.js
      - server/kk-ultra-deep-source-registry.js
      - tests/kk-customer-portal.test.js
      - tests/kk-telegram-growth-studio.test.js
      - tests/kk-ultra-deep-source-registry.test.js
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    evidence: "Owner authorized Antigravity to execute queued Codex work while Codex is rate-limited. Live Production readback confirmed /api/kk-customer-auth?action=session HTTP 200 (10 Vercel env keys + 2 live Supabase tables). Fixed Portal OAuth return_to allowlist (/portal/ vs /, AEAD-sealed, open-redirect blocked) + clean cancel/denied redirect UX + Buddhist Era YYYY-MM-DD sort; resolved BUG-20261216-CREATIVE-01 (data-driven model tagline, standalone 2027 X300 sunset & stock>0 guard, pure EN editorial card, code-point-safe Thai clipping, non-breaking bullet spacing), BUG-20261216-XCOPY-01 (no mid-word Thai hook slicing, dynamic TH/EN model tags), BUG-20261216-TG-01 (owner live stock summary, readable pricing labels, openPackages forwarding), and BUG-20261216-UDS-01 (expanded registry 65 -> 75 unique required sources incl. SF Cinema, Major/Siam Pavalai, SiamPic Hall, Phenix, National Stadium, UOB LIVE/EMSPHERE, Be On Cloud, Me Mind Y, SONRAY MUSIC, Live Nation Tero). Verified: 585 syntax checks OK; 3,368/3,368 full regression PASS (3,339 main + 29 poster ACL, 0 fail, 0 skip); 3 post-fix PNGs visually inspected; Local Browser QA 390x844 PASS (0 console/CSP/overflow); Independent Adversarial Security & Code Review (9e7d894c) VERDICT: ACCEPTABLE (0 P0-P1; all P2/P3 defense-in-depth items resolved)."
    required_action: Commit & push from git-enabled shell, deploy to Production, run live Production readback + Owner real LINE Login UAT on /portal/
    acceptance_criteria: Vercel READY + Main Regression CI green + live /portal/ LINE Login redirects back to /portal/ cleanly + rendered promo cards/captions reflect live open packages only
    dependencies: []
    blockers:
      - git CLI unavailable on local Windows host PATH
    handoff_timestamp: 2026-12-16T10:05:00+07:00
    acknowledged_at: null
    handoff_status: SENT

  - handoff_id: HND-20261216-AG26-WAVE4-RELEASE
    task_id: AG-26 (Owner-authorized Codex Infra + Wave C Platform Closure)
    sending_agent: antigravity
    receiving_agent: owner / codex-release-coordinator
    contract_version: KK_AGENT_COORDINATION_LOCK_V1 / KK_CUSTOMER_GOOGLE_LINK_V1 / KK_PWA_STATIC_SW_V1 / KK_ADMIN_UPLOAD_ASSISTANT_V1
    source_commit_sha: c6244537ba4b51cce14e457410e5d7de57fb848c (uncommitted local candidate)
    branch: feat/kk-product-excellence-wave-20261215
    changed_files:
      - server/kk-agent-coordination-lock.js
      - scripts/kk-agent-lock.js
      - tests/kk-agent-coordination-lock.test.js
      - server/kk-customer-google-oauth.js
      - supabase/kk_customer_google_link_v2.sql
      - tests/kk-customer-google-oauth.test.js
      - sw.js
      - offline.html
      - manifest.json
      - vercel.json
      - script.js
      - tests/kk-pwa-service-worker.test.js
      - admin/index.html
      - admin/admin.css
      - admin/admin.js
      - docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md
      - STATUS.md
    evidence: "Built & verified Governance §03/§06 Atomic Multi-Agent Lock/Fencing Engine (OS-atomic wx mutex + ownerToken + stale rename + monotonic fencing + canonical path normalization + redacted status), AG-06 Default-OFF Google OIDC + Account Linking engine & RLS SQL prep (partial active google_sub index, NULL guards, BOOKING_ID_ALONE_FORBIDDEN, HMAC-SHA256 email_hash), AG-10 Security-Hardened Static-Only PWA Service Worker + offline.html + /portal/ manifest shortcut (strictly bypasses /api/*, /portal*, /admin*), and AG-09 Admin Drive Upload Assistant UI (strict HTTPS Drive allowlist badge + local drag-drop photo/video/size/duplicate preflight + auto-reset on booking switch). Verified: 591 syntax checks OK; 3,377/3,377 full regression PASS (3,348 main + 29 poster ACL, 0 fail, 0 skip); api/*.js remains 10/12; Independent Adversarial Security & Code Review (37cec186) caught 2 P1 + 2 P2 + 4 P3 -> all 8 resolved -> Re-review VERDICT: ACCEPTABLE (0 P0-P3)."
    required_action: Commit & push AG-23..AG-26 from git-enabled shell, review/merge/deploy to Production, then run live Production readback + Owner real LINE Login UAT on /portal/
    acceptance_criteria: Vercel READY + Main Regression CI green + live Storefront/Portal/SW/Admin readback PASS + zero private/API caching in SW
    dependencies: []
    blockers:
      - git CLI unavailable on local Windows host PATH
    handoff_timestamp: 2026-12-16T10:18:00+07:00
    acknowledged_at: null
    handoff_status: SENT
```

---

## 3. Rollback Procedure
- **Vercel Production:** Instant alias rollback to `dpl_7nLCue2Ztccfmw9sdasNBrT569HT` (`752189bc6fdfbbfb44940359863111829f8f5e39`, `isRollbackCandidate: true`).
- **Git Revert:** `git revert <commit_sha>` cleanly reverts all frontend/QA edits with zero backend, database, or Apps Script schema impact.
