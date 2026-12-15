#!/usr/bin/env node
'use strict';

// Safe LINE OA Rich Menu renderer & deployer for KK Phone Rental (@827blnmo).
// Default mode is --dry-run (validates schema + image asset, ZERO external API calls).
// Pass --list to inspect existing Rich Menus (no disk write), or --apply to create/upload/set default.
// Pass --v1 or --v2 to use earlier vector variants; default is v3 (brand-matched A+BCD 2500x1686 JPEG).

const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');

const ROOT = path.resolve(__dirname, '..');
const RICHMENU_DIR = path.join(ROOT, 'ops', 'line-richmenu');
const DEFAULT_VARIANT = 'kk-richmenu-v3';

const MAX_LINE_BYTES = 1024 * 1024; // LINE Messaging API Rich Menu image limit: 1 MB
const ALLOWED_HEIGHTS = new Set([843, 1686]);
const ALLOWED_URI_RULES = [
  (u) => u.protocol === 'https:' && u.host === 'kk-phone-rental.vercel.app' && !u.username && !u.password && !u.hash,
  (u) => u.protocol === 'https:' && u.host === 'x.com' && !u.username && !u.password && !u.hash &&
    u.pathname === '/hashtag/%E0%B8%A3%E0%B8%B5%E0%B8%A7%E0%B8%B4%E0%B8%A7kkphone' &&
    (!u.search || u.search === '?src=hashtag_click')
];

function variantPaths(variant = DEFAULT_VARIANT) {
  const safe = variant === 'kk-richmenu-v1'
    ? 'kk-richmenu-v1'
    : (variant === 'kk-richmenu-v2' ? 'kk-richmenu-v2' : DEFAULT_VARIANT);
  const isJpeg = safe === 'kk-richmenu-v3';
  return {
    variant: safe,
    schemaPath: path.join(RICHMENU_DIR, `${safe}.json`),
    svgPath: isJpeg ? '' : path.join(RICHMENU_DIR, `${safe}.svg`),
    imagePath: path.join(RICHMENU_DIR, `${safe}.${isJpeg ? 'jpg' : 'png'}`),
    pngPath: path.join(RICHMENU_DIR, `${safe}.png`),
    contentType: isJpeg ? 'image/jpeg' : 'image/png'
  };
}

function detectImageContentType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return '';
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  return '';
}

function inspectImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw new Error('Rich Menu image buffer invalid or too short');
  }
  const detected = detectImageContentType(buf);
  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR chunk at bytes 12..15, width/height at offsets 16 and 20
  if (detected === 'image/png') {
    if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
      throw new Error('PNG missing IHDR header chunk');
    }
    return {
      contentType: 'image/png',
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
      bytes: buf.length
    };
  }
  // JPEG: FF D8 ... SOF0/SOF1/SOF2 marker (FF C0..C2)
  if (detected === 'image/jpeg') {
    let offset = 2;
    while (offset < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      // Standalone zero-length markers (stuffed 0x00, TEM 0x01, SOI 0xD8, RST0..RST7 0xD0..0xD7)
      if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (segLen < 8 || offset + 7 > buf.length) break;
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        return { contentType: 'image/jpeg', width, height, bytes: buf.length };
      }
      offset += segLen;
    }
    throw new Error('Could not parse JPEG SOF dimensions');
  }
  throw new Error('Unsupported Rich Menu image format (must be PNG or JPEG)');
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
    if (a.type === 'message') {
      const msgText = String(a.text || '').trim();
      if (!msgText || msgText.length > 300) {
        throw new Error('Rich Menu message action requires 1..300 char text');
      }
    }
    if (a.type === 'uri') {
      const uriStr = String(a.uri || '');
      if (uriStr.length > 1000 || !isAllowedRichMenuUri(uriStr)) {
        throw new Error(`Rich Menu URI not in allowlist: ${a.uri}`);
      }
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

function prepareRichMenuImage(paths = variantPaths(), expectedHeight) {
  if (paths.svgPath && fs.existsSync(paths.svgPath)) {
    const rendered = renderRichMenuPng({ svgPath: paths.svgPath, pngPath: paths.imagePath, expectedHeight });
    return { imagePath: rendered.pngPath, contentType: 'image/png', width: rendered.width, height: rendered.height, bytes: rendered.bytes };
  }
  const buf = fs.readFileSync(paths.imagePath);
  const meta = inspectImageBuffer(buf);
  if (meta.width !== 2500 || !ALLOWED_HEIGHTS.has(meta.height) || (expectedHeight && meta.height !== expectedHeight)) {
    throw new Error(`Rich Menu image dimensions mismatch: ${meta.width}x${meta.height}`);
  }
  if (meta.bytes > MAX_LINE_BYTES) {
    throw new Error(`Rich Menu image exceeds LINE 1 MB limit (${meta.bytes} bytes)`);
  }
  return { imagePath: paths.imagePath, ...meta };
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

async function applyRichMenu({ token, schema, imageBuffer, pngBuffer, contentType, fetchImpl = fetch }) {
  if (!token) throw new Error('LINE_CHANNEL_ACCESS_TOKEN is required for --apply');
  validateSchema(schema);
  const bodyBuffer = imageBuffer || pngBuffer;
  if (!Buffer.isBuffer(bodyBuffer) || !bodyBuffer.length || bodyBuffer.length > MAX_LINE_BYTES) {
    throw new Error('Rich Menu image buffer missing or exceeds 1 MB');
  }
  const detectedType = detectImageContentType(bodyBuffer);
  if (!detectedType) {
    throw new Error('Rich Menu image buffer must be valid PNG or JPEG');
  }
  if (contentType && contentType !== detectedType) {
    throw new Error(`Rich Menu Content-Type mismatch: expected ${detectedType}, got ${contentType}`);
  }
  const resolvedType = detectedType;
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
      'Content-Type': resolvedType
    },
    body: bodyBuffer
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

  return { richMenuId, contentType: resolvedType, status: 'APPLIED_DEFAULT' };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const variant = args.has('--v1') ? 'kk-richmenu-v1' : (args.has('--v2') ? 'kk-richmenu-v2' : DEFAULT_VARIANT);
  const paths = variantPaths(variant);

  if (args.has('--list')) {
    const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
    if (!token) throw new Error('LINE_CHANNEL_ACCESS_TOKEN required for --list');
    const list = await listRichMenus(token);
    console.log(JSON.stringify({ mode: 'list', count: list.length, richmenus: list.map(m => ({ id: m.richMenuId, name: m.name, chatBarText: m.chatBarText })) }, null, 2));
    return;
  }

  const schema = loadSchema(paths.schemaPath);
  const rendered = prepareRichMenuImage(paths, schema.size.height);

  if (args.has('--apply')) {
    const token = String(process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
    const imageBuffer = fs.readFileSync(rendered.imagePath);
    const applied = await applyRichMenu({ token, schema, imageBuffer, contentType: rendered.contentType });
    console.log(JSON.stringify({ mode: 'apply', variant: paths.variant, ...rendered, ...applied }, null, 2));
    return;
  }

  console.log(JSON.stringify({
    mode: 'dry-run',
    variant: paths.variant,
    schema_name: schema.name,
    chat_bar_text: schema.chatBarText,
    areas: schema.areas.map(a => ({ label: a.action.label, type: a.action.type, bounds: a.bounds, target: a.action.uri || a.action.text })),
    rendered,
    next_step: `Run with LINE_CHANNEL_ACCESS_TOKEN=... node scripts/kk-line-richmenu-deploy.js --apply OR upload ${path.relative(ROOT, rendered.imagePath)} in manager.line.biz`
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
  detectImageContentType,
  inspectImageBuffer,
  isAllowedRichMenuUri,
  validateSchema,
  loadSchema,
  renderRichMenuPng,
  prepareRichMenuImage,
  listRichMenus,
  applyRichMenu,
  MAX_LINE_BYTES
};
