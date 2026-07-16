const assert = require('node:assert/strict');
const test = require('node:test');

const {
  closeDisappearedBlockedEntries,
  normalizeBlockedEntry,
  reconcileBlockedEntries,
} = require('../blocked-status');

test('normalizes missing quantity, blocking reason, and physical PTL', () => {
  const entry = normalizeBlockedEntry({
    id: 'blocked-1',
    ptl: '14',
    qu: 'qu0001234567',
    qty: '200',
    missingQty: '12',
    reason: 'container_missing',
    physicalPtlDifferent: true,
    physicalPtl: '99a',
  });

  assert.equal(entry.ptl, 'PTL014A');
  assert.equal(entry.qu, 'QU0001234567');
  assert.equal(entry.qty, 200);
  assert.equal(entry.missingQty, 12);
  assert.equal(entry.reason, 'container_missing');
  assert.equal(entry.physicalPtlDifferent, true);
  assert.equal(entry.physicalPtl, 'PTL099A');
  assert.equal(entry.readyForResort, false);
});

test('marks an unparked-container block ready when the FSK record has every container', () => {
  const waiting = [{
    id: 'blocked-2',
    ptl: 'PTL014A',
    qu: 'QU0002234567',
    missingQty: 8,
    reason: 'container_not_parked',
  }];
  const pending = reconcileBlockedEntries(waiting, {}, {
    orders: [{
      qu: 'QU0002234567',
      containersReady: 4,
      containersTotal: 5,
      containersInTransit: 1,
      containersInWay: 1,
      sourceUpdatedAt: '2026-07-10T08:00:00.000Z',
    }],
  }, '2026-07-10T08:05:00.000Z');

  assert.equal(pending.entries[0].readyForResort, false);
  assert.equal(pending.entries[0].containerTracking.source, 'fsk');
  assert.equal(pending.entries[0].containerTracking.parked, 4);
  assert.equal(pending.entries[0].containerTracking.total, 5);
  assert.equal(pending.transitions.length, 0);

  const ready = reconcileBlockedEntries(pending.entries, {}, {
    orders: [{
      qu: 'QU0002234567',
      containersReady: 5,
      containersTotal: 5,
      containersInTransit: 0,
      containersInWay: 0,
      readyForQueue: true,
      sourceUpdatedAt: '2026-07-10T08:10:00.000Z',
    }],
  }, '2026-07-10T08:11:00.000Z');

  assert.equal(ready.entries[0].readyForResort, true);
  assert.equal(ready.entries[0].readyAt, '2026-07-10T08:11:00.000Z');
  assert.equal(ready.transitions.length, 1);
  assert.equal(ready.transitions[0].to, 'ready_for_resort');
});

test('ignores stale Runner and PTL evidence for readiness and automatic closure', () => {
  const waiting = [{
    id: 'blocked-stale',
    ptl: 'PTL014A',
    qu: 'QU0002234999',
    reason: 'container_not_parked',
  }];
  const now = '2026-07-11T12:00:00.000Z';
  const reconciled = reconcileBlockedEntries(waiting, {
    PTL014A: {
      ptl: 'PTL014A',
      qu: 'QU0002234999',
      allContainersInSorting: true,
      fetchedAt: '2026-07-11T10:00:00.000Z',
    },
  }, {
    orders: [{
      qu: 'QU0002234999',
      containersReady: 5,
      containersTotal: 5,
      readyForQueue: true,
      sourceObservedAt: '2026-07-11T10:00:00.000Z',
    }],
  }, now);

  assert.equal(reconciled.entries[0].readyForResort, false);
  assert.equal(reconciled.entries[0].containerTracking, null);
  assert.equal(reconciled.transitions.length, 0);

  const closed = closeDisappearedBlockedEntries(waiting, {
    PTL014A: { ptl: 'PTL014A', status: 'empty', fetchedAt: '2026-07-11T10:00:00.000Z' },
  }, ['PTL014A'], now);
  assert.equal(closed.changed, false);
  assert.equal(closed.entries.length, 1);
});

test('uses an exact dashboard QU match even when the quadrant is physically elsewhere', () => {
  const result = reconcileBlockedEntries([{
    id: 'blocked-3',
    ptl: 'PTL014A',
    qu: 'QU0003234567',
    missingQty: 3,
    reason: 'container_not_parked',
    physicalPtlDifferent: true,
    physicalPtl: 'PTL099A',
  }], {
    PTL014A: {
      ptl: 'PTL014A',
      qu: 'QU0003234567',
      allContainersInSorting: false,
      totalContainers: 6,
      fetchedAt: '2026-07-10T09:00:30.000Z',
    },
    PTL099A: {
      ptl: 'PTL099A',
      qu: 'QU0003234567',
      allContainersInSorting: true,
      totalContainers: 6,
      fetchedAt: '2026-07-10T09:00:00.000Z',
    },
  }, { orders: [] }, '2026-07-10T09:01:00.000Z');

  assert.equal(result.entries[0].readyForResort, true);
  assert.equal(result.entries[0].containerTracking.source, 'dashboard');
  assert.equal(result.entries[0].containerTracking.sourcePtl, 'PTL099A');
});

test('never auto-resolves missing items or a disappeared container', () => {
  const result = reconcileBlockedEntries([
    { id: 'blocked-4', ptl: 'PTL014A', qu: 'QU0004234567', reason: 'missing_items', missingQty: 2 },
    { id: 'blocked-5', ptl: 'PTL015A', qu: 'QU0005234567', reason: 'container_missing', missingQty: 5 },
  ], {
    PTL014A: { qu: 'QU0004234567', allContainersInSorting: true },
    PTL015A: { qu: 'QU0005234567', allContainersInSorting: true },
  }, { orders: [] }, '2026-07-10T10:00:00.000Z');

  assert.equal(result.entries[0].readyForResort, false);
  assert.equal(result.entries[1].readyForResort, false);
  assert.equal(result.transitions.length, 0);
});

test('closes a blocked quadrant after its physical PTL is successfully checked empty', () => {
  const result = closeDisappearedBlockedEntries([{
    id: 'blocked-6',
    ptl: 'PTL014A',
    qu: 'QU0006234567',
    reason: 'missing_items',
    physicalPtlDifferent: true,
    physicalPtl: 'PTL099A',
  }], {
    PTL099A: {
      ptl: 'PTL099A',
      status: 'empty',
      qu: null,
      fetchedAt: '2026-07-10T10:30:00.000Z',
    },
  }, ['PTL099A'], '2026-07-10T10:31:00.000Z');

  assert.equal(result.changed, true);
  assert.equal(result.entries.length, 0);
  assert.equal(result.closed.length, 1);
  assert.equal(result.closed[0].checkedPtl, 'PTL099A');
  assert.equal(result.closed[0].reason, 'quadrant_disappeared');
});

test('keeps a blocked quadrant on failed checks or when the QU moved to another checked PTL', () => {
  const entry = {
    id: 'blocked-7',
    ptl: 'PTL014A',
    qu: 'QU0007234567',
    reason: 'container_not_parked',
  };
  const moved = closeDisappearedBlockedEntries([entry], {
    PTL014A: { ptl: 'PTL014A', status: 'empty', qu: null },
    PTL099A: { ptl: 'PTL099A', status: 'active', qu: entry.qu },
  }, ['PTL014A', 'PTL099A'], '2026-07-10T10:40:00.000Z');
  const failed = closeDisappearedBlockedEntries([entry], {
    PTL014A: { ptl: 'PTL014A', status: 'error', stale: true, qu: null },
  }, ['PTL014A'], '2026-07-10T10:41:00.000Z');

  assert.equal(moved.changed, false);
  assert.equal(moved.entries.length, 1);
  assert.equal(failed.changed, false);
  assert.equal(failed.entries.length, 1);
});
