const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const Database = require('better-sqlite3');

const {
  HISTORY_STREAM_FILES,
  createHistoryStore,
} = require('../history-store');

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-history-store-'));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrates every legacy history JSON exactly once and keeps verified backups', () => {
  const dataDir = makeTempDir();
  const originals = new Map();
  let streamIndex = 0;

  for (const [stream, fileName] of Object.entries(HISTORY_STREAM_FILES)) {
    const records = [
      { id: `${stream}-one`, timestamp: `2026-07-11T0${streamIndex}:00:00.000Z`, ptl: 'PTL001A' },
      { timestamp: `2026-07-11T0${streamIndex}:01:00.000Z`, qu: 'QU0000000001' },
    ];
    const filePath = path.join(dataDir, fileName);
    writeJson(filePath, records);
    originals.set(fileName, fs.readFileSync(filePath));
    streamIndex++;
  }

  const store = createHistoryStore({ dataDir });
  assert.equal(store.migration.migrated, true);
  assert.equal(store.migration.streams.length, Object.keys(HISTORY_STREAM_FILES).length);
  for (const stream of Object.keys(HISTORY_STREAM_FILES)) {
    assert.equal(store.count(stream), 2, stream);
  }
  assert.equal(fs.existsSync(store.databasePath), true);
  for (const [fileName, original] of originals) {
    assert.deepEqual(fs.readFileSync(path.join(dataDir, fileName)), original);
    assert.deepEqual(fs.readFileSync(path.join(store.migration.backupDir, fileName)), original);
  }
  store.close();

  const reopened = createHistoryStore({ dataDir });
  assert.equal(reopened.migration.migrated, false);
  for (const stream of Object.keys(HISTORY_STREAM_FILES)) {
    assert.equal(reopened.count(stream), 2, stream);
  }
  reopened.close();
});

test('migration is restart-safe when a legacy file gains another record', () => {
  const dataDir = makeTempDir();
  const filePath = path.join(dataDir, HISTORY_STREAM_FILES.history_checks);
  writeJson(filePath, [{ id: 'check-one', timestamp: '2026-07-11T01:00:00.000Z' }]);

  const first = createHistoryStore({ dataDir });
  assert.equal(first.count('history_checks'), 1);
  first.close();

  writeJson(filePath, [
    { id: 'check-one', timestamp: '2026-07-11T01:00:00.000Z' },
    { id: 'check-two', timestamp: '2026-07-11T01:01:00.000Z' },
  ]);
  const second = createHistoryStore({ dataDir });
  assert.equal(second.migration.migrated, true);
  assert.equal(second.migration.streams[0].importedCount, 1);
  assert.equal(second.count('history_checks'), 2);
  second.close();
});

test('invalid legacy JSON aborts migration without partially importing other streams', () => {
  const dataDir = makeTempDir();
  writeJson(
    path.join(dataDir, HISTORY_STREAM_FILES.history_checks),
    [{ id: 'valid-check', timestamp: '2026-07-11T01:00:00.000Z' }]
  );
  fs.writeFileSync(
    path.join(dataDir, HISTORY_STREAM_FILES.history_ptl),
    '{invalid',
    'utf8'
  );

  assert.throws(
    () => createHistoryStore({ dataDir }),
    /Cannot migrate history_ptl\.json: invalid JSON/
  );

  writeJson(
    path.join(dataDir, HISTORY_STREAM_FILES.history_ptl),
    [{ id: 'valid-ptl', timestamp: '2026-07-11T01:00:00.000Z' }]
  );
  const store = createHistoryStore({ dataDir });
  assert.equal(store.count('history_checks'), 1);
  assert.equal(store.count('history_ptl'), 1);
  store.close();
});

test('append deduplicates ids and preserves the configured retention limit', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });

  store.append('history_checks', [
    { id: 'one', timestamp: '2026-07-11T01:00:00.000Z' },
    { id: 'one', timestamp: '2026-07-11T01:00:00.000Z' },
    { id: 'two', timestamp: '2026-07-11T01:01:00.000Z' },
    { id: 'three', timestamp: '2026-07-11T01:02:00.000Z' },
  ], 2);

  assert.deepEqual(store.readAll('history_checks').map(record => record.id), ['two', 'three']);
  assert.equal(store.count('history_checks'), 2);
  store.close();
});

test('reads filtered history pages without materializing the full stream', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });

  store.append('history_checks', [
    {
      id: 'old-a',
      timestamp: '2026-07-11T01:00:00.000Z',
      ptl: 'PTL001A',
      qu: 'QU0000000001',
      result: 'ok',
      users: ['POZ1111'],
    },
    {
      id: 'middle-b',
      timestamp: '2026-07-11T02:00:00.000Z',
      ptl: 'PTL002A',
      qu: 'QU0000000002',
      result: 'error',
      completedBy: 'POZ2222',
    },
    {
      id: 'new-a',
      timestamp: '2026-07-11T03:00:00.000Z',
      ptl: 'PTL001A',
      qu: 'QU0000000003',
      result: 'ok',
      apiMessage: 'Waiting for container',
      users: ['POZ3333'],
    },
  ]);

  assert.deepEqual(
    store.readPage('history_checks', { limit: 1, offset: 1 }).map(record => record.id),
    ['middle-b']
  );
  assert.deepEqual(
    store.readPage('history_checks', { ptl: 'ptl001a', limit: 10 }).map(record => record.id),
    ['new-a', 'old-a']
  );
  assert.deepEqual(
    store.readPage('history_checks', { q: 'waiting for container', limit: 10 }).map(record => record.id),
    ['new-a']
  );
  assert.deepEqual(
    store.readPage('history_checks', { user: 'poz1111', limit: 10 }).map(record => record.id),
    ['old-a']
  );
  assert.deepEqual(
    store.readPage('history_checks', {
      status: 'OK',
      from: '2026-07-11T01:30:00.000Z',
      to: '2026-07-11T03:30:00.000Z',
      limit: 10,
    }).map(record => record.id),
    ['new-a']
  );

  store.append('history_notes', [
    { id: 'tie-one', timestamp: '2026-07-11T05:00:00.000Z', text: 'first tie' },
    { id: 'tie-two', timestamp: '2026-07-11T05:00:00.000Z', text: 'second tie' },
    { id: 'unicode', timestamp: '2026-07-11T04:00:00.000Z', text: 'żółć' },
    {
      id: 'nested-action',
      timestamp: '2026-07-11T03:00:00.000Z',
      current: { ptl: 'PTL009A', qu: 'QU0000000009' },
      action: 'closed',
    },
    { id: 'zero', timestamp: '2026-07-11T02:00:00.000Z', missingQty: 0 },
    { id: 'invalid-time', timestamp: 'legacy-time', text: 'legacy' },
  ]);
  assert.deepEqual(
    store.readPage('history_notes', { limit: 2 }).map(record => record.id),
    ['invalid-time', 'tie-one']
  );
  assert.deepEqual(
    store.readPage('history_notes', { q: 'ŻÓŁĆ', limit: 10 }).map(record => record.id),
    ['unicode']
  );
  assert.deepEqual(store.readPage('history_notes', { ptl: 'PTL009A', limit: 10 }), []);
  assert.deepEqual(store.readPage('history_notes', { qu: 'QU0000000009', limit: 10 }), []);
  assert.deepEqual(store.readPage('history_notes', { status: 'closed', limit: 10 }), []);
  assert.deepEqual(store.readPage('history_notes', { q: '0', limit: 10 }), []);
  assert.equal(
    store.readPage('history_notes', { from: '2027-01-01T00:00:00.000Z', limit: 10 })
      .some(record => record.id === 'invalid-time'),
    true
  );
  store.close();
});

test('rejects sensitive history payloads and excludes them from legacy migration backups', () => {
  const store = createHistoryStore({
    dataDir: makeTempDir(),
    sensitiveValues: ['network-access-key-123456'],
  });
  assert.throws(() => store.append('history_ptl', {
    id: 'unsafe-bearer',
    timestamp: '2026-07-11T06:00:00.000Z',
    message: 'Authorization: Bearer eyJhbGciOiJub25lIn0.eyJleHAiOjE3ODAwMDAwMDB9.signature',
  }), /sensitive material/i);
  assert.throws(() => store.append('history_blocked', {
    id: 'unsafe-access-key',
    timestamp: '2026-07-11T06:01:00.000Z',
    note: 'network-access-key-123456',
  }), /sensitive material/i);
  assert.equal(store.count('history_ptl'), 0);
  assert.equal(store.count('history_blocked'), 0);
  store.close();

  const legacyDir = makeTempDir();
  writeJson(path.join(legacyDir, HISTORY_STREAM_FILES.history_checks), [
    { id: 'safe-legacy', timestamp: '2026-07-11T06:02:00.000Z', ptl: 'PTL001A' },
    { id: 'unsafe-legacy', timestamp: '2026-07-11T06:03:00.000Z', cookie: 'session=secret' },
  ]);
  const migrated = createHistoryStore({ dataDir: legacyDir });
  assert.deepEqual(migrated.readAll('history_checks').map(record => record.id), ['safe-legacy']);
  const backup = fs.readFileSync(
    path.join(migrated.migration.backupDir, HISTORY_STREAM_FILES.history_checks),
    'utf8'
  );
  assert.doesNotMatch(backup, /unsafe-legacy|session=secret/);
  migrated.close();

  const existingDir = makeTempDir();
  const existingDatabase = new Database(path.join(existingDir, 'qulista.db'));
  existingDatabase.exec(`
    CREATE TABLE history_records (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      stream TEXT NOT NULL,
      record_id TEXT NOT NULL,
      timestamp TEXT NOT NULL DEFAULT '',
      ptl TEXT NOT NULL DEFAULT '',
      qu TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL,
      UNIQUE(stream, record_id)
    );
  `);
  existingDatabase.prepare(`
    INSERT INTO history_records (stream, record_id, timestamp, payload)
    VALUES (?, ?, ?, ?)
  `).run(
    'history_notes',
    'persisted-unsafe',
    '2026-07-11T06:04:00.000Z',
    JSON.stringify({ id: 'persisted-unsafe', authorization: 'Bearer copied.synthetic.token' })
  );
  existingDatabase.close();

  const cleaned = createHistoryStore({ dataDir: existingDir });
  assert.equal(cleaned.count('history_notes'), 0);
  cleaned.close();
});

function parkingRecord(sourceKey, overrides = {}) {
  return {
    source: 'fsk',
    sourceKey,
    sourceParkingId: 'PK0014A',
    pc: 'PK014',
    qu: 'QU9000000014',
    status: 'picking',
    readyForQueue: false,
    containersReady: 1,
    containersTotal: 2,
    observedAt: '2026-07-11T01:00:00.000Z',
    ...overrides,
  };
}

test('stores live parking current state and only changed transitions', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });
  const first = {
    snapshotId: 'live-one',
    source: 'live_runner',
    observedAt: '2026-07-11T01:00:00.000Z',
    complete: true,
    pageCount: 1,
    rawRecordCount: 2,
    records: [
      parkingRecord('fsk:PK014:QU9000000014'),
      parkingRecord('fsk:PK022:QU9000000022', { pc: 'PK022', qu: 'QU9000000022' }),
    ],
  };
  assert.deepEqual(store.applyLiveParkingSnapshot(first), { replayed: false, eventCount: 2, currentCount: 2 });
  assert.equal(store.readParkingCurrent().length, 2);

  const timestampOnly = {
    ...first,
    snapshotId: 'live-timestamp-only',
    observedAt: '2026-07-11T01:02:00.000Z',
    records: first.records.map(record => ({ ...record, sourceUpdatedAt: '2026-07-11T01:02:00.000Z' })),
  };
  assert.deepEqual(store.applyLiveParkingSnapshot(timestampOnly), { replayed: false, eventCount: 0, currentCount: 2 });

  const second = {
    ...first,
    snapshotId: 'live-two',
    observedAt: '2026-07-11T01:05:00.000Z',
    rawRecordCount: 2,
    records: [
      parkingRecord('fsk:PK014:QU9000000014', {
        status: 'ready', readyForQueue: true, containersReady: 2,
      }),
      parkingRecord('fsk:PK031:QU9000000031', { pc: 'PK031', qu: 'QU9000000031' }),
    ],
  };
  assert.deepEqual(store.applyLiveParkingSnapshot(second), { replayed: false, eventCount: 3, currentCount: 2 });
  assert.deepEqual(store.parkingStats(), { current: 2, ready: 1, events: 5, snapshots: 3, imports: 0 });
  assert.equal(store.readParkingEvents(20).some(event => event.eventType === 'disappeared'), true);
  assert.deepEqual(store.applyLiveParkingSnapshot(second), { replayed: true, eventCount: 0, currentCount: 2 });
  store.close();
});

test('historical parking import is idempotent and never changes live current state', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });
  const imported = {
    fileHash: 'history-file-hash',
    fileName: 'capture.json',
    snapshots: [{
      snapshotId: 'history-one',
      source: 'historical_capture',
      observedAt: '2026-07-11T00:30:00.000Z',
      complete: false,
      pageCount: 1,
      rawRecordCount: 1,
      records: [parkingRecord('fsk:PK014:QU9000000014')],
    }],
  };
  assert.deepEqual(store.importHistoricalParking(imported), {
    alreadyImported: false,
    snapshotCount: 1,
    completeSnapshotCount: 0,
    eventCount: 1,
  });
  assert.equal(store.readParkingCurrent().length, 0);
  assert.deepEqual(store.importHistoricalParking(imported), {
    alreadyImported: true,
    snapshotCount: 0,
    completeSnapshotCount: 0,
    eventCount: 0,
  });
  assert.equal(store.parkingStats().imports, 1);
  store.close();
});

test('latest live freshness is not hidden by newer historical snapshots', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });
  store.applyLiveParkingSnapshot({
    snapshotId: 'live-freshness-anchor',
    source: 'live_runner',
    observedAt: '2026-07-11T01:00:00.000Z',
    complete: true,
    pageCount: 1,
    rawRecordCount: 1,
    filter: { brandName: 'ZARA', ffmCenterCode: 'TESTCENTER' },
    records: [parkingRecord('fsk:PK014:QU9000000014')],
  });
  store.importHistoricalParking({
    fileHash: 'many-newer-history-snapshots',
    fileName: 'capture-many.json',
    snapshots: Array.from({ length: 40 }, (_, index) => ({
      snapshotId: `history-newer-${index}`,
      source: 'historical_capture',
      observedAt: new Date(Date.parse('2026-07-11T02:00:00.000Z') + index * 1000).toISOString(),
      complete: false,
      pageCount: 1,
      rawRecordCount: 0,
      records: [],
    })),
  });

  assert.equal(store.readParkingSnapshots(5).some(snapshot => snapshot.source === 'live_runner'), false);
  assert.deepEqual(store.readLatestParkingSnapshot('live_runner'), {
    snapshotId: 'live-freshness-anchor',
    source: 'live_runner',
    sourceName: '',
    observedAt: '2026-07-11T01:00:00.000Z',
    startedAt: '2026-07-11T01:00:00.000Z',
    complete: true,
    pageCount: 1,
    rawRecordCount: 1,
    recordCount: 1,
    filter: { brandName: 'ZARA', ffmCenterCode: 'TESTCENTER' },
    filterJson: undefined,
  });
  store.close();
});

test('stores active blocked quadrants and their lifecycle event atomically', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });
  const blocked = {
    id: 'blocked-sql-one',
    qu: 'QU9000000901',
    ptl: 'PTL014A',
    physicalPtl: 'PTL099A',
    reason: 'container_not_parked',
    missingQty: 2,
    readyForResort: false,
    createdAt: '2026-07-11T07:00:00.000Z',
  };

  const saved = store.replaceBlockedEntries([blocked], [{
    eventId: 'blocked-added-one',
    qu: blocked.qu,
    eventType: 'blocked_added',
    source: 'blocked',
    observedAt: '2026-07-11T07:00:00.000Z',
    ptl: blocked.ptl,
    payload: { reason: blocked.reason, missingQty: blocked.missingQty },
  }]);
  assert.equal(saved.count, 1);
  assert.deepEqual(store.readBlockedEntries(), [blocked]);
  assert.equal(store.readQuadrantEvents(blocked.qu, 20)[0].eventType, 'blocked_added');
  store.close();

  const reopened = createHistoryStore({ dataDir });
  assert.deepEqual(reopened.readBlockedEntries(), [blocked]);
  assert.equal(reopened.readQuadrantEvents(blocked.qu, 20).length, 1);
  reopened.close();
});

test('migrates legacy blocked state once and never resurrects it after a clear', () => {
  const dataDir = makeTempDir();
  const entry = {
    id: 'blocked-migrated-one',
    qu: 'QU9000000902',
    ptl: 'PTL022A',
    reason: 'missing_items',
    createdAt: '2026-07-11T07:10:00.000Z',
  };
  const store = createHistoryStore({ dataDir });
  assert.deepEqual(store.migrateBlockedEntries([entry], {
    migrationKey: 'blocked-json-v1',
    sourceFile: 'blocked.json',
    sourceHash: 'legacy-blocked-hash',
    migratedAt: '2026-07-11T07:11:00.000Z',
  }), { alreadyMigrated: false, count: 1 });
  store.replaceBlockedEntries([], [{
    eventId: 'blocked-cleared-one',
    qu: entry.qu,
    eventType: 'blocked_closed_manual',
    source: 'blocked',
    observedAt: '2026-07-11T07:12:00.000Z',
    ptl: entry.ptl,
  }]);
  assert.deepEqual(store.migrateBlockedEntries([entry], {
    migrationKey: 'blocked-json-v1',
    sourceFile: 'blocked.json',
    sourceHash: 'legacy-blocked-hash',
    migratedAt: '2026-07-11T07:13:00.000Z',
  }), { alreadyMigrated: true, count: 0 });
  assert.deepEqual(store.readBlockedEntries(), []);
  store.close();
});

test('deduplicates quadrant events and rejects copied authorization material', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });
  const event = {
    eventId: 'quadrant-event-one',
    qu: 'QU9000000903',
    eventType: 'pk_baseline_observed',
    source: 'runner_pk',
    observedAt: '2026-07-11T07:20:00.000Z',
    pk: 'PK031',
    payload: { phase: 'PICKING_IN_PROGRESS' },
  };
  assert.equal(store.appendQuadrantEvents([event]), 1);
  assert.equal(store.appendQuadrantEvents([event]), 0);
  assert.throws(() => store.appendQuadrantEvents([{
    ...event,
    eventId: 'quadrant-secret-event',
    payload: { authorization: 'Bearer copied.secret.value' },
  }]), /sensitive/i);
  assert.equal(store.readQuadrantEvents(event.qu, 20).length, 1);
  store.close();
});

test('keeps a confirmed RFID to POZ mapping until an explicit replacement', () => {
  const dataDir = makeTempDir();
  const store = createHistoryStore({ dataDir });
  const first = store.confirmSorterMapping({
    rfid: '000123456789',
    poz: 'POZ4946',
    confirmedAt: '2026-07-11T07:30:00.000Z',
    confirmedBy: 'dispatcher',
    source: 'manual_confirmation',
  });
  assert.equal(first.created, true);
  assert.equal(first.mapping.poz, 'POZ4946');
  assert.throws(() => store.confirmSorterMapping({
    rfid: '000123456789',
    poz: 'POZ1916',
    confirmedAt: '2026-07-11T07:31:00.000Z',
    confirmedBy: 'dispatcher',
    source: 'manual_confirmation',
  }), /mapping conflict/i);
  assert.equal(store.readSorterMappingByRfid('000123456789').poz, 'POZ4946');
  assert.throws(() => store.confirmSorterMapping({
    rfid: 'ENCRYPTED-BARCODE',
    poz: 'POZ4946',
  }), /numeric chip value/);
  assert.throws(() => store.confirmSorterMapping({
    rfid: '000123456780',
    poz: 'PRZ4946',
  }), /POZ####/);
  assert.throws(() => store.confirmSorterMapping({
    rfid: '000123456780',
    poz: 'POZ4946',
  }), /mapping conflict/i);
  assert.throws(() => store.confirmSorterMapping({
    rfid: '000123456780',
    poz: 'POZ1916',
    name: 'Bearer copied.secret.value',
  }), /sensitive material/i);
  store.close();

  const protectedStore = createHistoryStore({
    dataDir: makeTempDir(),
    sensitiveValues: ['network-access-key-123456', 'network"access\\key-654321'],
  });
  assert.throws(() => protectedStore.confirmSorterMapping({
    rfid: '000123456781',
    poz: 'POZ1916',
    name: 'network-access-key-123456',
  }), /sensitive material/i);
  assert.throws(() => protectedStore.confirmSorterMapping({
    rfid: '000123456782',
    poz: 'POZ1917',
    name: 'network"access\\key-654321',
  }), /sensitive material/i);
  protectedStore.close();
});

test('restores exported quadrant lifecycle and sorter mappings transactionally', () => {
  const source = createHistoryStore({ dataDir: makeTempDir() });
  source.confirmSorterMapping({
    rfid: '000000004946', poz: 'POZ4946', confirmedBy: 'dispatcher', source: 'manual_confirmation',
  });
  source.appendQuadrantEvents([{
    eventId: 'backup-event-one', qu: 'QU9000004946', eventType: 'issued_to_sorter',
    source: 'assignment', observedAt: '2026-07-11T10:00:00.000Z',
    rfid: '000000004946', poz: 'POZ4946', payload: {},
  }]);
  const backup = {
    quadrantEvents: source.readAllQuadrantEvents(),
    sorterMappings: source.readSorterMappings(),
  };
  source.close();

  const restored = createHistoryStore({ dataDir: makeTempDir() });
  const result = restored.importOperationalBackup(backup);
  assert.equal(result.eventCount, 1);
  assert.equal(result.mappingCount, 1);
  assert.equal(restored.readQuadrantEvents('QU9000004946', 10)[0].eventId, 'backup-event-one');
  assert.equal(restored.readSorterMappingByRfid('000000004946').poz, 'POZ4946');
  assert.deepEqual(restored.importOperationalBackup(backup), { eventCount: 0, mappingCount: 1 });
  restored.close();
});
