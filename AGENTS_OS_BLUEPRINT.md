# AGENTS_OS_BLUEPRINT.md — KK Phone Rental Autonomous Company OS (v1.0)

**Owner / CEO (Human-on-Top):** Sittichok Detphan (Mike)  
**Target Repository:** `mikesd1995/kk-phone-rental-vercel` (`kk-phone-rental.vercel.app`)  
**Runtime Baseline:** Node `v24.24.0` (pinned), Vercel Serverless / Cron, Supabase (Postgres State Bus), Google Sheets (`KK Phone rental backend`), Google Drive, Telegram Supergroup (`KK War Room` with Forum Topics)  
**Coding Agents Contract:** Shared between **Google Antigravity** and **OpenAI Codex** alongside `AGENTS.md` and `STATUS.md`. Execute **1 phase or 1 agent per chat** and update `STATUS.md` upon completion.

---

## 1. Architectural Vision & Non-Negotiable Rules

This blueprint defines a **16-agent Human-on-the-Loop (HOTL) Autonomous Company OS**. Routine work runs 24/7 across isolated workers, while high-impact, public-facing, financial, and production-code decisions pause at a single Telegram Approval Gate for 1-tap CEO sign-off.

### Hard Engineering & Governance Rules
1. **Hub-and-Spoke Only (No Direct Agent-to-Agent Chat):** Agents never invoke each other directly in nested loops. All handoffs pass through Supabase state tables (`agent_jobs`, `agent_approvals`).
2. **1 Agent = 1 Isolated Failure Domain:** Each agent lives in its own module with its own prompt/config, heartbeat, retry counter, and kill-switch flag. A failure in one worker must never crash the Copilot, storefront, or other workers.
3. **Zero-LLM Default for Deterministic Tasks:** Never use an LLM where deterministic code is faster, cheaper, and 100% reliable (e.g., `1254x1254` poster frame compositing, `api/health` monitoring, X API publishing, heartbeat checks).
4. **Least Privilege & Strict Data Firewall:** Public-facing, storefront, and marketing agents may read **only** whitelisted public operational tabs (`08_Web_Ready`, `09_Web_Packages`, `18_X_Post_Log`, `18_X_Post_Queue`). Private/personal workflows and non-rental sheets are strictly isolated and must never be referenced, queried, or exposed to `kk-phone-rental.vercel.app`, public APIs, or `@KK_PhoneRental`.
5. **Single Base Branch & Anti-Tech-Debt Compliance:** All code changes target `main` (or short-lived feature branches merged via CI), respect the Node 24 CI gate (`.github/workflows/ci.yml`), avoid duplicating computation layers, and keep `apps-script/Code.gs` frozen unless explicitly scoped.
6. **No Autonomous Production Deployments:** Telegram bots and cloud agents must **never** push code to `main`, modify pricing/store rules, delete database rows, or execute outbound money transfers.

---

## 2. Three-Tier Autonomy Model (Human-on-Top)

| Tier | Autonomy Level | Execution Policy | Examples |
| :--- | :--- | :--- | :--- |
| **Tier 0** | Full Auto (24/7) | Runs automatically on schedule or event; logs to Supabase and summarizes in `#daily-brief`. | Event Radar, Watchdog health checks, Knowledge Sync, `1254x1254` image frame compositing, Operations checklists, X analytics ingestion. |
| **Tier 1** | Auto-Draft + Manager QC → 1-Tap CEO Approval | Worker creates output → Manager QC validates hard rules → posts inline buttons (`Approve` / `Edit` / `Reject`) to `#approvals`. | Publishing posts to `@KK_PhoneRental`, weekly campaign plans, special customer discounts/handoffs, deposit refund sign-offs or mismatched payment slips. |
| **Tier 2** | Hard Lock (CEO / Local Dev Only) | Cloud agents are strictly blocked; may only open a structured ticket/alert in `#alerts-dev`. | Code edits/deploys to `main` (Antigravity/Codex), pricing or policy changes, outbound payouts, destructive DB operations, Drive permission changes. |

---

## 3. Complete 16-Agent Organization Chart (5 Departments)

### Department 1: Command & Governance (3 Agents)

| ID | Agent Name | Type | Tier | Trigger | Scope & Target File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `01` | `chief-of-staff` (Telegram Real-time Copilot) | LLM + Read Tools | Tier 0 | Real-time Telegram message in `#ceo-copilot` | Answers CEO questions 24/7 with live read-only access to `08_Web_Ready`, `00_Master_Booking`, `api/health`, and `agent_jobs`. File: `agents/control-plane/copilot-agent.js` |
| `02` | `manager-qc` (Gatekeeper) | Rule Engine + Fast LLM | Tier 1 | Event: `agent_jobs.status = 'DRAFT_READY'` | Enforces store rules (4-block X template, zero unit counts in copy, no ticket-buying CTAs, 3–5 closing hashtags, privacy firewall) before pushing approval cards. File: `agents/control-plane/manager-qc.js` |
| `03` | `knowledge-librarian` | Deterministic Sync | Tier 0 | Cron (every 6h) or `/sync-kb` | Syncs active packages, pricing, policies, and equipment catalog (`09_Web_Packages`, `02_Assets`) into a single read-only JSON/Supabase snapshot so all agents share one source of truth. File: `agents/workers/sre/knowledge-sync.js` |

### Department 2: Growth & Content (5 Agents)

| ID | Agent Name | Type | Tier | Trigger | Scope & Target File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `04` | `event-radar` | Fetcher + Fast LLM | Tier 0 | Cron (2x/day: 07:00, 17:00 ICT) | Scans upcoming Bangkok concerts/live events, ticketing dates, and fandom spikes; writes structured event leads to `agent_jobs` (`type = 'EVENT_LEAD'`). File: `agents/workers/growth/event-radar.js` |
| `05` | `marketing-strategist` | Reasoning LLM | Tier 1 | Cron (07:30 ICT daily) or new `EVENT_LEAD` | Combines `EVENT_LEAD` + live `08_Web_Ready` availability + 72h `18_X_Post_Log` history; outputs campaign briefs (`BRIEFED`) and alerts `#marketing-radar`. Never writes final X posts. File: `agents/workers/growth/marketing-strategist.js` |
| `06` | `design-producer` | Deterministic Script (`sharp`) + Canva Links | Tier 0 | Event: `status = 'BRIEFED'` | Composites event artwork into `KK_Poster_Frame_HQ.png` at `1254x1254` HQ PNG, uploads to Drive folder `A Customer`, updates job to `ASSET_READY`. For custom campaigns, posts Canva brief + template link to `#design-assets`. File: `agents/workers/growth/image-compositor.js` |
| `07` | `x-copywriter` | LLM Writer | Tier 1 | Event: `status = 'ASSET_READY'` | Generates Thai fandom copy locked to the 4-Block Gold-Standard Master Template (Block 1 header/price/status, Block 2 hook+body with no blank line, Block 3 CTA + 4 benefits, Block 4 3–5 hashtags) and sets `DRAFT_READY`. File: `agents/workers/growth/x-copywriter.js` |
| `08` | `x-publisher` | Deterministic API Worker | Tier 0 (post-approval) | Cron (every 10m, 09:00–00:00 ICT) | Publishes **only** rows with `status = 'APPROVED'` and `scheduled_at <= now()` to `@KK_PhoneRental`; pulls impressions/clicks back into Supabase for Strategist feedback. File: `agents/workers/growth/x-publisher.js` |

### Department 3: Sales & Customer Success (3 Agents)

| ID | Agent Name | Type | Tier | Trigger | Scope & Target File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `09` | `sales-inquiry` | LLM + Sheet Read | Tier 1 (handoff) | Webhook: LINE OA / DM inquiry | Answers package/price/availability questions using `08_Web_Ready` and `09_Web_Packages`; sends booking link; escalates negotiations or edge cases to `#sales-handoff`. File: `agents/workers/sales/line-cs-agent.js` |
| `10` | `booking-onboarding` | Deterministic Event Worker | Tier 0 | Event: Booking confirmed | Sends booking confirmation, pickup/return logistics, and Vivo X300 Pro / X500 Pro Max + ZEISS 200mm/400mm telephoto usage guide. File: `agents/workers/sales/onboarding.js` |
| `11` | `after-sales-review` | Event + Fast LLM | Tier 0 | Event: 4K Drive delivery completed | Checks customer satisfaction after 4K concert video Drive delivery, requests permissioned review/sample clips, and sends repeat-customer perk. File: `agents/workers/sales/after-sales.js` |

### Department 4: Operations & Finance (3 Agents)

| ID | Agent Name | Type | Tier | Trigger | Scope & Target File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `12` | `ops-logistics` | Deterministic Cron Worker | Tier 0 | Cron (07:45 & 20:00 ICT) | Reads `00_Master_Booking` and `06_Accessory_Stock`; generates pre-event packing checklists (phone, lens, grip, powerbank, bag), return reminders, and 4K Drive upload tracking in `#ops-finance`. File: `agents/workers/ops/booking-ops.js` |
| `13` | `asset-maintenance` | Deterministic Cron Worker | Tier 0 | Cron (weekly Mon 09:00 ICT) | Audits `02_Assets` serial numbers, usage cycles, repair logs, and retirement dates (e.g., `PHONE-001` retirement guard on `2027-01-01`). File: `agents/workers/ops/asset-maintenance.js` |
| `14` | `finance-recon` | OCR/Rule + Fast LLM | Tier 1 | Event: Payment slip / Cron (22:00 ICT) | Verifies deposit/full payment slips against `00_Master_Booking`, flags mismatches or deposit refunds for `#approvals`, and sends daily/weekly revenue + fleet utilization summary to `#daily-brief`. File: `agents/workers/ops/finance-recon.js` |

### Department 5: Tech, Security & SRE (2 Agents)

| ID | Agent Name | Type | Tier | Trigger | Scope & Target File |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `15` | `watchdog-sre` | Deterministic Cron Script | Tier 0 | Cron (every 5–15m) | Monitors `api/health`, `10_Admin_Health_Check`, `agent_heartbeats`, oversell invariants, and privacy firewall; triggers Auto-Circuit Breaker and alerts `#alerts-dev`. File: `agents/workers/sre/watchdog.js` |
| `16` | `dev-team` (Antigravity + Codex) | Local Coding Agents | Tier 2 | Manual CEO prompt from `#alerts-dev` tickets | Implements code fixes, refactors, and migrations locally using `AGENTS.md`, `STATUS.md`, and CI tests. Never auto-invoked by Telegram bots. |

---

## 4. Supabase State Bus Schema (4 Core Tables)

Create a single migration file at `supabase/migrations/<timestamp>_agents_os_core.sql` implementing the shared state bus:

```sql
-- 1. Central Job Queue & State Machine
CREATE TABLE IF NOT EXISTS public.agent_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT UNIQUE NOT NULL,
  job_type TEXT NOT NULL, -- e.g. EVENT_LEAD, CAMPAIGN_BRIEF, X_POST, SLIP_RECON, OPS_CHECKLIST
  owner_agent TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'NEW', 'BRIEFED', 'ASSET_READY', 'DRAFT_READY',
    'QC_PASSED', 'QC_FAILED', 'PENDING_APPROVAL',
    'APPROVED', 'REJECTED', 'PUBLISHED', 'COMPLETED', 'FAILED', 'DEAD_LETTER'
  )),
  priority SMALLINT NOT NULL DEFAULT 5,
  scheduled_at TIMESTAMPTZ,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  retry_count SMALLINT NOT NULL DEFAULT 0,
  max_retries SMALLINT NOT NULL DEFAULT 3,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_jobs_status_sched
  ON public.agent_jobs (status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_agent_jobs_owner
  ON public.agent_jobs (owner_agent, status);

-- 2. Human-on-Top Approval Gate
CREATE TABLE IF NOT EXISTS public.agent_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.agent_jobs(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL,
  approval_tier TEXT NOT NULL CHECK (approval_tier IN ('TIER_1', 'TIER_2')),
  summary TEXT NOT NULL,
  telegram_chat_id BIGINT,
  telegram_topic_id BIGINT,
  telegram_message_id BIGINT,
  decision TEXT NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXPIRED')),
  decided_by TEXT,
  decision_note TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_approvals_pending
  ON public.agent_approvals (decision, created_at DESC);

-- 3. Agent Heartbeats & Circuit Breaker Registry
CREATE TABLE IF NOT EXISTS public.agent_heartbeats (
  agent_name TEXT PRIMARY KEY,
  department TEXT NOT NULL,
  is_paused BOOLEAN NOT NULL DEFAULT false,
  circuit_state TEXT NOT NULL DEFAULT 'CLOSED' CHECK (circuit_state IN ('CLOSED', 'OPEN', 'HALF_OPEN')),
  consecutive_failures SMALLINT NOT NULL DEFAULT 0,
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  expected_interval_minutes INTEGER NOT NULL DEFAULT 60,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. Audit & API Token Cost Log
CREATE TABLE IF NOT EXISTS public.agent_audit_log (
  id BIGSERIAL PRIMARY KEY,
  agent_name TEXT NOT NULL,
  job_id UUID REFERENCES public.agent_jobs(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  model_used TEXT,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  estimated_cost_usd NUMERIC(10, 6) DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_audit_log_agent_time
  ON public.agent_audit_log (agent_name, created_at DESC);
```

---

## 5. Telegram War Room Topology (9 Forum Topics & Commands)

Use **one** Telegram Supergroup (`KK War Room`) with **Forum Topics enabled**, routed by `agents/control-plane/telegram-router.js` using `message_thread_id`:

| Topic Name | Env Var | Purpose | Allowed Writers |
| :--- | :--- | :--- | :--- |
| `#ceo-copilot` | `TG_TOPIC_COPILOT` | Real-time Q&A, brainstorming, live store status queries | CEO + `chief-of-staff` |
| `#approvals` | `TG_TOPIC_APPROVALS` | Single daily inbox for all Tier 1 approval cards | `manager-qc`, `finance-recon`, `marketing-strategist` |
| `#daily-brief` | `TG_TOPIC_BRIEF` | 08:00 Morning CEO Brief & 22:00 End-of-Day Digest | `chief-of-staff`, `finance-recon` |
| `#marketing-radar` | `TG_TOPIC_MARKETING` | New concert alerts and campaign briefs | `event-radar`, `marketing-strategist` |
| `#design-assets` | `TG_TOPIC_DESIGN` | Previews of framed `1254x1254` PNGs and Canva briefs | `design-producer` |
| `#x-queue` | `TG_TOPIC_X_QUEUE` | Published X post confirmations and engagement metrics | `x-publisher` |
| `#sales-handoff` | `TG_TOPIC_SALES` | Escalated LINE/DM inquiries requiring CEO decision | `sales-inquiry` |
| `#ops-finance` | `TG_TOPIC_OPS` | Packing checklists, return reminders, asset alerts, slip logs | `ops-logistics`, `asset-maintenance`, `finance-recon` |
| `#alerts-dev` | `TG_TOPIC_ALERTS` | Watchdog alerts, circuit-breaker notices, CI/Vercel status | `watchdog-sre`, GitHub/Vercel webhooks |

### CEO Control Commands (Authorized by `KK_TELEGRAM_OWNER_ID` Only)
- `/status` — Returns live table of all 16 agents (`ACTIVE`, `PAUSED`, `CIRCUIT_OPEN`), pending approvals count, and `api/health`.
- `/pause <agent_name|all>` — Immediately sets `is_paused = true` in `agent_heartbeats`.
- `/resume <agent_name|all>` — Resets `is_paused = false`, `circuit_state = 'CLOSED'`, `consecutive_failures = 0`.
- `/retry <job_id>` — Moves a `FAILED` or `DEAD_LETTER` job back to its previous runnable state with `retry_count = 0`.
- `/cost [today|month]` — Summarizes token spend by department from `agent_audit_log`.

### Inline Approval Callback Contract
- `appr:ok:<approval_id>` → Marks `agent_approvals.decision = 'APPROVED'` and updates linked `agent_jobs.status = 'APPROVED'`.
- `appr:no:<approval_id>` → Marks `REJECTED` and halts downstream execution.
- `appr:edit:<approval_id>` → Prompts CEO to reply with corrected text/instruction and re-queues through `manager-qc`.

---

## 6. Fault Isolation, Circuit Breaker & Model Routing

1. **Auto Circuit Breaker:** Every worker wraps execution in `agents/shared/worker-runner.js`. If `consecutive_failures >= 3`, the runner automatically sets `circuit_state = 'OPEN'` and `is_paused = true`, moves the failing job to `DEAD_LETTER`, and sends an actionable alert card to `#alerts-dev` with `[Retry Job]` and `[Resume Agent]` buttons.
2. **Idempotency Keys:** Every job requires a deterministic `idempotency_key` (e.g., `xpost:2026-12-20:slot-0900:event-slug` or `ops:2026-12-20:BK-20261220-001`) so retries never double-post to X or double-notify customers.
3. **Model & Cost Routing Policy:**
   - **Zero LLM (Code Only):** `knowledge-librarian`, `design-producer` (compositor), `x-publisher`, `booking-onboarding`, `ops-logistics`, `asset-maintenance`, `watchdog-sre`.
   - **Fast / Low-Cost LLM (Flash / Mini):** `manager-qc`, `event-radar`, `sales-inquiry`, `after-sales-review`, `finance-recon`.
   - **High-Reasoning LLM (Pro / Frontier):** `chief-of-staff` (Copilot), `marketing-strategist`, `x-copywriter`.
   - **Daily Hard Spend Cap:** `worker-runner.js` checks daily sum in `agent_audit_log`; if spend exceeds `AGENT_DAILY_BUDGET_USD`, non-critical Tier 0 LLM workers pause and alert `#alerts-dev` (Copilot and Watchdog remain active).

---

## 7. Target Repository Directory Layout

Incrementally decompose `kk-telegram-growth-bot.js` (currently 2,912 lines) into modular, independently testable files without breaking existing X posting:

```text
agents/
  shared/
    supabase-client.js        # Service-role client + typed job helpers
    worker-runner.js          # Heartbeat, retry, circuit breaker, audit logging
    sheets-reader.js          # Private Core Reader wrapper (whitelisted tabs only)
    llm-router.js             # Unified Gemini/OpenAI wrapper + token cost tracker
    telegram-client.js        # Forum topic sender + inline keyboard builder
  control-plane/
    telegram-router.js        # Webhook handler routing topics, commands, callbacks
    copilot-agent.js          # Agent 01: Real-time CEO Right-Hand
    manager-qc.js             # Agent 02: Rule engine + QC gatekeeper
    kill-switch.js            # /pause, /resume, /status, /retry handlers
  workers/
    growth/
      event-radar.js          # Agent 04
      marketing-strategist.js # Agent 05
      image-compositor.js     # Agent 06 (sharp 1254x1254 + Drive upload)
      x-copywriter.js         # Agent 07 (4-Block Gold-Standard copy)
      x-publisher.js          # Agent 08 (X API v2 + analytics pull)
    sales/
      line-cs-agent.js        # Agent 09
      onboarding.js           # Agent 10
      after-sales.js          # Agent 11
    ops/
      booking-ops.js          # Agent 12
      asset-maintenance.js    # Agent 13
      finance-recon.js        # Agent 14
    sre/
      knowledge-sync.js       # Agent 03
      watchdog.js             # Agent 15
```

---

## 8. Environment Variables Contract

Reuse existing KK environment names wherever defined; add only scoped variables for the new Control Plane:

- **Existing Core:** `KK_INBOX_SUPABASE_URL`, `KK_INBOX_SUPABASE_SERVICE_ROLE_KEY`, `KK_TELEGRAM_BOT_TOKEN`, `KK_CORE_PRIVATE_TRANSPORT`
- **Control Plane & Auth:** `KK_TELEGRAM_WAR_ROOM_CHAT_ID`, `KK_TELEGRAM_OWNER_ID`, `KK_TELEGRAM_WEBHOOK_SECRET`
- **Topic IDs:** `TG_TOPIC_COPILOT`, `TG_TOPIC_APPROVALS`, `TG_TOPIC_BRIEF`, `TG_TOPIC_MARKETING`, `TG_TOPIC_DESIGN`, `TG_TOPIC_X_QUEUE`, `TG_TOPIC_SALES`, `TG_TOPIC_OPS`, `TG_TOPIC_ALERTS`
- **LLM & Guardrails:** `GEMINI_API_KEY`, `OPENAI_API_KEY` (optional fallback), `AGENT_DAILY_BUDGET_USD` (default `5.00`)
- **External Channels (Phase-gated):** `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`, `GOOGLE_DRIVE_CUSTOMER_FOLDER_ID`

---

## 9. Phased Build Plan & Ready-to-Use Antigravity / Codex Prompts

Hand **one phase per chat** to Antigravity or Codex. Never combine multiple phases in a single PR.

### Phase 1: State Bus + Watchdog + Real-Time Telegram Copilot (Immediate Daily Value)
- **Agents Built:** `01 chief-of-staff`, `15 watchdog-sre`, plus `shared/*` and `control-plane/telegram-router.js` + `kill-switch.js`.
- **Prompt for Antigravity / Codex:**
  > Implement Phase 1 of `AGENTS_OS_BLUEPRINT.md` on Node `v24.24.0`.
  > 1. Create Supabase migration `supabase/migrations/20261219_agents_os_core.sql` with `agent_jobs`, `agent_approvals`, `agent_heartbeats`, and `agent_audit_log`.
  > 2. Create `agents/shared/supabase-client.js`, `agents/shared/worker-runner.js` (with 3-failure auto circuit breaker and audit logging), `agents/shared/telegram-client.js`, and `agents/shared/llm-router.js`.
  > 3. Create `agents/control-plane/telegram-router.js`, `agents/control-plane/kill-switch.js` (`/status`, `/pause`, `/resume`, `/retry`, `/cost`, owner-ID gated), and `agents/control-plane/copilot-agent.js` (read-only access to `08_Web_Ready`, `api/health`, and `agent_jobs`).
  > 4. Create `agents/workers/sre/watchdog.js` checking `api/health` and stale `agent_heartbeats`.
  > 5. Add unit tests for circuit-breaker state transitions and owner-ID command gating. Do not modify `kk-telegram-growth-bot.js` yet.
  > **Verification:** Run `npm test` and `node --check` on all created files; update `STATUS.md`.

### Phase 2: Growth Pipeline Decomposition (Safely Replacing the Monolith)
- **Agents Built:** `02 manager-qc`, `04 event-radar`, `05 marketing-strategist`, `06 design-producer`, `07 x-copywriter`, `08 x-publisher`.
- **Prompt for Antigravity / Codex:**
  > Implement Phase 2 of `AGENTS_OS_BLUEPRINT.md`.
  > 1. Build `agents/control-plane/manager-qc.js` validating the owner-locked 4-Block X template (no blank line inside Block 2, zero unit counts, no ticket-buying CTAs, 3–5 closing hashtags, zero private data leaks) and posting inline approval buttons to `TG_TOPIC_APPROVALS`.
  > 2. Extract X copywriting, `1254x1254` `KK_Poster_Frame_HQ.png` compositing (`sharp`), and X publishing out of `kk-telegram-growth-bot.js` into `agents/workers/growth/image-compositor.js`, `x-copywriter.js`, and `x-publisher.js` using `worker-runner.js` and `agent_jobs` idempotency keys.
  > 3. Build `event-radar.js` and `marketing-strategist.js` writing `EVENT_LEAD` and `BRIEFED` rows without directly publishing.
  > 4. Keep `kk-telegram-growth-bot.js` behind a feature flag (`USE_MODULAR_X_WORKERS=true`) until 72h shadow verification passes.
  > **Verification:** Run unit tests on `manager-qc.js` (pass + fail fixtures for every rule), test dry-run pipeline `BRIEFED -> ASSET_READY -> DRAFT_READY -> PENDING_APPROVAL`, and update `STATUS.md`.

### Phase 3: Operations, Asset & Finance Automation (Daily Workload Reduction)
- **Agents Built:** `03 knowledge-librarian`, `12 ops-logistics`, `13 asset-maintenance`, `14 finance-recon`.
- **Prompt for Antigravity / Codex:**
  > Implement Phase 3 of `AGENTS_OS_BLUEPRINT.md`.
  > 1. Create `agents/workers/sre/knowledge-sync.js` syncing `09_Web_Packages` and `02_Assets` into a read-only snapshot.
  > 2. Create `agents/workers/ops/booking-ops.js` (daily packing checklist from `00_Master_Booking` + `06_Accessory_Stock`, return reminders, 4K Drive delivery tracking) and `asset-maintenance.js` (including automated `PHONE-001` retirement guard for `2027-01-01`).
  > 3. Create `agents/workers/ops/finance-recon.js` verifying slips against bookings, routing mismatches/refunds to `TG_TOPIC_APPROVALS` (Tier 1), and posting the 22:00 ICT revenue/utilization summary to `TG_TOPIC_BRIEF`.
  > **Verification:** Run fixture tests with mock booking/stock/slip data, verify zero writes to `00_Master_Booking` without approval, and update `STATUS.md`.

### Phase 4: Sales & Customer Success (Customer-Facing, Launched After Core Stability)
- **Agents Built:** `09 sales-inquiry`, `10 booking-onboarding`, `11 after-sales-review`.
- **Prompt for Antigravity / Codex:**
  > Implement Phase 4 of `AGENTS_OS_BLUEPRINT.md` only after Phases 1–3 show 7 consecutive days of 100% healthy heartbeats.
  > 1. Create `agents/workers/sales/line-cs-agent.js` reading live availability from `knowledge-librarian` + `08_Web_Ready` and escalating edge cases to `TG_TOPIC_SALES` (`#sales-handoff`).
  > 2. Create `onboarding.js` (post-booking guide & pickup details) and `after-sales.js` (post-4K-Drive follow-up & review request).
  > 3. Enforce strict confidence threshold: if inquiry falls outside verified FAQ/availability, auto-handoff to CEO instead of guessing.
  > **Verification:** Run conversation-fixture tests covering available date, sold-out date, price negotiation handoff, and zero-leak privacy checks; update `STATUS.md`.

### Phase 5: Cutover & Legacy Cleanup
- Retire `kk-telegram-growth-bot.js` once `USE_MODULAR_X_WORKERS=true` completes 7 days with zero missed slots or duplicate posts.
- Verify `10_Admin_Health_Check` = 100% `OK` and all 15 cloud agents report green heartbeats in `/status`.
