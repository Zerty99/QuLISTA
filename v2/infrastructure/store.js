'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

class RevisionConflictError extends Error {
  constructor(revision) {
    super('revision_conflict');
    this.code = 'revision_conflict';
    this.revision = revision;
  }
}

function parseJson(value, fallback = {}) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

class V2Store {
  constructor({ dataDir, databasePath } = {}) {
    if (!dataDir && !databasePath) throw new Error('v2_data_dir_required');
    const resolvedDataDir = path.resolve(dataDir || path.dirname(databasePath));
    fs.mkdirSync(resolvedDataDir, { recursive: true });
    this.databasePath = path.resolve(databasePath || path.join(resolvedDataDir, 'qulista-v2.db'));
    this.db = new Database(this.databasePath);
    this.closed = false;
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1');
      INSERT OR IGNORE INTO meta(key, value) VALUES ('revision', '0');

      CREATE TABLE IF NOT EXISTS blocked_quadrants (
        id TEXT PRIMARY KEY,
        qu TEXT NOT NULL,
        ptl TEXT NOT NULL,
        physical_ptl TEXT,
        reason TEXT NOT NULL,
        missing_qty INTEGER NOT NULL DEFAULT 0,
        ready_for_resort INTEGER NOT NULL DEFAULT 0,
        ready_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS blocked_quadrants_qu_active ON blocked_quadrants(qu);

      CREATE TABLE IF NOT EXISTS queue_orders (
        id TEXT PRIMARY KEY,
        qu TEXT NOT NULL,
        queue_position INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS queue_orders_qu_open
        ON queue_orders(qu) WHERE status = 'queued';

      CREATE TABLE IF NOT EXISTS assignments (
        id TEXT PRIMARY KEY,
        queue_order_id TEXT NOT NULL,
        qu TEXT NOT NULL,
        actual_ptl TEXT NOT NULL,
        assigned_to_rfid TEXT NOT NULL,
        assigned_to_poz TEXT NOT NULL,
        status TEXT NOT NULL,
        assigned_at TEXT NOT NULL,
        completed_at TEXT,
        released_at TEXT,
        FOREIGN KEY(queue_order_id) REFERENCES queue_orders(id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS assignments_active_ptl
        ON assignments(actual_ptl) WHERE status = 'assigned';

      CREATE TABLE IF NOT EXISTS sorter_mappings (
        rfid TEXT PRIMARY KEY,
        poz TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        confirmed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS lifecycle_events (
        id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS lifecycle_events_revision ON lifecycle_events(revision DESC);
    `);
    const blockedColumns = this.db.pragma('table_info(blocked_quadrants)');
    if (!blockedColumns.some(column => column.name === 'ready_at')) {
      this.db.exec('ALTER TABLE blocked_quadrants ADD COLUMN ready_at TEXT');
    }
  }

  revision() {
    return Number(this.db.prepare("SELECT value FROM meta WHERE key = 'revision'").pluck().get()) || 0;
  }

  bumpRevision() {
    const run = this.db.transaction(() => {
      const next = this.revision() + 1;
      this.db.prepare("UPDATE meta SET value = ? WHERE key = 'revision'").run(String(next));
      return next;
    });
    return run.immediate();
  }

  mutate(expectedRevision, type, apply, now = new Date().toISOString()) {
    const run = this.db.transaction(() => {
      const current = this.revision();
      if (expectedRevision !== current) throw new RevisionConflictError(current);
      const result = apply(this.db, current + 1);
      const revision = current + 1;
      this.db.prepare("UPDATE meta SET value = ? WHERE key = 'revision'").run(String(revision));
      this.db.prepare(`
        INSERT INTO lifecycle_events(id, revision, type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), revision, type, JSON.stringify(result.event || {}), now);
      return { revision, value: result.value };
    });
    return run.immediate();
  }

  readState() {
    const blocked = this.db.prepare(`
      SELECT id, qu, ptl, physical_ptl AS physicalPtl, reason,
             missing_qty AS missingQty, ready_for_resort AS readyForResort,
             ready_at AS readyAt, created_at AS createdAt, updated_at AS updatedAt
      FROM blocked_quadrants ORDER BY created_at, id
    `).all().map(row => ({ ...row, readyForResort: Boolean(row.readyForResort) }));
    const queue = this.db.prepare(`
      SELECT id, qu, queue_position AS queuePosition, status,
             created_at AS createdAt, updated_at AS updatedAt
      FROM queue_orders WHERE status = 'queued' ORDER BY queue_position, created_at, id
    `).all();
    const assignments = this.db.prepare(`
      SELECT id, queue_order_id AS queueOrderId, qu, actual_ptl AS actualPtl,
             assigned_to_rfid AS assignedToRfid, assigned_to_poz AS assignedToPoz,
             status, assigned_at AS assignedAt, completed_at AS completedAt,
             released_at AS releasedAt
      FROM assignments ORDER BY assigned_at DESC, id DESC
    `).all();
    return { blocked, queue, assignments };
  }

  readSorter(rfid) {
    return this.db.prepare(`
      SELECT rfid, poz, name, confirmed_at AS confirmedAt
      FROM sorter_mappings WHERE rfid = ?
    `).get(rfid) || null;
  }

  readEvents({ limit = 100, offset = 0 } = {}) {
    return this.db.prepare(`
      SELECT id, revision, type, payload_json AS payloadJson, created_at AS createdAt
      FROM lifecycle_events ORDER BY revision DESC LIMIT ? OFFSET ?
    `).all(Math.min(500, Math.max(1, Number(limit) || 100)), Math.max(0, Number(offset) || 0))
      .map(row => ({ ...row, payload: parseJson(row.payloadJson), payloadJson: undefined }));
  }

  importV1Projection(expectedRevision, projection, now = new Date().toISOString()) {
    return this.mutate(expectedRevision, 'migration.v1_imported', db => {
      const occupied = Number(db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM blocked_quadrants)
          + (SELECT COUNT(*) FROM queue_orders)
          + (SELECT COUNT(*) FROM assignments)
          + (SELECT COUNT(*) FROM sorter_mappings)
      `).pluck().get());
      if (occupied > 0) {
        const error = new Error('migration_target_not_empty');
        error.code = 'migration_target_not_empty';
        throw error;
      }

      const insertBlocked = db.prepare(`
        INSERT INTO blocked_quadrants(
          id, qu, ptl, physical_ptl, reason, missing_qty, ready_for_resort, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of projection.blocked) {
        insertBlocked.run(
          item.id, item.qu, item.ptl, item.physicalPtl, item.reason, item.missingQty,
          item.readyForResort ? 1 : 0, item.createdAt, item.updatedAt,
        );
      }

      const insertOrder = db.prepare(`
        INSERT INTO queue_orders(id, qu, queue_position, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const item of projection.queue) {
        insertOrder.run(item.id, item.qu, item.queuePosition, 'queued', item.createdAt, item.updatedAt);
      }
      const insertAssignment = db.prepare(`
        INSERT INTO assignments(
          id, queue_order_id, qu, actual_ptl, assigned_to_rfid, assigned_to_poz, status, assigned_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'assigned', ?)
      `);
      for (const item of projection.assignments) {
        insertOrder.run(item.queueOrderId, item.qu, 0, 'assigned', item.assignedAt, item.assignedAt);
        insertAssignment.run(
          item.id, item.queueOrderId, item.qu, item.actualPtl,
          item.assignedToRfid, item.assignedToPoz, item.assignedAt,
        );
      }

      const insertSorter = db.prepare(`
        INSERT INTO sorter_mappings(rfid, poz, name, confirmed_at) VALUES (?, ?, ?, ?)
      `);
      for (const item of projection.sorters) {
        insertSorter.run(item.rfid, item.poz, item.name, item.confirmedAt);
      }
      const counts = {
        blocked: projection.blocked.length,
        queue: projection.queue.length,
        assignments: projection.assignments.length,
        sorters: projection.sorters.length,
      };
      return {
        value: counts,
        event: { ...counts, sourceSchemaVersion: projection.sourceSchemaVersion, sourceExportedAt: projection.sourceExportedAt },
      };
    }, now);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

module.exports = { RevisionConflictError, V2Store };
