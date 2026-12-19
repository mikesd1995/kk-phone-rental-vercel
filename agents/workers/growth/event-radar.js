'use strict';

// Agent 04: event-radar (Growth Lead Discovery Worker)
// Strictly read-only access to public storefront sheets (08_Web_Ready & 09_Web_Packages via role='growth').
// Enqueues deduplicated EVENT_LEAD jobs (status='NEW') for upcoming open events.
// NEVER publishes directly to X or Telegram.

const { createSheetsReader } = require('../../shared/sheets-reader');

const AGENT_NAME = 'event-radar';
const DEPARTMENT = 'growth';
const DEFAULT_LOOKAHEAD_DAYS = 21;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function parseIsoDateKey(raw) {
  const s = text(raw);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

function bangkokTodayKey(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const y = bkk.getUTCFullYear();
  const m = String(bkk.getUTCMonth() + 1).padStart(2, '0');
  const day = String(bkk.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysBetweenDateKeys(fromKey, toKey) {
  if (!fromKey || !toKey) return null;
  const a = Date.parse(`${fromKey}T00:00:00Z`);
  const b = Date.parse(`${toKey}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

function isOpenForGrowth(row = {}) {
  const status = text(row.booking_status_for_web || row.status).toUpperCase();
  if (!status) return false;
  if (/(CLOSED|HIDDEN|SOLD|FULL|CANCEL|DRAFT|INACTIVE)/.test(status)) return false;
  const phones = Number(row.available_phone_count ?? row.available_phones ?? 0);
  const lenses = Number(row.available_lens_count ?? row.available_lenses ?? 0);
  return phones > 0 || lenses > 0 || status === 'AVAILABLE' || status === 'OPEN';
}

function computeLeadPriority(daysAway) {
  if (daysAway <= 1) return 1;
  if (daysAway <= 3) return 2;
  if (daysAway <= 7) return 3;
  if (daysAway <= 14) return 4;
  return 5;
}

function discoverUpcomingEventLeads(webReadyRows = [], { now = new Date(), lookaheadDays = DEFAULT_LOOKAHEAD_DAYS, maxLeads = 10 } = {}) {
  const todayKey = bangkokTodayKey(now);
  const leads = [];

  for (const row of Array.isArray(webReadyRows) ? webReadyRows : []) {
    if (!isOpenForGrowth(row)) continue;
    const eventId = text(row.event_id);
    const eventName = text(row.event_name);
    const eventDate = parseIsoDateKey(row.event_date || row.event_date_text);
    if (!eventId || !eventName || !eventDate) continue;

    const daysAway = daysBetweenDateKeys(todayKey, eventDate);
    if (daysAway == null || daysAway < 0 || daysAway > lookaheadDays) continue;

    leads.push({
      idempotencyKey: `event_lead:${eventId}:${eventDate}`,
      event_id: eventId,
      event_name: eventName,
      event_date: eventDate,
      venue: text(row.venue),
      poster_url: text(row.poster_image_url || row.poster_url),
      event_note: text(row.event_note),
      available_phone_count: Number(row.available_phone_count) || 0,
      available_lens_count: Number(row.available_lens_count) || 0,
      days_away: daysAway,
      priority: computeLeadPriority(daysAway)
    });
  }

  leads.sort((a, b) => a.days_away - b.days_away || a.event_id.localeCompare(b.event_id));
  return leads.slice(0, Math.max(1, Number(maxLeads) || 10));
}

function createEventRadarWorker({
  supabase,
  sheetsReader = null,
  workerRunner = null,
  env = process.env,
  now = () => new Date(),
  lookaheadDays = DEFAULT_LOOKAHEAD_DAYS
} = {}) {
  if (!supabase) throw new Error('createEventRadarWorker requires supabase');
  // Strictly lock to public growth role (08_Web_Ready + 09_Web_Packages only).
  const reader = sheetsReader || createSheetsReader({ role: 'growth', env });

  async function scanAndEnqueue({ maxLeads = 5 } = {}) {
    const execute = async () => {
      const rows = await reader.readWebReady();
      const leads = discoverUpcomingEventLeads(rows, {
        now: now(),
        lookaheadDays,
        maxLeads
      });

      const enqueued = [];
      let insertedCount = 0;
      let duplicateCount = 0;

      for (const lead of leads) {
        const res = await supabase.enqueueJob({
          idempotencyKey: lead.idempotencyKey,
          jobType: 'EVENT_LEAD',
          ownerAgent: 'marketing-strategist',
          status: 'NEW',
          priority: lead.priority,
          payload: {
            event_id: lead.event_id,
            event_name: lead.event_name,
            event_date: lead.event_date,
            venue: lead.venue,
            poster_url: lead.poster_url,
            event_note: lead.event_note,
            days_away: lead.days_away
          }
        });
        if (res.inserted) insertedCount += 1;
        else duplicateCount += 1;
        enqueued.push({
          inserted: res.inserted,
          jobId: res.job ? res.job.id : null,
          event_id: lead.event_id,
          event_date: lead.event_date
        });
      }

      return {
        result: {
          scannedRows: Array.isArray(rows) ? rows.length : 0,
          qualifiedLeads: leads.length,
          inserted: insertedCount,
          duplicates: duplicateCount,
          items: enqueued
        },
        action: 'event_radar_scan',
        metadata: {
          scanned_rows: Array.isArray(rows) ? rows.length : 0,
          qualified: leads.length,
          inserted: insertedCount,
          duplicates: duplicateCount
        }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 720,
        usesLlm: false,
        action: 'event_radar_scan',
        execute
      });
    }
    const out = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: out.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    run: scanAndEnqueue
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  DEFAULT_LOOKAHEAD_DAYS,
  bangkokTodayKey,
  daysBetweenDateKeys,
  isOpenForGrowth,
  discoverUpcomingEventLeads,
  createEventRadarWorker
};
