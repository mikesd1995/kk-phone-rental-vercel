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

## Recently Completed on `main` (2026-12-17..18)
- **AG-30 (`aeec99f`, PR `#904`, Codex `ACCEPTABLE`):** Wired canonical Poster (`1m6sOf1vl6l_tHscb-tNkTUjlEy82ELHl`) & Customer Drive Root (`1aSnHwW-ni61Lp-07LQrIwmB_SMbJ-BJR`) folders; Telegram `s:approve`/`s:force` mirrors external posters to Drive via GAS `uploadPoster`; fixed GAS `apiKey` auth mismatch, fail-closed `UNCONFIRMED` `createEvent`, trailing-dot SSRF & 7s streaming body cap.
- **Buffer X + UX/CRO (`c7a5309`..`a7414cf`, Prod `READY`):** Buffer GraphQL X publisher (`1254×1254` HQ Canva PNG, auto X channel, 5-block master template), 11/11 page CSP/theme parity, Event Modal Lens Guide, dynamic Venue Quick-Chips, daily `฿0` Production Health Watch, legal privacy sync, and 14/14 skills audit.
- **AG-31 Technical Debt Closure:** Fixed live Admin Growth Studio `280 -> 1024` char limit blocking 5-block drafts, added Buffer GraphQL status badge in Growth Studio UI, bumped `sw.js` cache to `kk-static-shell-v20261218`, and repaired all 4 failing `Main Regression CI` tests.
