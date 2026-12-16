'use strict';

// KK Phone Rental — Atomic Multi-Agent Coordination Lock, Lease & Fencing Engine
// Implements Governance V6.2 FINAL (§03, §05, §06):
// - OS-atomic critical section via O_CREAT|O_EXCL ('wx') mutex lockfile with owner-token verification
// - Monotonic fencing_token incremented on every reservation mutation
// - Exact canonical file-path and shared-resource overlap prevention
// - Strict lease expiration & safe expired-lease takeover
// - Stale writer rejection via assertFencing(lock_token, fencing_token)

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA_VERSION = 'KK_AGENT_COORDINATION_LOCK_V1';
const DEFAULT_LEASE_MS = 15 * 60 * 1000;
const MIN_LEASE_MS = 1000;
const MAX_LEASE_MS = 2 * 60 * 60 * 1000;
const MUTEX_STALE_MS = 10 * 1000;
const MUTEX_RETRY_MS = 15;
const MUTEX_MAX_WAIT_MS = 3000;

function normalizeFilePath(p) {
  const raw = String(p || '').trim().replace(/\\/g, '/');
  if (!raw || /[\0\r\n]/.test(raw) || /^[A-Za-z]:/.test(raw)) {
    throw Object.assign(new Error('INVALID_RESERVED_FILE_PATH'), { code: 'INVALID_RESERVED_FILE_PATH', path: p });
  }
  const stripped = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  const parts = stripped.split('/').filter(seg => seg !== '' && seg !== '.');
  if (!parts.length || parts.some(seg => seg === '..')) {
    throw Object.assign(new Error('INVALID_RESERVED_FILE_PATH'), { code: 'INVALID_RESERVED_FILE_PATH', path: p });
  }
  return parts.join('/');
}

function normalizeResource(r) {
  const s = String(r || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._:/-]{1,80}$/.test(s)) {
    throw Object.assign(new Error('INVALID_SHARED_RESOURCE'), { code: 'INVALID_SHARED_RESOURCE', resource: r });
  }
  return s;
}

function normalizeList(items, fn) {
  const arr = Array.isArray(items) ? items : [];
  return [...new Set(arr.map(fn))].sort();
}

function defaultState() {
  return {
    schema_version: SCHEMA_VERSION,
    next_fencing_token: 1,
    reservations: []
  };
}

function readState(stateFile) {
  if (!fs.existsSync(stateFile)) return defaultState();
  const raw = fs.readFileSync(stateFile, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.reservations)) {
    throw Object.assign(new Error('CORRUPT_COORDINATION_STATE'), { code: 'CORRUPT_COORDINATION_STATE' });
  }
  return {
    schema_version: SCHEMA_VERSION,
    next_fencing_token: Math.max(1, Number(parsed.next_fencing_token) || 1),
    reservations: parsed.reservations
  };
}

function writeStateAtomic(stateFile, state) {
  const dir = path.dirname(stateFile);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${stateFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, stateFile);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw err;
  }
}

function sleepSync(ms) {
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, Math.max(1, ms));
}

function readMutexOwnerToken(mutexPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(mutexPath, 'utf8'));
    return parsed && typeof parsed.owner === 'string' ? parsed.owner : '';
  } catch (_) {
    return '';
  }
}

function withAtomicMutex(stateFile, fn, { nowMs = () => Date.now() } = {}) {
  const dir = path.dirname(stateFile);
  fs.mkdirSync(dir, { recursive: true });
  const mutexPath = `${stateFile}.mutex`;
  const ownerToken = crypto.randomBytes(16).toString('hex');
  const deadline = Date.now() + MUTEX_MAX_WAIT_MS;
  let fd = null;

  while (fd === null) {
    try {
      const opened = fs.openSync(mutexPath, 'wx', 0o600);
      try {
        fs.writeFileSync(opened, JSON.stringify({ owner: ownerToken, pid: process.pid, ts: nowMs() }));
        fd = opened;
      } catch (writeErr) {
        try { fs.closeSync(opened); } catch (_) {}
        try { fs.unlinkSync(mutexPath); } catch (_) {}
        throw writeErr;
      }
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      // Only reclaim a genuinely stale mutex by atomically renaming it away first (prevents cross-holder unlink TOCTOU)
      try {
        const stat = fs.statSync(mutexPath);
        if (Date.now() - stat.mtimeMs > MUTEX_STALE_MS) {
          const stalePath = `${mutexPath}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
          fs.renameSync(mutexPath, stalePath);
          try { fs.unlinkSync(stalePath); } catch (_) {}
        }
      } catch (_) {
        // Fall through to deadline check & backoff sleep (never infinite-spin on EPERM/EBUSY)
      }
      if (Date.now() >= deadline) {
        throw Object.assign(new Error('COORDINATION_MUTEX_TIMEOUT'), { code: 'COORDINATION_MUTEX_TIMEOUT' });
      }
      sleepSync(MUTEX_RETRY_MS);
    }
  }

  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    // Verify we still own the mutex file before unlinking so a stalled holder never unlinks a newer holder's mutex
    if (readMutexOwnerToken(mutexPath) === ownerToken) {
      try { fs.unlinkSync(mutexPath); } catch (_) {}
    }
  }
}

function pruneExpired(state, now) {
  const active = [];
  const expired = [];
  for (const r of state.reservations) {
    const expMs = Date.parse(r.lease_expires_at || '');
    if (Number.isFinite(expMs) && expMs > now) active.push(r);
    else expired.push(r);
  }
  state.reservations = active;
  return expired;
}

function redactReservation(r) {
  const { lock_token: _secret, ...safe } = r;
  return safe;
}

function createCoordinator({ stateFile, nowMs = () => Date.now() } = {}) {
  if (!stateFile || typeof stateFile !== 'string') {
    throw new Error('COORDINATION_STATE_FILE_REQUIRED');
  }
  const resolvedStateFile = path.resolve(stateFile);

  function acquire({
    task_id,
    assigned_agent,
    agent_session_id,
    base_sha = '',
    branch = '',
    worktree = '',
    exact_reserved_files = [],
    shared_resource_locks = [],
    lease_ms = DEFAULT_LEASE_MS
  } = {}) {
    const taskId = String(task_id || '').trim();
    const agent = String(assigned_agent || '').trim().toLowerCase();
    const sessionId = String(agent_session_id || '').trim();
    if (!taskId || !/^[A-Za-z0-9._:-]{2,64}$/.test(taskId)) {
      throw Object.assign(new Error('INVALID_TASK_ID'), { code: 'INVALID_TASK_ID' });
    }
    if (!agent || !/^[a-z0-9_-]{2,40}$/.test(agent)) {
      throw Object.assign(new Error('INVALID_AGENT_ID'), { code: 'INVALID_AGENT_ID' });
    }
    if (!sessionId || sessionId.length > 128) {
      throw Object.assign(new Error('INVALID_SESSION_ID'), { code: 'INVALID_SESSION_ID' });
    }
    const leaseDuration = Math.floor(Number(lease_ms));
    if (!Number.isFinite(leaseDuration) || leaseDuration < MIN_LEASE_MS || leaseDuration > MAX_LEASE_MS) {
      throw Object.assign(new Error('INVALID_LEASE_DURATION'), { code: 'INVALID_LEASE_DURATION' });
    }
    const files = normalizeList(exact_reserved_files, normalizeFilePath);
    const resources = normalizeList(shared_resource_locks, normalizeResource);
    if (!files.length && !resources.length) {
      throw Object.assign(new Error('EMPTY_RESERVATION_SCOPE'), { code: 'EMPTY_RESERVATION_SCOPE' });
    }

    return withAtomicMutex(resolvedStateFile, () => {
      const now = nowMs();
      const state = readState(resolvedStateFile);
      const expiredRemoved = pruneExpired(state, now);

      for (const existing of state.reservations) {
        if (existing.task_id === taskId) {
          return {
            ok: false,
            code: 'TASK_ALREADY_RESERVED',
            conflict: {
              task_id: existing.task_id,
              assigned_agent: existing.assigned_agent,
              agent_session_id: existing.agent_session_id,
              fencing_token: existing.fencing_token,
              lease_expires_at: existing.lease_expires_at
            }
          };
        }
        const fileOverlap = files.filter(f => existing.exact_reserved_files.includes(f));
        const resOverlap = resources.filter(r => existing.shared_resource_locks.includes(r));
        if (fileOverlap.length || resOverlap.length) {
          return {
            ok: false,
            code: 'LOCK_CONFLICT',
            conflict: {
              task_id: existing.task_id,
              assigned_agent: existing.assigned_agent,
              agent_session_id: existing.agent_session_id,
              fencing_token: existing.fencing_token,
              lease_expires_at: existing.lease_expires_at,
              overlapping_files: fileOverlap,
              overlapping_resources: resOverlap
            }
          };
        }
      }

      const fencingToken = state.next_fencing_token++;
      const reservation = {
        task_id: taskId,
        assigned_agent: agent,
        agent_session_id: sessionId,
        base_sha: String(base_sha || '').trim(),
        branch: String(branch || '').trim(),
        worktree: String(worktree || '').trim(),
        exact_reserved_files: files,
        shared_resource_locks: resources,
        lock_token: 'lk_' + crypto.randomBytes(24).toString('hex'),
        fencing_token: fencingToken,
        acquired_at: new Date(now).toISOString(),
        lease_expires_at: new Date(now + leaseDuration).toISOString(),
        last_updated: new Date(now).toISOString()
      };
      state.reservations.push(reservation);
      writeStateAtomic(resolvedStateFile, state);
      return {
        ok: true,
        reservation,
        expired_evicted_count: expiredRemoved.length
      };
    }, { nowMs });
  }

  function renew({ lock_token, fencing_token, agent_session_id, lease_ms = DEFAULT_LEASE_MS } = {}) {
    const leaseDuration = Math.floor(Number(lease_ms));
    if (!Number.isFinite(leaseDuration) || leaseDuration < MIN_LEASE_MS || leaseDuration > MAX_LEASE_MS) {
      throw Object.assign(new Error('INVALID_LEASE_DURATION'), { code: 'INVALID_LEASE_DURATION' });
    }
    return withAtomicMutex(resolvedStateFile, () => {
      const now = nowMs();
      const state = readState(resolvedStateFile);
      pruneExpired(state, now);
      const found = state.reservations.find(r => r.lock_token === lock_token);
      if (!found) return { ok: false, code: 'LEASE_EXPIRED_OR_NOT_FOUND' };
      if (found.fencing_token !== Number(fencing_token)) {
        return { ok: false, code: 'STALE_FENCING_TOKEN', current_fencing_token: found.fencing_token };
      }
      if (agent_session_id && found.agent_session_id !== String(agent_session_id)) {
        return { ok: false, code: 'SESSION_MISMATCH' };
      }
      found.lease_expires_at = new Date(now + leaseDuration).toISOString();
      found.last_updated = new Date(now).toISOString();
      writeStateAtomic(resolvedStateFile, state);
      return { ok: true, reservation: redactReservation(found) };
    }, { nowMs });
  }

  function assertFencing({ lock_token, fencing_token, target_file = '', target_resource = '' } = {}) {
    return withAtomicMutex(resolvedStateFile, () => {
      const now = nowMs();
      const state = readState(resolvedStateFile);
      pruneExpired(state, now);
      const found = state.reservations.find(r => r.lock_token === lock_token);
      if (!found) {
        return { ok: false, code: 'STALE_OR_EXPIRED_LOCK' };
      }
      if (found.fencing_token !== Number(fencing_token)) {
        return { ok: false, code: 'STALE_FENCING_TOKEN', current_fencing_token: found.fencing_token };
      }
      if (target_file) {
        const norm = normalizeFilePath(target_file);
        if (!found.exact_reserved_files.includes(norm)) {
          return { ok: false, code: 'FILE_NOT_IN_RESERVATION_SCOPE', target_file: norm };
        }
      }
      if (target_resource) {
        const normRes = normalizeResource(target_resource);
        if (!found.shared_resource_locks.includes(normRes)) {
          return { ok: false, code: 'RESOURCE_NOT_IN_RESERVATION_SCOPE', target_resource: normRes };
        }
      }
      return { ok: true, reservation: redactReservation(found) };
    }, { nowMs });
  }

  function release({ lock_token, fencing_token } = {}) {
    return withAtomicMutex(resolvedStateFile, () => {
      const now = nowMs();
      const state = readState(resolvedStateFile);
      pruneExpired(state, now);
      const idx = state.reservations.findIndex(r => r.lock_token === lock_token);
      if (idx < 0) return { ok: false, code: 'RESERVATION_NOT_FOUND' };
      if (state.reservations[idx].fencing_token !== Number(fencing_token)) {
        return { ok: false, code: 'STALE_FENCING_TOKEN', current_fencing_token: state.reservations[idx].fencing_token };
      }
      const [removed] = state.reservations.splice(idx, 1);
      writeStateAtomic(resolvedStateFile, state);
      return { ok: true, released: redactReservation(removed) };
    }, { nowMs });
  }

  function status() {
    return withAtomicMutex(resolvedStateFile, () => {
      const now = nowMs();
      const state = readState(resolvedStateFile);
      const expired = pruneExpired(state, now);
      if (expired.length) writeStateAtomic(resolvedStateFile, state);
      return {
        schema_version: SCHEMA_VERSION,
        now: new Date(now).toISOString(),
        next_fencing_token: state.next_fencing_token,
        active_count: state.reservations.length,
        expired_evicted_count: expired.length,
        reservations: state.reservations.map(redactReservation)
      };
    }, { nowMs });
  }

  return Object.freeze({ acquire, renew, assertFencing, release, status });
}

module.exports = {
  SCHEMA_VERSION,
  DEFAULT_LEASE_MS,
  normalizeFilePath,
  normalizeResource,
  createCoordinator
};
