# KK Phone Rental — Cross-Agent Handoff Board (`STATUS.md`)

Read before starting; overwrite stale lines at end of every task (keep `< 50` lines).

## Active Workstreams (Updated 2026-12-18 ICT · `฿0` Cost · `10/12` Vercel APIs)

| Task | Owner | Branch/PR | Status | Weighted % | Next Step |
| :--- | :--- | :--- | :--- | :---: | :--- |
| `AG-30` Canonical Drive Folders (Posters + Customer Root) & Telegram Poster Mirror + GAS `apiKey` Fix | Antigravity + Codex Review | `main` (`aeec99f`, PR `#904`) | `DEPLOYED` | 95% | Owner pastes latest `apps-script/Code.gs` -> Deploy new version in Google Sheet |
| `AG-31` Technical Debt Closure & `Main Regression CI` Recovery (Growth Studio 1024-char & Buffer status, 1254×1254 PNG + CSP font test alignment, SW cache bump) | Antigravity | `antigravity/AG-31-tech-debt-closure` | `IN_PROGRESS` | 80% | Complete Independent Review, merge PR, verify `Main Regression CI` green & Prod `READY` |
| PR `#905` Targeted LINE Quota, Legal Font, Queue Date & GViz CI Fixes | Codex | `fix/kk-targeted-safety-20261217` (Draft) | `WAITING_FOR_REVIEW` | 50% | Keep isolated; zero file overlap with `AG-31` |
| Buffer X Live Test Post (`@KK_PhoneRental` via Telegram) | Owner | Production | `WAITING_FOR_OWNER` | 90% | Tap X publish once in Telegram to verify live Buffer delivery |
| Customer Portal Live LINE Login E2E UAT (`/portal/`) | Owner | Production | `WAITING_FOR_OWNER` | 85% | Owner runs 1 live round-trip LINE Login + booking check on `/portal/` |
| LINE OA Rich Menu v3 (`A+BCD`, `484 KB`) | Owner | `manager.line.biz` | `WAITING_FOR_OWNER` | 90% | Upload `ops/line-richmenu/kk-richmenu-v3.jpg` (`ops/line-richmenu/kk-richmenu-v3.json`) |
| Google Login Enablement (`AG-06`, Optional) | Owner + Codex | Production | `WAITING_FOR_OWNER` | 40% | Owner creates Google OAuth Client ID & approves `supabase/kk_customer_google_link_v2.sql` |
| Repo Hygiene: Stale Remote Branches (`825` heads) & Legacy Worktrees (`16`) | Owner + Codex | Repo-wide | `BACKLOG` | 10% | Audit merged/owned branches before any bulk pruning (Governance §07) |

## Codex Phase 1B · 2026-12-18 · local implementation complete · RELEASE HOLD
- Base `main` at `39eb4e0`, branch `codex/phase-1b-site-origin-admin-pin-20261218`. Shared HTTPS origin, exact aliases, signed Admin HTML metadata, PIN throttling, Node 24 pin and key-only environment contract. Ticket Resell isolated. No push, deploy or live changes.
- Node 24.13.1 · syntax 598 files, focused 24/24, context 89/89, related 216/216. Full `npm test` 3,403 passed, 1 failed, 0 skipped. Poster ACL run separately 29/29.
- Regression blocked by `tests/kk-customer-drive-automation.test.js:384` requiring the old literal in Admin JS. Its owner must assert generated portal links. Phase 1B verifies both languages with default and custom origins.
- Audit parity missing here — `supabase/migrations/20261217120000_audit_fencing_and_inbox_ordering.sql` and `tests/kk-full-audit-remediation-20261217.test.js`. Neither imported nor applied.
- GAS `apps-script/Code.gs` is feature-frozen. Mirror `KK_SITE_ORIGIN` in the separate owner bridge's Script Properties when cutting over. Review remaining out-of-scope LINE poster and test-target defaults first.
- Owner only — match the exact LINE Login callback and verify the round trip, verify the domain and sitemap in GSC, retarget and verify the approved Make webhook without activating legacy scenarios.
- Owner only — complete Private Core Reader cutover and verify private readback parity **before** disabling Drive `anyone/reader`. No ACL change here.
- Owner only — provision and verify the persistent PIN store across cold starts. Default memory is capped at 5,000 keys per instance. `KK_ADMIN_PIN_RATE_STORE` selects `kv` (atomic EVAL) or `supabase` (service-only transactional `kk_admin_pin_attempt_v1` returning retry seconds). Both require signed sessions for protected API access through the shared gate. No provider provisioned or tested live.

## Recently Completed on `main` (2026-12-17..18)
- **AG-30 (`aeec99f`, PR `#904`, Codex `ACCEPTABLE`):** Wired canonical Poster (`1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl`) & Customer Drive Root (`1aSnHwW-ni61Lp-07LQrIwmB_SMbJ-BJR`) folders; Telegram `s:approve`/`s:force` mirrors external posters to Drive via GAS `uploadPoster`; fixed GAS `apiKey` auth mismatch, fail-closed `UNCONFIRMED` `createEvent`, trailing-dot SSRF & 7s streaming body cap.
- **Buffer X + UX/CRO (`c7a5309`..`a7414cf`, Prod `READY`):** Buffer GraphQL X publisher (`1254×1254` HQ Canva PNG, auto X channel, 5-block master template), 11/11 page CSP/theme parity, Event Modal Lens Guide, dynamic Venue Quick-Chips, daily `฿0` Production Health Watch, legal privacy sync, and 14/14 skills audit.
- **AG-31 Technical Debt Closure:** Fixed live Admin Growth Studio `280 -> 1024` char limit blocking 5-block drafts, added Buffer GraphQL status badge in Growth Studio UI, bumped `sw.js` cache to `kk-static-shell-v20261218`, and repaired all 4 failing `Main Regression CI` tests.
