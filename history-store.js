const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const HISTORY_STREAM_FILES = Object.freeze({
  history_blocked: 'history_blocked.json',
  history_ptl: 'history_ptl.json',
  history_checks: 'history_checks.json',
  history_sessions: 'history_sessions.json',
  history_snapshots: 'history_snapshots.json',
  history_notes: 'history_notes.json',
});

const HISTORY_STREAMS = Object.freeze(Object.keys(HISTORY_STREAM_FILES));
const HISTORY_STREAM_SET = new Set(HISTORY_STREAMS);

function historyRecordSearchText(record) {
  return [
    record?.ptl,
    record?.qu,
    record?.msd,
    record?.status,
    record?.result,
    record?.event,
    record?.reason,
    record?.error,
    record?.message,
    record?.apiMessage,
    record?.text,
    record?.note,
    record?.author,
    record?.target,
    record?.refId,
    record?.sorterPrz,
    record?.orderId,
    record?.action,
    record?.physicalPtl,
    record?.missingQty,
    record?.completedBy,
    record?.issueBy,
    record?.issueReason,
    record?.previousQu,
    ...(Array.isArray(record?.users) ? record.users : []),
    ...(Array.isArray(record?.previousUsers) ? record.previousUsers : []),
  ].filter(Boolean).join(' ');
}

function historyRecordUserText(record) {
  return [
    ...(Array.isArray(record?.users) ? record.users : []),
    record?.completedBy,
    record?.issueBy,
    record?.author,
  ].filter(Boolean).join(' ');
}

function normalizePageInteger(value, fallback, max, minimum = 0) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback;
  return Math.min(parsed, max);
}

function normalizeDateFilter(value) {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? new Date(time).toISOString() : '';
}

function isHistoryStream(value) {
  return HISTORY_STREAM_SET.has(String(value || ''));
}

function makeTimestamp(record) {
  return String(
    record?.timestamp
    || record?.createdAt
    || record?.detectedAt
    || record?.becameEmptyAt
    || ''
  );
}

function makeRecordId(stream, record, payload) {
  const explicit = String(record?.id || '').trim();
  if (explicit) return explicit;
  const digest = crypto.createHash('sha256').update(payload).digest('hex');
  return `${stream}_${digest}`;
}

function makeIndexedRecord(stream, record) {
  const payload = JSON.stringify(record ?? null);
  return {
    stream,
    recordId: makeRecordId(stream, record, payload),
    timestamp: makeTimestamp(record),
    ptl: String(record?.ptl || record?.current?.ptl || record?.previous?.ptl || '').toUpperCase(),
    qu: String(record?.qu || record?.current?.qu || record?.previous?.qu || '').toUpperCase(),
    status: String(record?.status || record?.result || record?.event || record?.action || '').toUpperCase(),
    payload,
  };
}

function makeParkingComparable(record) {
  if (!record || typeof record !== 'object') return record;
  const comparable = { ...record };
  delete comparable.observedAt;
  delete comparable.importedAt;
  delete comparable.sourceSnapshotId;
  delete comparable.sourceUpdatedAt;
  return comparable;
}

function parkingChangedFields(previous, current) {
  if (!previous) return Object.keys(current || {}).sort();
  const ignored = new Set(['observedAt', 'importedAt', 'sourceSnapshotId', 'sourceUpdatedAt']);
  const keys = new Set([...Object.keys(previous || {}), ...Object.keys(current || {})]);
  return Array.from(keys)
    .filter(key => !ignored.has(key) && JSON.stringify(previous?.[key]) !== JSON.stringify(current?.[key]))
    .sort();
}

function makeParkingEventId(snapshotId, sourceKey, eventType, payload) {
  return crypto.createHash('sha256')
    .update(`${snapshotId}\n${sourceKey}\n${eventType}\n${payload}`)
    .digest('hex');
}

const LIFECYCLE_SECRET_PATTERN = /Bearer\s+|authorization|access[_-]?token|refresh[_-]?token|x-qulista-access-key|access[_-]?key\s*[:=]|cookie|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/i;
const HISTORY_SECRET_PATTERN = /Bearer\s+[A-Za-z0-9._~+\/-]{8,}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"(?:authorization|access[_-]?token|refresh[_-]?token|x-qulista-access-key|cookie)"\s*:|(?:x-qulista-access-key|access[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9._~+\/-]{8,}/i;
const MAX_HISTORY_PAYLOAD_BYTES = 128 * 1024;

function historyRecordSafetyIssue(record, protectedValues = []) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'must be an object';
  let payload;
  try {
    payload = JSON.stringify(record);
  } catch {
    return 'cannot be serialized';
  }
  return historyPayloadSafetyIssue(payload, protectedValues);
}

function historyPayloadSafetyIssue(payload, protectedValues = []) {
  const text = String(payload || '');
  if (Buffer.byteLength(text, 'utf8') > MAX_HISTORY_PAYLOAD_BYTES) return 'is too large';
  if (HISTORY_SECRET_PATTERN.test(text)) return 'contains sensitive material';
  if (protectedValues.some(value => value && text.includes(value))) return 'contains sensitive material';
  return '';
}

function makeHistoryRecordError(issue) {
  const error = new Error(`History record ${issue}`);
  error.code = 'ERR_INVALID_HISTORY_RECORD';
  error.statusCode = 400;
  return error;
}

function normalizeLifecycleCode(value, maxLength = 64) {
  return String(value || '').trim().toUpperCase().slice(0, maxLength);
}

function normalizeLifecycleTime(value) {
  const text = String(value || '').trim();
  return Number.isFinite(Date.parse(text)) ? new Date(text).toISOString() : '';
}

function makeQuadrantEventRecord(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new Error('Quadrant event must be an object');
  }
  const qu = normalizeLifecycleCode(event.qu);
  const eventType = String(event.eventType || '').trim().toLowerCase();
  const source = String(event.source || '').trim().toLowerCase();
  const observedAt = normalizeLifecycleTime(event.observedAt || event.occurredAt);
  if (!/^QU[A-Z0-9-]{4,61}$/.test(qu)) throw new Error('Quadrant event has an invalid QU');
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(eventType)) throw new Error('Quadrant event has an invalid type');
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(source)) throw new Error('Quadrant event has an invalid source');
  if (!observedAt) throw new Error('Quadrant event has an invalid observed time');

  const payload = JSON.stringify(event.payload && typeof event.payload === 'object' ? event.payload : {});
  if (payload.length > 64 * 1024) throw new Error('Quadrant event payload is too large');
  if (LIFECYCLE_SECRET_PATTERN.test(payload)) throw new Error('Quadrant event contains sensitive material');
  const actors = Array.isArray(event.actors)
    ? event.actors.map(value => normalizeLifecycleCode(value)).filter(Boolean).slice(0, 50)
    : [];
  const sourceKey = String(event.sourceKey || '').trim().slice(0, 160);
  const rfid = normalizeLifecycleCode(event.rfid, 128).replace(/\s+/g, '');
  const poz = normalizeLifecycleCode(event.poz).replace(/\s+/g, '');
  if (rfid && !/^\d{4,32}$/.test(rfid)) throw new Error('Quadrant event has an invalid RFID');
  if (poz && !/^POZ\d{4}$/.test(poz)) throw new Error('Quadrant event has an invalid POZ');
  if (LIFECYCLE_SECRET_PATTERN.test(JSON.stringify({ sourceKey, rfid, poz, actors }))) {
    throw new Error('Quadrant event contains sensitive material');
  }
  const eventId = String(event.eventId || '').trim() || crypto.createHash('sha256')
    .update(`${qu}\n${eventType}\n${source}\n${observedAt}\n${payload}`)
    .digest('hex');
  if (eventId.length > 160) throw new Error('Quadrant event id is too long');

  return {
    eventId,
    qu,
    sourceKey,
    eventType,
    source,
    occurredAt: normalizeLifecycleTime(event.occurredAt || event.sourceAt),
    observedAt,
    intervalStartedAt: normalizeLifecycleTime(event.intervalStartedAt),
    timePrecision: String(event.timePrecision || 'observed').trim().toLowerCase().slice(0, 24),
    centerCode: normalizeLifecycleCode(event.centerCode),
    pk: normalizeLifecycleCode(event.pk),
    ptl: normalizeLifecycleCode(event.ptl),
    rfid,
    poz,
    actorsJson: JSON.stringify(actors),
    msd: normalizeLifecycleTime(event.msd),
    payload,
  };
}

function makeBlockedRow(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('Blocked entry must be an object');
  }
  const id = String(entry.id || '').trim().slice(0, 160);
  const qu = normalizeLifecycleCode(entry.qu);
  if (!id) throw new Error('Blocked entry requires id');
  if (!/^QU[A-Z0-9-]{4,61}$/.test(qu)) throw new Error('Blocked entry has an invalid QU');
  const payload = JSON.stringify(entry);
  if (payload.length > 64 * 1024) throw new Error('Blocked entry payload is too large');
  if (LIFECYCLE_SECRET_PATTERN.test(payload)) throw new Error('Blocked entry contains sensitive material');
  return {
    id,
    qu,
    assignedPtl: normalizeLifecycleCode(entry.ptl),
    physicalPtl: normalizeLifecycleCode(entry.physicalPtl),
    reason: String(entry.reason || '').trim().toLowerCase().slice(0, 64),
    readyForResort: entry.readyForResort ? 1 : 0,
    createdAt: normalizeLifecycleTime(entry.createdAt) || new Date().toISOString(),
    updatedAt: normalizeLifecycleTime(entry.updatedAt) || new Date().toISOString(),
    payload,
  };
}

function createHistoryStore({ dataDir, logger = () => {}, sensitiveValues = [] }) {
  if (!dataDir) throw new Error('History store requires a data directory');
  fs.mkdirSync(dataDir, { recursive: true });
  const protectedValues = (Array.isArray(sensitiveValues) ? sensitiveValues : [])
    .map(value => String(value || '').trim())
    .filter(value => value.length >= 8);
  const protectedPayloadValues = Array.from(new Set(protectedValues.flatMap(value => [
    value,
    JSON.stringify(value).slice(1, -1),
  ])));

  function assertHistoryRecordSafe(record) {
    const issue = historyRecordSafetyIssue(record, protectedPayloadValues);
    if (issue) throw makeHistoryRecordError(issue);
  }

  const databasePath = path.join(dataDir, 'qulista.db');
  const database = new Database(databasePath, {
    timeout: 5000,
  });

  database.pragma('journal_mode = WAL');
  database.pragma('synchronous = NORMAL');
  database.pragma('busy_timeout = 5000');
  database.pragma('foreign_keys = ON');
  database.function('qulista_upper', { deterministic: true }, value => String(value || '').toUpperCase());
  database.function('qulista_history_search_text', { deterministic: true }, payload => {
    try {
      return historyRecordSearchText(JSON.parse(String(payload || '')));
    } catch {
      return '';
    }
  });
  database.function('qulista_history_user_text', { deterministic: true }, payload => {
    try {
      return historyRecordUserText(JSON.parse(String(payload || '')));
    } catch {
      return '';
    }
  });
  database.exec(`
    CREATE TABLE IF NOT EXISTS history_records (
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

    CREATE INDEX IF NOT EXISTS idx_history_stream_sequence
      ON history_records(stream, sequence DESC);
    CREATE INDEX IF NOT EXISTS idx_history_stream_timestamp
      ON history_records(stream, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_history_stream_ptl
      ON history_records(stream, ptl);
    CREATE INDEX IF NOT EXISTS idx_history_stream_qu
      ON history_records(stream, qu);

    CREATE TABLE IF NOT EXISTS history_migrations (
      stream TEXT PRIMARY KEY,
      source_file TEXT NOT NULL,
      source_sha256 TEXT NOT NULL,
      source_count INTEGER NOT NULL,
      imported_count INTEGER NOT NULL,
      migrated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS parking_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_name TEXT NOT NULL DEFAULT '',
      source_hash TEXT NOT NULL DEFAULT '',
      observed_at TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL,
      complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
      page_count INTEGER NOT NULL,
      raw_record_count INTEGER NOT NULL,
      record_count INTEGER NOT NULL,
      filter_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_parking_snapshots_observed_at
      ON parking_snapshots(observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_parking_snapshots_source
      ON parking_snapshots(source, observed_at DESC);

    CREATE TABLE IF NOT EXISTS parking_current (
      source_key TEXT PRIMARY KEY,
      snapshot_id TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      source_updated_at TEXT NOT NULL DEFAULT '',
      parking_id TEXT NOT NULL DEFAULT '',
      qu TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      ready_for_queue INTEGER NOT NULL CHECK (ready_for_queue IN (0, 1)),
      payload TEXT NOT NULL,
      FOREIGN KEY(snapshot_id) REFERENCES parking_snapshots(snapshot_id)
    );

    CREATE INDEX IF NOT EXISTS idx_parking_current_qu
      ON parking_current(qu);
    CREATE INDEX IF NOT EXISTS idx_parking_current_ready
      ON parking_current(ready_for_queue, observed_at DESC);

    CREATE TABLE IF NOT EXISTS parking_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      snapshot_id TEXT NOT NULL,
      source TEXT NOT NULL,
      source_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      source_updated_at TEXT NOT NULL DEFAULT '',
      changed_fields TEXT NOT NULL DEFAULT '[]',
      payload TEXT NOT NULL,
      FOREIGN KEY(snapshot_id) REFERENCES parking_snapshots(snapshot_id)
    );

    CREATE INDEX IF NOT EXISTS idx_parking_events_source_key
      ON parking_events(source_key, sequence DESC);
    CREATE INDEX IF NOT EXISTS idx_parking_events_observed_at
      ON parking_events(observed_at DESC);

    CREATE TABLE IF NOT EXISTS parking_imports (
      source_hash TEXT PRIMARY KEY,
      source_name TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      snapshot_count INTEGER NOT NULL,
      complete_snapshot_count INTEGER NOT NULL,
      event_count INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocked_quadrants (
      id TEXT PRIMARY KEY,
      qu TEXT NOT NULL,
      assigned_ptl TEXT NOT NULL DEFAULT '',
      physical_ptl TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      ready_for_resort INTEGER NOT NULL CHECK (ready_for_resort IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_blocked_quadrants_qu
      ON blocked_quadrants(qu);
    CREATE INDEX IF NOT EXISTS idx_blocked_quadrants_ptl
      ON blocked_quadrants(assigned_ptl, physical_ptl);

    CREATE TABLE IF NOT EXISTS quadrant_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      qu TEXT NOT NULL,
      source_key TEXT NOT NULL DEFAULT '',
      event_type TEXT NOT NULL,
      source TEXT NOT NULL,
      occurred_at TEXT NOT NULL DEFAULT '',
      observed_at TEXT NOT NULL,
      interval_started_at TEXT NOT NULL DEFAULT '',
      time_precision TEXT NOT NULL DEFAULT 'observed',
      center_code TEXT NOT NULL DEFAULT '',
      pk TEXT NOT NULL DEFAULT '',
      ptl TEXT NOT NULL DEFAULT '',
      rfid TEXT NOT NULL DEFAULT '',
      poz TEXT NOT NULL DEFAULT '',
      actors_json TEXT NOT NULL DEFAULT '[]',
      msd TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_quadrant_events_qu_sequence
      ON quadrant_events(qu, sequence DESC);
    CREATE INDEX IF NOT EXISTS idx_quadrant_events_observed_at
      ON quadrant_events(observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_quadrant_events_pk
      ON quadrant_events(pk);
    CREATE INDEX IF NOT EXISTS idx_quadrant_events_ptl
      ON quadrant_events(ptl);
    CREATE INDEX IF NOT EXISTS idx_quadrant_events_actor
      ON quadrant_events(poz, rfid);

    CREATE TABLE IF NOT EXISTS sorter_mappings (
      rfid TEXT PRIMARY KEY,
      poz TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      confirmed_at TEXT NOT NULL,
      confirmed_by TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual_confirmation',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sorter_mappings_poz
      ON sorter_mappings(poz);

    CREATE TABLE IF NOT EXISTS operational_migrations (
      migration_key TEXT PRIMARY KEY,
      source_file TEXT NOT NULL DEFAULT '',
      source_hash TEXT NOT NULL DEFAULT '',
      source_count INTEGER NOT NULL DEFAULT 0,
      migrated_at TEXT NOT NULL
    );
  `);

  const insertStatement = database.prepare(`
    INSERT OR IGNORE INTO history_records (
      stream, record_id, timestamp, ptl, qu, status, payload
    ) VALUES (
      @stream, @recordId, @timestamp, @ptl, @qu, @status, @payload
    )
  `);
  const countStatement = database.prepare(
    'SELECT COUNT(*) AS count FROM history_records WHERE stream = ?'
  );
  const readStatement = database.prepare(
    'SELECT payload FROM history_records WHERE stream = ? ORDER BY sequence ASC'
  );
  const migrationStatement = database.prepare(
    'SELECT source_sha256 AS sourceSha256 FROM history_migrations WHERE stream = ?'
  );
  const upsertMigrationStatement = database.prepare(`
    INSERT INTO history_migrations (
      stream, source_file, source_sha256, source_count, imported_count, migrated_at
    ) VALUES (
      @stream, @sourceFile, @sourceSha256, @sourceCount, @importedCount, @migratedAt
    )
    ON CONFLICT(stream) DO UPDATE SET
      source_file = excluded.source_file,
      source_sha256 = excluded.source_sha256,
      source_count = excluded.source_count,
      imported_count = excluded.imported_count,
      migrated_at = excluded.migrated_at
  `);
  const insertParkingSnapshotStatement = database.prepare(`
    INSERT OR IGNORE INTO parking_snapshots (
      snapshot_id, source, source_name, source_hash, observed_at, started_at,
      imported_at, complete, page_count, raw_record_count, record_count, filter_json
    ) VALUES (
      @snapshotId, @source, @sourceName, @sourceHash, @observedAt, @startedAt,
      @importedAt, @complete, @pageCount, @rawRecordCount, @recordCount, @filterJson
    )
  `);
  const insertParkingEventStatement = database.prepare(`
    INSERT OR IGNORE INTO parking_events (
      event_id, snapshot_id, source, source_key, event_type, observed_at,
      source_updated_at, changed_fields, payload
    ) VALUES (
      @eventId, @snapshotId, @source, @sourceKey, @eventType, @observedAt,
      @sourceUpdatedAt, @changedFields, @payload
    )
  `);
  const upsertParkingCurrentStatement = database.prepare(`
    INSERT INTO parking_current (
      source_key, snapshot_id, observed_at, source_updated_at, parking_id,
      qu, status, ready_for_queue, payload
    ) VALUES (
      @sourceKey, @snapshotId, @observedAt, @sourceUpdatedAt, @parkingId,
      @qu, @status, @readyForQueue, @payload
    )
    ON CONFLICT(source_key) DO UPDATE SET
      snapshot_id = excluded.snapshot_id,
      observed_at = excluded.observed_at,
      source_updated_at = excluded.source_updated_at,
      parking_id = excluded.parking_id,
      qu = excluded.qu,
      status = excluded.status,
      ready_for_queue = excluded.ready_for_queue,
      payload = excluded.payload
  `);
  const selectParkingCurrentStatement = database.prepare(
    'SELECT source_key AS sourceKey, payload FROM parking_current ORDER BY qu, parking_id'
  );
  const deleteParkingCurrentStatement = database.prepare(
    'DELETE FROM parking_current WHERE source_key = ?'
  );
  const selectParkingEventsStatement = database.prepare(`
    SELECT payload, event_type AS eventType, observed_at AS observedAt,
           source, source_key AS sourceKey, changed_fields AS changedFields
    FROM parking_events
    ORDER BY sequence DESC
    LIMIT ?
  `);
  const selectParkingSnapshotsStatement = database.prepare(`
    SELECT snapshot_id AS snapshotId, source, source_name AS sourceName,
           observed_at AS observedAt, started_at AS startedAt, complete,
           page_count AS pageCount, raw_record_count AS rawRecordCount,
           record_count AS recordCount, filter_json AS filterJson
    FROM parking_snapshots
    ORDER BY observed_at DESC
    LIMIT ?
  `);
  const selectLatestParkingSnapshotStatement = database.prepare(`
    SELECT snapshot_id AS snapshotId, source, source_name AS sourceName,
           observed_at AS observedAt, started_at AS startedAt, complete,
           page_count AS pageCount, raw_record_count AS rawRecordCount,
           record_count AS recordCount, filter_json AS filterJson
    FROM parking_snapshots
    WHERE source = ?
    ORDER BY observed_at DESC
    LIMIT 1
  `);
  const selectParkingImportStatement = database.prepare(
    'SELECT source_hash AS sourceHash FROM parking_imports WHERE source_hash = ?'
  );
  const insertParkingImportStatement = database.prepare(`
    INSERT INTO parking_imports (
      source_hash, source_name, imported_at, snapshot_count,
      complete_snapshot_count, event_count
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const deleteBlockedEntriesStatement = database.prepare('DELETE FROM blocked_quadrants');
  const insertBlockedEntryStatement = database.prepare(`
    INSERT INTO blocked_quadrants (
      id, qu, assigned_ptl, physical_ptl, reason, ready_for_resort,
      created_at, updated_at, payload
    ) VALUES (
      @id, @qu, @assignedPtl, @physicalPtl, @reason, @readyForResort,
      @createdAt, @updatedAt, @payload
    )
  `);
  const selectBlockedEntriesStatement = database.prepare(
    'SELECT payload FROM blocked_quadrants ORDER BY created_at ASC, id ASC'
  );
  const insertQuadrantEventStatement = database.prepare(`
    INSERT OR IGNORE INTO quadrant_events (
      event_id, qu, source_key, event_type, source, occurred_at, observed_at,
      interval_started_at, time_precision, center_code, pk, ptl, rfid, poz,
      actors_json, msd, payload
    ) VALUES (
      @eventId, @qu, @sourceKey, @eventType, @source, @occurredAt, @observedAt,
      @intervalStartedAt, @timePrecision, @centerCode, @pk, @ptl, @rfid, @poz,
      @actorsJson, @msd, @payload
    )
  `);
  const selectQuadrantEventsStatement = database.prepare(`
    SELECT sequence, event_id AS eventId, qu, source_key AS sourceKey,
           event_type AS eventType, source, occurred_at AS occurredAt,
           observed_at AS observedAt, interval_started_at AS intervalStartedAt,
           time_precision AS timePrecision, center_code AS centerCode,
           pk, ptl, rfid, poz, actors_json AS actorsJson, msd, payload
    FROM quadrant_events
    WHERE qu = ?
    ORDER BY sequence DESC
    LIMIT ?
  `);
  const selectAllQuadrantEventsStatement = database.prepare(`
    SELECT sequence, event_id AS eventId, qu, source_key AS sourceKey,
           event_type AS eventType, source, occurred_at AS occurredAt,
           observed_at AS observedAt, interval_started_at AS intervalStartedAt,
           time_precision AS timePrecision, center_code AS centerCode,
           pk, ptl, rfid, poz, actors_json AS actorsJson, msd, payload
    FROM quadrant_events
    ORDER BY sequence ASC
  `);
  const searchQuadrantsStatement = database.prepare(`
    SELECT qu, MAX(observed_at) AS lastObservedAt
    FROM (
      SELECT qu, observed_at FROM quadrant_events WHERE qu LIKE ?
      UNION ALL
      SELECT qu, updated_at AS observed_at FROM blocked_quadrants WHERE qu LIKE ?
    )
    GROUP BY qu
    ORDER BY lastObservedAt DESC, qu ASC
    LIMIT ?
  `);
  const selectOperationalMigrationStatement = database.prepare(
    'SELECT migration_key AS migrationKey FROM operational_migrations WHERE migration_key = ?'
  );
  const insertOperationalMigrationStatement = database.prepare(`
    INSERT INTO operational_migrations (
      migration_key, source_file, source_hash, source_count, migrated_at
    ) VALUES (?, ?, ?, ?, ?)
  `);

  function removePersistedSensitiveHistory() {
    const migrationKey = 'history-sensitive-cleanup-v1';
    if (selectOperationalMigrationStatement.get(migrationKey)) return 0;
    const selectRows = database.prepare('SELECT sequence, payload FROM history_records ORDER BY sequence ASC');
    const deleteRow = database.prepare('DELETE FROM history_records WHERE sequence = ?');
    const cleanup = database.transaction(() => {
      let removed = 0;
      for (const row of selectRows.all()) {
        if (!historyPayloadSafetyIssue(row.payload, protectedPayloadValues)) continue;
        removed += Number(deleteRow.run(row.sequence).changes || 0);
      }
      insertOperationalMigrationStatement.run(
        migrationKey,
        'history_records',
        '',
        removed,
        new Date().toISOString(),
      );
      return removed;
    });
    const removed = cleanup();
    if (removed) logger('warn', 'history_sensitive_records_removed', { count: removed });
    return removed;
  }
  const selectSorterMappingByRfidStatement = database.prepare(`
    SELECT rfid, poz, name, confirmed_at AS confirmedAt, confirmed_by AS confirmedBy,
           source, created_at AS createdAt, updated_at AS updatedAt
    FROM sorter_mappings WHERE rfid = ?
  `);
  const selectSorterMappingByPozStatement = database.prepare(`
    SELECT rfid, poz, name, confirmed_at AS confirmedAt, confirmed_by AS confirmedBy,
           source, created_at AS createdAt, updated_at AS updatedAt
    FROM sorter_mappings
    WHERE poz = ?
  `);
  const selectSorterMappingsStatement = database.prepare(`
    SELECT rfid, poz, name, confirmed_at AS confirmedAt, confirmed_by AS confirmedBy,
           source, created_at AS createdAt, updated_at AS updatedAt
    FROM sorter_mappings ORDER BY poz ASC, rfid ASC
  `);
  const insertSorterMappingStatement = database.prepare(`
    INSERT INTO sorter_mappings (
      rfid, poz, name, confirmed_at, confirmed_by, source, created_at, updated_at
    ) VALUES (
      @rfid, @poz, @name, @confirmedAt, @confirmedBy, @source, @createdAt, @updatedAt
    )
  `);
  const updateSorterMappingStatement = database.prepare(`
    UPDATE sorter_mappings SET
      name = @name,
      confirmed_at = @confirmedAt,
      confirmed_by = @confirmedBy,
      source = @source,
      updated_at = @updatedAt
    WHERE rfid = @rfid AND poz = @poz
  `);

  const insertRecords = database.transaction((stream, records) => {
    let inserted = 0;
    for (const record of records) {
      assertHistoryRecordSafe(record);
      inserted += Number(insertStatement.run(makeIndexedRecord(stream, record)).changes || 0);
    }
    return inserted;
  });

  const migrateRecords = database.transaction((sources, migratedAt) => {
    const results = [];
    for (const source of sources) {
      const beforeCount = Number(countStatement.get(source.stream).count || 0);
      let inserted = 0;
      for (const record of source.records) {
        assertHistoryRecordSafe(record);
        inserted += Number(insertStatement.run(makeIndexedRecord(source.stream, record)).changes || 0);
      }
      upsertMigrationStatement.run({
        stream: source.stream,
        sourceFile: source.fileName,
        sourceSha256: source.sha256,
        sourceCount: source.sourceCount,
        importedCount: inserted,
        migratedAt,
      });
      const totalCount = Number(countStatement.get(source.stream).count || 0);
      if (totalCount !== beforeCount + inserted) {
        throw new Error(`History migration count mismatch for ${source.fileName}`);
      }
      results.push({
        stream: source.stream,
        sourceCount: source.sourceCount,
        importedCount: inserted,
        totalCount,
        rejectedCount: source.rejectedCount,
      });
    }
    return results;
  });

  function readParkingPayload(payload, context) {
    try {
      return JSON.parse(payload);
    } catch (error) {
      logger('error', 'parking_sqlite_payload_invalid', { context, message: error.message });
      return null;
    }
  }

  function insertParkingSnapshot(snapshot, sourceName = '', sourceHash = '') {
    const importedAt = new Date().toISOString();
    return Number(insertParkingSnapshotStatement.run({
      snapshotId: snapshot.snapshotId,
      source: snapshot.source,
      sourceName,
      sourceHash,
      observedAt: snapshot.observedAt,
      startedAt: snapshot.startedAt || snapshot.observedAt,
      importedAt,
      complete: snapshot.complete ? 1 : 0,
      pageCount: Number(snapshot.pageCount || 0),
      rawRecordCount: Number(snapshot.rawRecordCount || 0),
      recordCount: Array.isArray(snapshot.records) ? snapshot.records.length : 0,
      filterJson: JSON.stringify(snapshot.filter || {}),
    }).changes || 0);
  }

  function insertParkingEvent(snapshot, record, eventType, changedFields) {
    const payload = JSON.stringify(record);
    return Number(insertParkingEventStatement.run({
      eventId: makeParkingEventId(snapshot.snapshotId, record.sourceKey, eventType, payload),
      snapshotId: snapshot.snapshotId,
      source: snapshot.source,
      sourceKey: record.sourceKey,
      eventType,
      observedAt: snapshot.observedAt,
      sourceUpdatedAt: String(record.sourceUpdatedAt || ''),
      changedFields: JSON.stringify(changedFields || []),
      payload,
    }).changes || 0);
  }

  const applyLiveParkingSnapshotTransaction = database.transaction(snapshot => {
    if (!snapshot || snapshot.source !== 'live_runner' || !snapshot.complete) {
      throw new Error('Live parking snapshot must be complete');
    }
    if (!snapshot.snapshotId || !snapshot.observedAt || !Array.isArray(snapshot.records)) {
      throw new Error('Live parking snapshot is invalid');
    }
    if (!insertParkingSnapshot(snapshot)) {
      return { replayed: true, eventCount: 0, currentCount: Number(database.prepare('SELECT COUNT(*) AS count FROM parking_current').get().count || 0) };
    }

    const previousByKey = new Map();
    for (const row of selectParkingCurrentStatement.all()) {
      const payload = readParkingPayload(row.payload, 'current');
      if (payload) previousByKey.set(row.sourceKey, payload);
    }

    const seen = new Set();
    let eventCount = 0;
    for (const input of snapshot.records) {
      if (!input || !input.sourceKey) continue;
      const record = { ...input, sourceSnapshotId: snapshot.snapshotId, observedAt: snapshot.observedAt, sourceActive: true };
      const previous = previousByKey.get(record.sourceKey) || null;
      const changedFields = parkingChangedFields(previous, record);
      if (!previous || JSON.stringify(makeParkingComparable(previous)) !== JSON.stringify(makeParkingComparable(record))) {
        eventCount += insertParkingEvent(snapshot, record, previous ? 'changed' : 'appeared', changedFields);
      }
      const payload = JSON.stringify(record);
      upsertParkingCurrentStatement.run({
        sourceKey: record.sourceKey,
        snapshotId: snapshot.snapshotId,
        observedAt: snapshot.observedAt,
        sourceUpdatedAt: String(record.sourceUpdatedAt || ''),
        parkingId: String(record.sourceParkingId || record.pc || ''),
        qu: String(record.qu || ''),
        status: String(record.status || ''),
        readyForQueue: record.readyForQueue ? 1 : 0,
        payload,
      });
      seen.add(record.sourceKey);
    }

    for (const [sourceKey, previous] of previousByKey) {
      if (seen.has(sourceKey)) continue;
      const absent = {
        ...previous,
        sourceSnapshotId: snapshot.snapshotId,
        observedAt: snapshot.observedAt,
        sourceActive: false,
        readyForQueue: false,
      };
      eventCount += insertParkingEvent(snapshot, absent, 'disappeared', ['sourceActive', 'readyForQueue']);
      deleteParkingCurrentStatement.run(sourceKey);
    }

    return { replayed: false, eventCount, currentCount: seen.size };
  });

  const importHistoricalParkingTransaction = database.transaction(imported => {
    if (selectParkingImportStatement.get(imported.fileHash)) {
      return { alreadyImported: true, snapshotCount: 0, completeSnapshotCount: 0, eventCount: 0 };
    }
    const previousByKey = new Map();
    let snapshotCount = 0;
    let completeSnapshotCount = 0;
    let eventCount = 0;

    for (const snapshot of imported.snapshots || []) {
      if (!insertParkingSnapshot(snapshot, imported.fileName, imported.fileHash)) continue;
      snapshotCount++;
      if (snapshot.complete) completeSnapshotCount++;
      for (const input of snapshot.records || []) {
        if (!input || !input.sourceKey) continue;
        const record = { ...input, sourceSnapshotId: snapshot.snapshotId, observedAt: snapshot.observedAt, sourceActive: true };
        const previous = previousByKey.get(record.sourceKey) || null;
        if (!previous || JSON.stringify(makeParkingComparable(previous)) !== JSON.stringify(makeParkingComparable(record))) {
          eventCount += insertParkingEvent(
            snapshot,
            record,
            previous ? 'historical_changed' : 'historical_observed',
            parkingChangedFields(previous, record)
          );
        }
        previousByKey.set(record.sourceKey, record);
      }
    }

    insertParkingImportStatement.run(
      imported.fileHash,
      imported.fileName || 'capture',
      new Date().toISOString(),
      snapshotCount,
      completeSnapshotCount,
      eventCount
    );
    return { alreadyImported: false, snapshotCount, completeSnapshotCount, eventCount };
  });

  const appendQuadrantEventsTransaction = database.transaction(events => {
    let inserted = 0;
    for (const event of events) {
      inserted += Number(insertQuadrantEventStatement.run(makeQuadrantEventRecord(event)).changes || 0);
    }
    return inserted;
  });

  const replaceBlockedEntriesTransaction = database.transaction((entries, events) => {
    const rows = entries.map(makeBlockedRow);
    const seenIds = new Set();
    for (const row of rows) {
      if (seenIds.has(row.id)) throw new Error('Blocked entries contain a duplicate id');
      seenIds.add(row.id);
    }
    deleteBlockedEntriesStatement.run();
    for (const row of rows) insertBlockedEntryStatement.run(row);
    let eventCount = 0;
    for (const event of events) {
      eventCount += Number(insertQuadrantEventStatement.run(makeQuadrantEventRecord(event)).changes || 0);
    }
    return { count: rows.length, eventCount };
  });

  const migrateBlockedEntriesTransaction = database.transaction((entries, options) => {
    const migrationKey = String(options.migrationKey || '').trim().slice(0, 160);
    if (!migrationKey) throw new Error('Blocked migration requires a key');
    if (selectOperationalMigrationStatement.get(migrationKey)) {
      return { alreadyMigrated: true, count: 0 };
    }
    const existingCount = Number(database.prepare('SELECT COUNT(*) AS count FROM blocked_quadrants').get().count || 0);
    let count = existingCount;
    if (existingCount === 0) {
      const rows = entries.map(makeBlockedRow);
      for (const row of rows) insertBlockedEntryStatement.run(row);
      count = rows.length;
    }
    insertOperationalMigrationStatement.run(
      migrationKey,
      String(options.sourceFile || '').slice(0, 260),
      String(options.sourceHash || '').slice(0, 128),
      Array.isArray(entries) ? entries.length : 0,
      normalizeLifecycleTime(options.migratedAt) || new Date().toISOString()
    );
    return { alreadyMigrated: false, count };
  });

  function upsertSorterMapping(input) {
    const rfid = normalizeLifecycleCode(input.rfid, 128).replace(/\s+/g, '');
    const poz = normalizeLifecycleCode(input.poz).replace(/\s+/g, '');
    if (!/^\d{4,32}$/.test(rfid)) throw new Error('RFID must be a numeric chip value');
    if (!/^POZ\d{4}$/.test(poz)) throw new Error('POZ login must have the POZ#### format');
    const confirmedAt = normalizeLifecycleTime(input.confirmedAt) || new Date().toISOString();
    const existing = selectSorterMappingByRfidStatement.get(rfid);
    if (existing && existing.poz !== poz) throw new Error('Sorter mapping conflict');
    const existingPoz = selectSorterMappingByPozStatement.get(poz);
    if (existingPoz && existingPoz.rfid !== rfid) throw new Error('Sorter mapping conflict');
    const name = String(input.name || existing?.name || '').trim().slice(0, 160);
    const confirmedBy = normalizeLifecycleCode(input.confirmedBy, 128);
    const source = String(input.source || 'manual_confirmation').trim().toLowerCase().slice(0, 64);
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(source)) throw new Error('Sorter mapping source is invalid');
    const metadata = JSON.stringify({ name, confirmedBy, source });
    if (LIFECYCLE_SECRET_PATTERN.test(metadata)
      || protectedValues.some(secret => [name, confirmedBy, source].some(value => value.includes(secret)))) {
      throw new Error('Sorter mapping contains sensitive material');
    }
    const row = {
      rfid,
      poz,
      name,
      confirmedAt,
      confirmedBy,
      source,
      createdAt: existing?.createdAt || confirmedAt,
      updatedAt: confirmedAt,
    };
    if (existing) updateSorterMappingStatement.run(row);
    else insertSorterMappingStatement.run(row);
    return { created: !existing, mapping: selectSorterMappingByRfidStatement.get(rfid) };
  }

  const confirmSorterMappingTransaction = database.transaction(upsertSorterMapping);
  const importOperationalBackupTransaction = database.transaction(input => {
    let mappingCount = 0;
    let eventCount = 0;
    for (const mapping of input.sorterMappings) {
      upsertSorterMapping({ ...mapping, source: mapping.source || 'backup_restore' });
      mappingCount++;
    }
    for (const event of input.quadrantEvents) {
      eventCount += Number(insertQuadrantEventStatement.run(makeQuadrantEventRecord(event)).changes || 0);
    }
    return { mappingCount, eventCount };
  });

  function migrateLegacyJson() {
    const sources = [];
    for (const [stream, fileName] of Object.entries(HISTORY_STREAM_FILES)) {
      const filePath = path.join(dataDir, fileName);
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf8');
      const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
      if (migrationStatement.get(stream)?.sourceSha256 === sha256) continue;

      let records;
      try {
        records = JSON.parse(raw);
      } catch (error) {
        throw new Error(`Cannot migrate ${fileName}: invalid JSON (${error.message})`);
      }
      if (!Array.isArray(records)) {
        throw new Error(`Cannot migrate ${fileName}: expected a JSON array`);
      }
      const safeRecords = records.filter(record => !historyRecordSafetyIssue(record, protectedPayloadValues));
      const rejectedCount = records.length - safeRecords.length;
      if (rejectedCount) {
        logger('warn', 'history_legacy_records_rejected', {
          stream,
          sourceFile: fileName,
          rejectedCount,
        });
      }
      sources.push({
        stream,
        fileName,
        filePath,
        raw,
        sha256,
        records: safeRecords,
        sourceCount: records.length,
        rejectedCount,
        backupRaw: rejectedCount ? `${JSON.stringify(safeRecords, null, 2)}\n` : raw,
      });
    }

    if (!sources.length) return { migrated: false, backupDir: null, streams: [] };

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupDir = path.join(dataDir, `history-json-backup-${stamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    for (const source of sources) {
      const backupPath = path.join(backupDir, source.fileName);
      if (source.backupRaw === source.raw) fs.copyFileSync(source.filePath, backupPath);
      else fs.writeFileSync(backupPath, source.backupRaw, 'utf8');
      const backupSha256 = crypto.createHash('sha256')
        .update(fs.readFileSync(backupPath))
        .digest('hex');
      const expectedBackupSha256 = crypto.createHash('sha256').update(source.backupRaw).digest('hex');
      if (backupSha256 !== expectedBackupSha256) {
        throw new Error(`History backup verification failed for ${source.fileName}`);
      }
    }

    const migratedAt = new Date().toISOString();
    const streams = migrateRecords(sources, migratedAt);
    logger('info', 'history_sqlite_migrated', {
      databasePath,
      backupDir,
      streams,
    });
    return { migrated: true, backupDir, streams };
  }

  function append(stream, records, maxRecords = null) {
    if (!isHistoryStream(stream)) throw new Error(`Unknown history stream: ${stream}`);
    const incoming = Array.isArray(records) ? records : [records];
    insertRecords(stream, incoming);

    let total = count(stream);
    if (Number.isInteger(maxRecords) && maxRecords > 0) {
      const excess = total - maxRecords;
      if (excess > 0) {
        database.prepare(`
          DELETE FROM history_records
          WHERE sequence IN (
            SELECT sequence
            FROM history_records
            WHERE stream = ?
            ORDER BY sequence ASC
            LIMIT ?
          )
        `).run(stream, excess);
        total = count(stream);
      }
    }
    return total;
  }

  function readAll(stream) {
    if (!isHistoryStream(stream)) throw new Error(`Unknown history stream: ${stream}`);
    const records = [];
    for (const row of readStatement.all(stream)) {
      try {
        records.push(JSON.parse(row.payload));
      } catch (error) {
        logger('error', 'history_sqlite_payload_invalid', {
          stream,
          message: error.message,
        });
      }
    }
    return records;
  }

  function readPage(stream, options = {}) {
    if (!isHistoryStream(stream)) throw new Error(`Unknown history stream: ${stream}`);
    const clauses = ['stream = @stream'];
    const params = {
      stream,
      limit: normalizePageInteger(options.limit, 200, 10000, 1),
      offset: normalizePageInteger(options.offset, 0, 100000),
    };
    const q = String(options.q || options.search || '').trim();
    const ptl = String(options.ptl || '').trim().toUpperCase();
    const qu = String(options.qu || '').trim().toUpperCase();
    const status = String(options.status || '').trim().toUpperCase();
    const user = String(options.user || '').trim();
    const from = normalizeDateFilter(options.from);
    const to = normalizeDateFilter(options.to);

    if (q) {
      clauses.push('instr(qulista_upper(qulista_history_search_text(payload)), @q) > 0');
      params.q = q.toUpperCase();
    }
    if (ptl) {
      clauses.push("qulista_upper(COALESCE(CAST(json_extract(payload, '$.ptl') AS TEXT), '')) = @ptl");
      params.ptl = ptl;
    }
    if (qu) {
      clauses.push("qulista_upper(COALESCE(CAST(json_extract(payload, '$.qu') AS TEXT), '')) = @qu");
      params.qu = qu;
    }
    if (status) {
      clauses.push(`qulista_upper(COALESCE(
        NULLIF(CAST(json_extract(payload, '$.status') AS TEXT), ''),
        NULLIF(CAST(json_extract(payload, '$.result') AS TEXT), ''),
        CAST(json_extract(payload, '$.event') AS TEXT),
        ''
      )) = @status`);
      params.status = status;
    }
    if (user) {
      clauses.push('instr(qulista_upper(qulista_history_user_text(payload)), @user) > 0');
      params.user = user.toUpperCase();
    }
    if (from) {
      clauses.push('(julianday(timestamp) IS NULL OR julianday(timestamp) >= julianday(@from))');
      params.from = from;
    }
    if (to) {
      clauses.push('(julianday(timestamp) IS NULL OR julianday(timestamp) <= julianday(@to))');
      params.to = to;
    }

    const statement = database.prepare(`
      SELECT payload
      FROM history_records
      WHERE ${clauses.join(' AND ')}
      ORDER BY timestamp DESC, sequence ASC
      LIMIT @limit OFFSET @offset
    `);
    const records = [];
    for (const row of statement.all(params)) {
      try {
        records.push(JSON.parse(row.payload));
      } catch (error) {
        logger('error', 'history_sqlite_payload_invalid', {
          stream,
          message: error.message,
        });
      }
    }
    return records;
  }

  function count(stream) {
    if (!isHistoryStream(stream)) throw new Error(`Unknown history stream: ${stream}`);
    return Number(countStatement.get(stream).count || 0);
  }

  function stats() {
    return Object.fromEntries(HISTORY_STREAMS.map(stream => [stream, count(stream)]));
  }

  function parseStoredJson(payload, context) {
    try {
      return JSON.parse(payload);
    } catch (error) {
      logger('error', 'operational_sqlite_payload_invalid', { context, message: error.message });
      return null;
    }
  }

  function readBlockedEntries() {
    return selectBlockedEntriesStatement.all()
      .map(row => parseStoredJson(row.payload, 'blocked_entry'))
      .filter(Boolean);
  }

  function replaceBlockedEntries(entries, events = []) {
    if (!Array.isArray(entries) || !Array.isArray(events)) {
      throw new Error('Blocked state requires entry and event arrays');
    }
    if (entries.length > 5000 || events.length > 1000) throw new Error('Blocked state exceeds the limit');
    const result = replaceBlockedEntriesTransaction(entries, events);
    logger('info', 'blocked_sqlite_replaced', result);
    return result;
  }

  function migrateBlockedEntries(entries, options = {}) {
    if (!Array.isArray(entries)) throw new Error('Blocked migration requires an array');
    const result = migrateBlockedEntriesTransaction(entries, options);
    logger('info', 'blocked_sqlite_migrated', {
      migrationKey: String(options.migrationKey || ''),
      sourceCount: entries.length,
      ...result,
    });
    return result;
  }

  function hasOperationalMigration(migrationKey) {
    return Boolean(selectOperationalMigrationStatement.get(String(migrationKey || '').trim()));
  }

  function appendQuadrantEvents(events) {
    const incoming = Array.isArray(events) ? events : [events];
    if (!incoming.length) return 0;
    if (incoming.length > 1000) throw new Error('Quadrant event batch exceeds the limit');
    const inserted = appendQuadrantEventsTransaction(incoming);
    logger('info', 'quadrant_events_appended', { incoming: incoming.length, inserted });
    return inserted;
  }

  function readQuadrantEvents(qu, limit = 500) {
    const normalizedQu = normalizeLifecycleCode(qu);
    if (!/^QU[A-Z0-9-]{4,61}$/.test(normalizedQu)) return [];
    const safeLimit = Math.max(1, Math.min(Number(limit) || 500, 5000));
    return selectQuadrantEventsStatement.all(normalizedQu, safeLimit).map(mapQuadrantEventRow);
  }

  function mapQuadrantEventRow(row) {
    return {
      ...row,
      occurredAt: row.occurredAt || null,
      intervalStartedAt: row.intervalStartedAt || null,
      centerCode: row.centerCode || null,
      pk: row.pk || null,
      ptl: row.ptl || null,
      rfid: row.rfid || null,
      poz: row.poz || null,
      msd: row.msd || null,
      actors: parseStoredJson(row.actorsJson, 'quadrant_event_actors') || [],
      payload: parseStoredJson(row.payload, 'quadrant_event') || {},
      actorsJson: undefined,
    };
  }

  function readAllQuadrantEvents() {
    return selectAllQuadrantEventsStatement.all().map(mapQuadrantEventRow);
  }

  function searchQuadrants(query, limit = 20) {
    const normalized = normalizeLifecycleCode(query).replace(/[^A-Z0-9-]/g, '');
    if (!normalized) return [];
    const pattern = `%${normalized}%`;
    const safeLimit = Math.max(1, Math.min(Number(limit) || 20, 100));
    return searchQuadrantsStatement.all(pattern, pattern, safeLimit);
  }

  function confirmSorterMapping(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Sorter mapping must be an object');
    }
    const result = confirmSorterMappingTransaction(input);
    logger('info', 'sorter_mapping_confirmed', {
      rfidLast4: result.mapping.rfid.slice(-4),
      created: result.created,
      source: result.mapping.source,
    });
    return result;
  }

  function importOperationalBackup(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Operational backup must be an object');
    }
    const quadrantEvents = Array.isArray(input.quadrantEvents) ? input.quadrantEvents : [];
    const sorterMappings = Array.isArray(input.sorterMappings) ? input.sorterMappings : [];
    if (quadrantEvents.length > 100000 || sorterMappings.length > 10000) {
      throw new Error('Operational backup exceeds the limit');
    }
    const result = importOperationalBackupTransaction({ quadrantEvents, sorterMappings });
    logger('info', 'operational_backup_imported', {
      incomingEvents: quadrantEvents.length,
      incomingMappings: sorterMappings.length,
      ...result,
    });
    return result;
  }

  function readSorterMappingByRfid(rfid) {
    const normalized = normalizeLifecycleCode(rfid, 128).replace(/\s+/g, '');
    return selectSorterMappingByRfidStatement.get(normalized) || null;
  }

  function readSorterMappings() {
    return selectSorterMappingsStatement.all();
  }

  function applyLiveParkingSnapshot(snapshot) {
    const result = applyLiveParkingSnapshotTransaction(snapshot);
    logger('info', 'parking_live_snapshot_saved', {
      snapshotId: snapshot.snapshotId,
      observedAt: snapshot.observedAt,
      records: snapshot.records.length,
      ...result,
    });
    return result;
  }

  function importHistoricalParking(imported) {
    if (!imported?.fileHash || !Array.isArray(imported.snapshots)) {
      throw new Error('Historical parking import is invalid');
    }
    const result = importHistoricalParkingTransaction(imported);
    logger('info', 'parking_history_imported', {
      sourceHash: imported.fileHash,
      sourceName: imported.fileName || 'capture',
      ...result,
    });
    return result;
  }

  function readParkingCurrent() {
    return selectParkingCurrentStatement.all()
      .map(row => readParkingPayload(row.payload, 'current'))
      .filter(Boolean);
  }

  function readParkingEvents(limit = 200) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 5000));
    return selectParkingEventsStatement.all(safeLimit).map(row => ({
      ...readParkingPayload(row.payload, 'event'),
      eventType: row.eventType,
      eventObservedAt: row.observedAt,
      eventSource: row.source,
      changedFields: readParkingPayload(row.changedFields, 'changed_fields') || [],
    }));
  }

  function readParkingSnapshots(limit = 50) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
    return selectParkingSnapshotsStatement.all(safeLimit).map(row => ({
      ...row,
      complete: Boolean(row.complete),
      filter: readParkingPayload(row.filterJson, 'snapshot_filter') || {},
      filterJson: undefined,
    }));
  }

  function readLatestParkingSnapshot(source = 'live_runner') {
    const row = selectLatestParkingSnapshotStatement.get(String(source || ''));
    if (!row) return null;
    return {
      ...row,
      complete: Boolean(row.complete),
      filter: readParkingPayload(row.filterJson, 'snapshot_filter') || {},
      filterJson: undefined,
    };
  }

  function parkingStats() {
    const current = database.prepare(`
      SELECT COUNT(*) AS total,
             SUM(CASE WHEN ready_for_queue = 1 THEN 1 ELSE 0 END) AS ready
      FROM parking_current
    `).get();
    return {
      current: Number(current.total || 0),
      ready: Number(current.ready || 0),
      events: Number(database.prepare('SELECT COUNT(*) AS count FROM parking_events').get().count || 0),
      snapshots: Number(database.prepare('SELECT COUNT(*) AS count FROM parking_snapshots').get().count || 0),
      imports: Number(database.prepare('SELECT COUNT(*) AS count FROM parking_imports').get().count || 0),
    };
  }

  function close() {
    if (!database.open) return;
    database.pragma('wal_checkpoint(TRUNCATE)');
    database.close();
  }

  let migration;
  try {
    removePersistedSensitiveHistory();
    migration = migrateLegacyJson();
  } catch (error) {
    try {
      database.close();
    } catch {}
    throw error;
  }

  return {
    applyLiveParkingSnapshot,
    appendQuadrantEvents,
    append,
    close,
    confirmSorterMapping,
    count,
    databasePath,
    hasOperationalMigration,
    migration,
    importHistoricalParking,
    importOperationalBackup,
    migrateBlockedEntries,
    parkingStats,
    readBlockedEntries,
    readAllQuadrantEvents,
    readParkingCurrent,
    readParkingEvents,
    readLatestParkingSnapshot,
    readParkingSnapshots,
    readQuadrantEvents,
    readSorterMappingByRfid,
    readSorterMappings,
    readAll,
    readPage,
    replaceBlockedEntries,
    searchQuadrants,
    stats,
  };
}

module.exports = {
  HISTORY_STREAM_FILES,
  HISTORY_STREAMS,
  createHistoryStore,
  historyRecordSearchText,
  historyRecordUserText,
  isHistoryStream,
};
