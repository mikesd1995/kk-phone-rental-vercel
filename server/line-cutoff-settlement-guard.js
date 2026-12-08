'use strict';

// Fail-closed finite-window cutoff & durable settlement guard for LINE Card
// delivery and bounded owner staging/production windows.
//
// Invariants:
// 1. Before cutoff: bounded new reservations/attempts allowed up to exact quota,
//    rejecting duplicate reservationId, attemptId, or active/sent outboxId.
// 2. At or after cutoff: ZERO new requests, reservations, sends, or retries.
// 3. At or after cutoff: ONLY exact settlement of a durable record that was BOTH
//    reserved AND attempted strictly before cutoff is permitted, at most once.
// 4. Restart-safe & tamper-evident: uses null-prototype record storage, rejects
//    prototype-pollution keys, fails closed on corrupt durable state or clock
//    rollback, and supports CAS version fencing (`compareAndSwap`) when provided.

const VERSION = 'KK_LINE_CUTOFF_SETTLEMENT_GUARD_V2';
const TERMINAL_STATES = Object.freeze(new Set(['SETTLED_SENT', 'SETTLED_FAILED']));
const ALLOWED_RECORD_STATES = Object.freeze(new Set(['ATTEMPTED', 'SETTLED_SENT', 'SETTLED_FAILED']));
const ID_RE = /^[A-Za-z0-9._:-]{8,120}$/;
const FORBIDDEN_KEYS = Object.freeze(new Set([
  '__proto__', 'constructor', 'prototype', 'toString', 'valueOf',
  'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString'
]));

function cleanId(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!ID_RE.test(s) || FORBIDDEN_KEYS.has(s)) return '';
  return s;
}

function deny(code, extra = {}) {
  return Object.freeze({ ok: false, version: VERSION, code, ...extra });
}

function assertFinitePositiveMs(v, code) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    const err = new Error(code);
    err.code = code;
    throw err;
  }
  return Math.trunc(v);
}

function isValidFinitePositiveMs(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function createCutoffSettlementGuard({ cutoffMs, maxQuota = 1, store }) {
  const exactCutoff = assertFinitePositiveMs(cutoffMs, 'INVALID_CUTOFF_MS');
  if (!Number.isInteger(maxQuota) || maxQuota < 1 || maxQuota > 5) {
    throw Object.assign(new Error('INVALID_MAX_QUOTA'), { code: 'INVALID_MAX_QUOTA' });
  }
  if (!store || typeof store.load !== 'function' ||
      (typeof store.save !== 'function' && typeof store.compareAndSwap !== 'function')) {
    throw Object.assign(new Error('DURABLE_STORE_REQUIRED'), { code: 'DURABLE_STORE_REQUIRED' });
  }

  const inFlightSettlement = new Set();

  function persistState(expectedVersion, state) {
    const plainRecords = {};
    for (const [k, v] of Object.entries(state.records)) {
      if (FORBIDDEN_KEYS.has(k) || !cleanId(k) || cleanId(k) !== k) return { ok: false, code: 'CORRUPT_DURABLE_STATE' };
      plainRecords[k] = v;
    }
    const nextSnapshot = {
      version: state.version + 1,
      lastObservedMs: state.lastObservedMs,
      usedQuota: state.usedQuota,
      records: plainRecords
    };
    if (typeof store.compareAndSwap === 'function') {
      const swapped = store.compareAndSwap(expectedVersion, nextSnapshot);
      if (!swapped) return { ok: false, code: 'CONCURRENT_STATE_VERSION_CONFLICT' };
      return { ok: true };
    }
    store.save(nextSnapshot);
    return { ok: true };
  }

  function readState(nowMs) {
    const now = assertFinitePositiveMs(nowMs, 'INVALID_CLOCK_MS');
    const raw = store.load();
    if (raw === null || raw === undefined) {
      return {
        now,
        expectedVersion: 0,
        state: { version: 0, lastObservedMs: now, usedQuota: 0, records: Object.create(null) }
      };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: deny('CORRUPT_DURABLE_STATE') };
    }
    const version = raw.version === undefined ? 0 : raw.version;
    if (!Number.isInteger(version) || version < 0) {
      return { error: deny('CORRUPT_DURABLE_STATE') };
    }
    if (typeof raw.lastObservedMs !== 'number' || !Number.isFinite(raw.lastObservedMs) || raw.lastObservedMs < 0) {
      return { error: deny('CORRUPT_DURABLE_STATE') };
    }
    if (!Number.isInteger(raw.usedQuota) || raw.usedQuota < 0) {
      return { error: deny('CORRUPT_DURABLE_STATE') };
    }
    if (!raw.records || typeof raw.records !== 'object' || Array.isArray(raw.records)) {
      return { error: deny('CORRUPT_DURABLE_STATE') };
    }
    const records = Object.create(null);
    let recordCount = 0;
    for (const [k, v] of Object.entries(raw.records)) {
      if (!cleanId(k) || cleanId(k) !== k || !v || typeof v !== 'object' || Array.isArray(v) ||
          (v.state !== undefined && !ALLOWED_RECORD_STATES.has(v.state))) {
        return { error: deny('CORRUPT_DURABLE_STATE') };
      }
      records[k] = v;
      recordCount += 1;
    }
    if (raw.usedQuota < recordCount) {
      return { error: deny('CORRUPT_DURABLE_STATE') };
    }
    if (raw.lastObservedMs > 0 && now < raw.lastObservedMs) {
      return { error: deny('CLOCK_ROLLBACK_DENIED') };
    }
    return {
      now,
      expectedVersion: version,
      state: {
        version,
        lastObservedMs: Math.max(raw.lastObservedMs, now),
        usedQuota: raw.usedQuota,
        records
      }
    };
  }

  function latchClockIfPostCutoff(now, expectedVersion, state) {
    if (now >= exactCutoff) {
      persistState(expectedVersion, state);
    }
  }

  function reserveAndAttempt({ nowMs, reservationId, outboxId, bookingId, attemptId }) {
    const loaded = readState(nowMs);
    if (loaded.error) return loaded.error;
    const { now, expectedVersion, state } = loaded;

    if (now >= exactCutoff) {
      persistState(expectedVersion, state);
      return deny('POST_CUTOFF_NEW_REQUEST_DENIED');
    }

    const rId = cleanId(reservationId);
    const oId = cleanId(outboxId);
    const bId = cleanId(bookingId);
    const aId = cleanId(attemptId);
    if (!rId || !oId || !bId || !aId) return deny('INVALID_RESERVATION_IDENTITY');

    if (Object.prototype.hasOwnProperty.call(state.records, rId)) {
      return deny('DUPLICATE_RESERVATION_REPLAY_DENIED');
    }
    for (const rec of Object.values(state.records)) {
      if (rec.attemptId === aId) return deny('DUPLICATE_ATTEMPT_REPLAY_DENIED');
      if (rec.outboxId === oId && (rec.state === 'ATTEMPTED' || rec.state === 'SETTLED_SENT')) {
        return deny('DUPLICATE_OUTBOX_DELIVERY_DENIED');
      }
    }
    if (state.usedQuota >= maxQuota) return deny('QUOTA_EXHAUSTED');

    const record = Object.freeze({
      reservationId: rId,
      outboxId: oId,
      bookingId: bId,
      attemptId: aId,
      reservedAtMs: now,
      attemptedAtMs: now,
      state: 'ATTEMPTED',
      settledAtMs: null,
      providerReceiptId: null
    });

    state.usedQuota += 1;
    state.records[rId] = record;
    const saved = persistState(expectedVersion, state);
    if (!saved.ok) return deny(saved.code);
    return Object.freeze({
      ok: true,
      version: VERSION,
      action: 'ATTEMPTED',
      record,
      remainingQuota: maxQuota - state.usedQuota
    });
  }

  function settleDelivery({ nowMs, reservationId, outboxId, bookingId, attemptId, outcome, providerReceiptId }) {
    const loaded = readState(nowMs);
    if (loaded.error) return loaded.error;
    const { now, expectedVersion, state } = loaded;

    const rId = cleanId(reservationId);
    const oId = cleanId(outboxId);
    const bId = cleanId(bookingId);
    const aId = cleanId(attemptId);
    if (!rId || !oId || !bId || !aId) {
      latchClockIfPostCutoff(now, expectedVersion, state);
      return deny('INVALID_SETTLEMENT_IDENTITY');
    }
    if (outcome !== 'SENT' && outcome !== 'FAILED') {
      latchClockIfPostCutoff(now, expectedVersion, state);
      return deny('INVALID_SETTLEMENT_OUTCOME');
    }
    if (inFlightSettlement.has(rId)) return deny('CONCURRENT_SETTLEMENT_DENIED');
    if (!Object.prototype.hasOwnProperty.call(state.records, rId)) {
      latchClockIfPostCutoff(now, expectedVersion, state);
      return deny('SETTLEMENT_WITHOUT_DURABLE_RESERVATION_DENIED');
    }

    const existing = state.records[rId];
    if (existing.reservationId !== rId || existing.outboxId !== oId || existing.bookingId !== bId || existing.attemptId !== aId) {
      latchClockIfPostCutoff(now, expectedVersion, state);
      return deny('SETTLEMENT_IDENTITY_MISMATCH');
    }
    if (TERMINAL_STATES.has(existing.state) || existing.settledAtMs !== null) {
      latchClockIfPostCutoff(now, expectedVersion, state);
      return deny('ALREADY_SETTLED_REPLAY_DENIED');
    }
    if (existing.state !== 'ATTEMPTED' ||
        !isValidFinitePositiveMs(existing.reservedAtMs) || existing.reservedAtMs >= exactCutoff ||
        !isValidFinitePositiveMs(existing.attemptedAtMs) || existing.attemptedAtMs >= exactCutoff ||
        existing.attemptedAtMs < existing.reservedAtMs ||
        now < existing.attemptedAtMs) {
      latchClockIfPostCutoff(now, expectedVersion, state);
      return deny('SETTLEMENT_REQUIRES_PRE_CUTOFF_ATTEMPT');
    }

    inFlightSettlement.add(rId);
    try {
      const receipt = outcome === 'SENT' ? cleanId(providerReceiptId) : null;
      if (outcome === 'SENT' && !receipt) {
        latchClockIfPostCutoff(now, expectedVersion, state);
        return deny('PROVIDER_RECEIPT_REQUIRED_FOR_SENT');
      }
      const nextState = outcome === 'SENT' ? 'SETTLED_SENT' : 'SETTLED_FAILED';
      const settled = Object.freeze({
        ...existing,
        state: nextState,
        settledAtMs: now,
        providerReceiptId: receipt
      });
      state.records[rId] = settled;
      const saved = persistState(expectedVersion, state);
      if (!saved.ok) return deny(saved.code);
      return Object.freeze({
        ok: true,
        version: VERSION,
        action: 'SETTLED',
        settledAfterCutoff: now >= exactCutoff,
        record: settled
      });
    } finally {
      inFlightSettlement.delete(rId);
    }
  }

  return Object.freeze({
    version: VERSION,
    cutoffMs: exactCutoff,
    maxQuota,
    reserveAndAttempt,
    settleDelivery
  });
}

module.exports = Object.freeze({ VERSION, createCutoffSettlementGuard });
