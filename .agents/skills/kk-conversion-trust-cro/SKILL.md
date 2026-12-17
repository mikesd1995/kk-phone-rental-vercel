---
name: kk-conversion-trust-cro
description: Conversion rate optimization (CRO), booking-funnel trust audit, and buyer-clarity playbook for KK Phone Rental storefront, event pages, and Customer Portal. Distilled from skills.sh (product-page-conversion-review-ecommerce & marketingskills/cro).
---

# KK Phone Rental — Conversion & Trust CRO Audit

Use this skill when auditing or improving KK Phone Rental pages (`/`, `/event/:id`, Event Modal, `/portal/`, LINE booking handoff) to increase completed concert-phone bookings and elevate brand professionalism.

## Negative Trigger (Do NOT Activate)
- Do **not** trigger for backend bugfixes, database/Supabase migrations, Apps Script parity checks, Telegram bot plumbing, or CI/deployment troubleshooting.

## 1. Above-the-Fold Buyer Clarity (First 5 Seconds on 390px Mobile)
Verify every event card and Event Modal answers the 5 buyer questions without scrolling:
1. **Which concert & date?** Exact event name, normalized Bangkok date, venue, and live status badge (`ว่าง` / `เต็ม`).
2. **What hardware & exact price?** Clear THB price per model (`vivo X300 Pro` / `vivo X500 Pro Max`) and lens add-on (`+200mm` / `+400mm`), enforcing Jan 2027 X300 sunset rules.
3. **Why trust KK Phone Rental?** Prominent zero-deposit badge (`ไม่มีมัดจำ`), free insurance on X follow (`ฟอล X ฟรีประกันเครื่อง`), venue pickup/return (`รับ–คืนหน้างาน`), and 30-day free Google Drive (`Drive ฟรี 30 วัน`).
4. **What is the single primary CTA?** One unambiguous, high-contrast `>=44px` button leading to 1-tap LINE booking (`oaMessage`) or portal status check—never compete with secondary links.
5. **What if the customer is international?** Clean TH/EN parity (`?lang=en`) with zero broken Thai-in-EN strings or clipped 320px filter pills.

## 2. Booking Funnel Friction Audit
Inspect the 4-step path (`Discovery -> Event Modal -> LINE Booking -> /portal/`):
- **Discovery:** 14-day quick filter (`เร็วๆ นี้`), live stock freshness (zero stale cache), fast cold load (`<=8s` feed timeout, non-render-blocking fonts).
- **Decision:** Side-by-side lens comparison clarity (distance/seat guidance for stadium vs arena), transparent promo callouts (new customer `-40฿`, returning reviewer `-100฿`).
- **Handoff:** Pre-filled LINE booking message with exact event, date, and package; 1-tap `.ics` calendar reminder.
- **Post-Booking:** `/portal/` serial-date accuracy, clean customer Drive folder link, clear handover checklist, and visible legal/privacy footer links.

## 3. Measurement & Evidence Discipline (GA4 `G-ZYRHVW1RSB`)
- Measure CTA clicks (`event_modal_open`, `line_booking_click`, `portal_login_click`) via existing GA4 auto-loader—never add paid analytics or heavy third-party scripts (`฿0` hard cap).
- Rank findings by **Impact x Effort**:
  - **P0 Blocker:** Broken CTA, wrong price/stock, unreadable Light/Dark text, or mobile overflow.
  - **P1 High-Lift:** Missing trust signal above the fold, ambiguous package choice, or slow LCP.
  - **P2 Polish:** Microcopy tightening, visual hierarchy, or secondary empty states.

## 4. Hard Guardrails
- Never fabricate reviews, fake urgency timers, or unverified discounts.
- Never modify live pricing, stock counts, or visibility locks without explicit owner instruction.
- Output every audit as a prioritized table (`Issue | Funnel Step | Evidence | Exact Fix | Priority`) ready for implementation.
