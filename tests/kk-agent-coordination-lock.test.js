'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCoordinator } = require('../server/kk-agent-coordination-lock');

function makeTempState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-lock-test-'));
  return { dir, stateFile: path.join(dir, 'locks.json') };
}

test('Governance §03/§06: atomic reservation blocks exact file & shared resource collisions and rejects path traversal', () => {
  const { dir, stateFile } = makeTempState();
  try {
    let clock = 1_700_000_000_000;
    const coord = createCoordinator({ stateFile, nowMs: () => clock });

    const r1 = coord.acquire({
      task_id: 'AG-26',
      assigned_agent: 'antigravity',
      agent_session_id: 'sess-ag-1',
      exact_reserved_files: ['portal/portal.js', 'script.js'],
      shared_resource_locks: ['storefront-ui'],
      lease_ms: 60_000
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.reservation.fencing_token, 1);

    // Same file collision -> LOCK_CONFLICT
    const r2 = coord.acquire({
      task_id: 'CDX-99',
      assigned_agent: 'codex',
      agent_session_id: 'sess-cdx-1',
      exact_reserved_files: ['script.js', 'api/kk-data.js'],
      lease_ms: 60_000
    });
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'LOCK_CONFLICT');
    assert.deepEqual(r2.conflict.overlapping_files, ['script.js']);

    // Shared resource collision -> LOCK_CONFLICT
    const r3 = coord.acquire({
      task_id: 'CDX-100',
      assigned_agent: 'codex',
      agent_session_id: 'sess-cdx-2',
      shared_resource_locks: ['storefront-ui'],
      lease_ms: 60_000
    });
    assert.equal(r3.ok, false);
    assert.equal(r3.code, 'LOCK_CONFLICT');
    assert.deepEqual(r3.conflict.overlapping_resources, ['storefront-ui']);

    // Disjoint files succeed concurrently with monotonic fencing_token === 2
    const r4 = coord.acquire({
      task_id: 'CDX-101',
      assigned_agent: 'codex',
      agent_session_id: 'sess-cdx-3',
      exact_reserved_files: ['api/kk-data.js'],
      lease_ms: 60_000
    });
    assert.equal(r4.ok, true);
    assert.equal(r4.reservation.fencing_token, 2);

    // Same file collision with ./ prefix or trailing slash -> LOCK_CONFLICT (canonical path normalization)
    const r2b = coord.acquire({
      task_id: 'CDX-99B',
      assigned_agent: 'codex',
      agent_session_id: 'sess-cdx-1b',
      exact_reserved_files: ['./portal/./portal.js/'],
      lease_ms: 60_000
    });
    assert.equal(r2b.ok, false);
    assert.equal(r2b.code, 'LOCK_CONFLICT');
    assert.deepEqual(r2b.conflict.overlapping_files, ['portal/portal.js']);

    // Read-only status() must redact secret lock_token
    const st = coord.status();
    assert.equal(st.reservations.every(r => !('lock_token' in r)), true);

    // Path traversal & drive letters rejected; valid filename with '..' inside segment allowed
    assert.throws(
      () => coord.acquire({
        task_id: 'EVIL-1',
        assigned_agent: 'codex',
        agent_session_id: 's-evil',
        exact_reserved_files: ['../secrets.env']
      }),
      err => err && err.code === 'INVALID_RESERVED_FILE_PATH'
    );
    assert.throws(
      () => coord.acquire({
        task_id: 'EVIL-2',
        assigned_agent: 'codex',
        agent_session_id: 's-evil',
        exact_reserved_files: ['C:/Windows/win.ini']
      }),
      err => err && err.code === 'INVALID_RESERVED_FILE_PATH'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Governance §03/§06: expired lease allows safe takeover and prevents stale writer from mutating', () => {
  const { dir, stateFile } = makeTempState();
  try {
    let clock = 1_700_000_000_000;
    const coord = createCoordinator({ stateFile, nowMs: () => clock });

    const first = coord.acquire({
      task_id: 'CDX-RELEASE',
      assigned_agent: 'codex',
      agent_session_id: 'sess-1',
      exact_reserved_files: ['vercel.json'],
      shared_resource_locks: ['production-release'],
      lease_ms: 5_000
    });
    assert.equal(first.ok, true);
    assert.equal(first.reservation.fencing_token, 1);

    // Valid writer passes fencing check before expiry
    assert.equal(
      coord.assertFencing({
        lock_token: first.reservation.lock_token,
        fencing_token: 1,
        target_file: 'vercel.json',
        target_resource: 'production-release'
      }).ok,
      true
    );

    // Out-of-scope file fails fencing check even with valid lock
    const oos = coord.assertFencing({
      lock_token: first.reservation.lock_token,
      fencing_token: 1,
      target_file: 'api/kk-customer-auth.js'
    });
    assert.equal(oos.ok, false);
    assert.equal(oos.code, 'FILE_NOT_IN_RESERVATION_SCOPE');

    // Advance clock past lease expiration -> new owner takes over with monotonic fencing_token === 2
    clock += 6_000;
    const takeover = coord.acquire({
      task_id: 'CDX-RELEASE-2',
      assigned_agent: 'codex',
      agent_session_id: 'sess-2',
      exact_reserved_files: ['vercel.json'],
      shared_resource_locks: ['production-release'],
      lease_ms: 10_000
    });
    assert.equal(takeover.ok, true);
    assert.equal(takeover.expired_evicted_count, 1);
    assert.equal(takeover.reservation.fencing_token, 2);

    // Stale writer (old lock_token & fencing_token=1) MUST be rejected on verify, renew, and release
    const staleCheck = coord.assertFencing({
      lock_token: first.reservation.lock_token,
      fencing_token: 1,
      target_file: 'vercel.json'
    });
    assert.equal(staleCheck.ok, false);
    assert.equal(staleCheck.code, 'STALE_OR_EXPIRED_LOCK');

    assert.equal(coord.renew({ lock_token: first.reservation.lock_token, fencing_token: 1 }).ok, false);
    assert.equal(coord.release({ lock_token: first.reservation.lock_token, fencing_token: 1 }).ok, false);

    // Active writer with wrong fencing token is also rejected
    const wrongFence = coord.assertFencing({
      lock_token: takeover.reservation.lock_token,
      fencing_token: 1,
      target_file: 'vercel.json'
    });
    assert.equal(wrongFence.ok, false);
    assert.equal(wrongFence.code, 'STALE_FENCING_TOKEN');

    // Active writer renews & releases cleanly
    assert.equal(coord.renew({ lock_token: takeover.reservation.lock_token, fencing_token: 2, lease_ms: 20_000 }).ok, true);
    assert.equal(coord.release({ lock_token: takeover.reservation.lock_token, fencing_token: 2 }).ok, true);
    assert.equal(coord.status().active_count, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Governance §03/§06: concurrent reservation attempts yield strictly one winner', async () => {
  const { dir, stateFile } = makeTempState();
  try {
    const coord = createCoordinator({ stateFile });
    const contenders = Array.from({ length: 8 }, (_, i) =>
      Promise.resolve().then(() => coord.acquire({
        task_id: `RACE-${i}`,
        assigned_agent: i % 2 === 0 ? 'codex' : 'antigravity',
        agent_session_id: `race-sess-${i}`,
        exact_reserved_files: ['script.js'],
        lease_ms: 30_000
      }))
    );
    const results = await Promise.all(contenders);
    const winners = results.filter(r => r.ok === true);
    const conflicts = results.filter(r => r.ok === false && r.code === 'LOCK_CONFLICT');
    assert.equal(winners.length, 1);
    assert.equal(conflicts.length, 7);
    assert.equal(winners[0].reservation.fencing_token, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
