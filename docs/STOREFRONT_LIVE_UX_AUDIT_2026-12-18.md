# Storefront UX/UI read-only production audit — 2026-12-18 ICT

## Scope and evidence
- Production: https://kk-phone-rental.vercel.app/ (Vercel READY, deployment dpl_6AuzdfW1DqmwNZ7Logsk7ZqPf8Br).
- Deployed SHA and GitHub main matched: `a7414cf366bbe75d36d1f3b66f7c602a485c985b`.
- Actual Chromium desktop 1363×936, light/dark; anonymous initial gate, list/search/filter/reset, 4EVE modal, lens price changes, share feedback, FAQ, booking-journey anchor, /terms/, /privacy/. No booking submitted, no external messages sent, no pricing/inventory/event visibility changed.
- Browser QA gate confirmation was local to the test browser; not a rental or production booking.
- No mobile viewport control in the live browser session. Mobile 320/375/390/430/480 and tablet 768/1024 plus 1440 are **not validated**; source responsive rules alone are not mobile evidence.
- Registered `storefront_ux_review` invoked through Agent Gateway; core reviewer, gateway, task router, policy and registry blob SHA matched main. Local ledger persisted and read back. Invocation ID `agi_a380ca3fc709f6340beaeae79ebb9408fa280354`. Ledger digest `29c65a5a6b08352705ebc2ea9dc331cd53516764b4e909e69c88a11a0c5cfbae`. Result: NEEDS_REFINEMENT, 0 P0 / 5 P1 / 6 P2, rule-based readiness 10/100 (not a general product score). Visual acceptance is not granted.
- No production source edits or deployment from this audit. No new API routes, npm dependencies, lockfile, X posting or auto-approval. Phase 2 is OPEN, not complete.

## Findings and acceptance
| Priority | Finding | Evidence | Acceptance |
|---|---|---|---|
| P1 | Clear filter wraps | At 1363×936, filter active or typed search, clear row appears under last chip; source index.html puts .filter-clear-row outside .status-filter-bar. | Single balanced desktop row for month, status, reset; test filters and search in TH/EN. |
| P1 | Sticky search obscures heading | At footer, sticky filter persists; clearing full filter preserved #booking-journey while scroll moved to list, title hidden behind sticky y=0–66. | Sticky boundary limited to list; no obscured heading and deterministic scroll/focus. |
| P1 | Dark active filter contrast | Dark blue selected All had dark text. v5 CSS sets -webkit-text-fill-color:#071426!important; polish CSS sets color:#fff and background:#2563eb but does not set text fill. | Text-fill matches foreground; contrast >=4.5:1. |
| P1 (P0 if actual Thai invisible) | Legal webfont dependency | Thai legible on Chromium test OS, but legal CSS declares Noto Sans Thai/Kanit without font-face/import and both HTML pages link only legal CSS; homepage separately loads Google font. | Both /terms/ and /privacy/ request real Thai webfont, display text on clean device; no CSP errors. |
| P1 | Tap targets | Desktop 36px venue-chip height (IMPACT 117x36, Raj 103x36, UOB 120x36) below reviewer desktop 40px. | >=40 desktop and >=44 mobile; no horizontal overflow. |
| P2 | Consent before exploration | Fresh visit blocks all inventory behind modal. Current business/terms policy expressly requires first-entry confirmation. | Do not change without owner decision; consider defer until event selection/booking after aligning terms and tests. |
| P2 | Share UI shifts | 4EVE share feedback changes label from แชร์งานนี้ to คัดลอกสรุปและลิงก์งานแล้ว ✓, expands button approx 211→272px and squeezes adjacent buttons. Existing success feedback works; no separate live toast. | Retain button dimensions, accessible polite toast on actual copy success; error fallback continues. |
| P2 | Card density | 118 events, 24 initial tiles; desktop 2 columns, ~572×337 per card, truncation and empty space; duplicate multi-day artwork. | Compact and readable; preserve dates, prices, availability, actual posters. |
| P2 | Filter count clarity | Search 4EVE returned 2; quick chip global counts stayed 56, 11, 5, 4. | Count scope clear, or recompute under active filters. |
| P2 | Lazy poster blank | Visual blank blue artwork for some cards; ASIA POP GIRL FEST loaded later. Not evidence of permanent failure. | Stable skeleton/fallback immediately; record true external failures separately. |
| P2 | Booking intent | 4EVE modal CTA จองเลย leads to LINE draft, not confirmed booking; pickup time blank in generated link. | Use clear enquiry copy/confirmation guidance; no booking semantics change. |

## Verified working on live desktop
- Anchor “เช่ายังไง?” changed URL to #booking-journey, scrolled to y=4936, section top y=350 in 936 viewport; no desktop failure reproduced. Retest mobile and direct links.
- Search 4EVE showed 2 matching events; reset restored 118. Full filter showed 0 with LINE inquiry CTA.
- 4EVE X500 Pro Max 690 + 400mm 400 => 1,090; selected package and LINE draft URL price updated together. No actual LINE enquiry sent.
- Share button confirmed copy visually; clipboard content itself not independently validated.
- FAQ opened and closed; dark toggle worked; terms and privacy text visible in tested environment. No horizontal page overflow (1363 viewport, scrollWidth 1348).
- 24 initial cards plus “ดูงานเพิ่มเติมอีก 94 งาน” visible; click of load-more not tested.

## Fresh CI readback
GitHub Actions Main Regression CI [run 50147956768](https://github.com/mikesd1995/kk-phone-rental-vercel/actions/runs/50147956768) on exact SHA: syntax check PASS, regression FAIL (3373 pass, 4 fail).
1. tests/kk-buffer-publisher.test.js:164 — legacy dimension expected 1024, actual 1254.
2. tests/kk-growth-admin-studio.test.js:252 — draft weighted_length <= 280 false.
3. tests/kk-telegram-growth-studio.test.js:1140 — legacy template dimensions 1024 vs 1254.
4. tests/phase2-features.test.js:248 — old Google Fonts nonblocking inline onload contract conflicts with current CSP-safe stylesheet. Do not weaken tests: reconcile CSP-safe nonblocking loading with desired UX.
Full current checkout failed from shell (certificate chain); exact main source fetched through GitHub connector. No current local npm suite or mobile browser E2E claimed. Other initial phase tasks not completed.

## Fix order (minimal diffs)
1. Legal font and dark active text-fill; clear/filter row and sticky behavior. Keep same current source of truth.
2. Copy announcement toast and URL/scroll/focus cleanup; no legal policy shift without owner decision.
3. Compact cards, mobile safe-area and touch hit targets; lazy image fallback. Regress TH/EN light/dark, search + full + clear, model/price/link consistency, FAQ and modal focus.
4. Acceptance gate at 320/375/390/430/480/768/1024/1440 widths; real iOS Safari/Android Chrome checks; registered storefront_visual_qa with persistent evidence. Full regression green before production merge/deploy.
5. Treat external poster network failures separately from UI geometry; do not suppress real broken fallback. Do not publish X.
