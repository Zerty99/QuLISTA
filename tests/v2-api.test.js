const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createV2App } = require('../v2/http/create-app');

async function withServer(options, run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-v2-api-'));
  const instance = createV2App({ dataDir, localMode: true, ...options });
  const server = http.createServer(instance.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ ...instance, baseUrl, dataDir });
  } finally {
    await new Promise(resolve => server.close(resolve));
    instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function jsonRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const body = await response.json();
  return { response, body };
}

test('v2 API returns one workspace snapshot and persists a normalized block transactionally', async () => {
  await withServer({}, async ({ baseUrl, dataDir }) => {
    const initial = await jsonRequest(`${baseUrl}/api/v2/state`);
    assert.equal(initial.response.status, 200);
    assert.equal(initial.body.schemaVersion, 2);
    assert.equal(initial.body.revision, 0);

    const added = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'blocked.add',
        expectedRevision: 0,
        payload: {
          qu: 'qu42',
          ptl: 'ptl7a',
          reason: 'container_not_parked',
          missingQty: 0,
        },
      }),
    });
    assert.equal(added.response.status, 200);
    assert.equal(added.body.revision, 1);
    assert.equal(added.body.work.blocked[0].qu, 'QU0000000042');
    assert.equal(added.body.work.blocked[0].ptl, 'PTL007A');

    const reopened = createV2App({ dataDir, localMode: true });
    try {
      const snapshot = reopened.workspace.snapshot();
      assert.equal(snapshot.revision, 1);
      assert.equal(snapshot.work.blocked[0].qu, 'QU0000000042');
      assert.equal(snapshot.work.blocked[0].reason, 'container_not_parked');
    } finally {
      reopened.close();
    }
  });
});

test('v2 API rejects stale revisions, invalid commands, and credential-shaped input', async () => {
  await withServer({}, async ({ baseUrl }) => {
    const valid = {
      type: 'blocked.add',
      expectedRevision: 0,
      payload: { qu: 'QU1', ptl: 'PTL1A', reason: 'missing_items', missingQty: 3 },
    };
    assert.equal((await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST', body: JSON.stringify(valid),
    })).response.status, 200);

    const stale = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST', body: JSON.stringify(valid),
    });
    assert.equal(stale.response.status, 409);
    assert.equal(stale.body.error.code, 'revision_conflict');
    assert.equal(stale.body.revision, 1);

    const secret = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'blocked.add',
        expectedRevision: 1,
        payload: { qu: 'QU2', ptl: 'PTL2A', reason: 'missing_items', authorization: 'Bearer forbidden' },
      }),
    });
    assert.equal(secret.response.status, 400);
    assert.equal(secret.body.error.code, 'sensitive_input_rejected');

    const unknown = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST', body: JSON.stringify({ type: 'state.replace', expectedRevision: 1, payload: {} }),
    });
    assert.equal(unknown.response.status, 400);
    assert.equal(unknown.body.error.code, 'command_not_supported');
  });
});

test('v2 assignment command issues the first manual candidate only with mapping and fresh free PTL', async () => {
  await withServer({}, async ({ baseUrl, workspace }) => {
    workspace.replaceRuntimeEvidence({
      observedAt: '2026-07-15T10:00:00.000Z',
      parking: [{
        qu: 'QU1',
        parkingPhase: 'CONSOLIDATED',
        containersTotal: 2,
        parkedContainers: 2,
        containersInTransit: 0,
        containersInWay: 0,
        observedAt: '2026-07-15T10:00:00.000Z',
      }],
      dashboard: [{
        ptl: 'PTL5A', status: 'empty', checkStatus: 'success', observedAt: '2026-07-15T10:00:00.000Z',
      }],
      refresh: { status: 'ok', observedAt: '2026-07-15T10:00:00.000Z' },
    });

    let revision = workspace.snapshot().revision;
    const mapped = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'sorter.confirm', expectedRevision: revision,
        payload: { rfid: '1234567890', poz: 'POZ0101', name: 'Test' },
      }),
    });
    assert.equal(mapped.response.status, 200);
    revision = mapped.body.revision;

    const queued = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST',
      body: JSON.stringify({ type: 'queue.add', expectedRevision: revision, payload: { qu: 'QU1' } }),
    });
    assert.equal(queued.response.status, 200);
    assert.equal(queued.body.work.queue.length, 1);
    revision = queued.body.revision;

    const issued = await jsonRequest(`${baseUrl}/api/v2/commands`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'assignment.issue', expectedRevision: revision,
        payload: { rfid: '1234567890', now: '2026-07-15T10:05:00.000Z' },
      }),
    });
    assert.equal(issued.response.status, 200);
    assert.equal(issued.body.work.assignments[0].qu, 'QU0000000001');
    assert.equal(issued.body.work.assignments[0].actualPtl, 'PTL005A');
    assert.equal(issued.body.work.queue.length, 0);
  });
});

test('v2 network mode protects API state while keeping only the shell public', async () => {
  await withServer({ localMode: false, accessKey: 'test-access-key-1234' }, async ({ baseUrl }) => {
    const denied = await jsonRequest(`${baseUrl}/api/v2/state`);
    assert.equal(denied.response.status, 401);

    const allowed = await jsonRequest(`${baseUrl}/api/v2/state`, {
      headers: { 'X-QuLISTA-Access-Key': 'test-access-key-1234' },
    });
    assert.equal(allowed.response.status, 200);

    const privateFile = await fetch(`${baseUrl}/v2/infrastructure/store.js`);
    assert.equal(privateFile.status, 404);
  });
});
