---
name: kk-storefront-art-director
description: Pre-implementation visual art direction and visual QA acceptance workflow for material KK Phone Rental storefront changes.
---

# KK Storefront Art Director

Use this skill before implementing material storefront, Customer Portal (`/portal/`), Admin CRM, or LINE Rich Menu visual changes.

## Negative Trigger (Do NOT Activate)
- Do **not** trigger for backend-only API/webhook fixes, Supabase SQL migrations, or non-visual test/script refactors.

## Workflow
1. Invoke `storefront_art_direction` through the Agent Gateway/Task Router.
2. Treat its design system, hierarchy and anti-patterns as implementation constraints.
3. Preserve price, inventory, event visibility, booking semantics and Machine SOT.
4. Implement on a branch/preview. Never auto-merge or auto-deploy.
5. Run existing `storefront_ux_review` before implementation evidence is accepted.
6. Run `storefront_visual_qa` after implementation at all required widths (`320px`, `390px`, desktop).
7. Invoke `storefront_art_acceptance`; BLOCKED means the visual work is not accepted.
8. Record material decisions and rollback scope in a dated implementation document.

## Recurring Visual Guardrails (7-Day Retro)
- **Thai Diacritics & Fonts:** Use Google Font `Prompt` (and Chrome HarfBuzz for generated Rich Menu/cards); load Google Fonts non-render-blocking and verify CSP `font-src`/`style-src` compliance.
- **Light + Dark Mode Parity:** Check contrast on every touched Storefront, `/portal/`, Admin CRM tab, empty state, and legal page; keep `<meta name="theme-color">` synced.
- **Mobile Ergonomics (`320–390px`):** Enforce `>=44px` tap targets, `>=16px` mobile inputs (prevent iOS zoom), non-wrapping compact filters, and valid PNG icons (`apple-touch-icon.png` 180×180).
