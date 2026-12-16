#!/usr/bin/env node
'use strict';

// CLI wrapper for KK Phone Rental Atomic Multi-Agent Coordination Lock (Governance V6.2 FINAL)
// Usage:
//   node scripts/kk-agent-lock.js status [--state <path>]
//   node scripts/kk-agent-lock.js acquire --task AG-26 --agent antigravity --session s1 --files a.js,b.js [--resources production-release] [--lease-ms 900000]
//   node scripts/kk-agent-lock.js verify --lock <lock_token> --fence <n> [--file a.js] [--resource production-release]
//   node scripts/kk-agent-lock.js renew --lock <lock_token> --fence <n> [--lease-ms 900000]
//   node scripts/kk-agent-lock.js release --lock <lock_token> --fence <n>

const path = require('node:path');
const { createCoordinator } = require('../server/kk-agent-coordination-lock');

function parseArgs(argv) {
  const cmd = argv[2] || 'status';
  const flags = {};
  for (let i = 3; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith('--')) {
      const key = k.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { flags[key] = next; i++; }
      else flags[key] = 'true';
    }
  }
  return { cmd, flags };
}

function splitCsv(v) {
  return String(v || '').split(',').map(s => s.trim()).filter(Boolean);
}

function main() {
  const { cmd, flags } = parseArgs(process.argv);
  const stateFile = flags.state
    ? path.resolve(flags.state)
    : path.resolve(__dirname, '..', '.kk-agent-locks.json');
  const coord = createCoordinator({ stateFile });

  let out;
  if (cmd === 'status') {
    out = coord.status();
  } else if (cmd === 'acquire') {
    out = coord.acquire({
      task_id: flags.task,
      assigned_agent: flags.agent,
      agent_session_id: flags.session,
      base_sha: flags['base-sha'] || '',
      branch: flags.branch || '',
      worktree: flags.worktree || '',
      exact_reserved_files: splitCsv(flags.files),
      shared_resource_locks: splitCsv(flags.resources),
      lease_ms: flags['lease-ms'] ? Number(flags['lease-ms']) : undefined
    });
  } else if (cmd === 'verify') {
    out = coord.assertFencing({
      lock_token: flags.lock,
      fencing_token: Number(flags.fence),
      target_file: flags.file || '',
      target_resource: flags.resource || ''
    });
  } else if (cmd === 'renew') {
    out = coord.renew({
      lock_token: flags.lock,
      fencing_token: Number(flags.fence),
      agent_session_id: flags.session || '',
      lease_ms: flags['lease-ms'] ? Number(flags['lease-ms']) : undefined
    });
  } else if (cmd === 'release') {
    out = coord.release({
      lock_token: flags.lock,
      fencing_token: Number(flags.fence)
    });
  } else {
    throw new Error('UNKNOWN_COMMAND:' + cmd);
  }

  console.log(JSON.stringify(out, null, 2));
  if (out && out.ok === false) process.exitCode = 2;
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(JSON.stringify({ ok: false, code: err.code || 'CLI_ERROR', message: err.message }));
    process.exitCode = 1;
  }
}
