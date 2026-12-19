'use strict';

// Auto-discovering syntax check for KK Phone Rental.
// Replaces the legacy 7,379-character manual `node --check ... &&` chain in
// package.json so newly added server/api/admin/scripts/test files are never
// silently skipped. Zero external dependencies, read-only.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TARGET_DIRS = Object.freeze(['api', 'server', 'agents', 'admin', 'portal', 'scripts', 'cloudflare', 'ops', 'tests']);
const ROOT_FILES = Object.freeze(['script.js', 'config.js']);
const VALID_EXT = Object.freeze(new Set(['.js', '.cjs', '.mjs']));
const SKIP_DIRS = Object.freeze(new Set(['node_modules', '.git', '.vercel', 'docs', 'assets', 'outputs']));

function collectFiles(rootDir = ROOT) {
  const found = [];
  for (const rel of ROOT_FILES) {
    const full = path.join(rootDir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) found.push(full);
  }
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && VALID_EXT.has(path.extname(entry.name).toLowerCase())) {
        found.push(full);
      }
    }
  }
  for (const sub of TARGET_DIRS) {
    walk(path.join(rootDir, sub));
  }
  return found.sort();
}

function checkFileSyntax(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const raw = fs.readFileSync(filePath, 'utf8');
  const code = raw.startsWith('#!') ? '//' + raw : raw;

  // Use Node's native CLI parser for ESM (.mjs) or files using import/export syntax.
  if (ext === '.mjs' || /^\s*(?:import|export)\s/m.test(code)) {
    const res = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
    if (res.status !== 0) {
      return { ok: false, file: filePath, error: (res.stderr || res.stdout || 'Syntax check failed').trim() };
    }
    return { ok: true, file: filePath };
  }

  try {
    // Wrap in CommonJS function wrapper so top-level return / require semantics match Node.
    new vm.Script('(function(exports, require, module, __filename, __dirname) {\n' + code + '\n});', {
      filename: filePath
    });
    return { ok: true, file: filePath };
  } catch (err) {
    // Fallback to `node --check` in case the file is ESM-detected or uses special syntax.
    const res = spawnSync(process.execPath, ['--check', filePath], { encoding: 'utf8' });
    if (res.status === 0) return { ok: true, file: filePath };
    return { ok: false, file: filePath, error: (res.stderr || err.message || String(err)).trim() };
  }
}

function runCheck(rootDir = ROOT) {
  const files = collectFiles(rootDir);
  const failures = [];
  for (const file of files) {
    const r = checkFileSyntax(file);
    if (!r.ok) failures.push({ file: path.relative(rootDir, r.file), error: r.error });
  }
  return {
    ok: failures.length === 0,
    checked: files.length,
    failed: failures.length,
    failures
  };
}

if (require.main === module) {
  const started = Date.now();
  const result = runCheck(ROOT);
  const ms = Date.now() - started;
  if (!result.ok) {
    console.error(`KK syntax check FAILED: ${result.failed}/${result.checked} files (${ms}ms)`);
    for (const f of result.failures) {
      console.error(`- ${f.file}: ${f.error}`);
    }
    process.exit(1);
  }
  console.log(`KK syntax check OK: ${result.checked} files verified (${ms}ms)`);
}

module.exports = { collectFiles, checkFileSyntax, runCheck };
