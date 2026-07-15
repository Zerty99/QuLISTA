const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildOperationalSnapshot,
  deriveReadyCandidate,
  issueNextQueued,
  normalizePtl,
  normalizeQu,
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

test('v2 normalizers reject malformed operational codes and canonicalize valid short scans', () => {
  assert.equal(normalizeQu('  qu-42 '), 'QU0000000042');
  assert.equal(normalizeQu(''), '');
  assert.equal(normalizeQu('QU12345678901'), '');
  assert.equal(normalizePtl('ptl7'), 'PTL007A');
  assert.equal(normalizePtl('PTL007B'), 'PTL007B');
  assert.equal(normalizePtl('PTL000A'), '');
  assert.equal(normalizePtl('station-7'), '');
});

test('v2 snapshot strips nested credential and raw fields while providing safe defaults', () => {
  const snapshot = buildOperationalSnapshot({
    revision: -1,
    dashboard: [{ ptl: 'PTL001A', authorization: 'forbidden', raw: { token: 'forbidden' }, note: 'Bearer abc.def' }],
    refresh: { status: 'idle', headers: { cookie: 'forbidden' } },
  });
  assert.equal(snapshot.revision, 0);
  assert.deepEqual(snapshot.work.queue, []);
  assert.equal(Object.hasOwn(snapshot.work.dashboard[0], 'authorization'), false);
  assert.equal(Object.hasOwn(snapshot.work.dashboard[0], 'raw'), false);
  assert.equal(snapshot.work.dashboard[0].note, '[REDACTED]');
  assert.equal(Object.hasOwn(snapshot.refresh, 'headers'), false);
});

test('v2 readiness rejects every incomplete Runner boundary', () => {
  const base = {
    qu: 'QU1', parkingPhase: 'CONSOLIDATED', containersTotal: 2, parkedContainers: 2,
    containersInTransit: 0, containersInWay: 0, observedAt: NOW,
  };
  for (const mutation of [
    { qu: '' },
    { parkingPhase: 'PARKING' },
    { containersTotal: 0 },
    { containersTotal: 1.5 },
    { parkedContainers: 1 },
    { containersInTransit: 1 },
    { containersInWay: 1 },
    { observedAt: 'invalid' },
    { observedAt: '2026-07-15T10:01:00.000Z' },
  ]) {
    assert.equal(deriveReadyCandidate({ ...base, ...mutation }, { now: NOW }), null);
  }
  assert.equal(deriveReadyCandidate(null, { now: NOW }), null);
});

test('v2 issuance reports missing mapping, queue, and free PTL as explicit preconditions', () => {
  const sorter = { rfid: '12345678', poz: 'POZ0101', confirmed: true };
  assert.throws(() => issueNextQueued({ sorter: null, queue: [], dashboard: [], now: NOW }), /confirmed_sorter_mapping_required/);
  assert.throws(() => issueNextQueued({ sorter, queue: [], dashboard: [], now: NOW }), /queued_order_required/);
  assert.throws(() => issueNextQueued({
    sorter,
    queue: [{ id: 'one', qu: 'QU1', status: 'queued' }],
    dashboard: [
      { ptl: 'PTL1A', status: 'active', checkStatus: 'success', observedAt: NOW },
      { ptl: 'PTL2A', status: 'empty', checkStatus: 'error', observedAt: NOW },
    ],
    now: NOW,
  }), /fresh_free_ptl_required/);
});

test('v2 blocked evidence supports complete counts and prevents closure when QU is seen elsewhere', () => {
  const result = reconcileBlockedEntries([
    { id: 'ready', qu: 'QU1', ptl: 'PTL1A', reason: 'container_not_parked' },
    null,
    { id: 'invalid', qu: '', ptl: 'PTL2A', reason: 'missing_items' },
  ], {
    now: NOW,
    parking: [{
      qu: 'QU1', checkStatus: 'success', observedAt: NOW,
      containersTotal: 3, parkedContainers: 3, containersInTransit: 0, containersInWay: 0,
    }],
    dashboard: [
      { ptl: 'PTL1A', qu: null, checkStatus: 'success', observedAt: NOW },
      { ptl: 'PTL9A', qu: 'QU1', checkStatus: 'success', observedAt: NOW },
    ],
  });
  assert.equal(result.active.length, 1);
  assert.equal(result.active[0].readyForResort, true);
  assert.equal(result.closed.length, 0);

  assert.deepEqual(reconcileBlockedEntries(null, { now: NOW }), { active: [], closed: [] });
  assert.equal(recordRefreshOutcome({ consecutiveAuthFailures: 2, retryAt: NOW }, { status: 500, now: NOW }).status, 'error');
});
