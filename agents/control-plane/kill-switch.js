'use strict';

// CEO Control Commands & Kill-Switch for KK Phone Rental Agents OS.
// Strictly authorized by KK_TELEGRAM_OWNER_ID only (fail-closed if unset).
// Commands: /status, /pause <agent|all>, /resume <agent|all>, /retry <job_id>, /cost [today|month]

const crypto = require('node:crypto');
const { isUuid } = require('../shared/supabase-client');
const { escapeHtml, buildOsControlKeyboard } = require('../shared/telegram-client');

const COMMAND_ALIASES = Object.freeze({
  '/groth': '/growth',
  '/growht': '/growth',
  '/grow': '/growth',
  '/approval': '/approvals',
  '/watch': '/watchdog',
  '/osmenu': '/os',
  '/synckb': '/sync-kb',
  '/kb': '/sync-kb',
  '/asset': '/assets',
  '/fin': '/finance',
  '/recon': '/finance',
  '/onboarding': '/sales',
  '/aftersales': '/sales'
});

const KNOWN_COMMANDS = Object.freeze(new Set([
  '/status', '/os', '/agent', '/agents', '/pause', '/resume', '/retry', '/cost', '/watchdog', '/growth', '/approvals',
  '/sync-kb', '/ops', '/assets', '/finance', '/sales', '/cs'
]));

function text(value) {
  return String(value == null ? '' : value).trim();
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolveOwnerId(env = process.env) {
  const explicit = text(env.KK_TELEGRAM_OWNER_ID);
  if (/^\d+$/.test(explicit)) return explicit;
  // Fallback to existing production owner DM chat ID (positive numeric Telegram user ID only).
  const fallback = text(env.KK_OWNER_TELEGRAM_CHAT_ID);
  if (/^\d+$/.test(fallback)) return fallback;
  return '';
}

function isOwnerUser(userId, env = process.env) {
  const expected = resolveOwnerId(env);
  const actual = text(userId);
  if (!expected || !actual) return false;
  if (!/^\d+$/.test(actual)) return false;
  return timingSafeEqualStr(expected, actual);
}

function parseCommand(rawText) {
  const trimmed = text(rawText);
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split(/\s+/);
  const rawHead = parts[0].split('@')[0].toLowerCase();
  const head = COMMAND_ALIASES[rawHead] || rawHead;
  if (!KNOWN_COMMANDS.has(head)) return null;
  return {
    command: head,
    args: parts.slice(1)
  };
}

function formatAgentState(hb) {
  if (!hb) return 'UNKNOWN';
  if (hb.circuit_state === 'OPEN') return 'CIRCUIT_OPEN';
  if (hb.is_paused) return 'PAUSED';
  if (!hb.last_run_at) return 'IDLE';
  return 'ACTIVE';
}

function createKillSwitch({
  supabase,
  healthCheck = null,
  runWatchdog = null,
  runGrowthPipeline = null,
  runKnowledgeSync = null,
  runBookingOps = null,
  runAssetMaintenance = null,
  runFinanceRecon = null,
  runSalesPipeline = null,
  runSalesInquiry = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createKillSwitch requires a supabase client');

  async function handleCommand({ userId, rawText } = {}) {
    const parsed = parseCommand(rawText);
    if (!parsed) {
      return { handled: false, authorized: false, status: 'NOT_A_COMMAND' };
    }

    if (!isOwnerUser(userId, env)) {
      try {
        await supabase.appendAuditLog({
          agentName: 'kill-switch',
          action: 'unauthorized_command_blocked',
          metadata: { command: parsed.command, user_id: text(userId) || 'unknown' }
        });
      } catch (_) {
        // Best-effort audit; never leak errors or bypass denial.
      }
      return {
        handled: true,
        authorized: false,
        status: 'FORBIDDEN',
        replyText: 'Unauthorized: CEO control commands require KK_TELEGRAM_OWNER_ID.'
      };
    }

    const { command, args } = parsed;
    const ownerId = text(userId);

    if (command === '/status' || command === '/os' || command === '/agent' || command === '/agents') {
      const [heartbeats, pendingApprovals, health] = await Promise.all([
        supabase.listHeartbeats(),
        supabase.listPendingApprovals({ limit: 100 }),
        typeof healthCheck === 'function'
          ? healthCheck().catch(err => ({ ok: false, error: text(err && err.message) }))
          : Promise.resolve(null)
      ]);

      const lines = ['<b>KK Agents OS — Live Status</b>'];
      if (health) {
        lines.push(`Health: <b>${health.ok ? 'OK' : 'DEGRADED'}</b>${health.error ? ` (${escapeHtml(health.error)})` : ''}`);
      }
      lines.push(`Pending Approvals: <b>${pendingApprovals.length}</b>`);
      lines.push('');

      if (!heartbeats.length) {
        lines.push('<i>No agents registered in agent_heartbeats yet.</i>');
      } else {
        for (const hb of heartbeats) {
          const state = formatAgentState(hb);
          const fails = Number(hb.consecutive_failures) || 0;
          lines.push(
            `• <code>${escapeHtml(hb.agent_name)}</code> [${escapeHtml(hb.department)}] — <b>${state}</b>` +
            (fails > 0 ? ` (fails: ${fails})` : '')
          );
        }
      }

      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: { heartbeats, pendingApprovalsCount: pendingApprovals.length, health },
        replyText: lines.join('\n'),
        replyMarkup: buildOsControlKeyboard()
      };
    }

    if (command === '/pause') {
      const target = text(args[0]).toLowerCase();
      if (!target) {
        return {
          handled: true,
          authorized: true,
          status: 'USAGE_ERROR',
          command,
          replyText: 'Usage: <code>/pause &lt;agent_name|all&gt;</code>'
        };
      }
      const updated = await supabase.setAgentPaused(target, true, { resetCircuit: false });
      await supabase.appendAuditLog({
        agentName: 'kill-switch',
        action: 'agent_paused',
        metadata: { target, count: updated.length, by: ownerId }
      });
      if (!updated.length) {
        return {
          handled: true,
          authorized: true,
          status: 'NOT_FOUND',
          command,
          replyText: `No agent found matching <code>${escapeHtml(target)}</code>.`
        };
      }
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: { target, updated },
        replyText: `Paused <b>${updated.length}</b> agent(s): <code>${escapeHtml(target)}</code>.`
      };
    }

    if (command === '/resume') {
      const target = text(args[0]).toLowerCase();
      if (!target) {
        return {
          handled: true,
          authorized: true,
          status: 'USAGE_ERROR',
          command,
          replyText: 'Usage: <code>/resume &lt;agent_name|all&gt;</code>'
        };
      }
      const updated = await supabase.setAgentPaused(target, false, { resetCircuit: true });
      await supabase.appendAuditLog({
        agentName: 'kill-switch',
        action: 'agent_resumed',
        metadata: { target, count: updated.length, by: ownerId }
      });
      if (!updated.length) {
        return {
          handled: true,
          authorized: true,
          status: 'NOT_FOUND',
          command,
          replyText: `No agent found matching <code>${escapeHtml(target)}</code>.`
        };
      }
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: { target, updated },
        replyText: `Resumed <b>${updated.length}</b> agent(s) &amp; reset circuit breaker: <code>${escapeHtml(target)}</code>.`
      };
    }

    if (command === '/retry') {
      const jobId = text(args[0]);
      if (!jobId || !isUuid(jobId)) {
        return {
          handled: true,
          authorized: true,
          status: 'USAGE_ERROR',
          command,
          replyText: 'Usage: <code>/retry &lt;job_uuid&gt;</code>'
        };
      }
      try {
        const retried = await supabase.retryJob(jobId);
        await supabase.appendAuditLog({
          agentName: 'kill-switch',
          jobId: retried.id,
          action: 'job_retried',
          metadata: { next_status: retried.status, by: ownerId }
        });
        return {
          handled: true,
          authorized: true,
          status: 'OK',
          command,
          data: { job: retried },
          replyText: `Job <code>${escapeHtml(retried.id)}</code> moved back to <b>${escapeHtml(retried.status)}</b> (retry_count = 0).`
        };
      } catch (err) {
        return {
          handled: true,
          authorized: true,
          status: err && err.code ? err.code : 'RETRY_ERROR',
          command,
          replyText: `Could not retry job: ${escapeHtml(err && err.message ? err.message : String(err))}`
        };
      }
    }

    if (command === '/cost') {
      const period = text(args[0]).toLowerCase() === 'month' ? 'month' : 'today';
      const summary = await supabase.getSpendSummary({ period, now: now() });
      const lines = [
        `<b>KK Agents OS — Token Spend (${escapeHtml(period)})</b>`,
        `Total: <b>$${summary.total_cost_usd.toFixed(4)}</b> (${summary.total_calls} calls · ${summary.total_tokens_in} in / ${summary.total_tokens_out} out)`
      ];
      if (!summary.by_agent.length) {
        lines.push('<i>No logged LLM/agent activity in this period.</i>');
      } else {
        lines.push('');
        for (const item of summary.by_agent.slice(0, 15)) {
          lines.push(
            `• <code>${escapeHtml(item.agent_name)}</code>: <b>$${item.cost_usd.toFixed(4)}</b> (${item.calls} calls)`
          );
        }
      }
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: summary,
        replyText: lines.join('\n')
      };
    }

    if (command === '/watchdog') {
      if (typeof runWatchdog !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'WATCHDOG_NOT_ATTACHED',
          command,
          replyText: 'Watchdog worker is not attached.'
        };
      }
      const res = await runWatchdog();
      const d = res && res.result ? res.result : {};
      const lines = [
        `<b>Watchdog SRE On-Demand Check</b>`,
        `Overall: <b>${d.healthy ? 'HEALTHY' : 'ALERT'}</b>`,
        `Health endpoint: <b>${d.health && d.health.ok ? 'OK' : 'DEGRADED'}</b>`,
        `Stale agents: <b>${Array.isArray(d.staleAgents) ? d.staleAgents.length : 0}</b>`,
        `Open circuits: <b>${Array.isArray(d.openCircuits) ? d.openCircuits.length : 0}</b>`
      ];
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: d,
        replyText: lines.join('\n')
      };
    }

    if (command === '/approvals') {
      const pending = await supabase.listPendingApprovals({ limit: 20 });
      const lines = [`<b>KK Agents OS — Pending Approvals (${pending.length})</b>`];
      if (!pending.length) {
        lines.push('<i>No pending approvals right now.</i>');
      } else {
        for (const a of pending) {
          lines.push(`• <code>${escapeHtml(a.id)}</code> [${escapeHtml(a.approval_tier)}] — ${escapeHtml(a.summary)}`);
        }
      }
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: { pending },
        replyText: lines.join('\n')
      };
    }

    if (command === '/growth') {
      if (typeof runGrowthPipeline !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'GROWTH_NOT_ATTACHED',
          command,
          replyText: 'Growth pipeline is not attached.'
        };
      }
      const modeArg = text(args[0]).toLowerCase();
      const dryRun = modeArg === 'dry' || modeArg === 'dry-run' || modeArg === 'dryrun';
      const out = await runGrowthPipeline({ maxJobs: 2, dryRun, useLlm: false, includePublish: true });
      const st = (out && out.stages) || {};
      const lines = [
        `<b>KK Growth Pipeline ${dryRun ? '(Dry Run)' : '(Live Approval Queue)'}</b>`,
        `• Event Radar: <b>${st.eventRadar ? st.eventRadar.qualifiedLeads || 0 : 0}</b> leads (${st.eventRadar ? st.eventRadar.inserted || 0 : 0} new)`,
        `• Strategist Briefed: <b>${st.marketingStrategist ? st.marketingStrategist.processed || 0 : 0}</b>`,
        `• Design Composited: <b>${st.imageCompositor ? st.imageCompositor.processed || 0 : 0}</b>`,
        `• X Copywriter Drafts: <b>${st.xCopywriter ? st.xCopywriter.processed || 0 : 0}</b>`,
        `• Manager QC: <b>${st.managerQc ? st.managerQc.passed || 0 : 0}</b> passed / <b>${st.managerQc ? st.managerQc.failed || 0 : 0}</b> failed`,
        `• X Publisher: <b>${st.xPublisher ? st.xPublisher.published || 0 : 0}</b> published (${out && out.modularPublishEnabled ? 'ACTIVE' : 'SHADOW MODE'})`
      ];
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: out,
        replyText: lines.join('\n')
      };
    }

    if (command === '/sync-kb') {
      if (typeof runKnowledgeSync !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'KNOWLEDGE_SYNC_NOT_ATTACHED',
          command,
          replyText: 'Knowledge Librarian worker is not attached.'
        };
      }
      const dryRun = ['dry', 'dry-run', 'dryrun'].includes(text(args[0]).toLowerCase());
      const out = await runKnowledgeSync({ force: !dryRun, dryRun });
      const d = out && out.result ? out.result : out || {};
      const snap = d.snapshot || {};
      const pkgStats = snap.package_stats || {};
      const fleet = snap.fleet_summary || {};
      const lines = [
        `<b>KK Knowledge Librarian ${dryRun ? '(Dry Run)' : '(Synced)'}</b>`,
        `• แพ็กเกจเช่าที่อัปเดต: <b>${pkgStats.unique_packages || 0}</b> รายการ (จาก ${pkgStats.raw_rows || 0} แถว)`,
        `• มือถือพร้อมเช่า: <b>${fleet.phones_rentable || 0}/${fleet.phones_total || 0}</b> | เลนส์พร้อมเช่า: <b>${fleet.lenses_rentable || 0}/${fleet.lenses_total || 0}</b>`,
        `• วันที่อ้างอิง (ICT): <code>${escapeHtml(snap.bangkok_date || '-')}</code>`
      ];
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: d,
        replyText: lines.join('\n')
      };
    }

    if (command === '/ops') {
      if (typeof runBookingOps !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'BOOKING_OPS_NOT_ATTACHED',
          command,
          replyText: 'Ops Logistics worker is not attached.'
        };
      }
      const dryRun = ['dry', 'dry-run', 'dryrun'].includes(text(args[0]).toLowerCase());
      const out = await runBookingOps({ dryRun, notify: false });
      const d = out && out.result ? out.result : out || {};
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: d,
        replyText: d.digestText || 'Ops logistics check completed.'
      };
    }

    if (command === '/assets') {
      if (typeof runAssetMaintenance !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'ASSET_MAINTENANCE_NOT_ATTACHED',
          command,
          replyText: 'Asset Maintenance worker is not attached.'
        };
      }
      const dryRun = ['dry', 'dry-run', 'dryrun'].includes(text(args[0]).toLowerCase());
      const out = await runAssetMaintenance({ dryRun, notify: false });
      const d = out && out.result ? out.result : out || {};
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: d,
        replyText: d.reportText || 'Asset maintenance check completed.'
      };
    }

    if (command === '/finance') {
      if (typeof runFinanceRecon !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'FINANCE_RECON_NOT_ATTACHED',
          command,
          replyText: 'Finance Recon worker is not attached.'
        };
      }
      const arg0 = text(args[0]).toLowerCase();
      const dryRun = ['dry', 'dry-run', 'dryrun'].includes(arg0);
      const sendDailyBrief = arg0 === 'brief';
      const out = await runFinanceRecon({ dryRun, sendDailyBrief });
      const d = out && out.result ? out.result : out || {};
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: d,
        replyText: d.briefText || 'Finance reconciliation completed.'
      };
    }

    if (command === '/sales') {
      if (typeof runSalesPipeline !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'SALES_NOT_ATTACHED',
          command,
          replyText: 'Sales & CS pipeline is not attached.'
        };
      }
      const dryRun = ['dry', 'dry-run', 'dryrun'].includes(text(args[0]).toLowerCase());
      const out = await runSalesPipeline({ task: 'all', dryRun });
      const st = (out && out.stages) || {};
      const ob = st.onboarding || {};
      const as = st.afterSales || {};
      const lines = [
        `<b>KK Sales &amp; CS Suite ${dryRun ? '(Dry Run)' : (out && out.liveSalesAgentsEnabled ? '(LIVE)' : '(SHADOW MODE)')}</b>`,
        `• Booking Onboarding (คิวใกล้ถึงงาน): <b>${ob.candidates || 0}</b> รายการ (queued: ${ob.queued || 0} · sent: ${ob.sentLive || 0})`,
        `• After-Sales 4K Drive Follow-Up: <b>${as.candidates || 0}</b> รายการ (queued: ${as.queued || 0} · sent: ${as.sentLive || 0})`,
        `<i>ทดสอบตอบแชทลูกค้า: พิมพ์ <code>/cs วันที่ 20/12 ว่างไหม</code></i>`
      ];
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: out,
        replyText: lines.join('\n')
      };
    }

    if (command === '/cs') {
      if (typeof runSalesInquiry !== 'function') {
        return {
          handled: true,
          authorized: true,
          status: 'SALES_INQUIRY_NOT_ATTACHED',
          command,
          replyText: 'Sales Inquiry agent is not attached.'
        };
      }
      const sampleMsg = text(args.join(' '));
      if (!sampleMsg) {
        return {
          handled: true,
          authorized: true,
          status: 'USAGE_ERROR',
          command,
          replyText: 'Usage: <code>/cs &lt;ข้อความลูกค้าที่ต้องการทดสอบ&gt;</code>'
        };
      }
      const out = await runSalesInquiry({ message: sampleMsg, channel: 'TELEGRAM_SIM', dryRun: true });
      const d = out && out.result ? out.result : out || {};
      const lines = [
        `<b>KK Sales Inquiry Simulation</b>`,
        `• Intent: <code>${escapeHtml(d.intent || '-')}</code> | Confidence: <b>${Math.round((Number(d.confidence) || 0) * 100)}%</b>`,
        `• Auto-Handoff to CEO: <b>${d.handoffRequired ? `YES (${escapeHtml(d.handoffReason || '-')})` : 'NO'}</b>`,
        ``,
        `<b>ตัวอย่างคำตอบ:</b>`,
        escapeHtml(d.replyText || '-')
      ];
      return {
        handled: true,
        authorized: true,
        status: 'OK',
        command,
        data: d,
        replyText: lines.join('\n')
      };
    }

    return { handled: false, authorized: true, status: 'UNHANDLED' };
  }

  return {
    isOwnerUser: (uid) => isOwnerUser(uid, env),
    parseCommand,
    handleCommand
  };
}

module.exports = {
  KNOWN_COMMANDS,
  resolveOwnerId,
  isOwnerUser,
  parseCommand,
  formatAgentState,
  createKillSwitch
};
