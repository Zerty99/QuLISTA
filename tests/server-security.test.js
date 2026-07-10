const assert = require('node:assert/strict');
const { after, before, describe, test } = require('node:test');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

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
  for (const file of ['server.js', 'app.js', 'index.html', 'style.css', 'assignment-fsk.js', 'blocked-status.js']) {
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

async function startFixtureServer({ local = false, accessKey = ACCESS_KEY } = {}) {
  const root = await createServerFixture();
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

async function stopFixtureServer(fixture) {
  if (!fixture) return;
  if (fixture.child.exitCode === null) {
    fixture.child.kill();
    await Promise.race([
      once(fixture.child, 'exit'),
      new Promise(resolve => setTimeout(resolve, 1000)),
    ]);
  }
  await fs.rm(fixture.root, { recursive: true, force: true });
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

  test('persists normalized fields when reading legacy blocked data', async () => {
    const blockedPath = path.join(fixture.root, 'data', 'blocked.json');
    const legacyEntry = {
      id: 'legacy-blocked-entry',
      ptl: 'PTL014A',
      qu: 'QU0001414141',
      msd: '2026-07-10T12:00:00.000Z',
      qty: 120,
      createdAt: '2026-07-10T12:30:00.000Z',
    };
    await fs.writeFile(blockedPath, `${JSON.stringify([legacyEntry], null, 2)}\n`, 'utf8');

    try {
      const response = await fetch(fixture.baseUrl + '/api/blocked', {
        headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body[0].reason, 'unspecified');
      assert.equal(body[0].physicalPtlDifferent, false);
      assert.equal(body[0].readyForResort, false);

      const persisted = JSON.parse(await fs.readFile(blockedPath, 'utf8'));
      assert.equal(persisted[0].reason, 'unspecified');
      assert.equal(Object.hasOwn(persisted[0], 'missingQty'), true);
      assert.equal(Object.hasOwn(persisted[0], 'physicalPtlDifferent'), true);
      assert.equal(Object.hasOwn(persisted[0], 'readyForResort'), true);
    } finally {
      await fs.writeFile(blockedPath, '[]\n', 'utf8');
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

  test('returns HTTP 500 when an atomic data write fails', async () => {
    const temporaryPath = path.join(fixture.root, 'data', 'blocked.json.tmp');
    await fs.mkdir(temporaryPath);
    try {
      const response = await fetch(fixture.baseUrl + '/api/blocked', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-QuLISTA-Access-Key': ACCESS_KEY,
        },
        body: '[]',
      });
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.equal(body.error, 'Internal server error');
      assert.equal(typeof body.requestId, 'string');
    } finally {
      await fs.rm(temporaryPath, { recursive: true, force: true });
    }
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
            fetchedAt: '2026-07-10T09:00:00.000Z',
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
              fetchedAt: '2026-07-10T11:00:00.000Z',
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

  test('issues only the first explicitly queued FSK quadrant and assigns its PTL', async () => {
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
    const first = imported.assignment.orders.find(order => order.qu === 'QU0003333333');
    const second = imported.assignment.orders.find(order => order.qu === 'QU0004444444');

    const noQueueResponse = await fetch(fixture.baseUrl + '/api/assignment/sorters', {
      method: 'POST', headers, body: JSON.stringify({ refId: 'REF9001', prz: 'PRZ9001' }),
    });
    assert.equal(noQueueResponse.status, 200);
    const noQueueIssue = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ refId: 'REF9001' }),
    }).then(response => response.json());
    assert.equal(noQueueIssue.action, 'help');

    for (const order of [second, first]) {
      const queued = await fetch(`${fixture.baseUrl}/api/assignment/orders/${order.id}/queue`, {
        method: 'PATCH', headers, body: JSON.stringify({ action: 'enqueue' }),
      });
      assert.equal(queued.status, 200);
    }

    const issue = await fetch(fixture.baseUrl + '/api/assignment/issue', {
      method: 'POST', headers, body: JSON.stringify({ refId: 'REF9001' }),
    }).then(response => response.json());
    assert.equal(issue.action, 'assigned');
    assert.equal(issue.order.qu, second.qu);
    assert.equal(issue.order.status, 'assigned');
    assert.equal(issue.order.actualPtl, 'PTL022A');
    assert.equal(issue.order.ptl, 'PTL022A');

    const after = await fetch(fixture.baseUrl + '/api/assignment', {
      headers: { 'X-QuLISTA-Access-Key': ACCESS_KEY },
    }).then(response => response.json());
    const remaining = after.orders.find(order => order.id === first.id);
    assert.equal(remaining.status, 'queued');
    assert.equal(remaining.queuePosition, 1);
  });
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
