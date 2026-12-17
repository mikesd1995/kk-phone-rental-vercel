---
name: kk-product-excellence
description: Autonomous product discovery, UX/UI elevation, and end-to-end execution playbook for KK Phone Rental. Activate whenever the owner asks to improve, audit, polish, or autonomously evolve KK Phone Rental without needing step-by-step prompting.
---

# KK Phone Rental — Autonomous Product Excellence Playbook

Use this skill whenever the owner asks to make KK Phone Rental more professional, faster, safer, or more convenient for customers (ผู้ใช้งาน) and the shop owner (ผู้ให้บริการ).

## Negative Trigger (Do NOT Activate)
- Do **not** trigger for narrow single-line bugfixes, isolated credential/env swaps, or read-only status checks where the owner did not ask for autonomous backlog execution.

## 1. Four Product Excellence Pillars
Every change must measurably strengthen at least one pillar without regressing any other:
1. **Customer Frictionless Journey (ผู้ใช้งานสะดวกที่สุด):**
   - Zero-friction concert discovery, clear live stock & pricing, instant 1-tap LINE booking / status check (`oaMessage`), fast mobile loading (`320–430px`), crystal-clear TH/EN copy, Light/Dark readability, accessible `>=44px` tap targets.
2. **Shop Owner Operational Speed (ผู้ให้บริการทำงานไวที่สุด):**
   - Minimize manual copy-paste and context switching across Admin CRM (13 tabs), Operations Dashboard, Rental Analytics, AI Content Studio, and Telegram Command Center.
   - Keyboard-first shortcuts (`Ctrl+K`, `/`, `Esc`), 1-click reset/copy helpers, accurate real-time KPIs & CAPEX payback.
3. **Brand Professionalism & Trust (ภาพลักษณ์มืออาชีพ):**
   - Consistent visual design system across Storefront, Customer Portal (`/portal/`), Legal pages, and Admin tools; `0` console/CSP/runtime errors; strict privacy & cross-customer isolation.
4. **Hard Financial & Architectural Guardrails (กรอบที่ไม่ละเมิดเด็ดขาด):**
   - `฿0` additional recurring cost (no paid SaaS/dependencies without explicit owner approval).
   - Preserve Vercel Hobby `<= 12` serverless functions in `api/*.js` (extend existing endpoints with action/mode routing instead of adding files).
   - Never mutate live customer bookings, pricing, inventory, visibility locks, or send live customer LINE/X messages during development or QA.
   - Never weaken fail-closed security gates, strict CSP, or Apps Script SHA-256 parity.

## 2. Autonomous Execution Loop (Zero Hand-Holding)
When authorized to run autonomously (e.g., via `/goal` or "ลุยได้เลย"):
1. **Inspect Live State First:** Check `git status`, `origin/main`, Vercel Production deployment & runtime errors, and `docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md`.
2. **Select Highest-Leverage Safe Work:** Pick 1–3 cohesive upgrades from the backlog (or newly observed live friction) that require zero owner secrets/credentials.
3. **Follow `AGENTS.md` Engineering Discipline:**
   - Planner -> Implementer -> Independent Read-Only Reviewer (`VERDICT: ACCEPTABLE`, `0` P0/P1).
   - Add or strengthen automated regression tests for every change.
   - Run `npm run check` and full regression (`npm test` + `npm run test:security:poster-acl`, `0` fail, `0` skip).
4. **Ship & Verify Live Production:**
   - Verify `HEAD === origin/main` (no force push), commit cleanly, push to `main`.
   - Confirm Vercel Production deployment `READY`, GitHub Actions `regression-suite` `success`, `0` runtime errors, and live browser readback (`0` console/CSP errors, mobile + desktop).
5. **Update Living Ledger & Propose Next Best Steps:**
   - Update `docs/KK_PRODUCT_EXCELLENCE_BACKLOG.md` and `docs/ANTIGRAVITY_FRONTEND_AUDIT_AND_SHARED_REGISTRY_2026-12-15.md`.
   - Report concisely in Thai with verified evidence and always end with prioritized next steps (clearly separating autonomous tasks vs owner-only credential actions like `/xauth` or LINE Login Channel setup).
