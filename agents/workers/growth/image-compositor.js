'use strict';

// Agent 06: design-producer / image-compositor (Zero-LLM Deterministic Poster Compositor)
// Renders the 1254x1254 KK_Poster_Frame_HQ.png promo card via server/kk-promo-card-renderer.js
// (@resvg/resvg-js + bundled Noto Sans Thai, zero extra dependencies) and transitions
// BRIEFED -> ASSET_READY (owner_agent='x-copywriter').

const crypto = require('node:crypto');
const PromoCardRenderer = require('../../../server/kk-promo-card-renderer');

const AGENT_NAME = 'design-producer';
const DEPARTMENT = 'growth';
const TARGET_WIDTH = 1254;
const TARGET_HEIGHT = 1254;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf) &&
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4E &&
    buf[3] === 0x47;
}

function readPngDimensions(buf) {
  if (!isPngBuffer(buf)) return { width: 0, height: 0 };
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20)
  };
}

function createImageCompositorWorker({
  supabase,
  workerRunner = null,
  renderPromoCardPngFn = null,
  uploadAssetFn = null,
  env = process.env,
  now = () => new Date()
} = {}) {
  if (!supabase) throw new Error('createImageCompositorWorker requires supabase');
  const renderPng = typeof renderPromoCardPngFn === 'function'
    ? renderPromoCardPngFn
    : PromoCardRenderer.renderPromoCardPng;

  async function composeForJob(job, { dryRun = false } = {}) {
    const payload = (job && job.payload) || {};
    const brief = payload.brief || {};
    const eventName = text(brief.event_name || payload.event_name || job.idempotency_key);
    const eventDate = text(brief.event_date || payload.event_date);
    const venue = text(brief.venue || payload.venue);
    const posterUrl = text(brief.poster_url || payload.poster_url);
    const minPrice = Number(brief.min_price ?? payload.min_price ?? 0) || 0;
    const openPackages = Array.isArray(brief.open_packages || payload.open_packages)
      ? (brief.open_packages || payload.open_packages)
      : [];
    const lang = text(brief.lang || payload.lang || 'th').toLowerCase() === 'en' ? 'en' : 'th';

    let assetMeta;
    let pngBuffer = null;

    if (dryRun && typeof renderPromoCardPngFn !== 'function') {
      assetMeta = {
        mode: 'dry_run_plan',
        template: 'KK_Poster_Frame_HQ.png',
        width: TARGET_WIDTH,
        height: TARGET_HEIGHT,
        poster_url: posterUrl || null,
        composed_at: now().toISOString()
      };
    } else {
      pngBuffer = await renderPng({
        eventName,
        eventDate,
        venue,
        posterUrl,
        minPrice,
        openPackages,
        lang,
        templateStyle: 'canva',
        width: TARGET_WIDTH
      });

      if (!isPngBuffer(pngBuffer)) {
        throw Object.assign(new Error('Compositor did not produce a valid PNG buffer'), {
          code: 'INVALID_COMPOSITED_PNG'
        });
      }

      const dims = readPngDimensions(pngBuffer);
      const sha256 = crypto.createHash('sha256').update(pngBuffer).digest('hex');

      let uploadedUrl = null;
      if (!dryRun && typeof uploadAssetFn === 'function') {
        const up = await uploadAssetFn({
          job,
          pngBuffer,
          filename: `kk-promo-${text(brief.event_id || job.id).replace(/[^a-zA-Z0-9_-]/g, '')}.png`,
          env
        });
        uploadedUrl = text(up && (up.url || up.webViewLink || up.downloadUrl)) || null;
      }

      assetMeta = {
        mode: dryRun ? 'dry_run_rendered' : 'rendered',
        template: 'KK_Poster_Frame_HQ.png',
        width: dims.width || TARGET_WIDTH,
        height: dims.height || TARGET_HEIGHT,
        byte_length: pngBuffer.length,
        sha256,
        asset_url: uploadedUrl,
        poster_url: posterUrl || null,
        composed_at: now().toISOString()
      };
    }

    const updated = await supabase.updateJob(job.id, {
      status: 'ASSET_READY',
      owner_agent: 'x-copywriter',
      error_message: null,
      result: Object.assign({}, job.result || {}, {
        asset: assetMeta
      })
    });

    return { job: updated, asset: assetMeta, pngBuffer };
  }

  async function run({ limit = 5, dryRun = false } = {}) {
    const execute = async () => {
      const jobs = await supabase.listJobs({ status: 'BRIEFED', limit });
      const items = [];
      for (const job of jobs) {
        const res = await composeForJob(job, { dryRun });
        items.push({
          jobId: job.id,
          width: res.asset.width,
          height: res.asset.height,
          mode: res.asset.mode,
          sha256: res.asset.sha256 || null
        });
      }
      return {
        result: { processed: items.length, items },
        action: 'image_compositor_batch',
        metadata: { processed: items.length, dryRun }
      };
    };

    if (workerRunner) {
      return workerRunner.run({
        agentName: AGENT_NAME,
        department: DEPARTMENT,
        expectedIntervalMinutes: 1440,
        usesLlm: false,
        action: 'image_compositor_batch',
        execute
      });
    }
    const out = await execute();
    return { ok: true, skipped: false, agentName: AGENT_NAME, result: out.result };
  }

  return {
    AGENT_NAME,
    DEPARTMENT,
    composeForJob,
    run
  };
}

module.exports = {
  AGENT_NAME,
  DEPARTMENT,
  TARGET_WIDTH,
  TARGET_HEIGHT,
  isPngBuffer,
  readPngDimensions,
  createImageCompositorWorker
};
