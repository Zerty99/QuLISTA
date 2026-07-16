const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  deriveParkingLifecycleEvents,
  derivePtlLifecycleEvents,
} = require('../quadrant-lifecycle');

function parking(overrides = {}) {
  return {
    sourceKey: 'fsk:PK014:QU9000000014',
    qu: 'QU9000000014',
    pc: 'PK014',
    parkingPhase: 'PICKING_IN_PROGRESS',
    status: 'picking',
    readyForQueue: false,
    pickedItems: 10,
    containersReady: 0,
    containersTotal: 2,
    parkedContainers: [],
    containersInTransitEntries: [],
    containersInTransitIds: [],
    containersInWayIds: [],
    observedAt: '2026-07-11T08:00:00.000Z',
    sourceCenterCode: 'TESTCENTER',
    ...overrides,
  };
}

test('first live parking run records an observed baseline without inventing missed transitions', () => {
  const events = deriveParkingLifecycleEvents([], [parking()], {
    runtimeId: 'runtime-one',
    observedAt: '2026-07-11T08:00:00.000Z',
    baseline: true,
  });
  assert.deepEqual(events.map(event => event.eventType), ['pk_baseline_observed']);
  assert.equal(events[0].timePrecision, 'observed');
  assert.equal(events[0].pk, 'PK014');
});

test('parking lifecycle writes only real changes and keeps container time precision honest', () => {
  const before = parking();
  const unchanged = deriveParkingLifecycleEvents([before], [{ ...before, observedAt: '2026-07-11T08:05:00.000Z' }], {
    runtimeId: 'runtime-one',
    observedAt: '2026-07-11T08:05:00.000Z',
  });
  assert.deepEqual(unchanged, []);

  const after = parking({
    parkingPhase: 'CONSOLIDATED',
    status: 'ready',
    readyForQueue: true,
    pickedItems: 24,
    containersReady: 2,
    parkedContainers: ['F00001', 'F00002'],
    containersInTransitEntries: [{ id: 'F00002', pickedAtDateTime: '2026-07-11T08:06:00.000Z' }],
    containersInTransitIds: ['F00002'],
    sourceUpdatedAt: '2026-07-11T08:09:00.000Z',
    observedAt: '2026-07-11T08:10:00.000Z',
  });
  const events = deriveParkingLifecycleEvents([before], [after], {
    runtimeId: 'runtime-one',
    observedAt: '2026-07-11T08:10:00.000Z',
  });
  const types = events.map(event => event.eventType);
  assert.equal(types.includes('container_picked'), true);
  assert.equal(types.includes('parked_containers_added'), true);
  assert.equal(types.includes('parking_phase_changed'), true);
  assert.equal(types.includes('picking_progress_changed'), true);
  assert.equal(types.includes('candidate_ready'), true);
  assert.equal(events.find(event => event.eventType === 'container_picked').timePrecision, 'source');
  const parkedEvent = events.find(event => event.eventType === 'parked_containers_added');
  assert.equal(parkedEvent.timePrecision, 'interval');
  assert.equal(parkedEvent.intervalStartedAt, before.observedAt);
  assert.equal(parkedEvent.occurredAt, after.sourceUpdatedAt);
});

test('records a quadrant moving between PK locations', () => {
  const before = parking();
  const after = parking({
    sourceKey: 'fsk:PK099:QU9000000014',
    pc: 'PK099',
    observedAt: '2026-07-11T08:10:00.000Z',
  });
  const events = deriveParkingLifecycleEvents([before], [after], {
    runtimeId: 'runtime-one',
    observedAt: after.observedAt,
  });
  const moved = events.find(event => event.eventType === 'pk_changed');
  assert.deepEqual(moved.payload, { from: 'PK014', to: 'PK099' });
  assert.equal(moved.pk, 'PK099');
});

test('PTL lifecycle distinguishes observed start, progress, users, and proven disappearance', () => {
  const active = {
    ptl: 'PTL014A', qu: 'QU9000000014', status: 'active', sorted: 10, total: 100,
    sortedContainers: 1, totalContainers: 4, users: ['POZ4946'],
    fetchedAt: '2026-07-11T08:20:00.000Z', sourceCenterCode: 'TESTCENTER',
  };
  const baseline = derivePtlLifecycleEvents({}, { PTL014A: active }, {
    runtimeId: 'runtime-one', observedAt: active.fetchedAt, baseline: true, checkedPtls: ['PTL014A'],
  });
  assert.deepEqual(baseline.map(event => event.eventType), ['ptl_baseline_observed']);

  const progressed = {
    ...active, sorted: 70, sortedContainers: 3, users: ['POZ4946', 'POZ1916'],
    lastActivity: '2026-07-11T08:29:00.000Z', fetchedAt: '2026-07-11T08:30:00.000Z',
  };
  const changes = derivePtlLifecycleEvents({ PTL014A: active }, { PTL014A: progressed }, {
    runtimeId: 'runtime-one', observedAt: progressed.fetchedAt, checkedPtls: ['PTL014A'],
  });
  assert.equal(changes.some(event => event.eventType === 'sorting_progress_changed'), true);
  assert.equal(changes.some(event => event.eventType === 'sorting_users_changed'), true);

  const finished = derivePtlLifecycleEvents({ PTL014A: progressed }, {
    PTL014A: { ptl: 'PTL014A', qu: null, status: 'empty', fetchedAt: '2026-07-11T08:40:00.000Z' },
  }, {
    runtimeId: 'runtime-one', observedAt: '2026-07-11T08:40:00.000Z', checkedPtls: ['PTL014A'],
  });
  assert.deepEqual(finished.map(event => event.eventType), ['sorting_finished_observed']);
  assert.equal(finished[0].qu, active.qu);
  assert.equal(finished[0].occurredAt, null);
  assert.equal(finished[0].timePrecision, 'observed');
});
