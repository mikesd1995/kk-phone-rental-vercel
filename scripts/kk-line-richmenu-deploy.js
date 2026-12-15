#!/usr/bin/env node
'use strict';

// Safe LINE OA Rich Menu renderer & deployer for KK Phone Rental (@827blnmo).
// Default mode is --dry-run (renders PNG + validates schema, ZERO external API calls).
// Pass --list to inspect existing Rich Menus (no disk write), or --apply to create/upload/set default.
// Pass --v1 to use legacy 3-tile half menu; default is v2 (4-tile brand-matched 2500x1686 menu).

const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');

const ROOT = path.resolve(__dirname, '..');
const RICHMENU_DIR = path.join(ROOT, 'ops', 'line-richmenu');
const DEFAULT_VARIANT = 'kk-richmenu-v2';

const MAX_LINE_BYTES = 1024 * 1024; // LINE Messaging API Rich Menu image limit: 1 MB
const ALLOWED_HEIGHTS = new Set([843, 1686]);
const ALLOWED_URI_RULES = [
  (u) => u.protocol === 'https:' && u.host === 'kk-phone-rental.vercel.app' && !u.username && !u.password && !u.hash,
  (u) => u.protocol === 'https:' && u.host === 'x.com' && !u.username && !u.password && !u.hash &&
    u.pathname === '/hashtag/%E0%B8%A3%E0%B8%B5%E0%B8%A7%E0%B8%B4%E0%B8%A7kkphone' &&
    (!u.search || u.search === '?src=hashtag_click')
];

function variantPaths(variant = DEFAULT_VARIANT) {
  const safe = variant === 'kk-richmenu-v1' ? 'kk-richmenu-v1' : DEFAULT_VARIANT;
  return {
    variant: safe,
    schemaPath: path.join(RICHMENU_DIR, `${safe}.json`),
    svgPath: path.join(RICHMENU_DIR, `${safe}.svg`),
    pngPath: path.join(RICHMENU_DIR, `${safe}.png`)
  };
}

function isAllowedRichMenuUri(uri) {
  let parsed;
  try { parsed = new URL(String(uri || '')); } catch (_) { return false; }
  return ALLOWED_URI_RULES.some((check) => check(parsed));
}

function validateSchema(schema) {
  if (!schema || typeof schema !== 'object') throw new Error('Rich Menu schema must be an object');
  if (!schema.size || schema.size.width !== 2500 || !ALLOWED_HEIGHTS.has(schema.size.height)) {
    throw new Error('Rich Menu schema must be 2500x843 or 2500x1686');
  }
  if (typeof schema.selected !== 'boolean') {
    throw new Error('Rich Menu selected must be boolean');
  }
  const name = String(schema.name || '');
  if (name.length < 1 || name.length > 300) {
    throw new Error('Rich Menu name must be 1..300 characters');
  }
  const chatBar = String(schema.chatBarText || '');
  if (chatBar.length < 1 || chatBar.length > 14) {
    throw new Error(`Rich Menu chatBarText exceeds LINE 14-char limit (${chatBar.length})`);
  }
  if (!Array.isArray(schema.areas) || schema.areas.length < 1 || schema.areas.length > 20) {
    throw new Error('Rich Menu schema must contain 1..20 areas');
  }
  for (const area of schema.areas) {
    const b = area && area.bounds;
    if (!b || !Number.isInteger(b.x) || !Number.isInteger(b.y) ||
        !Number.isInteger(b.width) || !Number.isInteger(b.height) ||
        b.width <= 0 || b.height <= 0 || b.x < 0 || b.y < 0 ||
        b.x + b.width > schema.size.width || b.y + b.height > schema.size.height) {
      throw new Error('Rich Menu area bounds invalid or out of canvas');
    }
    const a = area && area.action;
    if (!a || !['uri', 'message', 'postback'].includes(a.type)) {
      throw new Error('Rich Menu area action type invalid');
    }
    const label = String(a.label || '');
    if (label.length < 1 || label.length > 20) {
      throw new Error(`Rich Menu action.label exceeds LINE 20-char limit (${label.length})`);
    }
    if (a.type === 'message' && !String(a.text || '').trim()) {
      throw new Error('Rich Menu message action requires non-empty text');
    }
    if (a.type === 'uri' && !isAllowedRichMenuUri(a.uri)) {
      throw new Error(`Rich Menu URI not in allowlist: ${a.uri}`);
    }
  }
  return schema;
}

function loadSchema(schemaPath = variantPaths().schemaPath) {
  return validateSchema(JSON.parse(fs.readFileSync(schemaPath, 'utf8')));
}

function renderRichMenuPng({ svgPath = variantPaths().svgPath, pngPath = variantPaths().pngPath, expectedHeight } = {}) {
  const svg = fs.readFileSync(svgPath, 'utf8');
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 2500 },
    font: { loadSystemFonts: true, defaultFontFamily: 'Leelawadee UI' }
  });
  const rendered = resvg.render();
  const pngBuffer = rendered.asPng();
  if (rendered.width !== 2500 || !ALLOWED_HEIGHTS.has(rendered.height) ||
      (expectedHeight && rendered.height !== expectedHeight)) {
    throw new Error(`Rendered dimensions mismatch: ${rendered.width}x${rendered.height}`);
  }
  if (pngBuffer.length > MAX_LINE_BYTES) {
    throw new Error(`Rendered PNG exceeds LINE 1 MB limit (${pngBuffer.length} bytes)`);
  }
  fs.writeFileSync(pngPath, pngBuffer);
  return { pngPath, width: rendered.width, height: rendered.height, bytes: pngBuffer.length };
}

async function listRichMenus(token, fetchImpl = fetch) {
  const res = await fetchImpl('https://api.line.me/v2/bot/richmenu/list', {
    headers: { Authorization: `Bearer ${token}` }
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`LINE richmenu/list failed (${res.status})`);
  return Array.isArray(json.richmenus) ? json.richmenus : [];
}

async function cleanupOrphanRichMenu(richMenuId, token, fetchImpl) {
  try {
    const res = await fetchImpl(`https://api.line.me/v2/bot/richmenu/${encodeURIComponent(richMenuId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    return Boolean(res && res.ok);
  } catch (_) {
    return false;
  }
}

async function applyRichMenu({ token, schema, pngBuffer, fetchImpl = fetch }) {
  if (!token) throw new Error('LINE_CHANNEL_ACCESS_TOKEN is required for --apply');
  validateSchema(schema);
  if (!pngBuffer || !pngBuffer.length || pngBuffer.length > MAX_LINE_BYTES) {
    throw new Error('Rich Menu PNG buffer missing or exceeds 1 MB');
  }
  const createRes = await fetchImpl('https://api.line.me/v2/bot/richmenu', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(schema)
  });
  const createJson = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !createJson.richMenuId) {
    throw new Error(`LINE create richmenu failed (${createRes.status})`);
  }
  const richMenuId = createJson.richMenuId;

  const uploadRes = await fetchImpl(`https://api-data.line.me/v2/bot/richmenu/${encodeURIComponent(richMenuId)}/content`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'image/png'
    },
    body: pngBuffer
  });
  if (!uploadRes.ok) {
    const cleaned = await cleanupOrphanRichMenu(richMenuId, token, fetchImpl);
    throw new Error(`LINE upload richmenu image failed (${uploadRes.status}) for ${richMenuId} (cleanup=${cleaned})`);
  }

  const defaultRes = await fetchImpl(`https://api.line.me/v2/bot/user/all/richmenu/${encodeURIComponent(richMenuId)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!defaultRes.ok) {
    const cleaned = await cleanupOrphanRichMenu(richMenuId, token, fetchImpl);
    throw new Error(`LINE set default richmenu failed (${defaultRes.status}) for ${richMenuId} (cleanup=${cleaned})`);
  }

  return { richMenuId, status: 'APPLIED_DEFAULT' };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const paths = variantPaths(args.has('--v1') ? 'kk-richmenu-v1' : DEFAULT_VARIANT);

  if (args.has('--list')) {
    const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
    if (!token) throw new Error('LINE_CHANNEL_ACCESS_TOKEN required for --list');
    const list = await listRichMenus(token);
    console.log(JSON.stringify({ mode: 'list', count: list.length, richmenus: list.map(m => ({ id: m.richMenuId, name: m.name, chatBarText: m.chatBarText })) }, null, 2));
    return;
  }

  const schema = loadSchema(paths.schemaPath);
  const rendered = renderRichMenuPng({ svgPath: paths.svgPath, pngPath: paths.pngPath, expectedHeight: schema.size.height });

  if (args.has('--apply')) {
    const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
    const pngBuffer = fs.readFileSync(rendered.pngPath);
    const applied = await applyRichMenu({ token, schema, pngBuffer });
    console.log(JSON.stringify({ mode: 'apply', variant: paths.variant, ...rendered, ...applied }, null, 2));
    return;
  }

  console.log(JSON.stringify({
    mode: 'dry-run',
    variant: paths.variant,
    schema_name: schema.name,
    chat_bar_text: schema.chatBarText,
    areas: schema.areas.map(a => ({ label: a.action.label, type: a.action.type, target: a.action.uri || a.action.text })),
    rendered,
    next_step: `Run with LINE_CHANNEL_ACCESS_TOKEN=... node scripts/kk-line-richmenu-deploy.js --apply OR upload ops/line-richmenu/${paths.variant}.png in manager.line.biz`
  }, null, 2));
}

if (require.main === module) {
  main().catch(err => {
    console.error(err && err.message ? err.message : String(err));
    process.exit(1);
  });
}

module.exports = {
  variantPaths,
  isAllowedRichMenuUri,
  validateSchema,
  loadSchema,
  renderRichMenuPng,
  listRichMenus,
  applyRichMenu,
  MAX_LINE_BYTES
};
