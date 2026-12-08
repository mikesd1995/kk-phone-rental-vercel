'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCutoffSettlementGuard } = require('../server/line-cutoff-settlement-guard.js');

function casStore(initial = null) {
  let current = initial !== null && initial !== undefined ? JSON.parse(JSON.stringify(initial)) : null;
  return {
    load() { return current ? JSON.parse(JSON.stringify(current)) : null; },
    compareAndSwap(expectedVersion, next) {
      const actualVersion = current ? (current.version || 0) : 0;
      if (actualVersion !== expectedVersion) return false;
      current = JSON.parse(JSON.stringify(next));
      return true;
    }
  };
}

const CUTOFF = Date.parse('2026-12-20T12:00:00.000Z');
const BASE_ID = {
  reservationId: 'res_20261220_0001',
  outboxId: 'out_20261220_0001',
  bookingId: 'BK-20261220-0001',
  attemptId: 'att_20261220_0001'
};

test('pre-cutoff attempt settles once after cutoff across restart, denies replay and post-cutoff sends', () => {
  const store = casStore();
  const guard = createCutoffSettlementGuard({ cutoffMs: CUTOFF, maxQuota: 1, store });

  assert.equal(guard.reserveAndAttempt({ nowMs: CUTOFF - 5000, ...BASE_ID }).ok, true);
  assert.equal(guard.reserveAndAttempt({ nowMs: CUTOFF, ...BASE_ID, reservationId: 'res_20261220_0002' }).code, 'POST_CUTOFF_NEW_REQUEST_DENIED');

  const restarted = createCutoffSettlementGuard({ cutoffMs: CUTOFF, maxQuota: 1, store });
  const settled = restarted.settleDelivery({
    nowMs: CUTOFF + 3000,
    ...BASE_ID,
    outcome: 'SENT',
    providerReceiptId: 'line_req_12345678'
  });
  assert.equal(settled.ok, true);
  assert.equal(settled.settledAfterCutoff, true);
  assert.equal(restarted.settleDelivery({ nowMs: CUTOFF + 4000, ...BASE_ID, outcome: 'FAILED' }).code, 'ALREADY_SETTLED_REPLAY_DENIED');
});

test('prototype keys, untrimmed stored keys, NaN timestamps, and CAS conflicts fail closed', () => {
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString']) {
    const guard = createCutoffSettlementGuard({ cutoffMs: CUTOFF, maxQuota: 2, store: casStore() });
    assert.equal(guard.reserveAndAttempt({ nowMs: CUTOFF - 5000, ...BASE_ID, reservationId: key }).code, 'INVALID_RESERVATION_IDENTITY');
    assert.equal(guard.settleDelivery({ nowMs: CUTOFF + 1000, ...BASE_ID, reservationId: key, outcome: 'SENT', providerReceiptId: 'line_req_12345678' }).code, 'INVALID_SETTLEMENT_IDENTITY');
  }

  const untrimmedGuard = createCutoffSettlementGuard({
    cutoffMs: CUTOFF,
    maxQuota: 2,
    store: { load: () => ({ version: 1, lastObservedMs: CUTOFF - 1000, usedQuota: 1, records: { ' res_20261220_0001 ': { ...BASE_ID } } }), save() {} }
  });
  assert.equal(untrimmedGuard.reserveAndAttempt({ nowMs: CUTOFF - 500, ...BASE_ID }).code, 'CORRUPT_DURABLE_STATE');

  const nanGuard = createCutoffSettlementGuard({
    cutoffMs: CUTOFF,
    maxQuota: 1,
    store: {
      load: () => ({
        version: 1,
        lastObservedMs: CUTOFF - 500,
        usedQuota: 1,
        records: { [BASE_ID.reservationId]: { ...BASE_ID, reservedAtMs: NaN, attemptedAtMs: NaN, state: 'ATTEMPTED', settledAtMs: null } }
      }),
      save() {}
    }
  });
  assert.equal(nanGuard.settleDelivery({ nowMs: CUTOFF + 500, ...BASE_ID, outcome: 'SENT', providerReceiptId: 'line_req_12345678' }).code, 'SETTLEMENT_REQUIRES_PRE_CUTOFF_ATTEMPT');

  const casConflictGuard = createCutoffSettlementGuard({
    cutoffMs: CUTOFF,
    maxQuota: 1,
    store: {
      load: () => ({
        version: 1,
        lastObservedMs: CUTOFF - 500,
        usedQuota: 1,
        records: { [BASE_ID.reservationId]: { ...BASE_ID, reservedAtMs: CUTOFF - 1000, attemptedAtMs: CUTOFF - 1000, state: 'ATTEMPTED', settledAtMs: null } }
      }),
      compareAndSwap: () => false
    }
  });
  assert.equal(casConflictGuard.settleDelivery({ nowMs: CUTOFF + 500, ...BASE_ID, outcome: 'SENT', providerReceiptId: 'line_req_12345678' }).code, 'CONCURRENT_STATE_VERSION_CONFLICT');
});
