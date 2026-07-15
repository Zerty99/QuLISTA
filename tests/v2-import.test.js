const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { projectV1Backup } = require('../v2/application/v1-import');
const { createV2App } = require('../v2/http/create-app');
const { Workspace } = require('../v2/application/workspace');
const { V2Store } = require('../v2/infrastructure/store');

function sampleBackup() {
  return {
    schemaVersion: 2,
    exportedAt: '2026-07-15T10:00:00.000Z',
    blocked: [{
      id: 'legacy-block-1', qu: 'qu7', ptl: 'ptl3a', physicalPtl: 'ptl4a',
      reason: 'container_not_parked', missingQty: 0, createdAt: '2026-07-14T08:00:00.000Z',
    }],
    assignment: {
      orders: [
        { id: 'legacy-order-1', qu: 'QU8', status: 'queued', queuePosition: 2, createdAt: '2026-07-14T09:00:00.000Z' },
        {
          id: 'legacy-order-2', qu: 'QU9', status: 'assigned', actualPtl: 'PTL5A',
          assignedToRefId: '12345678', assignedToPrz: 'POZ0101', assignedAt: '2026-07-14T10:00:00.000Z',
        },
        { id: 'legacy-complete', qu: 'QU10', status: 'completed', completedAt: '2026-07-14T11:00:00.000Z' },
      ],
    },
    sorter_mappings: [{ rfid: '12345678', poz: 'POZ0101', name: 'Sorter', confirmedAt: '2026-07-14T07:00:00.000Z' }],
    history_checks: [{ result: 'error', raw: { ignored: true } }],
    quadrant_events: [{ event: 'ignored_by_operational_projection' }],
  };
}

test('v2 projects only normalized operational state from a v1 schema-2 export', () => {
  const projected = projectV1Backup(sampleBackup());
  assert.deepEqual(projected.blocked.map(item => [item.qu, item.ptl, item.physicalPtl]), [
    ['QU0000000007', 'PTL003A', 'PTL004A'],
  ]);
  assert.deepEqual(projected.queue.map(item => item.qu), ['QU0000000008']);
  assert.deepEqual(projected.assignments.map(item => [item.qu, item.actualPtl, item.assignedToPoz]), [
    ['QU0000000009', 'PTL005A', 'POZ0101'],
  ]);
  assert.deepEqual(projected.sorters.map(item => [item.rfid, item.poz]), [['12345678', 'POZ0101']]);
  assert.equal(JSON.stringify(projected).includes('history_checks'), false);
  assert.equal(JSON.stringify(projected).includes('quadrant_events'), false);
  assert.equal(JSON.stringify(projected).includes('raw'), false);
});

test('v2 import is one empty-target transaction and survives a store reopen', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-v2-import-'));
  const store = new V2Store({ dataDir });
  const workspace = new Workspace({ store, clock: () => '2026-07-15T12:00:00.000Z' });
  try {
    const snapshot = workspace.importV1Backup({ expectedRevision: 0, backup: sampleBackup() });
    assert.equal(snapshot.revision, 1);
    assert.equal(snapshot.work.blocked.length, 1);
    assert.equal(snapshot.work.queue.length, 1);
    assert.equal(snapshot.work.assignments.length, 1);
    assert.throws(
      () => workspace.importV1Backup({ expectedRevision: 1, backup: sampleBackup() }),
      /migration_target_not_empty/,
    );
  } finally {
    store.close();
  }

  const reopened = new V2Store({ dataDir });
  try {
    const state = reopened.readState();
    assert.equal(state.blocked[0].qu, 'QU0000000007');
    assert.equal(state.queue[0].qu, 'QU0000000008');
    assert.equal(state.assignments[0].actualPtl, 'PTL005A');
    assert.equal(reopened.readSorter('12345678').poz, 'POZ0101');
  } finally {
    reopened.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v2 rejects incompatible, oversized, or credential-shaped v1 exports', () => {
  assert.throws(() => projectV1Backup({ schemaVersion: 1 }), /v1_schema_2_required/);
  assert.throws(() => projectV1Backup({ ...sampleBackup(), authorization: 'Bearer forbidden.token.value' }), /sensitive_input_rejected/);
  assert.throws(() => projectV1Backup({
    ...sampleBackup(),
    blocked: Array.from({ length: 5001 }, (_, index) => ({ qu: `QU${index + 1}`, ptl: 'PTL1A', reason: 'missing_items' })),
  }), /v1_export_too_large/);
});

test('v2 migration skips malformed legacy rows and synthesizes a missing active sorter mapping', () => {
  const projected = projectV1Backup({
    schemaVersion: 2,
    exportedAt: 'invalid',
    blocked: [
      null,
      { id: 'bad', qu: '', ptl: 'PTL1A', reason: 'unknown' },
      { id: 'fallback-reason', qu: 'QU12', ptl: 'PTL12A', reason: 'legacy_reason', missingQty: 1 },
    ],
    assignment: {
      orders: [
        { qu: '', status: 'queued' },
        { id: 'queue-no-position', qu: 'QU13', status: 'queued' },
        {
          id: 'active-no-mapping', qu: 'QU14', status: 'assigned', actualPtl: 'PTL14A',
          assignedToRefId: '87654321', assignedToPrz: 'POZ0303', assignedAt: 'invalid',
        },
      ],
    },
    sorter_mappings: [
      { rfid: 'bad', poz: 'POZ1' },
      { rfid: '11112222', poz: 'POZ0404', name: '<invalid>' },
    ],
  });
  assert.equal(projected.blocked.length, 1);
  assert.equal(projected.blocked[0].reason, 'missing_items');
  assert.equal(projected.queue[0].queuePosition, 1);
  assert.deepEqual(projected.sorters.map(item => [item.rfid, item.poz]), [['87654321', 'POZ0303']]);
  assert.match(projected.assignments[0].id, /^active-no-mapping$/);

  const empty = projectV1Backup({ schemaVersion: 2 });
  assert.deepEqual([empty.blocked, empty.queue, empty.assignments, empty.sorters], [[], [], [], []]);
});

test('v2 exposes the validated migration through the authenticated API boundary', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-v2-import-api-'));
  const instance = createV2App({ dataDir, localMode: true });
  const server = http.createServer(instance.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${baseUrl}/api/v2/import/v1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, backup: sampleBackup() }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.revision, 1);
    assert.equal(body.work.blocked[0].qu, 'QU0000000007');

    const rejected = await fetch(`${baseUrl}/api/v2/import/v1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 1, backup: { schemaVersion: 1 } }),
    });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error.code, 'v1_schema_2_required');
  } finally {
    await new Promise(resolve => server.close(resolve));
    instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
