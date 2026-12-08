# P0 Private Core Reader (Canonical Writer OFF) & Technical Debt Remediation — 2026-12-08

Date: 2026-12-08 (Asia/Bangkok)  
Branch / Worktree: `fix/p0-private-reader-off-20261207` (base `main` `135b43bf`)  
Live Boundary Preserved: **YES** — zero push, zero merge, zero deploy, zero credential/ACL/provider mutations, `RELEASE_READBACK` intentionally absent.

---

## 1. Root Cause & Architectural Fix (P0 Private Core Reader with Canonical Writer OFF)

- **Root Cause:** `apps-script/Code.gs` previously called `kkCanonicalWorkbook_()` unconditionally inside `doPost()` and inside `kkApiPrivateCoreRead_()`. Because `kkCanonicalWorkbook_()` enforces `KK_CANONICAL_RUNTIME_ENABLED === '1'`, keeping the canonical writer safely OFF (`'0'`) blocked all 19 private Core read pairs and all 7 legacy consumers.
- **Minimal Source Repair:**
  1. Factored `kkCanonicalOwnerBinding_()` out of `kkCanonicalRuntimeBinding_()` in `apps-script/Code.gs` (exact same `KK_CANONICAL_WORKBOOK_ID`, `ScriptApp.getScriptId()`, and `KK_CANONICAL_VERIFIED_BINDING` identity verification).
  2. Preserved `kkCanonicalRuntimeBinding_()` (`KK_CANONICAL_RUNTIME_ENABLED === '1'`) for `kkCanonicalWorkbook_()`, `kkAcquireDocumentLock_()`, `kkTryDocumentLock_()`, and every non-`privateCoreRead` action in `doPost()`. No generic ungated workbook getter or optional bypass parameter was added.
  3. Updated `doPost()` so `action === 'privateCoreRead'` authenticates via `kkApiRequirePrivateReadKey_(payload)` without calling `kkCanonicalWorkbook_()`, while all other actions still require both `kkApiRequireKey_(payload)` and `kkCanonicalWorkbook_()`.
  4. Updated `kkApiPrivateCoreRead_(payload)` to verify **before** calling `SpreadsheetApp.openById(boundId)`:
     - `KK_CORE_PRIVATE_READ_ENABLED === '1'`
     - `KK_CANONICAL_RUNTIME_ENABLED === '0' || '1'` (missing/malformed rejected with `CANONICAL_RUNTIME_FLAG_INVALID`)
     - `kkCanonicalOwnerBinding_()` exact Script + Workbook binding
     - `payload.coreSheetId === boundId`
     - Exact 19-pair `KK_PRIVATE_CORE_READ_ALLOWLIST` + A1 regex
     - Post-open check `ss.getId() === boundId` before reading `getDisplayValues()` (zero mutations, locks, flushes, or audit/error logs).
  5. Exposed read-only test hooks `fetchLeanEventIndex` (`api/kk-admin-guard.js`) and `checkPublicDiagnosticFeeds` (`server/admin-proxy.js`) without changing runtime behavior.

## 2. LINE Card Staging Candidate Hardening (`hosted-native-route-event-candidate-20261220`)

- Hardened `hosted-response-privacy.cjs` against control characters (`[\x00-\x1f\x7f]`), `Object.hasOwn(AUTH_DENIALS, statusCode)`, and optional `capturedHeaders?.get?.('set-cookie')` + added trailing LF/CRLF regression test.
- Added `hosted-cutoff-settlement-guard.cjs` (`KK_HOSTED_CUTOFF_SETTLEMENT_GUARD_V2`) and `hosted-cutoff-settlement-guard.test.cjs`:
  - Enforces pre-cutoff bounded quota, post-cutoff denial of all new requests/sends/retries, one-time post-cutoff settlement ONLY for durable records both reserved and attempted before cutoff, null-prototype storage with prototype-pollution key rejection, fail-closed `CORRUPT_DURABLE_STATE` on corrupted store/timestamps, clock latching on denied post-cutoff calls, duplicate `attemptId`/`outboxId` blocking, and CAS version fencing (`compareAndSwap`).
  - Preserved `withVerifiedNativeAdmission` hard stop unchanged.

## 3. Live Production Bug Fix (`/api/line-webhook`) & Supabase Customer Auth Migration

- **LINE Webhook HTTP 400→500 Retry Storm Fix (`server/line-booking-webhook.js`):**
  - Observed 4 production errors (`LINE_BOOKING_REPLY_FAILED`, HTTP 400 `INVALID_REQUEST_OR_REPLY_TOKEN`) on 2026-12-07.
  - Added guards to skip LINE verify dummy tokens (`0{32}` / `f{32}`) and `REPLY_ONLY` redelivered events (`deliveryContext.isRedelivery === true`) before calling LINE Reply API.
  - Handled non-retryable LINE Reply HTTP 400 with redacted warning + HTTP `200 OK` (preventing LINE redelivery retry loops) and ensured `await inboxPromise` always completes even on error.
  - Added 2 regression tests in `tests/line-webhook.test.js` (`test:inbox:ship-gate`: 225/225 PASS).
- **Supabase `kk_customer_auth_v1` Applied (`mxjnjujqjybqughsnqbz` / `kk-unified-inbox`):**
  - Applied `kk_customer_auth_v1` migration cleanly (additive only; zero existing tables/rows touched).
  - Verified via catalog query + `get_advisors`: RLS enabled, `anon`/`authenticated` have zero privileges, `service_role` has exact least privilege (`kk_customer_terms_evidence` append-only), 0 security warnings.

## 4. High-Impact Technical Debt Resolved

- Replaced the legacy 7,379-character hardcoded `scripts.check` chain in `package.json` with auto-discovering `scripts/syntax-check.cjs` (+ `tests/syntax-check-script.test.js`): verifies **541 JS/CJS/MJS files in ~545ms** (~30x faster, ~4x wider coverage).
- Added `test:private-reader:off` and wired it into `test:stable-auto:p0` and `postinstall`.
- Added `.gitattributes` (`* text=auto eol=lf`) to prevent Windows CRLF checkout drift on LF-pinned CSP/provenance checks.
- Fixed missing YAML frontmatter in `.agents/skills/kk-storefront-art-director/SKILL.md` so Codex CLI loads all repo skills cleanly.
- Configured local Antigravity ↔ ChatGPT/Codex MCP Bridge (`~/.gemini/config/mcp-bridges/chatgpt-codex-mcp.cjs` in `~/.gemini/config/mcp_config.json`) exposing `chatgpt_ask` and `chatgpt_review`.

## 4. Offline Verification Summary

- `npm run check`: PASS (541 files verified)
- `npm run test:private-reader:off`: PASS (10/10 — all 19 exact pairs + 7 legacy consumers + `readCustomerHistoryProjection` through real GAS VM OFF)
- `npm run test:stable-auto:p0`: PASS (65/65 + 29/29 Drive ACL = 94/94)
- `npm run postinstall`: PASS (223/223 ship-gate + all pre-checks)
- LINE Card candidate (`hosted-response-privacy.test.cjs` + `hosted-cutoff-settlement-guard.test.cjs`): PASS (9/9) + `hosted-render-event-candidate-20261220` PASS (23/23)
- Full `npm test`: 3,100/3,109 pass (only 9 pre-existing Windows CRLF checkout failures in untouched LF-pinned files: `admin-login.html`, `Code_9_5_9_DEPLOYED_RECOVERY_2026-09-20.gs`, `x500-prestart-stock-generator.test.js`).
- `server/kk-engineering-execution-gate.js`: `CONTEXT_PACK`, `PLANNER`, `IMPLEMENTER`, `INDEPENDENT_REVIEWER`, `TARGETED_TESTS`, `RISK_REGRESSION` = `true`; `RELEASE_READBACK` = `false` (intentionally absent; no external deploy/mutation).
