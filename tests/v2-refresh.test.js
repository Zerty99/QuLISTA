const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createSisuClient, SisuUpstreamError } = require('../v2/infrastructure/sisu-client');
const { createV2App } = require('../v2/http/create-app');

const NOW = '2026-07-15T10:00:00.000Z';
const BEARER = 'Bearer eyJhbGciOiJub25lIn0.eyJleHAiOjk5OTk5OTk5OTl9.signature';

function jsonResponse(body, status = 200, headers = {}) {
  const text = JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)), ...headers },
  });
}

function runnerRow(overrides = {}) {
  return {
    parkingId: 'PK0014A',
    quadrantCode: 'QU1',
    parkingPhase: 'CONSOLIDATED',
    countParkedContainers: 2,
    totalContainers: 2,
    parkedContainers: ['F00001', 'F00002'],
    containersInTransit: [],
    containersInWay: [],
    countPickedItems: 40,
    totalSkuInSortingOperation: 40,
    ...overrides,
  };
}

function stationPayload(overrides = {}) {
  return {
    content: {
      createdPtls: [{ parkingId: 'PTL001A', quadrantCode: 'QU1', sortingStationStatus: 'CREATED' }],
      sortingPtls: [],
      sortedPtls: [{ parkingId: 'PTL002A', quadrantCode: 'QU2', sortingStationStatus: 'SORTED' }],
      ...(overrides.content || {}),
    },
    page: 0,
    size: 10000,
    totalElements: 2,
    totalPages: 1,
    ...overrides,
  };
}

test('v2 SISU client builds one complete PTL snapshot and verifies Runner twice', async () => {
  const calls = [];
  const client = createSisuClient({
    now: () => NOW,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/sorting/stations/status')) return jsonResponse(stationPayload());
      return jsonResponse({ content: [runnerRow()], page: 0, size: 20, hasNext: false, hasPrevious: false });
    },
  });

  const result = await client.refresh({
    authorization: BEARER,
    ffmCenterCode: 'ZARAPOL',
    brandName: 'ZARA',
    ptlList: ['PTL001A', 'PTL002A', 'PTL003A'],
  });

  assert.equal(calls.length, 3, 'one station call plus two stable Runner passes');
  assert.match(calls[0].url, /^https:\/\/sisuapi\.inditex\.com\/sorting-ptl-api\/v1\/sorting\/stations\/status$/);
  assert.match(calls[1].url, /\/sorting-runner-api\/v1\/parkings\/details\?page=0&size=20$/);
  assert.equal(calls[1].options.headers.Authorization, BEARER);
  assert.equal(JSON.parse(calls[1].options.body).ffmCenterCode, 'ZARAPOL');
  assert.equal(result.stable, true);
  assert.equal(result.parking[0].qu, 'QU0000000001');
  assert.equal(result.parking[0].readyForQueue, true);
  assert.deepEqual(result.dashboard.map(item => [item.ptl, item.status, item.qu]), [
    ['PTL001A', 'active', 'QU0000000001'],
    ['PTL002A', 'empty', null],
    ['PTL003A', 'empty', null],
  ]);
  assert.equal(JSON.stringify(result).includes(BEARER), false);
});

test('v2 SISU client rejects an unstable second Runner pass without returning partial evidence', async () => {
  let runnerCall = 0;
  const client = createSisuClient({
    now: () => NOW,
    fetchImpl: async url => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/sorting/stations/status')) return jsonResponse(stationPayload());
      runnerCall += 1;
      return jsonResponse({
        content: [runnerRow({ countPickedItems: runnerCall === 1 ? 40 : 41 })],
        page: 0, size: 20, hasNext: false, hasPrevious: false,
      });
    },
  });

  await assert.rejects(
    client.refresh({ authorization: BEARER, ffmCenterCode: 'ZARAPOL', brandName: 'ZARA' }),
    error => error instanceof SisuUpstreamError && error.code === 'runner_snapshot_changed',
  );
});

test('v2 SISU client stops the batch after the first authorization failure', async () => {
  let calls = 0;
  const client = createSisuClient({
    now: () => NOW,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ message: 'denied' }, 403);
    },
  });
  await assert.rejects(
    client.refresh({ authorization: BEARER, ffmCenterCode: 'ZARAPOL', brandName: 'ZARA' }),
    error => error instanceof SisuUpstreamError && error.status === 403,
  );
  assert.equal(calls, 1);
});

async function withRefreshServer(sisuClient, run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-v2-refresh-'));
  const instance = createV2App({ dataDir, localMode: true, sisuClient, clock: () => NOW });
  const server = http.createServer(instance.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ ...instance, baseUrl });
  } finally {
    await new Promise(resolve => server.close(resolve));
    instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('v2 refresh API keeps Bearer request-scoped and promotes only a successful complete batch', async () => {
  const received = [];
  const sisuClient = {
    async refresh(input) {
      received.push(input);
      return {
        observedAt: NOW,
        stable: true,
        parking: [{
          sourceKey: 'runner:PK0007A:QU0000000007', pc: 'PK0007A', qu: 'QU7',
          parkingPhase: 'CONSOLIDATED', containersTotal: 2, parkedContainers: 2,
          containersInTransit: 0, containersInWay: 0, observedAt: NOW,
        }, {
          sourceKey: 'runner:PK0008A:QU0000000008', pc: 'PK0008A', qu: 'QU8',
          parkingPhase: 'PICKING_IN_PROGRESS', containersTotal: 2, parkedContainers: 1,
          containersInTransit: 1, containersInWay: 1, observedAt: NOW,
        }],
        dashboard: [{ ptl: 'PTL007A', qu: 'QU7', status: 'active', checkStatus: 'success', observedAt: NOW }],
      };
    },
  };
  await withRefreshServer(sisuClient, async ({ baseUrl }) => {
    const missing = await fetch(`${baseUrl}/api/v2/refresh`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ffmCenterCode: 'ZARAPOL' }),
    });
    assert.equal(missing.status, 400);
    assert.equal(received.length, 0);

    const response = await fetch(`${baseUrl}/api/v2/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-SISU-Authorization': BEARER },
      body: JSON.stringify({ ffmCenterCode: 'ZARAPOL', brandName: 'ZARA', ptlList: ['PTL007A'] }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.work.dashboard[0].ptl, 'PTL007A');
    assert.equal(body.work.parking[0].qu, 'QU0000000007');
    assert.equal(body.work.parking.length, 2, 'complete Runner current includes non-ready PK rows');
    assert.equal(body.work.parking[1].readyForQueue, false);
    assert.equal(JSON.stringify(body).includes(BEARER), false);
    assert.equal(received[0].authorization, BEARER);
  });
});

test('v2 refresh API preserves old evidence and enters auth backoff after upstream 403', async () => {
  const sisuClient = {
    async refresh() {
      throw new SisuUpstreamError('authorization_failed', { status: 403, code: 'authorization_failed' });
    },
  };
  await withRefreshServer(sisuClient, async ({ baseUrl, workspace }) => {
    workspace.replaceRuntimeEvidence({
      observedAt: NOW,
      refresh: { status: 'ok', observedAt: NOW },
      parking: [],
      dashboard: [{ ptl: 'PTL099A', status: 'empty', checkStatus: 'success', observedAt: NOW }],
    });
    const before = workspace.snapshot();
    const response = await fetch(`${baseUrl}/api/v2/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-SISU-Authorization': BEARER },
      body: JSON.stringify({ ffmCenterCode: 'ZARAPOL', brandName: 'ZARA' }),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error.code, 'sisu_authorization_failed');
    const after = workspace.snapshot();
    assert.deepEqual(after.work.dashboard, before.work.dashboard);
    assert.equal(after.refresh.status, 'auth_required');
    assert.ok(after.refresh.retryAt);
  });
});

test('v2 successful refresh transactionally readies and auto-closes blocked quadrants from fresh exact evidence', async () => {
  const sisuClient = {
    async refresh() {
      return {
        observedAt: NOW,
        stable: true,
        parking: [{
          sourceKey: 'runner:PK0007A:QU0000000007', pc: 'PK0007A', qu: 'QU7',
          parkingPhase: 'CONSOLIDATED', containersTotal: 2, parkedContainers: 2,
          containersInTransit: 0, containersInWay: 0, observedAt: NOW,
        }],
        dashboard: [
          { ptl: 'PTL007A', qu: 'QU7', status: 'active', checkStatus: 'success', observedAt: NOW },
          { ptl: 'PTL008A', qu: null, status: 'empty', checkStatus: 'success', observedAt: NOW },
        ],
      };
    },
  };

  await withRefreshServer(sisuClient, async ({ baseUrl, workspace }) => {
    let state = workspace.execute({
      type: 'blocked.add', expectedRevision: workspace.snapshot().revision,
      payload: { qu: 'QU7', ptl: 'PTL7A', reason: 'container_not_parked' },
    });
    const readyId = state.work.blocked[0].id;
    state = workspace.execute({
      type: 'blocked.add', expectedRevision: state.revision,
      payload: { qu: 'QU8', ptl: 'PTL8A', reason: 'missing_items', missingQty: 1 },
    });
    const closedId = state.work.blocked.find(item => item.qu === 'QU0000000008').id;
    const beforeRevision = state.revision;

    const response = await fetch(`${baseUrl}/api/v2/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-SISU-Authorization': BEARER },
      body: JSON.stringify({ ffmCenterCode: 'ZARAPOL', brandName: 'ZARA', ptlList: ['PTL007A', 'PTL008A'] }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.revision, beforeRevision + 1, 'runtime promotion and blocked reconciliation share one revision');
    assert.equal(body.work.blocked.length, 1);
    assert.equal(body.work.blocked[0].id, readyId);
    assert.equal(body.work.blocked[0].readyForResort, true);

    const history = await fetch(`${baseUrl}/api/v2/history?limit=1`).then(result => result.json());
    assert.equal(history.records[0].type, 'refresh.reconciled');
    assert.deepEqual(history.records[0].payload.readyIds, [readyId]);
    assert.deepEqual(history.records[0].payload.closedIds, [closedId]);
  });
});
