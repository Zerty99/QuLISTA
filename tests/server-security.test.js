const assert = require('node:assert/strict');
const { after, before, describe, test } = require('node:test');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createHistoryStore } = require('../history-store');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ACCESS_KEY = 'test-access-key-2026';

async function getAvailablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function createServerFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qulista-security-'));
  for (const file of ['server.js', 'app.js', 'index.html', 'style.css', 'assignment-fsk.js', 'blocked-status.js', 'history-store.js', 'missing-skus.js', 'parking-data.js', 'quadrant-lifecycle.js']) {
    await fs.copyFile(path.join(PROJECT_ROOT, file), path.join(root, file));
  }
  await fs.cp(path.join(PROJECT_ROOT, 'js'), path.join(root, 'js'), { recursive: true });
  await fs.mkdir(path.join(root, 'data'), { recursive: true });
  await fs.writeFile(path.join(root, 'data', 'blocked.json'), '[]\n', 'utf8');
  await fs.writeFile(path.join(root, 'package.json'), '{"private":"fixture-secret"}\n', 'utf8');
  await fs.mkdir(path.join(root, '_analysis', 'edge-profile', 'Default', 'Network'), { recursive: true });
  await fs.writeFile(
    path.join(root, '_analysis', 'edge-profile', 'Default', 'Network', 'Cookies'),
    'sensitive-browser-profile-fixture',
    'utf8',
  );
  return root;
}

async function waitForHttp(url, child, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming ready with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      // Server is still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function postWithHost(url, host, headers = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: 'POST',
      headers: { Host: host, ...headers },
    }, response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    request.once('error', reject);
    request.end();
  });
}

async function startFixtureServer({
  local = false,
  accessKey = ACCESS_KEY,
  root: providedRoot = null,
  testParkingSeed = true,
  testAssignmentReset = true,
  localSessionBootstrap = false,
} = {}) {
  const root = providedRoot || await createServerFixture();
  const port = await getAvailablePort();
  const args = [path.join(root, 'server.js')];
  if (local) args.push('--local');

  const child = spawn(process.execPath, args, {
    cwd: root,
    env: {
      ...process.env,
      NODE_PATH: path.join(PROJECT_ROOT, 'node_modules'),
      PORT: String(port),
      QULISTA_ACCESS_KEY: accessKey,
      QULISTA_LOCAL_SESSION_BOOTSTRAP: localSessionBootstrap ? '1' : '0',
      QULISTA_NO_OPEN: '1',
      QULISTA_TEST_ASSIGNMENT_RESET: testAssignmentReset ? '1' : '0',
      ...(testParkingSeed ? { QULISTA_TEST_SQLITE_PARKING_SEED: '1' } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHttp(baseUrl, child);
  return { baseUrl, child, getOutput: () => output, root };
}

async function stopFixtureServer(fixture, { removeRoot = true } = {}) {
  if (!fixture) return;
  if (fixture.child.exitCode === null) {
    fixture.child.kill();
    await Promise.race([
      once(fixture.child, 'exit'),
      new Promise(resolve => setTimeout(resolve, 1000)),
    ]);
  }
  if (removeRoot) {
    await fs.rm(fixture.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 125 });
  }
}

describe('network-mode security boundary', () => {
  let fixture;

  before(async () => {
    fixture = await startFixtureServer();
  });

  after(async () => {
    await stopFixtureServer(fixture);
  });

  test('serves the application shell with security headers', async () => {
    const response = await fetch(fixture.baseUrl);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.match(response.headers.get('content-security-policy') || '', /default-src 'self'/);
  });

  test('does not expose project, data, or browser-profile files', async () => {
    for (const resource of [
      '/package.json',
      '/data/blocked.json',
      '/_analysis/edge-profile/Default/Network/Cookies',
    ]) {
      const response = await fetch(fixture.baseUrl + resource);
      assert.equal(response.status, 404, resource);
    }
  });

  test('reports that network access authentication is required', async () => {
    const response = await fetch(fixture.baseUrl + '/api/auth/status');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { required: true, authenticated: false });
  });

  test('rejects missing and incorrect access keys', async () => {
    const missing = await fetch(fixture.baseUrl + '/api/blocked');
    assert.equal(missing.status, 401);

    const incorrect = await fetch(fixture.baseUrl + '/api/blocked', {
      headers: { 'X-QuLISTA-Access-Key': 'incorrect-access-key' },
    });
    assert.equal(incorrect.status, 403);
  });

  test('accepts a correct access key', async () => {
    const response = await fetch(fixture.baseUrl + '/api/blocked', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  });

  test('persists normalized blocked fields in SQLite', async () => {
    const legacyEntry = {
      id: 'legacy-blocked-entry',
      ptl: 'PTL014A',
      qu: 'QU0001414141',
      msd: '2026-07-10T12:00:00.000Z',
      qty: 120,
      createdAt: '2026-07-10T12:30:00.000Z',
    };
    const forgedReadyEntry = {
      id: 'forged-ready-entry',
      ptl: 'PTL015A',
      qu: 'QU0001515151',
      reason: 'container_not_parked',
      readyForResort: true,
      readyAt: new Date().toISOString(),
    };
    try {
      const saved = await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
        body: JSON.stringify([legacyEntry, forgedReadyEntry]),
      });
      assert.equal(saved.status, 200);
      const response = await fetch(fixture.baseUrl + '/api/blocked', {
        headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body[0].reason, 'unspecified');
      assert.equal(body[0].physicalPtlDifferent, false);
      assert.equal(body[0].readyForResort, false);

      assert.equal(Object.hasOwn(body[0], 'missingQty'), true);
      assert.equal(Object.hasOwn(body[0], 'physicalPtlDifferent'), true);
      assert.equal(Object.hasOwn(body[0], 'readyForResort'), true);
      const forged = body.find(entry => entry.id === forgedReadyEntry.id);
      assert.equal(forged.readyForResort, false);
      assert.equal(forged.readyAt, null);
    } finally {
      await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
        body: '[]',
      });
    }
  });

  test('rejects invalid collection payloads', async () => {
    const response = await fetch(fixture.baseUrl + '/api/blocked', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-QuLISTA-Access-Key': ACCESS_KEY,
      },
      body: JSON.stringify({ invalid: true }),
    });
    assert.equal(response.status, 400);
  });

  test('rejects malformed JSON without exposing parser details', async () => {
    const response = await fetch(fixture.baseUrl + '/api/blocked', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-QuLISTA-Access-Key': ACCESS_KEY,
      },
      body: '{not-json',
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      ok: false,
      error: 'Invalid JSON body',
      requestId: response.headers.get('x-qulista-request-id'),
    });
  });

  test('rejects unsafe proxy targets before making an outbound request', async () => {
    for (const target of ['http://sisu.inditex.com/path', 'https://example.com/path']) {
      const response = await fetch(fixture.baseUrl + '/proxy?url=' + encodeURIComponent(target), {
        headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
      });
      assert.equal(response.status, 403, target);
    }
  });

  test('validates the dedicated SISU station-status boundary before forwarding', async () => {
    const fakeBearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjk5OTk5OTk5OTl9.signature';
    const baseHeaders = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
      'X-Forward-Auth': fakeBearer,
    };

    const invalidCenter = await fetch(fixture.baseUrl + '/api/sisu/stations/status', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({ ffmCenterCode: '../secret' }),
    });
    assert.equal(invalidCenter.status, 400);

    for (const url of [
      'https://example.com/sorting-ptl-api/v1/sorting/stations/status',
      'https://other.inditex.com/sorting-ptl-api/v1/sorting/stations/status',
      'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/status',
      'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/stations/status?extra=1',
    ]) {
      const response = await fetch(fixture.baseUrl + '/api/sisu/stations/status', {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ ffmCenterCode: 'TESTCENTER', url }),
      });
      assert.equal(response.status, 403, url);
    }

    const missingBearer = await fetch(fixture.baseUrl + '/api/sisu/stations/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-QuLISTA-Access-Key': ACCESS_KEY,
      },
      body: JSON.stringify({ ffmCenterCode: 'TESTCENTER' }),
    });
    assert.equal(missingBearer.status, 400);
  });

  test('validates the dedicated SISU Runner refresh boundary before forwarding', async () => {
    const fakeBearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjk5OTk5OTk5OTl9.signature';
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
      'X-Forward-Auth': fakeBearer,
    };
    const invalidCenter = await fetch(fixture.baseUrl + '/api/sisu/runner/parkings/refresh', {
      method: 'POST', headers, body: JSON.stringify({ ffmCenterCode: '../secret', brandName: 'TEST' }),
    });
    assert.equal(invalidCenter.status, 400);
    const invalidBrand = await fetch(fixture.baseUrl + '/api/sisu/runner/parkings/refresh', {
      method: 'POST', headers, body: JSON.stringify({ ffmCenterCode: 'TESTCENTER', brandName: '../brand' }),
    });
    assert.equal(invalidBrand.status, 400);
    const missingBearer = await fetch(fixture.baseUrl + '/api/sisu/runner/parkings/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ ffmCenterCode: 'TESTCENTER', brandName: 'TEST' }),
    });
    assert.equal(missingBearer.status, 400);
  });

  test('limits missing-SKU lookup to missing-item blocked entries with valid SISU auth', async () => {
    const fakeBearer = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjk5OTk5OTk5OTl9.signature';
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
      'X-Forward-Auth': fakeBearer,
    };
    const invalidId = await fetch(fixture.baseUrl + '/api/sisu/missing-skus', {
      method: 'POST', headers, body: JSON.stringify({ blockedId: '../blocked', ffmCenterCode: 'TESTCENTER' }),
    });
    assert.equal(invalidId.status, 400);

    const missingBearer = await fetch(fixture.baseUrl + '/api/sisu/missing-skus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ blockedId: 'blocked-safe', ffmCenterCode: 'TESTCENTER' }),
    });
    assert.equal(missingBearer.status, 400);

    const notFound = await fetch(fixture.baseUrl + '/api/sisu/missing-skus', {
      method: 'POST', headers, body: JSON.stringify({ blockedId: 'blocked-safe', ffmCenterCode: 'TESTCENTER' }),
    });
    assert.equal(notFound.status, 404);

    const blockedWrite = await fetch(fixture.baseUrl + '/api/blocked', {
      method: 'PUT',
      headers,
      body: JSON.stringify([{
        id: 'blocked-container', ptl: 'PTL014A', qu: 'QU0000000014',
        reason: 'container_not_parked', missingQty: 1,
      }]),
    });
    assert.equal(blockedWrite.status, 200);
    const wrongReason = await fetch(fixture.baseUrl + '/api/sisu/missing-skus', {
      method: 'POST', headers, body: JSON.stringify({ blockedId: 'blocked-container', ffmCenterCode: 'TESTCENTER' }),
    });
    assert.equal(wrongReason.status, 409);
    await fetch(fixture.baseUrl + '/api/blocked', {
      method: 'PUT', headers, body: '[]',
    });
  });

  test('rejects historical work-capture imports without changing current or assignment', async () => {
    const headers = {
      'X-QuLISTA-Access-Key': ACCESS_KEY,
      'Content-Type': 'application/vnd.qulista.capture+json',
      'X-QuLista-File-Name': encodeURIComponent('synthetic-capture.json'),
    };
    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', {
      method: 'DELETE',
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    });
    const assignmentBefore = await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    const capture = {
      format: 'qulista-work-capture/v2',
      safety: {
        authenticationTrafficExcluded: true,
        authorizationHeadersRedacted: true,
        cookiesRedacted: true,
        jwtRedacted: true,
      },
      records: [{
        kind: 'http', category: 'parking', sessionId: 'fixture-session', sequence: 1,
        capturedAt: '2026-07-11T01:00:00.000Z',
        request: {
          method: 'POST',
          url: 'https://sisuapi.inditex.com/sorting-runner-api/v1/parkings/details?page=0&size=20',
          body: { format: 'json', value: { brandName: 'TEST', ffmCenterCode: 'TESTCENTER' } },
        },
        response: {
          status: 200,
          body: { format: 'json', value: {
            content: [{
              parkingId: 'PK0014A', quadrantCode: 'QU9000000014', parkingPhase: 'CONSOLIDATED',
              countParkedContainers: 1, totalContainers: 1, parkedContainers: ['F00001'],
              containersInTransit: [], containersInWay: [],
            }],
            page: 0, size: 20, hasNext: false, hasPrevious: false,
          } },
        },
      }],
    };
    const first = await fetch(fixture.baseUrl + '/api/parking/import-capture', {
      method: 'POST', headers, body: JSON.stringify(capture),
    });
    assert.equal(first.status, 410);
    const firstBody = await first.json();
    assert.match(firstBody.error, /disabled/i);

    const parking = await fetch(fixture.baseUrl + '/api/parking/state', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(parking.current.length, 0);
    assert.equal(parking.stats.imports, 0);
    const assignmentAfter = await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.deepEqual(assignmentAfter, assignmentBefore);
  });

  test('creates queue orders by manual action without readiness, freshness, or snapshot checks', async () => {
    const dataDir = path.join(fixture.root, 'data');
    const store = createHistoryStore({ dataDir });
    const observedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    store.applyLiveParkingSnapshot({
      snapshotId: 'server-live-candidate',
      source: 'live_runner',
      observedAt,
      complete: true,
      pageCount: 1,
      rawRecordCount: 1,
      filter: { brandName: 'ZARA', ffmCenterCode: 'TESTCENTER' },
      records: [{
        source: 'fsk', sourceKey: 'fsk:PK014:QU9000000014', sourceParkingId: 'PK0014A',
        pc: 'PK014', qu: 'QU9000000014', parkingPhase: 'PICKING', status: 'picking',
        readyForQueue: false, containersReady: 0, containersTotal: 1, parkedContainers: [],
        pickedItems: 20, totalSku: 100,
        containersInTransit: 0, containersInTransitIds: [], containersInWay: 0, containersInWayIds: [],
        sourceCenterCode: 'TESTCENTER', sourceBrandName: 'ZARA', sourceStateHash: 'server-live-state',
        observedAt,
      }],
    });
    store.close();

    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', {
      method: 'DELETE', headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    });
    const before = await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(before.orders.length, 0);

    const queuedResponse = await fetch(
      fixture.baseUrl + '/api/assignment/candidates/' + encodeURIComponent('fsk:PK014:QU9000000014') + '/queue',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
        body: '{}',
      }
    );
    assert.equal(queuedResponse.status, 201);
    const queued = await queuedResponse.json();
    assert.equal(queued.order.status, 'queued');
    assert.equal(queued.order.source, 'fsk-live');
    assert.equal(queued.order.homePtl, '');
    assert.equal(queued.order.recommendedPtl, '');
    assert.equal(queued.assignment.orders.length, 1);

    const rejectedDequeue = await fetch(
      `${fixture.baseUrl}/api/assignment/orders/${queued.order.id}/queue`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
        body: JSON.stringify({ action: 'dequeue' }),
      }
    );
    assert.equal(rejectedDequeue.status, 409);
    assert.match((await rejectedDequeue.json()).error, /exact PTL confirmation/i);

    const rejectedReplacement = await fetch(fixture.baseUrl + '/api/assignment', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ sorters: [], orders: [], events: [], settings: {} }),
    });
    assert.equal(rejectedReplacement.status, 409);

    const rejectedDirectUpdate = await fetch(fixture.baseUrl + '/api/assignment/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({
        id: queued.order.id,
        sourceKey: queued.order.sourceKey,
        qu: queued.order.qu,
        pc: queued.order.pc,
        status: 'picking',
      }),
    });
    assert.equal(rejectedDirectUpdate.status, 409);

    const rejectedDemoReplace = await fetch(fixture.baseUrl + '/api/assignment/demo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ replace: true }),
    });
    assert.equal(rejectedDemoReplace.status, 409);

    const repeated = await fetch(
      fixture.baseUrl + '/api/assignment/candidates/' + encodeURIComponent('fsk:PK014:QU9000000014') + '/queue',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
        body: '{}',
      }
    );
    assert.equal(repeated.status, 200);
    assert.equal((await repeated.json()).created, false);

    const rejectedDirectAssignedCreate = await fetch(fixture.baseUrl + '/api/assignment/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ qu: 'QU9000000099', pc: 'PK099', status: 'assigned' }),
    });
    assert.equal(rejectedDirectAssignedCreate.status, 400);

    const manual = await fetch(fixture.baseUrl + '/api/assignment/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ qu: 'QU9000000022', pc: 'PK022', status: 'ready', readyForQueue: true }),
    }).then(response => response.json());
    const manualQueued = await fetch(`${fixture.baseUrl}/api/assignment/orders/${manual.order.id}/queue`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ action: 'enqueue' }),
    });
    assert.equal(manualQueued.status, 200);
    const moved = await fetch(`${fixture.baseUrl}/api/assignment/orders/${queued.order.id}/queue`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY },
      body: JSON.stringify({ action: 'move', position: 2 }),
    });
    assert.equal(moved.status, 200);
    const card = await fetch(fixture.baseUrl + '/api/quadrants/QU9000000014', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(card.timeline.some(event => event.eventType === 'queue_moved_manual'), true);
  });

  test('production mode cannot reset queued or issued assignment orders', async () => {
    let productionFixture;
    try {
      productionFixture = await startFixtureServer({ testAssignmentReset: false });
      const headers = {
        'Content-Type': 'application/json',
        'X-QuLISTA-Access-Key': ACCESS_KEY,
      };
      const createdResponse = await fetch(productionFixture.baseUrl + '/api/assignment/orders', {
        method: 'POST',
        headers,
        body: JSON.stringify({ qu: 'QU9000000098', pc: 'PK098', status: 'ready' }),
      });
      assert.equal(createdResponse.status, 200);
      const created = await createdResponse.json();

      const queuedResponse = await fetch(
        `${productionFixture.baseUrl}/api/assignment/orders/${created.order.id}/queue`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ action: 'enqueue' }),
        }
      );
      assert.equal(queuedResponse.status, 200);

      const resetResponse = await fetch(productionFixture.baseUrl + '/api/assignment?keepSorters=false', {
        method: 'DELETE',
        headers,
      });
      assert.equal(resetResponse.status, 405);
      assert.match((await resetResponse.json()).error, /reset is disabled/i);

      const assignment = await fetch(productionFixture.baseUrl + '/api/assignment', {
        headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
      }).then(response => response.json());
      assert.equal(assignment.orders.length, 1);
      assert.equal(assignment.orders[0].id, created.order.id);
      assert.equal(assignment.orders[0].status, 'queued');
    } finally {
      await stopFixtureServer(productionFixture);
    }
  });

  test('stores history in SQLite while preserving API, stats, export, and diagnostics contracts', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    const records = [
      { id: 'sqlite-check-one', timestamp: '2026-07-11T01:00:00.000Z', ptl: 'PTL091A', qu: 'QU0000000091', result: 'ok' },
      { id: 'sqlite-check-two', timestamp: '2026-07-11T01:01:00.000Z', ptl: 'PTL091A', qu: 'QU0000000091', result: 'empty' },
    ];

    const firstWrite = await fetch(fixture.baseUrl + '/api/history/checks', {
      method: 'POST', headers, body: JSON.stringify(records),
    });
    assert.equal(firstWrite.status, 200);
    assert.equal((await firstWrite.json()).count, 2);

    const duplicateWrite = await fetch(fixture.baseUrl + '/api/history/checks', {
      method: 'POST', headers, body: JSON.stringify(records[0]),
    });
    assert.equal(duplicateWrite.status, 200);
    assert.equal((await duplicateWrite.json()).count, 2);

    const sensitiveWrite = await fetch(fixture.baseUrl + '/api/history/blocked', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: 'sensitive-history-record',
        timestamp: '2026-07-11T01:00:00.000Z',
        note: 'Authorization: Bearer eyJhbGciOiJub25lIn0.eyJleHAiOjE3ODAwMDAwMDB9.signature',
      }),
    });
    assert.equal(sensitiveWrite.status, 400);
    assert.equal((await sensitiveWrite.json()).error, 'Invalid history record');

    const filtered = await fetch(fixture.baseUrl + '/api/history/checks?ptl=PTL091A&limit=10', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.deepEqual(filtered.map(record => record.id), ['sqlite-check-two', 'sqlite-check-one']);

    const paged = await fetch(fixture.baseUrl + '/api/history/checks?q=QU0000000091&limit=1&offset=1', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.deepEqual(paged.map(record => record.id), ['sqlite-check-one']);

    const stats = await fetch(fixture.baseUrl + '/api/history/stats', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(stats.history_checks, 2);

    const exported = await fetch(fixture.baseUrl + '/api/export', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(exported.history_checks.some(record => record.id === 'sqlite-check-one'), true);

    const diagnostics = await fetch(fixture.baseUrl + '/api/diagnostics', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(diagnostics.files.historyDatabase.exists, true);
    assert.equal(diagnostics.historyCounts.history_checks, 2);
    await assert.rejects(fs.access(path.join(fixture.root, 'data', 'history_checks.json')));
  });

  test('confirms RFID to POZ once and exposes it in the quadrant card', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    const mappingResponse = await fetch(fixture.baseUrl + '/api/sorters/mappings', {
      method: 'POST', headers,
      body: JSON.stringify({ rfid: '000987654321', poz: 'POZ4946', confirmedBy: 'TESTDISPATCHER' }),
    });
    assert.equal(mappingResponse.status, 201);
    const conflict = await fetch(fixture.baseUrl + '/api/sorters/mappings', {
      method: 'POST', headers,
      body: JSON.stringify({ rfid: '000987654321', poz: 'POZ1916', confirmedBy: 'TESTDISPATCHER' }),
    });
    assert.equal(conflict.status, 409);
    const encryptedBarcode = await fetch(fixture.baseUrl + '/api/sorters/mappings', {
      method: 'POST', headers,
      body: JSON.stringify({ rfid: 'ENCRYPTED-BARCODE', poz: 'POZ4946' }),
    });
    assert.equal(encryptedBarcode.status, 400);
    const leakedAccessKey = await fetch(fixture.baseUrl + '/api/sorters/mappings', {
      method: 'POST', headers,
      body: JSON.stringify({ rfid: '000987654322', poz: 'POZ4947', name: ACCESS_KEY }),
    });
    assert.equal(leakedAccessKey.status, 400);

    const store = createHistoryStore({ dataDir: path.join(fixture.root, 'data') });
    store.appendQuadrantEvents([{
      eventId: 'server-card-event-one',
      qu: 'QU9000000888',
      eventType: 'ptl_first_observed',
      source: 'ptl_dashboard',
      observedAt: '2026-07-11T08:00:00.000Z',
      ptl: 'PTL088A',
      poz: 'POZ4946',
      actors: ['POZ4946'],
      payload: { progress: { sorted: 10, total: 100 } },
    }, {
      eventId: 'server-card-partial-parking', qu: 'QU9000000886',
      eventType: 'parked_containers_added', source: 'runner_pk',
      observedAt: '2026-07-11T08:01:00.000Z', pk: 'PK086',
      payload: { afterCount: 1, totalContainers: 3 },
    }, {
      eventId: 'server-card-flow-ended', qu: 'QU9000000887',
      eventType: 'container_flow_changed', source: 'runner_pk',
      observedAt: '2026-07-11T08:02:00.000Z', pk: 'PK087',
      payload: { after: { transit: [], way: [] } },
    }]);
    const liveObservedAt = new Date().toISOString();
    store.applyLiveParkingSnapshot({
      snapshotId: 'server-card-live-stage',
      source: 'live_runner',
      observedAt: liveObservedAt,
      complete: true,
      pageCount: 1,
      rawRecordCount: 2,
      filter: { brandName: 'ZARA', ffmCenterCode: 'TESTCENTER' },
      records: [{
        sourceKey: 'fsk:PK088:QU9000000888', qu: 'QU9000000888', pc: 'PK088',
        readyForQueue: false, containersReady: 1, containersTotal: 3,
        containersInTransit: 1, containersInWay: 0, observedAt: liveObservedAt, sourceObservedAt: liveObservedAt,
      }, {
        sourceKey: 'fsk:PK089:QU9000000889', qu: 'QU9000000889', pc: 'PK089',
        readyForQueue: true, containersReady: 1, containersTotal: 1,
        containersInTransit: 0, containersInWay: 0, observedAt: '2026-01-01T00:00:00.000Z',
        sourceObservedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    store.close();
    await fetch(fixture.baseUrl + '/api/dashboard', {
      method: 'PUT', headers,
      body: JSON.stringify({
        PTL099A: {
          ptl: 'PTL099A', qu: 'QU9000000888', status: 'active',
          fetchedAt: '2026-01-01T00:00:00.000Z',
        },
      }),
    });

    const card = await fetch(fixture.baseUrl + '/api/quadrants/QU9000000888', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(card.summary.ptl, 'PTL088A');
    assert.equal(card.live.ptlFresh, false);
    assert.equal(card.live.stage, 'moving');
    assert.equal(card.live.fresh, true);
    assert.equal(card.timeline.length, 1);
    assert.deepEqual(card.sorters, [{ poz: 'POZ4946', rfid: '000987654321', confirmed: true }]);
    const exported = await fetch(fixture.baseUrl + '/api/export', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(exported.quadrant_events.some(event => event.eventId === 'server-card-event-one'), true);
    assert.equal(exported.sorter_mappings.some(mapping => mapping.rfid === '000987654321'), true);
    const restored = await fetch(fixture.baseUrl + '/api/operational-backup/import', {
      method: 'POST', headers,
      body: JSON.stringify({
        quadrant_events: exported.quadrant_events,
        sorter_mappings: exported.sorter_mappings,
      }),
    });
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).eventCount, 0);
    const missingCard = await fetch(fixture.baseUrl + '/api/quadrants/QU8765432109', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    });
    assert.equal(missingCard.status, 404);
    const staleCard = await fetch(fixture.baseUrl + '/api/quadrants/QU9000000889', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(staleCard.live.fresh, false);
    assert.equal(staleCard.live.stage, null);
    const partialParkingCard = await fetch(fixture.baseUrl + '/api/quadrants/QU9000000886', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(partialParkingCard.summary.lastRecordedStage, 'moving');
    const endedFlowCard = await fetch(fixture.baseUrl + '/api/quadrants/QU9000000887', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(endedFlowCard.summary.lastRecordedStage, 'unknown');
  });

  test('returns HTTP 500 when an atomic SQLite blocked write fails', async () => {
    const databasePath = path.join(fixture.root, 'data', 'qulista.db');
    const database = new Database(databasePath);
    database.exec(`
      CREATE TRIGGER force_blocked_insert_failure
      BEFORE INSERT ON blocked_quadrants
      BEGIN
        SELECT RAISE(ABORT, 'forced blocked write failure');
      END;
    `);
    try {
      const response = await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-QuLISTA-Access-Key': ACCESS_KEY,
        },
        body: JSON.stringify([{
          id: 'forced-sql-failure', ptl: 'PTL014A', qu: 'QU9000000999', reason: 'missing_items',
        }]),
      });
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.equal(body.error, 'Internal server error');
      assert.equal(typeof body.requestId, 'string');
    } finally {
      database.exec('DROP TRIGGER IF EXISTS force_blocked_insert_failure');
      database.close();
    }
  });

  test('persists assignment state before lifecycle outbox delivery and retries the audit event', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    const created = await fetch(fixture.baseUrl + '/api/assignment/orders', {
      method: 'POST', headers,
      body: JSON.stringify({ qu: 'QU9000000666', pc: 'PK066', status: 'ready', readyForQueue: true }),
    }).then(response => response.json());
    const database = new Database(path.join(fixture.root, 'data', 'qulista.db'));
    database.exec(`
      CREATE TRIGGER force_assignment_lifecycle_failure
      BEFORE INSERT ON quadrant_events
      BEGIN
        SELECT RAISE(ABORT, 'forced lifecycle write failure');
      END;
    `);
    try {
      const queued = await fetch(`${fixture.baseUrl}/api/assignment/orders/${created.order.id}/queue`, {
        method: 'PATCH', headers, body: JSON.stringify({ action: 'enqueue' }),
      });
      assert.equal(queued.status, 200);
      assert.equal((await queued.json()).order.status, 'queued');
      assert.equal(database.prepare('SELECT COUNT(*) AS count FROM quadrant_events WHERE qu = ?').get('QU9000000666').count, 0);
    } finally {
      database.exec('DROP TRIGGER IF EXISTS force_assignment_lifecycle_failure');
      database.close();
    }

    await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    });
    const card = await fetch(fixture.baseUrl + '/api/quadrants/QU9000000666', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(card.timeline.some(event => event.eventType === 'queue_added_manual'), true);
  });

  test('marks an unparked-container block ready from fresh dashboard data', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    const entry = {
      id: 'blocked-container-wait',
      ptl: 'PTL014A',
      qu: 'QU0001414141',
      msd: '2026-07-10T12:00:00.000Z',
      qty: 120,
      missingQty: 7,
      reason: 'container_not_parked',
      physicalPtlDifferent: true,
      physicalPtl: 'PTL099A',
      createdAt: '2026-07-10T08:00:00.000Z',
    };

    try {
      const blockedWrite = await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT', headers, body: JSON.stringify([entry]),
      });
      assert.equal(blockedWrite.status, 200);

      const dashboardWrite = await fetch(fixture.baseUrl + '/api/dashboard', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          PTL099A: {
            ptl: 'PTL099A',
            qu: entry.qu,
            status: 'active',
            allContainersInSorting: true,
            totalContainers: 6,
            fetchedAt: new Date().toISOString(),
          },
        }),
      });
      assert.equal(dashboardWrite.status, 200);

      const blocked = await fetch(fixture.baseUrl + '/api/blocked', {
        headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
      }).then(response => response.json());
      assert.equal(blocked.length, 1);
      assert.equal(blocked[0].missingQty, 7);
      assert.equal(blocked[0].reason, 'container_not_parked');
      assert.equal(blocked[0].physicalPtl, 'PTL099A');
      assert.equal(blocked[0].readyForResort, true);
      assert.equal(blocked[0].containerTracking.source, 'dashboard');
      assert.equal(blocked[0].containerTracking.sourcePtl, 'PTL099A');
    } finally {
      await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT', headers, body: '[]',
      });
      await fetch(fixture.baseUrl + '/api/dashboard', {
        method: 'PUT', headers, body: '{}',
      });
    }
  });

  test('auto-closes a disappeared blocked quadrant and records its history', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    const entry = {
      id: 'blocked-auto-close',
      ptl: 'PTL014A',
      qu: 'QU0001414142',
      missingQty: 4,
      reason: 'missing_items',
      createdAt: '2026-07-10T08:00:00.000Z',
    };

    try {
      const blockedWrite = await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT', headers, body: JSON.stringify([entry]),
      });
      assert.equal(blockedWrite.status, 200);

      const refresh = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          dashboard: {
            PTL014A: {
              ptl: 'PTL014A',
              status: 'empty',
              qu: null,
              fetchedAt: new Date().toISOString(),
            },
          },
          checkedPtls: ['PTL014A'],
          refreshRunId: 'security-test-refresh',
        }),
      });
      assert.equal(refresh.status, 200);
      const result = await refresh.json();
      assert.equal(result.blocked.length, 0);
      assert.equal(result.closedHistory.length, 1);
      assert.equal(result.closedHistory[0].action, 'auto_closed');
      assert.equal(result.closedHistory[0].closureReason, 'quadrant_disappeared');
      assert.equal(result.closedHistory[0].checkedPtl, 'PTL014A');

      const history = await fetch(fixture.baseUrl + '/api/history/blocked?limit=50', {
        headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
      }).then(response => response.json());
      assert.equal(history.some(record => record.id === result.closedHistory[0].id), true);
    } finally {
      await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT', headers, body: '[]',
      });
      await fetch(fixture.baseUrl + '/api/dashboard', {
        method: 'PUT', headers, body: '{}',
      });
      await fs.writeFile(path.join(fixture.root, 'data', 'history_blocked.json'), '[]\n', 'utf8');
    }
  });

  test('imports FSK parking data and never persists copied authorization text', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', {
      method: 'DELETE',
      headers,
    });

    const capture = {
      content: [
        {
          parkingId: 'PK0014A',
          quadrantCode: 'QU0001111111',
          parkingPhase: 'CONSOLIDATED',
          countParkedContainers: 2,
          totalContainers: 2,
          parkedContainers: ['F00001', 'F00002'],
          containersInTransit: [],
          containersInWay: [],
          countPickedItems: 118,
          totalSkuInSortingOperation: 120,
          maxPackingDateTime: '2026-07-10T12:00:00Z',
          packingDateStatus: 'ON_TIME',
          consumable: 'Mixed',
        },
        {
          parkingId: 'PK0031A',
          quadrantCode: 'QU0002222222',
          parkingPhase: 'PICKING_IN_PROGRESS',
          countParkedContainers: 1,
          totalContainers: 3,
          parkedContainers: ['F00003'],
          containersInTransit: ['F00004'],
          containersInWay: ['F00004'],
          countPickedItems: 60,
          totalSkuInSortingOperation: 180,
          maxPackingDateTime: '2026-07-10T14:00:00Z',
          packingDateStatus: 'ON_TIME',
          consumable: 'Cajas D',
        },
      ],
      page: 0,
      size: 20,
      hasNext: true,
    };
    const response = await fetch(fixture.baseUrl + '/api/assignment/import', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fileName: 'copied-network.txt',
        text: `authorization\nBearer copied-secret-value.aaa.bbb\n${JSON.stringify(capture)}`,
      }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.summary.imported, 2);
    assert.equal(result.summary.ready, 1);
    assert.equal(result.summary.picking, 1);
    assert.equal(result.assignment.orders.length, 2);

    const ready = result.assignment.orders.find(order => order.qu === 'QU0001111111');
    const picking = result.assignment.orders.find(order => order.qu === 'QU0002222222');
    assert.equal(ready.status, 'ready');
    assert.equal(ready.pc, 'PK014');
    assert.equal(ready.containersReady, 2);
    assert.deepEqual(ready.parkedContainers, ['F00001', 'F00002']);
    assert.equal(picking.status, 'picking');
    assert.equal(picking.containersInTransit, 1);

    const persisted = await fs.readFile(path.join(fixture.root, 'data', 'assignment.json'), 'utf8');
    assert.doesNotMatch(persisted, /copied-secret-value/);
    assert.doesNotMatch(persisted, /Bearer\s+/i);
  });

  test('ignores a non-string FSK import file name', async () => {
    const response = await fetch(fixture.baseUrl + '/api/assignment/import', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-QuLISTA-Access-Key': ACCESS_KEY,
      },
      body: JSON.stringify({
        fileName: { unexpected: true },
        text: JSON.stringify({
          content: [{
            parkingId: 'PK0051A',
            quadrantCode: 'QU0005151515',
            parkingPhase: 'CONSOLIDATED',
            countParkedContainers: 1,
            totalContainers: 1,
            parkedContainers: ['F00051'],
            containersInTransit: [],
            containersInWay: [],
          }],
        }),
      }),
    });

    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.summary.imported, 1);
  });

  test('does not enqueue legacy FSK imports automatically', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', {
      method: 'DELETE',
      headers,
    });

    const capture = {
      content: [
        {
          parkingId: 'PK0014A', quadrantCode: 'QU0003333333', parkingPhase: 'CONSOLIDATED',
          countParkedContainers: 2, totalContainers: 2, parkedContainers: ['F00001', 'F00002'],
          containersInTransit: [], containersInWay: [], totalSkuInSortingOperation: 100,
        },
        {
          parkingId: 'PK0022A', quadrantCode: 'QU0004444444', parkingPhase: 'CONSOLIDATED',
          countParkedContainers: 3, totalContainers: 3, parkedContainers: ['F00003', 'F00004', 'F00005'],
          containersInTransit: [], containersInWay: [], totalSkuInSortingOperation: 200,
        },
      ],
    };
    const importedResponse = await fetch(fixture.baseUrl + '/api/assignment/import', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: JSON.stringify(capture), fileName: 'queue.json' }),
    });
    const imported = await importedResponse.json();
    assert.equal(imported.assignment.orders.every(order => order.status !== 'queued'), true);
    const noQueueIssue = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ pozDigits: '9001' }),
    }).then(response => response.json());
    assert.equal(noQueueIssue.action, 'help');
  });

  test('issues the first queued QU by four POZ digits and returns it to the queue tail', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', { method: 'DELETE', headers });
    const invalid = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ pozDigits: '910' }),
    });
    assert.equal(invalid.status, 400);

    const created = [];
    for (const [qu, pc] of [['QU9000001022', 'PK022'], ['QU9000001014', 'PK014']]) {
      const order = await fetch(fixture.baseUrl + '/api/assignment/orders', {
        method: 'POST', headers, body: JSON.stringify({ qu, pc, status: 'ready' }),
      }).then(response => response.json());
      created.push(order.order);
      const queued = await fetch(`${fixture.baseUrl}/api/assignment/orders/${order.order.id}/queue`, {
        method: 'PATCH', headers, body: JSON.stringify({ action: 'enqueue' }),
      });
      assert.equal(queued.status, 200);
    }

    const issue = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ pozDigits: '9100' }),
    }).then(response => response.json());
    assert.equal(issue.action, 'assigned');
    assert.equal(issue.order.qu, 'QU9000001022');
    assert.equal(issue.order.pc, 'PK022');
    assert.equal(issue.poz, 'POZ9100');
    assert.equal(issue.order.assignedToPrz, 'POZ9100');
    assert.equal(issue.order.assignedToRefId, null);
    assert.equal(issue.order.actualPtl, '');
    assert.equal(issue.order.recommendedPtl, '');

    const rejectedComplete = await fetch(`${fixture.baseUrl}/api/assignment/orders/${issue.order.id}/complete`, {
      method: 'PATCH', headers, body: '{}',
    });
    assert.equal(rejectedComplete.status, 409);
    assert.match((await rejectedComplete.json()).error, /exact QU confirmation/i);

    const current = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ pozDigits: '9100' }),
    }).then(response => response.json());
    assert.equal(current.action, 'current');
    assert.equal(current.order.id, issue.order.id);

    const returned = await fetch(`${fixture.baseUrl}/api/assignment/orders/${issue.order.id}/return-to-queue`, {
      method: 'PATCH', headers, body: '{}',
    });
    assert.equal(returned.status, 200);

    const after = await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    const queue = after.orders.filter(order => order.status === 'queued')
      .sort((a, b) => a.queuePosition - b.queuePosition);
    assert.deepEqual(queue.map(order => order.qu), ['QU9000001014', 'QU9000001022']);
    assert.equal(after.events.some(event => event.event === 'assignment_returned_to_queue'), true);
  });

  test('removes a queued QU only after the exact QU appears on a freshly checked PTL', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', { method: 'DELETE', headers });
    const created = await fetch(fixture.baseUrl + '/api/assignment/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({ qu: 'QU9000001088', pc: 'PK088', status: 'ready' }),
    }).then(response => response.json());
    const queued = await fetch(`${fixture.baseUrl}/api/assignment/orders/${created.order.id}/queue`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ action: 'enqueue' }),
    }).then(response => response.json());
    const queuedAtMs = new Date(queued.order.queuedAt).getTime();

    const notProof = {
      PTL087A: {
        ptl: 'PTL087A',
        qu: 'QU9000001088',
        status: 'active',
        fetchedAt: new Date(queuedAtMs + 1000).toISOString(),
      },
      PTL088A: {
        ptl: 'PTL088A',
        qu: 'QU9000009999',
        status: 'active',
        fetchedAt: new Date(queuedAtMs + 1000).toISOString(),
      },
    };
    const ignored = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        dashboard: notProof,
        checkedPtls: ['PTL088A'],
        refreshRunId: 'assignment-exact-qu-not-yet',
      }),
    }).then(response => response.json());
    assert.equal(ignored.sortingStarted.length, 0);
    assert.equal((await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json())).orders.find(order => order.id === created.order.id).status, 'queued');

    const exact = {
      PTL088A: {
        ptl: 'PTL088A',
        qu: 'QU9000001088',
        status: 'active',
        fetchedAt: new Date(queuedAtMs + 2000).toISOString(),
      },
    };
    const confirmed = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        dashboard: exact,
        checkedPtls: ['PTL088A'],
        refreshRunId: 'assignment-exact-qu-confirmed',
      }),
    }).then(response => response.json());
    assert.equal(confirmed.sortingStarted.length, 1);
    assert.equal(confirmed.sortingStarted[0].qu, 'QU9000001088');
    assert.equal(confirmed.sortingStarted[0].ptl, 'PTL088A');
    const completed = confirmed.assignment.orders.find(order => order.id === created.order.id);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.completionReason, 'sorting_started_unissued');
    assert.equal(completed.assignedToPrz, null);
  });

  test('queues an active PTL for handoff and closes the issued card only after fresh QU and POZ activity', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    await fetch(fixture.baseUrl + '/api/assignment?keepSorters=false', { method: 'DELETE', headers });
    const baselineFetchedAt = new Date(Date.now() - 2000).toISOString();
    const baselineActivity = new Date(Date.now() - 5000).toISOString();
    const baseline = {
      PTL044A: {
        ptl: 'PTL044A', qu: 'QU9000001044', status: 'active', total: 120, sorted: 40,
        fetchedAt: baselineFetchedAt, lastActivity: baselineActivity, users: [],
      },
    };
    assert.equal((await fetch(fixture.baseUrl + '/api/dashboard', {
      method: 'PUT', headers, body: JSON.stringify(baseline),
    })).status, 200);

    const queuedResponse = await fetch(fixture.baseUrl + '/api/assignment/ptl/PTL044A/queue', {
      method: 'POST', headers, body: '{}',
    });
    assert.equal(queuedResponse.status, 201);
    const queued = await queuedResponse.json();
    assert.equal(queued.order.source, 'dashboard-handoff');
    assert.equal(queued.order.handoffPtl, 'PTL044A');
    assert.equal(queued.order.handoffBaselineActivity, baselineActivity);
    assert.deepEqual(queued.order.handoffBaselineUsers, []);
    const duplicate = await fetch(fixture.baseUrl + '/api/assignment/ptl/PTL044A/queue', {
      method: 'POST', headers, body: '{}',
    }).then(response => response.json());
    assert.equal(duplicate.created, false);

    const issued = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ pozDigits: '4946' }),
    }).then(response => response.json());
    assert.equal(issued.action, 'assigned');
    const assignedAtMs = new Date(issued.order.assignedAt).getTime();

    const unchangedActivity = {
      PTL044A: {
        ...baseline.PTL044A,
        fetchedAt: new Date(assignedAtMs + 1000).toISOString(),
        users: [],
      },
    };
    const firstRefresh = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT', headers,
      body: JSON.stringify({ dashboard: unchangedActivity, checkedPtls: ['PTL044A'], refreshRunId: 'handoff-unchanged' }),
    }).then(response => response.json());
    assert.equal(firstRefresh.sortingStarted.length, 0);

    const wrongQu = {
      PTL044A: {
        ...unchangedActivity.PTL044A,
        qu: 'QU9000009999',
        fetchedAt: new Date(assignedAtMs + 2000).toISOString(),
        lastActivity: new Date(assignedAtMs + 1500).toISOString(),
      },
    };
    const wrongRefresh = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT', headers,
      body: JSON.stringify({ dashboard: wrongQu, checkedPtls: ['PTL044A'], refreshRunId: 'handoff-wrong-qu' }),
    }).then(response => response.json());
    assert.equal(wrongRefresh.sortingStarted.length, 0);

    const confirmed = {
      PTL044A: {
        ...unchangedActivity.PTL044A,
        fetchedAt: new Date(assignedAtMs + 4000).toISOString(),
        lastActivity: new Date(assignedAtMs + 3000).toISOString(),
      },
    };
    const confirmedRefresh = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT', headers,
      body: JSON.stringify({ dashboard: confirmed, checkedPtls: ['PTL044A'], refreshRunId: 'handoff-confirmed' }),
    }).then(response => response.json());
    assert.equal(confirmedRefresh.sortingStarted.length, 1);
    const completed = confirmedRefresh.assignment.orders.find(order => order.id === issued.order.id);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.sortingStartedPtl, 'PTL044A');
    assert.equal(completed.completionReason, 'sorting_started');
    assert.ok(completed.sortingStartedAt);

    const history = await fetch(fixture.baseUrl + '/api/history/assignment?limit=100', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(history.some(event => event.event === 'assignment_sorting_started_confirmed' && event.qu === 'QU9000001044'), true);
  });

  test('creates one idempotent NPK task when a freshly checked active PTL becomes empty', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'X-QuLISTA-Access-Key': ACCESS_KEY,
    };
    const baselineFetchedAt = new Date(Date.now() - 1000).toISOString();
    const baseline = {
      PTL093A: {
        ptl: 'PTL093A', qu: 'QU9000001093', status: 'active', total: 88, sorted: 88,
        fetchedAt: baselineFetchedAt, firstSeenAt: new Date(Date.now() - 60000).toISOString(),
        msd: new Date(Date.now() + 3600000).toISOString(), users: ['POZ9093'],
      },
    };
    assert.equal((await fetch(fixture.baseUrl + '/api/dashboard', {
      method: 'PUT', headers, body: JSON.stringify(baseline),
    })).status, 200);

    const empty = {
      PTL093A: {
        ptl: 'PTL093A', qu: null, status: 'empty', total: 0,
        fetchedAt: new Date(Date.now() + 1000).toISOString(), users: [],
      },
    };
    const first = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT', headers,
      body: JSON.stringify({ dashboard: empty, checkedPtls: ['PTL093A'], refreshRunId: 'npk-transition' }),
    }).then(response => response.json());
    assert.equal(first.createdRunnerTasks.length, 1);
    assert.equal(first.createdRunnerTasks[0].status, 'open');
    assert.equal(first.createdRunnerTasks[0].reason, 'ptl_became_empty');
    assert.equal(first.createdRunnerTasks[0].ptl, 'PTL093A');
    assert.equal(first.createdRunnerTasks[0].qu, 'QU9000001093');

    const repeated = await fetch(fixture.baseUrl + '/api/dashboard/refresh', {
      method: 'PUT', headers,
      body: JSON.stringify({ dashboard: empty, checkedPtls: ['PTL093A'], refreshRunId: 'npk-repeat' }),
    }).then(response => response.json());
    assert.equal(repeated.createdRunnerTasks.length, 0);
    const tasks = await fetch(fixture.baseUrl + '/api/runner-tasks?status=open&limit=5000', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(tasks.filter(task => task.ptl === 'PTL093A' && task.qu === 'QU9000001093').length, 1);
  });

  test('moves a completed NPK task to history while keeping duplicate completion idempotent', async () => {
    const headers = { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY };
    const taskId = `runner-history-only-${Date.now()}`;
    const qu = 'QU9000001194';
    const created = await fetch(fixture.baseUrl + '/api/runner-tasks', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: taskId,
        sourceKey: `PTL094A|${qu}|history-only`,
        status: 'open',
        ptl: 'PTL094A',
        qu,
        users: ['POZ1234'],
        total: 400,
        sorted: 400,
        createdAt: new Date().toISOString(),
      }),
    });
    assert.equal(created.status, 200);

    const completed = await fetch(fixture.baseUrl + `/api/runner-tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ completedAt: new Date().toISOString() }),
    });
    assert.equal(completed.status, 200);
    const completedPayload = await completed.json();
    assert.equal(completedPayload.removed, true);
    assert.equal(completedPayload.task.status, 'completed');

    const operational = await fetch(fixture.baseUrl + '/api/runner-tasks?status=all&limit=5000', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(operational.some(task => task.id === taskId), false);

    const completedOperational = await fetch(fixture.baseUrl + '/api/runner-tasks?status=completed&limit=5000', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.deepEqual(completedOperational, []);

    const history = await fetch(fixture.baseUrl + `/api/history/sessions?qu=${encodeURIComponent(qu)}&limit=100`, {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(history.some(record => record.taskId === taskId && record.event === 'runner_completed'), true);

    const duplicate = await fetch(fixture.baseUrl + `/api/runner-tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ completedAt: new Date().toISOString() }),
    });
    assert.equal(duplicate.status, 200);
    const duplicatePayload = await duplicate.json();
    assert.equal(duplicatePayload.duplicate, true);
    assert.equal(duplicatePayload.removed, true);

    let tombstone = null;
    for (let attempt = 0; attempt < 50; attempt++) {
      const stored = JSON.parse(await fs.readFile(path.join(fixture.root, 'data', 'runner_tasks.json'), 'utf8'));
      tombstone = stored.find(task => task.id === taskId) || null;
      if (tombstone && tombstone.historyPending !== true) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(Object.keys(tombstone).sort(), ['completedAt', 'id', 'ptl', 'qu', 'sourceKey', 'status']);
  });

  test('recovers NPK completion history after a temporary SQLite failure', async () => {
    const headers = { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY };
    const taskId = `runner-history-recovery-${Date.now()}`;
    const qu = 'QU9000001195';
    const created = await fetch(fixture.baseUrl + '/api/runner-tasks', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: taskId,
        sourceKey: `PTL095A|${qu}|history-recovery`,
        status: 'open',
        ptl: 'PTL095A',
        qu,
        users: ['POZ5678'],
        total: 900,
        sorted: 900,
        createdAt: new Date().toISOString(),
      }),
    });
    assert.equal(created.status, 200);

    const databasePath = path.join(fixture.root, 'data', 'qulista.db');
    const database = new Database(databasePath);
    database.exec(`
      CREATE TRIGGER force_runner_completion_history_failure
      BEFORE INSERT ON history_records
      WHEN NEW.stream = 'history_sessions'
        AND json_extract(NEW.payload, '$.event') = 'runner_completed'
      BEGIN
        SELECT RAISE(ABORT, 'forced runner completion history failure');
      END;
    `);
    database.close();

    const failed = await fetch(fixture.baseUrl + `/api/runner-tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ completedAt: new Date().toISOString() }),
    });
    assert.equal(failed.status, 500);

    const pendingStored = JSON.parse(await fs.readFile(path.join(fixture.root, 'data', 'runner_tasks.json'), 'utf8'));
    const pending = pendingStored.find(task => task.id === taskId);
    assert.equal(pending.historyPending, true);
    assert.deepEqual(pending.users, ['POZ5678']);
    assert.equal(pending.total, 900);

    const operational = await fetch(fixture.baseUrl + '/api/runner-tasks?status=all&limit=5000', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(operational.some(task => task.id === taskId), false);

    const cleanupDatabase = new Database(databasePath);
    cleanupDatabase.exec('DROP TRIGGER IF EXISTS force_runner_completion_history_failure');
    cleanupDatabase.close();

    const retry = await fetch(fixture.baseUrl + `/api/runner-tasks/${encodeURIComponent(taskId)}/complete`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ completedAt: new Date().toISOString() }),
    });
    assert.equal(retry.status, 200);
    const retryPayload = await retry.json();
    assert.equal(retryPayload.duplicate, true);
    assert.equal(retryPayload.removed, true);

    const history = await fetch(fixture.baseUrl + `/api/history/sessions?qu=${encodeURIComponent(qu)}&limit=100`, {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    const completions = history.filter(record => record.taskId === taskId && record.event === 'runner_completed');
    assert.equal(completions.length, 1);
    assert.deepEqual(completions[0].users, ['POZ5678']);
    assert.equal(completions[0].total, 900);

    let compacted = null;
    for (let attempt = 0; attempt < 50; attempt++) {
      const stored = JSON.parse(await fs.readFile(path.join(fixture.root, 'data', 'runner_tasks.json'), 'utf8'));
      compacted = stored.find(task => task.id === taskId) || null;
      if (compacted && compacted.historyPending !== true) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(Object.keys(compacted).sort(), ['completedAt', 'id', 'ptl', 'qu', 'sourceKey', 'status']);
  });
});

test('restart clears persisted PTL and PK current while keeping SQL blocked state', async () => {
  const root = await createServerFixture();
  let first;
  let second;
  try {
    first = await startFixtureServer({ root, testParkingSeed: false });
    const headers = { 'Content-Type': 'application/json', 'X-QuLISTA-Access-Key': ACCESS_KEY };
    const firstHealth = await fetch(first.baseUrl + '/api/health', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    await fetch(first.baseUrl + '/api/blocked', {
      method: 'PUT', headers,
      body: JSON.stringify([{
        id: 'restart-blocked-one', ptl: 'PTL014A', qu: 'QU9000000777',
        reason: 'container_not_parked', missingQty: 1,
      }]),
    });
    await fetch(first.baseUrl + '/api/dashboard', {
      method: 'PUT', headers,
      body: JSON.stringify({
        PTL014A: { ptl: 'PTL014A', qu: 'QU9000000777', status: 'active', fetchedAt: new Date().toISOString() },
      }),
    });
    await stopFixtureServer(first, { removeRoot: false });
    first = null;

    await fs.writeFile(path.join(root, 'data', 'dashboard.json'), JSON.stringify({
      PTL099A: { ptl: 'PTL099A', qu: 'QU9000000999', status: 'active', fetchedAt: new Date().toISOString() },
    }), 'utf8');
    const store = createHistoryStore({ dataDir: path.join(root, 'data') });
    const observedAt = new Date().toISOString();
    store.applyLiveParkingSnapshot({
      snapshotId: 'persisted-before-restart', source: 'live_runner', observedAt,
      complete: true, pageCount: 1, rawRecordCount: 1,
      records: [{
        source: 'fsk', sourceKey: 'fsk:PK014:QU9000000777', sourceParkingId: 'PK0014A',
        pc: 'PK014', qu: 'QU9000000777', status: 'ready', readyForQueue: true,
        containersReady: 1, containersTotal: 1, observedAt,
      }],
    });
    store.close();

    second = await startFixtureServer({ root, testParkingSeed: false });
    const secondHealth = await fetch(second.baseUrl + '/api/health', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.notEqual(secondHealth.runtimeId, firstHealth.runtimeId);
    const dashboard = await fetch(second.baseUrl + '/api/dashboard/state', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.deepEqual(dashboard.current, {});
    const parking = await fetch(second.baseUrl + '/api/parking/state', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.deepEqual(parking.current, []);
    const blocked = await fetch(second.baseUrl + '/api/blocked', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].qu, 'QU9000000777');
  } finally {
    if (first) await stopFixtureServer(first, { removeRoot: false });
    if (second) await stopFixtureServer(second, { removeRoot: false });
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('retries more than one thousand pending assignment lifecycle events without eviction', async () => {
  const root = await createServerFixture();
  const timestamp = '2026-07-11T12:00:00.000Z';
  const events = Array.from({ length: 1001 }, (_, index) => ({
    id: `pending-assignment-${index}`,
    timestamp,
    event: 'assignment_candidate_queued',
    qu: `QU${String(index).padStart(10, '0')}`,
    quadrantLifecycleCommitted: false,
    quadrantLifecycle: {
      eventId: `pending-lifecycle-${index}`,
      qu: `QU${String(index).padStart(10, '0')}`,
      sourceKey: `pending-order-${index}`,
      eventType: 'queue_added_manual',
      source: 'assignment',
      observedAt: timestamp,
      timePrecision: 'manual',
      payload: {},
    },
  }));
  await fs.writeFile(path.join(root, 'data', 'assignment.json'), JSON.stringify({
    sorters: [], orders: [], events, settings: {}, updatedAt: timestamp,
  }), 'utf8');
  const fixture = await startFixtureServer({ root, testParkingSeed: false });
  try {
    const response = await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).events.length, 1001);
    const database = new Database(path.join(root, 'data', 'qulista.db'), { readonly: true });
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM quadrant_events').get().count, 1001);
    database.close();
  } finally {
    await stopFixtureServer(fixture);
  }
});

test('local mode keeps API access local without requiring a key', async () => {
  const fixture = await startFixtureServer({ local: true, accessKey: '' });
  try {
    const status = await fetch(fixture.baseUrl + '/api/auth/status');
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { required: false, authenticated: true });

    const blocked = await fetch(fixture.baseUrl + '/api/blocked');
    assert.equal(blocked.status, 200);
  } finally {
    await stopFixtureServer(fixture);
  }
});

test('network mode refuses to start without a sufficiently strong access key', async () => {
  const root = await createServerFixture();
  const port = await getAvailablePort();
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    env: {
      ...process.env,
      NODE_PATH: path.join(PROJECT_ROOT, 'node_modules'),
      PORT: String(port),
      QULISTA_ACCESS_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const exited = await Promise.race([
      once(child, 'exit').then(() => true),
      new Promise(resolve => setTimeout(() => resolve(false), 750)),
    ]);
    assert.equal(exited, true);
    assert.notEqual(child.exitCode, 0);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        once(child, 'exit'),
        new Promise(resolve => setTimeout(resolve, 1000)),
      ]);
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('network mode can issue a server-lifetime session only to its local browser', async () => {
  const fixture = await startFixtureServer({ localSessionBootstrap: true });
  try {
    const missingMarker = await fetch(fixture.baseUrl + '/api/auth/local-session', {
      method: 'POST',
    });
    assert.equal(missingMarker.status, 403);

    const status = await fetch(fixture.baseUrl + '/api/auth/status');
    assert.deepEqual(await status.json(), {
      required: true,
      authenticated: false,
      localSessionAvailable: true,
    });

    const wrongHostStatus = await postWithHost(
      fixture.baseUrl + '/api/auth/local-session',
      'attacker.example',
      { 'X-QuLISTA-Local-Session': '1' },
    );
    assert.equal(wrongHostStatus, 403);

    const issued = await fetch(fixture.baseUrl + '/api/auth/local-session', {
      method: 'POST',
      headers: { 'X-QuLISTA-Local-Session': '1' },
    });
    assert.equal(issued.status, 200);
    assert.equal(issued.headers.get('cache-control'), 'no-store');
    const payload = await issued.json();
    assert.match(payload.accessToken, /^[A-Za-z0-9_-]{32,}$/);
    assert.notEqual(payload.accessToken, ACCESS_KEY);
    assert.equal(payload.lifetime, 'server');

    const protectedResponse = await fetch(fixture.baseUrl + '/api/blocked', {
      headers: { 'X-QuLISTA-Access-Key': payload.accessToken },
    });
    assert.equal(protectedResponse.status, 200);
  } finally {
    await stopFixtureServer(fixture);
  }
});
