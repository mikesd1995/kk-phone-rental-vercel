'use strict';

// Agent 08: x-publisher (Zero-LLM Approved-Only X Publisher)
// Enforces TWO mandatory safety gates:
//   1. Strict CEO Approval Gate: refuses any job not in status === 'APPROVED' (fail-closed).
//   2. Feature Flag Guard: requires USE_MODULAR_X_WORKERS=true to publish live; otherwise runs
//      in shadow mode (logs shadow_skipped without calling X API or touching legacy Growth Bot).

const XPublisher = require('../../../server/kk-x-publisher');
const PromoCardRenderer = require('../../../server/kk-promo-card-renderer');
const { escapeHtml } = require('../../shared/telegram-client');

const AGENT_NAME = 'x-publisher';
const DEPARTMENT = 'growth';

function text(value) {
  return String(value == null ? '' : value).trim();
}

function isModularXWorkersEnabled(env = process.env) {
  return text(env && env.USE_MODULAR_X_WORKERS).toLowerCase() === 'true';
}

function createXPublisherWorker({
  supabase,
  telegram = null,
  workerRunner = null,
  publishToXFn = null,
  renderPromoCardPngFn = null,
  env = process.env,
  fetchImpl = global.fetch,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createXPublisherWorker requires supabase');
  const publishFn = typeof publishToXFn === 'function' ? publishToXFn : XPublisher.publishToX;
  const renderPng = typeof renderPromoCardPngFn === 'function'
    ? renderPromoCardPngFn
    : PromoCardRenderer.renderPromoCardPng;

  async function publishJob(job, { dryRun = false } = {}) {
    if (!job || !job.id) {
      throw Object.assign(new Error('publishJob requires a valid job'), { code: 'INVALID_JOB' });
    }
    if (job.status !== 'APPROVED') {
      throw Object.assign(
        new Error(`Refusing to publish job ${job.id}: status is "${job.status}", required "APPROVED".`),
        { code: 'APPROVAL_REQUIRED_FOR_PUBLISH', jobId: job.id, status: job.status }
      );
    }

    const caption = text(
      (job.result && job.result.draft && job.result.draft.caption) ||
      (job.payload && job.payload.caption)
    );
    if (!caption) {
      throw Object.assign(new Error(`Job ${job.id} has no caption to publish`), {
        code: 'MISSING_DRAFT_CAPTION',
        jobId: job.id
      });
    }

    const flagEnabled = isModularXWorkersEnabled(env);
    if (!flagEnabled || dryRun) {
      return {
        jobId: job.id,
        published: false,
        shadowSkipped: true,
        reason: dryRun ? 'DRY_RUN' : 'FEATURE_FLAG_USE_MODULAR_X_WORKERS_OFF'
      };
    }

    // Render fresh PNG buffer if poster/brief data is present
    let pngBuffer = null;
    const payload = job.payload || {};
    const brief = payload.brief || {};
    if (text(brief.event_name || payload.event_name)) {
      try {
        pngBuffer = await renderPng({
          eventName: text(brief.event_name || payload.event_name),
          eventDate: text(brief.event_date || payload.event_date),
          venue: text(brief.venue || payload.venue),
          posterUrl: text(brief.poster_url || payload.poster_url),
          minPrice: Number(brief.min_price ?? payload.min_price ?? 0) || 0,
          openPackages: Array.isArray(brief.open_packages || payload.open_packages)
            ? (brief.open_packages || payload.open_packages)
            : [],
          lang: text(brief.lang || payload.lang || 'th'),
          templateStyle: 'canva',
          width: 1254
        });
      } catch (_) {
        pngBuffer = null;
      }
    }

    const xRes = await publishFn({ caption, pngBuffer, env, fetchImpl });
    const postId = text(xRes && (xRes.id || xRes.postId || xRes.x_post_id));
    const postUrl = text(xRes && (xRes.url || xRes.postUrl || xRes.x_post_url)) ||
      (postId ? `https://x.com/KK_PhoneRental/status/${postId}` : '');

    const publishedJob = await supabase.updateJob(job.id, {
      status: 'PUBLISHED',
      owner_agent: AGENT_NAME,
      error_message: null,
      result: Object.assign({}, job.result || {}, {
        publish: {
          x_post_id: postId || null,
          x_post_url: postUrl || null,
          published_at: now().toISOString()
        }
      })
    });

    if (telegram && typeof telegram.sendTopicMessage === 'function') {
      const eventName = text(brief.event_name || payload.event_name || job.idempotency_key);
      const notice = [
        '<b>X Published (Modular Worker)</b>',
        `Event: <b>${escapeHtml(eventName)}</b>`,
        postUrl ? `URL: ${escapeHtml(postUrl)}` : `Post ID: <code>${escapeHtml(postId || 'ok')}</code>`
      ].join('\n');
      try {
        await telegram.sendTopicMessage('x_queue', notice);
      } catch (_) {
        // Non-blocking notification.
      }
    }

    return {
      jobId: job.id,
      published: true,
      shadowSkipped: false,
      xPostId: postId || null,
      xPostUrl: postUrl || null,
      job: publishedJob
    };
  }

  async function run({ limit = 3, dryRun = false } = {}) {
    const execute = async () => {
      const jobs = await supabase.listJobs({ status: 'APPROVED', limit });
      const items = [];
      let publishedCount = 0;
      let shadowCount = 0;

      for (const job of jobs) {
        const res = await publishJob(job, { dryRun });
        if (res.published) publishedCount += 1;
        if (res.shadowSkipped) shadowCount += 1;
        items.push(res);
      }

      return {
        result: {
          processed: items.length,
          published: publishedCount,
          shadowSkipped: shadowCount,
          featureFlagEnabled: isModularXWorkersEnabled(env),
          items
        },
        action: shadowCount > 0 && publishedCount === 0 ? 'x_publisher_shadow' : 'x_publisher_batch',
        metadata: {
          processed: items.length,
          published: publishedCount,
          shadow_skipped: shadowCount,
          feature_flag_enabled: isModularXWorkersEnabled(env),
          dryRun
        }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 15,
        usesLlm: false,
        action: 'x_publisher_batch',
        execute
      });
    }
    const out = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: out.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    isModularXWorkersEnabled: () => isModularXWorkersEnabled(env),
    publishJob,
    run
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  isModularXWorkersEnabled,
  createXPublisherWorker
};
