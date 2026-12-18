'use strict';

// KK Phone Rental — Unified Ops Hub Sites Backend Aggregator (Read-Only Control Plane)
// Strict boundary: ZERO business sheet writes, ZERO storefront edits, ZERO auto-merge/deploy.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ProjectMemory = require('./kk-project-memory.js');
const ProjectMemoryLedger = require('./kk-project-memory-ledger.js');
const { getSiteOrigin } = require('./site-origin.js');

const VERSION = 'kk-ops-hub-v1';
const REGISTRY_PATH = path.join(__dirname, 'kk-ops-hub-registry.json');
const STATUS_MD_PATH = path.resolve(__dirname, '..', 'STATUS.md');

const STATUSES = ['passed', 'checking', 'blocked', 'awaiting_evidence'];
const CATEGORIES = [
  'tech_backlog',
  'release_gate',
  'booking_ops',
  'storefront_qa',
  'event_scanner',
  'competitor_pricing'
];
const PLATFORMS = ['github', 'vercel', 'line', 'make', 'telegram', 'supabase'];
const RECORD_TYPES = ['work_item_update', 'evidence_note', 'competitor_price'];

const SAFETY_POLICY = Object.freeze({
  mode: 'READ_ONLY_CONTROL_PLANE',
  read_only_default: true,
  auto_merge: false,
  auto_deploy: false,
  auto_production_write: false,
  auto_storefront_edit: false,
  requires_safety_gates: true,
  write_zone_url: '/admin/app',
  audit_zone_url: '/admin/operations-dashboard.html',
  analytics_zone_url: '/admin/rental-analytics.html'
});

const SENSITIVE_PATTERN = /\b(?:0\d{8,9}|password|passwd|secret|token|api[_ -]?key|bearer\s+\S+|customer[_ -]?phone|customer[_ -]?name|line_channel_secret|supabase_service_role)\b/i;

function text(v, max = 500) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function hasEnv(env, key) {
  return Boolean(env && String(env[key] || '').trim());
}

function safeHttpsUrl(raw) {
  const s = text(raw, 1000);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return '';
    return u.href;
  } catch (_) {
    return '';
  }
}

function bangkokIsoNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now);
  const p = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+07:00`;
}

function bangkokDate(now = new Date()) {
  return bangkokIsoNow(now).slice(0, 10);
}

function isoDate(raw) {
  const s = text(raw, 40);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function normalizeStatus(raw) {
  const s = text(raw, 40).toLowerCase();
  if (STATUSES.includes(s)) return s;
  if (['done', 'pass', 'ok', 'ready', 'completed', 'verified'].includes(s)) return 'passed';
  if (['in_progress', 'optional_upgrade', 'backlog', 'active', 'review', 'pending_check'].includes(s)) return 'checking';
  if (['fail', 'failed', 'error', 'hold', 'critical'].includes(s)) return 'blocked';
  if (['waiting_for_owner', 'deferred_by_owner', 'pending_evidence', 'needs_evidence'].includes(s)) return 'awaiting_evidence';
  return 'checking';
}

function normalizeCategory(raw) {
  const c = text(raw, 40).toLowerCase();
  return CATEGORIES.includes(c) ? c : 'tech_backlog';
}

function normalizePlatforms(list) {
  const arr = Array.isArray(list) ? list : [list];
  return [...new Set(arr.map(x => text(x, 30).toLowerCase()).filter(x => PLATFORMS.includes(x)))];
}

function loadRegistry(registryPath = REGISTRY_PATH) {
  const raw = fs.readFileSync(registryPath, 'utf8');
  const parsed = JSON.parse(raw);
  return {
    schema_version: text(parsed.schema_version || 'kk-ops-hub-registry-v1', 60),
    updated_at: text(parsed.updated_at || '', 40),
    repository: text(parsed.repository || 'mikesd1995/kk-phone-rental-vercel', 120),
    platform_links: parsed.platform_links && typeof parsed.platform_links === 'object' ? parsed.platform_links : {},
    work_items: Array.isArray(parsed.work_items) ? parsed.work_items : [],
    competitor_prices: Array.isArray(parsed.competitor_prices) ? parsed.competitor_prices : []
  };
}

function tryReadStatusMarkdown(statusPath = STATUS_MD_PATH) {
  try {
    if (!fs.existsSync(statusPath)) return '';
    return fs.readFileSync(statusPath, 'utf8');
  } catch (_) {
    return '';
  }
}

function parseStatusBoard(markdown) {
  const src = String(markdown || '');
  if (!src.trim()) return [];
  const lines = src.split(/\r?\n/);
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    if (/^\|\s*:?---/.test(trimmed)) continue;
    const cells = trimmed.split('|').slice(1, -1).map(c => c.trim());
    if (cells.length < 6) continue;
    if (cells[0].toLowerCase() === 'task') continue;
    const rawStatus = cells[3].replace(/`/g, '').trim();
    rows.push({
      task: text(cells[0], 200),
      owner: text(cells[1], 80),
      branch_or_pr: text(cells[2].replace(/`/g, ''), 120),
      raw_status: text(rawStatus, 60),
      status: normalizeStatus(rawStatus),
      weighted_pct: text(cells[4], 20),
      next_step: text(cells[5], 320)
    });
  }
  return rows;
}

function inspectPlatforms({ env = process.env, siteOrigin = '', ledgerState = null, writeHealth = null, platformLinks = {} } = {}) {
  const origin = siteOrigin || getSiteOrigin(env);
  const sha = text(env.VERCEL_GIT_COMMIT_SHA || env.GITHUB_SHA || '', 40);
  const ref = text(env.VERCEL_GIT_COMMIT_REF || env.GITHUB_REF_NAME || 'main', 80);
  const vercelEnv = text(env.VERCEL_ENV || 'local', 40);
  const pinStore = text(env.KK_ADMIN_PIN_RATE_STORE || 'memory', 32).toLowerCase();
  const digestTransport = text(env.KK_OWNER_DIGEST_TRANSPORT || 'line', 32).toLowerCase();
  const lineQuotaGuard = ['1', 'true', 'yes', 'on'].includes(text(env.KK_LINE_NONCRITICAL_QUOTA_GUARD || '', 16).toLowerCase());
  const makeConfigured = hasEnv(env, 'KK_ADMIN_MAKE_WEBHOOK_URL') || hasEnv(env, 'MAKE_WEBHOOK_URL') || hasEnv(env, 'KK_MAKE_OWNER_WEBHOOK_URL');
  const lineConfigured = hasEnv(env, 'LINE_CHANNEL_ACCESS_TOKEN') || hasEnv(env, 'KK_LINE_CHANNEL_ACCESS_TOKEN') || hasEnv(env, 'LINE_LOGIN_CHANNEL_ID');
  const telegramConfigured = hasEnv(env, 'TELEGRAM_BOT_TOKEN') || hasEnv(env, 'KK_TELEGRAM_BOT_TOKEN');
  const supabaseLedger = ledgerState || ProjectMemoryLedger.configState(env);

  const linkOf = key => (platformLinks && platformLinks[key] && typeof platformLinks[key] === 'object') ? platformLinks[key] : {};

  return {
    github: {
      id: 'github',
      label: 'GitHub',
      status: 'passed',
      read_only_summary: sha ? `Commit ${sha.slice(0, 7)} (${ref})` : `Branch ${ref} (CI/PR Gate)`,
      url: safeHttpsUrl(linkOf('github').url) || 'https://github.com/mikesd1995/kk-phone-rental-vercel',
      secondary_url: safeHttpsUrl(linkOf('github').actions_url) || 'https://github.com/mikesd1995/kk-phone-rental-vercel/actions',
      signals: {
        commit_sha_short: sha ? sha.slice(0, 7) : '',
        branch_ref: ref,
        auto_merge_allowed: false
      }
    },
    vercel: {
      id: 'vercel',
      label: 'Vercel',
      status: hasEnv(env, 'KK_ADMIN_PIN') ? 'passed' : 'checking',
      read_only_summary: `${vercelEnv} · 10/12 APIs · PIN Store: ${pinStore}`,
      url: safeHttpsUrl(linkOf('vercel').url) || 'https://vercel.com/dashboard',
      secondary_url: safeHttpsUrl(origin),
      signals: {
        environment: vercelEnv,
        site_origin: origin,
        api_functions_used: 10,
        api_functions_limit: 12,
        admin_pin_configured: hasEnv(env, 'KK_ADMIN_PIN'),
        admin_pin_rate_store: pinStore,
        auto_deploy_allowed: false
      }
    },
    line: {
      id: 'line',
      label: 'LINE',
      status: lineConfigured ? 'passed' : 'checking',
      read_only_summary: lineConfigured
        ? `Configured · Quota Guard: ${lineQuotaGuard ? 'ON' : 'OFF'} · Digest: ${digestTransport}`
        : `Quota Guard: ${lineQuotaGuard ? 'ON' : 'OFF'} · ตรวจ env บน Production`,
      url: safeHttpsUrl(linkOf('line').url) || 'https://manager.line.biz/',
      secondary_url: origin ? `${origin}/portal/` : '',
      signals: {
        configured: lineConfigured,
        noncritical_quota_guard: lineQuotaGuard,
        owner_digest_transport: digestTransport
      }
    },
    make: {
      id: 'make',
      label: 'Make',
      status: writeHealth && writeHealth.ok === true ? 'passed' : (makeConfigured ? 'checking' : 'awaiting_evidence'),
      read_only_summary: writeHealth && writeHealth.stage
        ? `Write Gate: ${text(writeHealth.stage, 60)}`
        : (makeConfigured ? 'Webhook configured (Read-Only Gate)' : 'ตรวจสอบสถานะ Make Bridge บน Production'),
      url: safeHttpsUrl(linkOf('make').url) || 'https://www.make.com/en/login',
      secondary_url: '',
      signals: {
        configured: makeConfigured,
        write_control_stage: writeHealth && writeHealth.stage ? text(writeHealth.stage, 60) : 'NOT_PROBED'
      }
    },
    telegram: {
      id: 'telegram',
      label: 'Telegram',
      status: telegramConfigured ? 'passed' : (digestTransport === 'telegram' ? 'blocked' : 'checking'),
      read_only_summary: telegramConfigured
        ? `Bot configured · Digest Transport: ${digestTransport}`
        : `Digest Transport: ${digestTransport} · ตรวจ Bot Token บน Production`,
      url: safeHttpsUrl(linkOf('telegram').url) || 'https://web.telegram.org/',
      secondary_url: '',
      signals: {
        configured: telegramConfigured,
        owner_digest_active: digestTransport === 'telegram'
      }
    },
    supabase: {
      id: 'supabase',
      label: 'Supabase',
      status: supabaseLedger.configured ? 'passed' : (supabaseLedger.enabled ? 'checking' : 'awaiting_evidence'),
      read_only_summary: supabaseLedger.configured
        ? `Ledger ${supabaseLedger.mode} (${supabaseLedger.direct_configured ? 'Read+Append' : 'Read-Only'})`
        : 'Ledger ยังไม่เปิด Direct/OIDC (ใช้ Local Draft + Export ได้)',
      url: safeHttpsUrl(linkOf('supabase').url) || 'https://supabase.com/dashboard',
      secondary_url: '',
      signals: {
        ledger_enabled: Boolean(supabaseLedger.enabled),
        ledger_configured: Boolean(supabaseLedger.configured),
        ledger_mode: text(supabaseLedger.mode || 'disabled', 32),
        ledger_writable: Boolean(supabaseLedger.direct_configured),
        table: ProjectMemoryLedger.TABLE
      }
    }
  };
}

function parseLedgerEvidence(rows) {
  const history = [];
  const competitorUpdates = [];
  const itemOverrides = new Map();
  const safeRows = Array.isArray(rows) ? rows : [];

  for (const row of safeRows) {
    const summary = text(row.summary, 1200);
    const domain = text(row.domain, 60).toLowerCase();
    const refs = Array.isArray(row.evidence_refs) ? row.evidence_refs : [];
    const links = refs.map(safeHttpsUrl).filter(Boolean);
    const tags = refs.filter(r => !/^https?:\/\//i.test(String(r || '')));
    const refMap = {};
    for (const tag of tags) {
      const idx = String(tag).indexOf(':');
      if (idx > 0) refMap[String(tag).slice(0, idx).toLowerCase()] = String(tag).slice(idx + 1);
    }

    const mappedStatus = normalizeStatus(refMap.ops_status || row.status);
    const category = CATEGORIES.includes(refMap.category) ? refMap.category : (CATEGORIES.includes(domain) ? domain : 'release_gate');
    const workItemId = text(refMap.work_item || '', 80);

    history.push({
      id: text(row.memory_id, 160),
      at: text(row.occurred_at, 40),
      actor: text(row.source || 'Supabase Ledger', 80),
      category,
      work_item_id: workItemId,
      status: mappedStatus,
      summary,
      evidence_links: links,
      storage: 'supabase_ledger'
    });

    if (workItemId && !itemOverrides.has(workItemId)) {
      itemOverrides.set(workItemId, {
        status: mappedStatus,
        updated_at: text(row.occurred_at, 40),
        note: summary,
        evidence_links: links
      });
    }

    if (refMap.record_type === 'competitor_price' && refMap.model) {
      const compPrice = Number(refMap.competitor_price);
      const kkPrice = Number(refMap.kk_price);
      competitorUpdates.push({
        id: text(row.memory_id, 160),
        competitor_name: text(refMap.competitor || 'คู่แข่ง', 120),
        device_model: text(refMap.model, 140),
        package_tier: text(refMap.tier || 'phone_only', 40),
        kk_price_thb: Number.isFinite(kkPrice) && kkPrice >= 0 ? kkPrice : null,
        competitor_price_thb: Number.isFinite(compPrice) && compPrice >= 0 ? compPrice : null,
        checked_date: isoDate(row.occurred_at) || '',
        status: mappedStatus,
        source_url: links[0] || '',
        notes: summary,
        storage: 'supabase_ledger'
      });
    }
  }

  return { history, competitorUpdates, itemOverrides };
}

function buildCloseoutSummary(workItems) {
  const counts = { passed: 0, checking: 0, blocked: 0, awaiting_evidence: 0, total: workItems.length };
  const mustClose = [];
  const nextActions = [];

  for (const item of workItems) {
    if (Object.hasOwn(counts, item.status)) counts[item.status] += 1;
    if (item.status !== 'passed' && (item.must_close || item.priority === 'P0' || item.priority === 'P1')) {
      mustClose.push({
        id: item.id,
        title: item.title,
        category: item.category,
        status: item.status,
        priority: item.priority,
        owner: item.owner,
        mode_boundary: item.mode_boundary,
        next_action: item.next_action,
        platforms: item.platforms
      });
    }
    if (item.status !== 'passed' && item.next_action) {
      nextActions.push({
        id: item.id,
        title: item.title,
        category: item.category,
        status: item.status,
        priority: item.priority,
        next_action: item.next_action
      });
    }
  }

  const priorityRank = { P0: 0, P1: 1, P2: 2 };
  const statusRank = { blocked: 0, awaiting_evidence: 1, checking: 2, passed: 3 };
  const sorter = (a, b) =>
    (statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) ||
    (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9);

  mustClose.sort(sorter);
  nextActions.sort(sorter);

  return { counts, must_close: mustClose, next_actions: nextActions };
}

function buildOpsHubSnapshot({
  env = process.env,
  siteOrigin = '',
  registry = null,
  statusMarkdown = null,
  ledgerResult = null,
  writeHealth = null,
  now = new Date()
} = {}) {
  const reg = registry || loadRegistry();
  const origin = siteOrigin || getSiteOrigin(env);
  const ledgerState = ProjectMemoryLedger.configState(env);
  const platforms = inspectPlatforms({
    env,
    siteOrigin: origin,
    ledgerState,
    writeHealth,
    platformLinks: reg.platform_links
  });

  const md = statusMarkdown === null ? tryReadStatusMarkdown() : String(statusMarkdown || '');
  const statusBoardRows = parseStatusBoard(md);

  const ledgerRows = ledgerResult && Array.isArray(ledgerResult.rows) ? ledgerResult.rows : [];
  const parsedLedger = parseLedgerEvidence(ledgerRows);

  const workItems = reg.work_items.map(raw => {
    const id = text(raw.id, 80);
    const override = parsedLedger.itemOverrides.get(id);
    const baseLinks = Array.isArray(raw.evidence_links)
      ? raw.evidence_links
          .map(x => ({ label: text(x.label || x.url, 120), url: safeHttpsUrl(x.url) }))
          .filter(x => x.url)
      : [];
    const mergedLinks = [...baseLinks];
    if (override && Array.isArray(override.evidence_links)) {
      for (const u of override.evidence_links) {
        if (!mergedLinks.some(x => x.url === u)) mergedLinks.push({ label: 'Ledger Evidence', url: u });
      }
    }
    const baseHistory = Array.isArray(raw.history)
      ? raw.history.map(h => ({
          at: text(h.at, 40),
          actor: text(h.actor || 'Registry', 80),
          status: normalizeStatus(h.status),
          note: text(h.note, 500),
          storage: 'registry'
        }))
      : [];

    return {
      id,
      title: text(raw.title, 220),
      category: normalizeCategory(raw.category),
      status: override ? override.status : normalizeStatus(raw.status),
      priority: ['P0', 'P1', 'P2'].includes(text(raw.priority, 4)) ? text(raw.priority, 4) : 'P1',
      owner: text(raw.owner || 'Owner + Agents', 80),
      date: isoDate(raw.date) || bangkokDate(now),
      updated_at: (override && override.updated_at) || text(raw.updated_at || reg.updated_at, 40),
      mode_boundary: raw.mode_boundary === 'gated_write' ? 'gated_write' : 'read_only',
      must_close: Boolean(raw.must_close),
      platforms: normalizePlatforms(raw.platforms),
      summary: text(raw.summary, 600),
      next_action: text(raw.next_action, 320),
      safety_gates: Array.isArray(raw.safety_gates) ? raw.safety_gates.map(g => text(g, 200)).filter(Boolean) : [],
      evidence_links: mergedLinks,
      history: baseHistory
    };
  });

  // Merge chronological audit history from registry + Supabase ledger (newest first)
  const changeHistory = [...parsedLedger.history];
  for (const item of workItems) {
    for (const h of item.history) {
      changeHistory.push({
        id: `${item.id}:${h.at}`,
        at: h.at,
        actor: h.actor,
        category: item.category,
        work_item_id: item.id,
        status: h.status,
        summary: `${item.title} — ${h.note}`,
        evidence_links: item.evidence_links.map(l => l.url),
        storage: h.storage
      });
    }
  }
  changeHistory.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  const competitorPrices = [
    ...parsedLedger.competitorUpdates,
    ...reg.competitor_prices.map(c => ({
      id: text(c.id, 80),
      competitor_name: text(c.competitor_name, 140),
      device_model: text(c.device_model, 140),
      package_tier: text(c.package_tier || 'phone_only', 40),
      kk_price_thb: Number.isFinite(Number(c.kk_price_thb)) ? Number(c.kk_price_thb) : null,
      competitor_price_thb: c.competitor_price_thb === null || c.competitor_price_thb === '' ? null : (Number.isFinite(Number(c.competitor_price_thb)) ? Number(c.competitor_price_thb) : null),
      checked_date: isoDate(c.checked_date) || bangkokDate(now),
      status: normalizeStatus(c.status),
      source_url: safeHttpsUrl(c.source_url),
      notes: text(c.notes, 400),
      storage: 'registry'
    }))
  ];

  return {
    ok: true,
    version: VERSION,
    generated_at: bangkokIsoNow(now),
    registry_updated_at: reg.updated_at,
    site_origin: origin,
    repository: reg.repository,
    safety_policy: SAFETY_POLICY,
    platforms,
    status_board_synced: statusBoardRows.length > 0,
    status_board_rows: statusBoardRows,
    work_items: workItems,
    competitor_prices: competitorPrices,
    change_history: changeHistory.slice(0, 150),
    closeout_summary: buildCloseoutSummary(workItems),
    ledger: {
      enabled: Boolean(ledgerState.enabled),
      configured: Boolean(ledgerState.configured),
      mode: text(ledgerState.mode || 'disabled', 32),
      writable: Boolean(ledgerState.direct_configured),
      read_ok: ledgerResult ? Boolean(ledgerResult.ok) : false,
      read_error: ledgerResult && ledgerResult.error_code ? text(ledgerResult.error_code, 80) : '',
      row_count: ledgerRows.length
    },
    business_writes: 0,
    google_sheet_writes: 0
  };
}

function validateEvidenceRecord(payload = {}, now = new Date()) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const recordType = RECORD_TYPES.includes(text(input.record_type, 40)) ? text(input.record_type, 40) : 'evidence_note';
  const category = normalizeCategory(input.category || (recordType === 'competitor_price' ? 'competitor_pricing' : 'release_gate'));
  const status = normalizeStatus(input.status || 'checking');
  const workItemId = text(input.work_item_id || '', 80).replace(/[^a-zA-Z0-9._:-]/g, '');
  const summary = text(input.summary || '', 800);
  const nextAction = text(input.next_action || '', 260);
  const actor = text(input.actor || 'Owner Admin', 60);
  const platforms = normalizePlatforms(input.platforms || []);
  const rawLinks = Array.isArray(input.evidence_links) ? input.evidence_links : (input.evidence_url ? [input.evidence_url] : []);
  const links = [];
  const errors = [];

  for (const rawLink of rawLinks) {
    const cleaned = text(rawLink, 1000);
    if (!cleaned) continue;
    const safe = safeHttpsUrl(cleaned);
    if (!safe) errors.push('EVIDENCE_URL_MUST_BE_HTTPS');
    else links.push(safe);
  }

  if (summary.length < 8) errors.push('SUMMARY_TOO_SHORT');
  if (SENSITIVE_PATTERN.test(summary) || SENSITIVE_PATTERN.test(nextAction) || SENSITIVE_PATTERN.test(actor)) {
    errors.push('SENSITIVE_CONTENT_REJECTED');
  }

  let competitor = null;
  if (recordType === 'competitor_price') {
    const compName = text(input.competitor_name, 120);
    const model = text(input.device_model, 140);
    const tier = text(input.package_tier || 'phone_only', 40);
    const kkPrice = Number(input.kk_price_thb);
    const compPrice = Number(input.competitor_price_thb);
    if (!compName) errors.push('COMPETITOR_NAME_REQUIRED');
    if (!model) errors.push('DEVICE_MODEL_REQUIRED');
    if (!Number.isFinite(kkPrice) || kkPrice < 0 || kkPrice > 50000) errors.push('KK_PRICE_INVALID');
    if (!Number.isFinite(compPrice) || compPrice < 0 || compPrice > 50000) errors.push('COMPETITOR_PRICE_INVALID');
    if (SENSITIVE_PATTERN.test(compName) || SENSITIVE_PATTERN.test(model)) errors.push('SENSITIVE_CONTENT_REJECTED');
    competitor = {
      competitor_name: compName,
      device_model: model,
      package_tier: tier,
      kk_price_thb: kkPrice,
      competitor_price_thb: compPrice,
      delta_thb: Number.isFinite(compPrice - kkPrice) ? compPrice - kkPrice : null
    };
  }

  const stamp = bangkokIsoNow(now);
  const compactTs = stamp.replace(/[^0-9]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  const memoryId = `kk:ops-hub:${category}:${compactTs}:${rand}`;

  const evidenceRefs = [
    ...links,
    `record_type:${recordType}`,
    `category:${category}`,
    `ops_status:${status}`
  ];
  if (workItemId) evidenceRefs.push(`work_item:${workItemId}`);
  if (platforms.length) evidenceRefs.push(`platforms:${platforms.join(',')}`);
  if (competitor) {
    evidenceRefs.push(`competitor:${competitor.competitor_name.replace(/:/g, '-')}`);
    evidenceRefs.push(`model:${competitor.device_model.replace(/:/g, '-')}`);
    evidenceRefs.push(`tier:${competitor.package_tier}`);
    evidenceRefs.push(`kk_price:${competitor.kk_price_thb}`);
    evidenceRefs.push(`competitor_price:${competitor.competitor_price_thb}`);
  }

  const memoryItem = {
    memory_id: memoryId,
    occurred_at: stamp,
    kind: status === 'blocked' ? 'BLOCKER' : (status === 'passed' ? 'ACCEPTANCE' : 'NEXT_ACTION'),
    domain: 'ops_hub',
    summary: nextAction ? `${summary} | Next: ${nextAction}` : summary,
    status: 'ACTIVE',
    evidence_refs: evidenceRefs,
    supersedes: [],
    source: `ops-hub:${actor}`
  };

  const memCheck = ProjectMemory.normalize(memoryItem);
  for (const e of memCheck.errors) {
    if (!errors.includes(e)) errors.push(e);
  }

  return {
    ok: errors.length === 0,
    errors,
    record: {
      id: memoryId,
      at: stamp,
      record_type: recordType,
      category,
      status,
      work_item_id: workItemId,
      actor,
      platforms,
      summary,
      next_action: nextAction,
      evidence_links: links,
      competitor
    },
    memory_item: memCheck.item
  };
}

async function fetchOpsHubSnapshot({ env = process.env, siteOrigin = '', ledgerModule = ProjectMemoryLedger, writeHealthFn = null, now = new Date() } = {}) {
  let ledgerResult = { ok: false, rows: [], error_code: '' };
  try {
    const res = await ledgerModule.listEvents({
      env,
      domains: ['ops_hub', 'release_gate', 'competitor_pricing', 'storefront_qa', 'booking_ops', 'event_scanner', 'tech_backlog'],
      limit: 120
    });
    ledgerResult = { ok: Boolean(res && res.ok), rows: Array.isArray(res && res.rows) ? res.rows : [], error_code: '' };
  } catch (err) {
    ledgerResult = { ok: false, rows: [], error_code: text(err && err.code || 'LEDGER_READ_UNAVAILABLE', 80) };
  }

  let writeHealth = null;
  if (typeof writeHealthFn === 'function') {
    try { writeHealth = await writeHealthFn(); } catch (_) { writeHealth = null; }
  }

  return buildOpsHubSnapshot({ env, siteOrigin, ledgerResult, writeHealth, now });
}

async function recordOpsHubEvent({ env = process.env, payload = {}, ledgerModule = ProjectMemoryLedger, now = new Date() } = {}) {
  const checked = validateEvidenceRecord(payload, now);
  if (!checked.ok) {
    return { ok: false, status: 400, error_code: 'OPS_HUB_RECORD_INVALID', errors: checked.errors, business_writes: 0, google_sheet_writes: 0 };
  }

  const cfg = ledgerModule.configState(env);
  if (!cfg.direct_configured) {
    return {
      ok: true,
      status: 200,
      persisted: 'local_only_ledger_readonly',
      reason: cfg.enabled ? 'SUPABASE_DIRECT_WRITE_NOT_CONFIGURED' : 'PROJECT_MEMORY_LEDGER_DISABLED',
      record: Object.assign({}, checked.record, { storage: 'local_draft' }),
      business_writes: 0,
      google_sheet_writes: 0
    };
  }

  try {
    const saved = await ledgerModule.recordEvent({ env, item: checked.memory_item });
    return {
      ok: true,
      status: 201,
      persisted: 'supabase_ledger',
      memory_id: saved.memory_id,
      record: Object.assign({}, checked.record, { storage: 'supabase_ledger' }),
      business_writes: 0,
      google_sheet_writes: 0
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error_code: text(err && err.code || 'OPS_HUB_LEDGER_WRITE_FAILED', 80),
      business_writes: 0,
      google_sheet_writes: 0
    };
  }
}

async function runUltraDeepReadOnlyScan({
  env = process.env,
  payload = {},
  runner = null,
  fetchImpl = global.fetch,
  now = new Date()
} = {}) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const defaultMonth = bangkokDate(now).slice(0, 7);
  const rawMonth = text(input.month || defaultMonth, 16);
  if (!/^\d{4}-\d{2}$/.test(rawMonth)) {
    return {
      ok: false,
      status: 400,
      error_code: 'ULTRA_DEEP_MONTH_INVALID',
      message: 'เดือนต้องอยู่ในรูปแบบ YYYY-MM เช่น 2026-12',
      production_writes: 0,
      business_writes: 0,
      google_sheet_writes: 0
    };
  }
  const scanMode = text(input.scan_mode || 'ultra_deep', 32).toLowerCase() === 'smart_operational'
    ? 'smart_operational'
    : 'ultra_deep';
  const operational = scanMode === 'smart_operational';
  const UltraDeepDirect = runner || require('./kk-ultra-deep-direct-zero-cost.js');
  const correlationId = `ops-hub-readonly-${bangkokIsoNow(now).replace(/[^0-9]/g, '').slice(0, 14)}-${crypto.randomBytes(2).toString('hex')}`;

  try {
    // Hard read-only invariant: NEVER allow executeWrites: true from Ops Hub.
    const result = await UltraDeepDirect.run(
      { month: rawMonth, location: 'Bangkok Metropolitan Region Thailand' },
      { executeWrites: false, operational, env, fetchImpl, correlation_id: correlationId }
    );
    if (Number(result && result.production_writes || 0) !== 0) {
      return {
        ok: false,
        status: 500,
        error_code: 'READ_ONLY_WRITE_INVARIANT_BROKEN',
        production_writes: 0,
        business_writes: 0,
        google_sheet_writes: 0
      };
    }

    const plan = result && result.v2_read_only && result.v2_read_only.plan ? result.v2_read_only.plan : null;
    const rawDecisions = plan && Array.isArray(plan.decisions) ? plan.decisions : [];
    const plannedEvents = rawDecisions.slice(0, 30).map(dec => ({
      event_key: text(dec && dec.event_key, 120),
      action: text(dec && (dec.action || dec.decision || dec.type) || 'REVIEW', 40),
      title: text(dec && (dec.event_name || dec.title || (dec.candidate && dec.candidate.title)) || '', 180),
      event_date: isoDate(dec && (dec.event_date || (dec.candidate && dec.candidate.event_date))) || '',
      venue: text(dec && (dec.venue || (dec.candidate && dec.candidate.venue)) || '', 140),
      reason: text(dec && dec.reason || '', 200)
    }));

    const blockers = [];
    if (Array.isArray(result && result.blockers)) blockers.push(...result.blockers);
    if (result && result.discovery && Array.isArray(result.discovery.blockers)) blockers.push(...result.discovery.blockers);
    if (result && result.discovery && result.discovery.diagnostic && Array.isArray(result.discovery.diagnostic.blockers)) {
      blockers.push(...result.discovery.diagnostic.blockers);
    }
    const uniqueBlockers = [...new Set(blockers.map(b => text(b, 160)).filter(Boolean))].slice(0, 12);

    return {
      ok: true,
      status: 200,
      scan_status: text(result && result.status || 'UNKNOWN', 80),
      scan_mode: scanMode,
      month: rawMonth,
      ran_at: bangkokIsoNow(now),
      runtime_version: text(result && result.version || UltraDeepDirect.VERSION || '', 80),
      read_only: true,
      summary: {
        candidate_count: Number(result && result.discovery && result.discovery.candidate_count || 0),
        verified_count: Number(result && result.verifier && result.verifier.verified_count || 0),
        hold_count: Number(result && result.verifier && result.verifier.hold_count || 0),
        competitor_evidence_count: Number(result && result.competitor_price_scan && result.competitor_price_scan.evidence_count || 0),
        commercial_ready_count: Number(result && result.commercial && result.commercial.ready_count || 0),
        commercial_hold_count: Number(result && result.commercial && result.commercial.hold_count || 0),
        planned_mutations_count: plan && Array.isArray(plan.mutations) ? plan.mutations.length : 0,
        preflight_existing_events: Number(result && result.preflight && result.preflight.existing_event_count || 0),
        preflight_storefront_events: Number(result && result.preflight && result.preflight.storefront_event_count || 0)
      },
      planned_events: plannedEvents,
      blockers: uniqueBlockers,
      production_writes: 0,
      business_writes: 0,
      google_sheet_writes: 0
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error_code: text(err && err.code || 'ULTRA_DEEP_SCAN_FAILED', 80),
      message: text(err && err.message || 'ไม่สามารถรัน Ultra Deep Scan ได้', 220),
      month: rawMonth,
      scan_mode: scanMode,
      ran_at: bangkokIsoNow(now),
      production_writes: 0,
      business_writes: 0,
      google_sheet_writes: 0
    };
  }
}

module.exports = {
  VERSION,
  STATUSES,
  CATEGORIES,
  PLATFORMS,
  RECORD_TYPES,
  SAFETY_POLICY,
  REGISTRY_PATH,
  loadRegistry,
  parseStatusBoard,
  inspectPlatforms,
  buildCloseoutSummary,
  buildOpsHubSnapshot,
  validateEvidenceRecord,
  fetchOpsHubSnapshot,
  recordOpsHubEvent,
  runUltraDeepReadOnlyScan,
  _test: {
    safeHttpsUrl,
    bangkokIsoNow,
    bangkokDate,
    isoDate,
    normalizeStatus,
    normalizeCategory,
    normalizePlatforms,
    parseLedgerEvidence
  }
};
