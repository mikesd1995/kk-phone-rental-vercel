# KK Phone Rental — Engineering Handoff (2026-12-19 Full Audit)

## Completed Live on 2026-12-19 (Do Not Redo)
- `08_Web_Ready` Cols I & J updated from `MAX(G,H)>0` to `G>0` (zero oversell).
- `00_Master_Booking!C21` (`BK-20261216-003`) marked `completed`; `06_Accessory_Stock` set to 5 sets (`powerbank`, `phone_bag`). `10_Admin_Health_Check` is 100% `OK` (0 CHECKs).
- `02_Assets!D10` (`LENS-004`) duplicate serial cleared; legacy `_BKP_20260924_*` tabs absent.
- Branch `audit/world-class-hardening-20261219` adds `/api/health`, Node 24 CI Gate (`.github/workflows/ci.yml`), `vercel.json` bfcache fix, and `server/kk-fleet-sunset-guard.js`.

## Next Tasks for Codex / Antigravity (1-Task-Per-Chat on `main`)
1. **Storefront + DB Cutover:** Apply pending `ag29` mobile hero CTA fix + `20261217120000_audit_fencing_and_inbox_ordering.sql` + sync `apps-script/Code.gs` (`G>0` parity) so GAS never reverts `08_Web_Ready`.
2. **Private Core Reader Cutover:** Verify `core-sheet-private-reader.js` 100% in production, then revoke Drive `anyone/reader` on `KK Phone rental backend`.
3. **Wire Fleet Sunset Guard:** Import `server/kk-fleet-sunset-guard.js` into storefront API and `kk-x-publisher.js` before `2026-12-31`.
4. **Phase 3 Scale:** Split `server/kk-telegram-growth-bot.js` (2,912 lines) into 4 modules (`router`, `commands`, `cards`, `callbacks`), consolidate X queue onto Supabase as single source of truth, align GA4 consent script with `/privacy`, and prepare custom domain migration.
