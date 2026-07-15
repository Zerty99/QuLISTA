const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildOperationalSnapshot,
  deriveReadyCandidate,
  issueNextQueued,
  reconcileBlockedEntries,
  recordRefreshOutcome,
} = require('../v2/domain/workflows');

const NOW = '2026-07-15T10:00:00.000Z';

test('v2 returns one revisioned operational snapshot for the whole workspace', () => {
  const snapshot = buildOperationalSnapshot({
    runtimeId: 'runtime-test',
    revision: 7,
    generatedAt: NOW,
    dashboard: [{ ptl: 'PTL001A', status: 'empty' }],
    parking: [{ qu: 'QU0000000001', readyForQueue: true }],
    blocked: [],
    queue: [],
    assignments: [],
    refresh: { status: 'ok', observedAt: NOW },
  });

  assert.equal(snapshot.schemaVersion, 2);
  assert.equal(snapshot.runtimeId, 'runtime-test');
  assert.equal(snapshot.revision, 7);
  assert.deepEqual(Object.keys(snapshot.work).sort(), [
    'assignments', 'blocked', 'dashboard', 'parking', 'queue',
  ]);
  assert.equal(JSON.stringify(snapshot).includes('authorization'), false);
  assert.equal(JSON.stringify(snapshot).includes('bearer'), false);
});

test('v2 projects a candidate only from fresh complete consolidated Runner evidence', () => {
  const ready = deriveReadyCandidate({
    qu: 'qu1',
    parkingPhase: 'CONSOLIDATED',
    containersTotal: 4,
    parkedContainers: 4,
    containersInTransit: 0,
    containersInWay: 0,
    observedAt: '2026-07-15T09:55:00.000Z',
  }, { now: NOW, freshnessMs: 15 * 60 * 1000 });

  assert.equal(ready.qu, 'QU0000000001');
  assert.equal(ready.readyForQueue, true);
  assert.equal(deriveReadyCandidate({ ...ready, containersInTransit: 1 }, { now: NOW }), null);
  assert.equal(deriveReadyCandidate({ ...ready, observedAt: '2026-07-15T09:00:00.000Z' }, { now: NOW }), null);
});

test('v2 issuance chooses the first manual queue item and requires fresh free PTL evidence', () => {
  const result = issueNextQueued({
    queue: [
      { id: 'later', qu: 'QU0000000002', queuePosition: 2, status: 'queued' },
      { id: 'first', qu: 'QU0000000001', queuePosition: 1, status: 'queued' },
    ],
    sorter: { rfid: '1234567890', poz: 'POZ0101', confirmed: true },
    dashboard: [
      { ptl: 'PTL001A', status: 'active', observedAt: NOW, checkStatus: 'success' },
      { ptl: 'PTL002A', status: 'empty', observedAt: NOW, checkStatus: 'success' },
    ],
    now: NOW,
  });

  assert.equal(result.order.id, 'first');
  assert.equal(result.order.assignedToPoz, 'POZ0101');
  assert.equal(result.order.actualPtl, 'PTL002A');

  assert.throws(() => issueNextQueued({
    queue: [{ id: 'first', qu: 'QU0000000001', queuePosition: 1, status: 'queued' }],
    sorter: { rfid: '1234567890', poz: 'POZ0101', confirmed: true },
    dashboard: [{ ptl: 'PTL002A', status: 'empty', observedAt: '2026-07-15T09:00:00.000Z', checkStatus: 'success' }],
    now: NOW,
  }), /fresh_free_ptl_required/);
});

test('v2 blocked reconciliation keeps errors unknown and only readies unparked-container blocks', () => {
  const entries = [
    { id: 'a', qu: 'QU0000000001', ptl: 'PTL001A', reason: 'container_not_parked' },
    { id: 'b', qu: 'QU0000000002', ptl: 'PTL002A', reason: 'missing_items' },
    { id: 'c', qu: 'QU0000000003', ptl: 'PTL003A', reason: 'container_disappeared' },
  ];

  const result = reconcileBlockedEntries(entries, {
    now: NOW,
    parking: [{
      qu: 'QU0000000001',
      allContainersInSorting: true,
      observedAt: NOW,
      checkStatus: 'success',
    }],
    dashboard: [
      { ptl: 'PTL001A', qu: null, observedAt: NOW, checkStatus: 'error' },
      { ptl: 'PTL002A', qu: null, observedAt: NOW, checkStatus: 'success' },
      { ptl: 'PTL003A', qu: null, observedAt: NOW, checkStatus: 'success' },
    ],
  });

  assert.equal(result.active.find(item => item.id === 'a').readyForResort, true);
  assert.equal(result.active.some(item => item.id === 'a'), true, 'failed PTL check cannot auto-close');
  assert.equal(result.active.some(item => item.id === 'b'), false, 'fresh success can prove exact QU absent');
  assert.equal(result.active.some(item => item.id === 'c'), false, 'closure is independent from readiness reason');
  assert.deepEqual(result.closed.map(item => item.id).sort(), ['b', 'c']);
});

test('v2 pauses a refresh batch after authorization failure instead of repeating every PTL request', () => {
  const first = recordRefreshOutcome({ consecutiveAuthFailures: 0 }, {
    status: 403,
    now: NOW,
  });

  assert.equal(first.status, 'auth_required');
  assert.equal(first.consecutiveAuthFailures, 1);
  assert.ok(new Date(first.retryAt) > new Date(NOW));

  const recovered = recordRefreshOutcome(first, { status: 200, now: '2026-07-15T10:10:00.000Z' });
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.consecutiveAuthFailures, 0);
  assert.equal(recovered.retryAt, null);
});
