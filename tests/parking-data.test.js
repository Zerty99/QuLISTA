const assert = require('node:assert/strict');
const test = require('node:test');

const { normalizeParkingRow } = require('../assignment-fsk');
const {
  collectCompleteRunnerSnapshot,
  extractHistoricalParkingSnapshots,
  makeParkingStateHash,
} = require('../parking-data');

function parkingRow(overrides = {}) {
  return {
    parkingId: 'PK0014A',
    quadrantCode: 'QU9000000014',
    parkingPhase: 'PICKING_IN_PROGRESS',
    countParkedContainers: 1,
    totalContainers: 2,
    parkedContainers: ['F00001'],
    containersInTransit: [{ id: 'F00002', pickedAtDateTime: '2026-07-11T01:00:00.000Z' }],
    containersInWay: ['F00002'],
    countPickedItems: 40,
    totalSkuInSortingOperation: 100,
    ...overrides,
  };
}

test('normalizes transit container ids and picked timestamps without treating objects as strings', () => {
  const normalized = normalizeParkingRow(parkingRow(), '2026-07-11T01:01:00.000Z');
  assert.equal(normalized.containersInTransit, 1);
  assert.deepEqual(normalized.containersInTransitIds, ['F00002']);
  assert.deepEqual(normalized.containersInTransitEntries, [{
    id: 'F00002',
    pickedAtDateTime: '2026-07-11T01:00:00.000Z',
  }]);
  assert.equal(normalized.readyForQueue, false);
});

test('queue state hash ignores service timestamps but changes with readiness-critical state', () => {
  const normalized = normalizeParkingRow(parkingRow(), '2026-07-11T01:01:00.000Z');
  const context = { sourceCenterCode: 'ZARAPOL', sourceBrandName: 'ZARA' };
  const first = makeParkingStateHash({ ...normalized, sourceUpdatedAt: '2026-07-11T01:00:00.000Z' }, context);
  const timestampOnly = makeParkingStateHash({ ...normalized, sourceUpdatedAt: '2026-07-11T01:05:00.000Z' }, context);
  const readyChanged = makeParkingStateHash({
    ...normalized,
    sourceUpdatedAt: '2026-07-11T01:05:00.000Z',
    containersInTransit: 0,
    containersInTransitIds: [],
    containersInWay: 0,
    containersInWayIds: [],
    containersReady: 2,
    parkedContainers: ['F00001', 'F00002'],
    parkingPhase: 'CONSOLIDATED',
    status: 'ready',
    readyForQueue: true,
  }, context);
  assert.equal(timestampOnly, first);
  assert.notEqual(readyChanged, first);
});

test('collects every runner page and only returns a complete normalized snapshot', async () => {
  const pages = [
    {
      content: [parkingRow()], page: 0, size: 20, hasNext: true, hasPrevious: false,
    },
    {
      content: [parkingRow({
        parkingId: 'PK0022A', quadrantCode: 'QU9000000022', parkingPhase: 'CONSOLIDATED',
        countParkedContainers: 2, parkedContainers: ['F00003', 'F00004'],
        containersInTransit: [], containersInWay: [],
      })],
      page: 1, size: 20, hasNext: false, hasPrevious: true,
    },
  ];
  const requested = [];
  const snapshot = await collectCompleteRunnerSnapshot(({ page, size, verification }) => {
    requested.push({ page, size, verification });
    return pages[page];
  }, { observedAt: '2026-07-11T02:00:00.000Z' });

  assert.deepEqual(requested, [
    { page: 0, size: 20, verification: false },
    { page: 1, size: 20, verification: false },
    { page: 0, size: 20, verification: true },
    { page: 1, size: 20, verification: true },
  ]);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.pageCount, 2);
  assert.equal(snapshot.records.length, 2);
  assert.equal(snapshot.records.find(record => record.qu === 'QU9000000022').readyForQueue, true);
});

test('supports a single complete Runner pass for the live minute refresh', async () => {
  const requested = [];
  const snapshot = await collectCompleteRunnerSnapshot(({ page, size, verification }) => {
    requested.push({ page, size, verification });
    return {
      content: [parkingRow()], page: 0, size: 20, hasNext: false, hasPrevious: false,
    };
  }, { observedAt: '2026-07-11T02:00:00.000Z', verifyStable: false });

  assert.deepEqual(requested, [{ page: 0, size: 20, verification: false }]);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.stable, false);
  assert.equal(snapshot.records.length, 1);
});

test('rejects a mutation on a later Runner page instead of promoting a mixed snapshot', async () => {
  await assert.rejects(
    collectCompleteRunnerSnapshot(({ page, verification }) => ({
      content: [parkingRow({
        parkingId: page === 0 ? 'PK0014A' : 'PK0022A',
        quadrantCode: page === 0 ? 'QU9000000014' : 'QU9000000022',
        countPickedItems: page === 1 && verification ? 41 : 40,
      })],
      page,
      size: 20,
      hasNext: page === 0,
      hasPrevious: page > 0,
    })),
    /changed during pagination/
  );
});

test('rejects a broken runner page sequence instead of returning partial candidates', async () => {
  await assert.rejects(
    collectCompleteRunnerSnapshot(({ page }) => ({
      content: [parkingRow()],
      page: page === 0 ? 0 : 3,
      size: 20,
      hasNext: page === 0,
      hasPrevious: page > 0,
    }), { verifyStable: false }),
    /page does not match/
  );
});

test('extracts complete and incomplete historical snapshots without creating live state', () => {
  const makeRecord = (page, hasNext, capturedAt, sequence) => ({
    kind: 'http',
    category: 'parking',
    sessionId: 'synthetic-session',
    capturedAt,
    sequence,
    request: {
      method: 'POST',
      url: `https://sisuapi.inditex.com/sorting-runner-api/v1/parkings/details?page=${page}&size=20`,
      body: { format: 'json', value: { brandName: 'TEST', ffmCenterCode: 'TESTCENTER' } },
    },
    response: {
      status: 200,
      body: {
        format: 'json',
        value: {
          content: [parkingRow({ parkingId: `PK00${page + 1}A`, quadrantCode: `QU900000000${page + 1}` })],
          page,
          size: 20,
          hasNext,
          hasPrevious: page > 0,
        },
      },
    },
  });
  const capture = {
    format: 'qulista-work-capture/v2',
    safety: {
      authenticationTrafficExcluded: true,
      authorizationHeadersRedacted: true,
      cookiesRedacted: true,
      jwtRedacted: true,
    },
    records: [
      makeRecord(0, true, '2026-07-11T01:00:00.000Z', 1),
      makeRecord(1, false, '2026-07-11T01:00:01.000Z', 2),
      makeRecord(0, true, '2026-07-11T01:05:00.000Z', 3),
    ],
  };

  const result = extractHistoricalParkingSnapshots(JSON.stringify(capture), { fileName: 'synthetic.json' });
  assert.equal(result.summary.snapshots, 2);
  assert.equal(result.summary.completeSnapshots, 1);
  assert.equal(result.summary.incompleteSnapshots, 1);
  assert.equal(result.snapshots.every(snapshot => snapshot.source === 'historical_capture'), true);
  assert.equal(result.snapshots.every(snapshot => snapshot.filter.ffmCenterCode === 'TESTCENTER'), true);
  assert.equal(result.snapshots.every(snapshot => snapshot.records.every(record => record.sourceCenterCode === 'TESTCENTER')), true);

  const mixedCenters = structuredClone(capture);
  mixedCenters.records = mixedCenters.records.slice(0, 2);
  mixedCenters.records[0].request.body.value.ffmCenterCode = 'CENTER_A';
  mixedCenters.records[1].request.body.value.ffmCenterCode = 'CENTER_B';
  const separated = extractHistoricalParkingSnapshots(JSON.stringify(mixedCenters), { fileName: 'mixed-centers.json' });
  assert.equal(separated.summary.snapshots, 2);
  assert.equal(separated.summary.completeSnapshots, 0);
  assert.deepEqual(separated.snapshots.map(snapshot => snapshot.filter.ffmCenterCode).sort(), ['CENTER_A', 'CENTER_B']);
});

test('rejects capture imports without redaction guarantees', () => {
  assert.throws(
    () => extractHistoricalParkingSnapshots(JSON.stringify({
      format: 'qulista-work-capture/v2',
      safety: {},
      records: [],
    })),
    /safety guarantees/
  );
});
