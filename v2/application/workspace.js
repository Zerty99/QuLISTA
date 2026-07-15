'use strict';

const crypto = require('node:crypto');
const {
  buildOperationalSnapshot,
  deriveReadyCandidate,
  issueNextQueued,
  normalizePtl,
  normalizeQu,
  reconcileBlockedEntries,
  recordRefreshOutcome,
} = require('../domain/workflows');
const { RevisionConflictError } = require('../infrastructure/store');
const { projectV1Backup } = require('./v1-import');

const BLOCK_REASONS = new Set(['missing_items', 'container_not_parked', 'container_disappeared']);
const SENSITIVE_KEY = /(?:authorization|bearer|token|cookie|headers?|secret|password|raw)/i;
const SENSITIVE_VALUE = /(?:Bearer\s+\S+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/i;

class CommandError extends Error {
  constructor(code, status = 400, details = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function hasSensitiveValue(value, key = '') {
  if (SENSITIVE_KEY.test(key)) return true;
  if (typeof value === 'string') return SENSITIVE_VALUE.test(value);
  if (Array.isArray(value)) return value.some(item => hasSensitiveValue(item));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([childKey, child]) => hasSensitiveValue(child, childKey));
  }
  return false;
}

function requireExpectedRevision(value) {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0) throw new CommandError('expected_revision_required');
  return revision;
}

function safeName(value) {
  const name = String(value || '').trim();
  if (name.length > 80 || /[<>\r\n]/.test(name)) throw new CommandError('invalid_sorter_name');
  return name;
}

function nonNegativeInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

function optionalNonNegativeNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function normalizeParkingEvidence(record, now) {
  if (!record || typeof record !== 'object') return null;
  const qu = normalizeQu(record.qu);
  const pc = String(record.pc || '').trim().toUpperCase();
  const parkingPhase = String(record.parkingPhase || '').trim().toUpperCase();
  const containersTotal = nonNegativeInteger(record.containersTotal);
  const parkedContainers = nonNegativeInteger(record.parkedContainers);
  const containersInTransit = nonNegativeInteger(record.containersInTransit || 0);
  const containersInWay = nonNegativeInteger(record.containersInWay || 0);
  const observedAt = String(record.observedAt || now);
  if (!qu
      || (pc && !/^PK[A-Z0-9_-]{1,24}$/.test(pc))
      || !/^[A-Z0-9_-]{1,64}$/.test(parkingPhase)
      || containersTotal === null
      || parkedContainers === null
      || parkedContainers > containersTotal
      || containersInTransit === null
      || containersInWay === null
      || !Number.isFinite(new Date(observedAt).getTime())) {
    return null;
  }

  const normalized = {
    sourceKey: pc ? `runner:${pc}:${qu}` : `runner:${qu}`,
    pc: pc || null,
    qu,
    parkingPhase,
    containersTotal,
    parkedContainers,
    containersInTransit,
    containersInWay,
    pickedItems: optionalNonNegativeNumber(record.pickedItems),
    totalSku: optionalNonNegativeNumber(record.totalSku),
    observedAt,
    checkStatus: record.checkStatus === 'success' ? 'success' : 'error',
  };
  return {
    ...normalized,
    readyForQueue: Boolean(deriveReadyCandidate(normalized, { now })),
  };
}

function normalizeRuntimeEvidence(input, now) {
  const parking = (Array.isArray(input.parking) ? input.parking : [])
    .map(record => normalizeParkingEvidence(record, now))
    .filter(Boolean);
  const dashboard = (Array.isArray(input.dashboard) ? input.dashboard : []).map(record => ({
    ptl: normalizePtl(record?.ptl),
    qu: normalizeQu(record?.qu) || null,
    status: ['active', 'idle', 'empty', 'error'].includes(record?.status) ? record.status : 'error',
    checkStatus: record?.checkStatus === 'success' ? 'success' : 'error',
    observedAt: record?.observedAt || now,
    users: Array.isArray(record?.users) ? record.users.map(String).slice(0, 20) : [],
    sorted: Number.isFinite(Number(record?.sorted)) ? Number(record.sorted) : null,
    total: Number.isFinite(Number(record?.total)) ? Number(record.total) : null,
    msd: record?.msd || null,
  })).filter(record => record.ptl);
  return {
    parking,
    dashboard,
    refresh: {
      status: input.refresh?.status === 'ok' ? 'ok' : 'error',
      observedAt: now,
    },
  };
}

class Workspace {
  constructor({ store, clock = () => new Date().toISOString() }) {
    this.store = store;
    this.clock = clock;
    this.runtimeId = crypto.randomUUID();
    this.runtime = {
      dashboard: [],
      parking: [],
      refresh: { status: 'idle', observedAt: null },
    };
  }

  snapshot() {
    const durable = this.store.readState();
    return buildOperationalSnapshot({
      runtimeId: this.runtimeId,
      revision: this.store.revision(),
      generatedAt: this.clock(),
      dashboard: this.runtime.dashboard,
      parking: this.runtime.parking,
      blocked: durable.blocked,
      queue: durable.queue,
      assignments: durable.assignments,
      refresh: this.runtime.refresh,
    });
  }

  replaceRuntimeEvidence(input = {}) {
    const now = input.observedAt || this.clock();
    this.runtime = normalizeRuntimeEvidence(input, now);
    return this.store.bumpRevision();
  }

  async refreshFromSisu(input, sisuClient) {
    if (!sisuClient || typeof sisuClient.refresh !== 'function') throw new CommandError('sisu_client_unavailable', 503);
    const result = await sisuClient.refresh(input);
    if (result?.stable !== true || !Array.isArray(result.dashboard) || !Array.isArray(result.parking)) {
      throw new CommandError('sisu_refresh_incomplete', 502);
    }
    const now = result.observedAt || this.clock();
    const runtime = normalizeRuntimeEvidence({
      observedAt: now,
      refresh: { status: 'ok', observedAt: now },
      dashboard: result.dashboard,
      parking: result.parking.map(record => ({ ...record, checkStatus: 'success' })),
    }, now);
    const durable = this.store.readState();
    const reconciliation = reconcileBlockedEntries(durable.blocked, {
      now,
      dashboard: runtime.dashboard,
      parking: runtime.parking,
    });
    const previousById = new Map(durable.blocked.map(item => [item.id, item]));
    const readyIds = reconciliation.active
      .filter(item => item.readyForResort && !previousById.get(item.id)?.readyForResort)
      .map(item => item.id);
    const closedIds = reconciliation.closed.map(item => item.id);

    this.store.mutate(this.store.revision(), 'refresh.reconciled', db => {
      const markReady = db.prepare(`
        UPDATE blocked_quadrants
        SET ready_for_resort = 1, ready_at = COALESCE(ready_at, ?), updated_at = ?
        WHERE id = ?
      `);
      for (const id of readyIds) markReady.run(now, now, id);
      const close = db.prepare('DELETE FROM blocked_quadrants WHERE id = ?');
      for (const id of closedIds) close.run(id);
      return {
        value: { readyIds, closedIds },
        event: { readyIds, closedIds },
      };
    }, now);
    this.runtime = runtime;
    return this.snapshot();
  }

  noteRefreshFailure(status) {
    this.runtime.refresh = recordRefreshOutcome(this.runtime.refresh, { status, now: this.clock() });
    this.store.bumpRevision();
    return this.snapshot();
  }

  async lookupMissingSkus(input = {}, sisuClient) {
    const blockedId = String(input.blockedId || '').trim();
    const ffmCenterCode = String(input.ffmCenterCode || '').trim().toUpperCase();
    if (!/^[a-f0-9-]{16,64}$/i.test(blockedId)) throw new CommandError('invalid_blocked_id');
    if (!/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode)) throw new CommandError('invalid_ffm_center');
    const blocked = this.store.readState().blocked.find(item => item.id === blockedId);
    if (!blocked) throw new CommandError('blocked_not_found', 404);
    if (blocked.reason !== 'missing_items') throw new CommandError('missing_sku_block_required', 409);
    if (!sisuClient || typeof sisuClient.missingSkus !== 'function') {
      throw new CommandError('sisu_client_unavailable', 503);
    }
    const report = await sisuClient.missingSkus({
      authorization: input.authorization,
      blockedId,
      ptl: blocked.ptl,
      qu: blocked.qu,
      ffmCenterCode,
    });
    if (!report || typeof report !== 'object' || Array.isArray(report) || hasSensitiveValue(report)) {
      throw new CommandError('missing_sku_report_invalid', 502);
    }
    return report;
  }

  importV1Backup(input = {}) {
    try {
      const expectedRevision = requireExpectedRevision(input.expectedRevision);
      const projection = projectV1Backup(input.backup);
      this.store.importV1Projection(expectedRevision, projection, this.clock());
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        throw new CommandError('revision_conflict', 409, { revision: error.revision });
      }
      if (error.code === 'migration_target_not_empty') throw new CommandError(error.code, 409);
      if (/^(?:v1_schema_2_required|v1_export_too_large|sensitive_input_rejected)$/.test(error.message)) {
        throw new CommandError(error.message, 400);
      }
      throw error;
    }
    return this.snapshot();
  }

  execute(command = {}) {
    if (!command || typeof command !== 'object' || Array.isArray(command)) throw new CommandError('command_object_required');
    if (hasSensitiveValue(command)) throw new CommandError('sensitive_input_rejected');
    const expectedRevision = requireExpectedRevision(command.expectedRevision);
    const type = String(command.type || '');
    const payload = command.payload && typeof command.payload === 'object' && !Array.isArray(command.payload)
      ? command.payload
      : {};
    const now = payload.now || this.clock();

    try {
      switch (type) {
        case 'blocked.add':
          this.addBlocked(expectedRevision, payload, now);
          break;
        case 'blocked.remove':
          this.removeBlocked(expectedRevision, payload, now);
          break;
        case 'sorter.confirm':
          this.confirmSorter(expectedRevision, payload, now);
          break;
        case 'queue.add':
          this.addQueue(expectedRevision, payload, now);
          break;
        case 'queue.move':
          this.moveQueue(expectedRevision, payload, now);
          break;
        case 'assignment.issue':
          this.issueAssignment(expectedRevision, payload, now);
          break;
        case 'assignment.complete':
          this.completeAssignment(expectedRevision, payload, now);
          break;
        case 'assignment.release':
          this.releaseAssignment(expectedRevision, payload, now);
          break;
        default:
          throw new CommandError('command_not_supported');
      }
    } catch (error) {
      if (error instanceof RevisionConflictError) {
        throw new CommandError('revision_conflict', 409, { revision: error.revision });
      }
      if (error instanceof CommandError) throw error;
      if (/^(?:confirmed_sorter_mapping_required|queued_order_required|fresh_free_ptl_required)$/.test(error.message)) {
        throw new CommandError(error.message, 422);
      }
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new CommandError('state_conflict', 409);
      throw error;
    }
    return this.snapshot();
  }

  addBlocked(expectedRevision, payload, now) {
    const qu = normalizeQu(payload.qu);
    const ptl = normalizePtl(payload.ptl);
    const physicalPtl = payload.physicalPtl ? normalizePtl(payload.physicalPtl) : null;
    const reason = String(payload.reason || '');
    const missingQty = Number(payload.missingQty || 0);
    if (!qu || !ptl || (payload.physicalPtl && !physicalPtl)) throw new CommandError('invalid_qu_or_ptl');
    if (!BLOCK_REASONS.has(reason)) throw new CommandError('invalid_block_reason');
    if (!Number.isInteger(missingQty) || missingQty < 0 || missingQty > 100000) throw new CommandError('invalid_missing_qty');
    const id = crypto.randomUUID();
    this.store.mutate(expectedRevision, 'blocked.added', db => {
      db.prepare(`
        INSERT INTO blocked_quadrants(id, qu, ptl, physical_ptl, reason, missing_qty, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, qu, ptl, physicalPtl, reason, missingQty, now, now);
      return { value: id, event: { id, qu, ptl, reason } };
    }, now);
  }

  removeBlocked(expectedRevision, payload, now) {
    const id = String(payload.id || '');
    if (!/^[a-f0-9-]{16,64}$/i.test(id)) throw new CommandError('invalid_blocked_id');
    this.store.mutate(expectedRevision, 'blocked.removed', db => {
      const row = db.prepare('SELECT qu, ptl FROM blocked_quadrants WHERE id = ?').get(id);
      if (!row) throw new CommandError('blocked_not_found', 404);
      db.prepare('DELETE FROM blocked_quadrants WHERE id = ?').run(id);
      return { value: id, event: { id, qu: row.qu, ptl: row.ptl } };
    }, now);
  }

  confirmSorter(expectedRevision, payload, now) {
    const rfid = String(payload.rfid || '').trim();
    const poz = String(payload.poz || '').trim().toUpperCase();
    if (!/^\d{4,32}$/.test(rfid) || !/^POZ\d{4}$/.test(poz)) throw new CommandError('invalid_sorter_mapping');
    const name = safeName(payload.name);
    this.store.mutate(expectedRevision, 'sorter.confirmed', db => {
      db.prepare(`
        INSERT INTO sorter_mappings(rfid, poz, name, confirmed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(rfid) DO UPDATE SET poz = excluded.poz, name = excluded.name, confirmed_at = excluded.confirmed_at
      `).run(rfid, poz, name, now);
      return { value: rfid, event: { rfidMasked: rfid.slice(-4).padStart(rfid.length, '*'), poz } };
    }, now);
  }

  addQueue(expectedRevision, payload, now) {
    const qu = normalizeQu(payload.qu);
    if (!qu || !this.runtime.parking.some(item => item.qu === qu && item.readyForQueue)) {
      throw new CommandError('fresh_candidate_required', 422);
    }
    const id = crypto.randomUUID();
    this.store.mutate(expectedRevision, 'queue.added', db => {
      const position = Number(db.prepare("SELECT COALESCE(MAX(queue_position), 0) FROM queue_orders WHERE status = 'queued'").pluck().get()) + 1;
      db.prepare(`
        INSERT INTO queue_orders(id, qu, queue_position, status, created_at, updated_at)
        VALUES (?, ?, ?, 'queued', ?, ?)
      `).run(id, qu, position, now, now);
      return { value: id, event: { id, qu, queuePosition: position } };
    }, now);
  }

  moveQueue(expectedRevision, payload, now) {
    const id = String(payload.id || '');
    const target = Number(payload.position);
    if (!id || !Number.isInteger(target) || target < 1) throw new CommandError('invalid_queue_move');
    this.store.mutate(expectedRevision, 'queue.moved', db => {
      const rows = db.prepare("SELECT id FROM queue_orders WHERE status = 'queued' ORDER BY queue_position, created_at, id").all();
      const index = rows.findIndex(row => row.id === id);
      if (index < 0) throw new CommandError('queue_order_not_found', 404);
      const [selected] = rows.splice(index, 1);
      rows.splice(Math.min(target - 1, rows.length), 0, selected);
      const update = db.prepare('UPDATE queue_orders SET queue_position = ?, updated_at = ? WHERE id = ?');
      rows.forEach((row, position) => update.run(position + 1, now, row.id));
      return { value: id, event: { id, queuePosition: rows.findIndex(row => row.id === id) + 1 } };
    }, now);
  }

  issueAssignment(expectedRevision, payload, now) {
    const rfid = String(payload.rfid || '').trim();
    const mapping = this.store.readSorter(rfid);
    const durable = this.store.readState();
    const decision = issueNextQueued({
      queue: durable.queue,
      sorter: mapping ? { ...mapping, confirmed: true } : null,
      dashboard: this.runtime.dashboard,
      now,
    });
    const assignmentId = crypto.randomUUID();
    this.store.mutate(expectedRevision, 'assignment.issued', db => {
      const current = db.prepare("SELECT status FROM queue_orders WHERE id = ?").get(decision.order.id);
      if (!current || current.status !== 'queued') throw new CommandError('queue_order_not_found', 409);
      db.prepare("UPDATE queue_orders SET status = 'assigned', updated_at = ? WHERE id = ?").run(now, decision.order.id);
      db.prepare(`
        INSERT INTO assignments(
          id, queue_order_id, qu, actual_ptl, assigned_to_rfid, assigned_to_poz, status, assigned_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'assigned', ?)
      `).run(
        assignmentId, decision.order.id, decision.order.qu, decision.order.actualPtl,
        decision.order.assignedToRfid, decision.order.assignedToPoz, now,
      );
      return {
        value: assignmentId,
        event: { id: assignmentId, orderId: decision.order.id, qu: decision.order.qu, ptl: decision.order.actualPtl, poz: decision.order.assignedToPoz },
      };
    }, now);
  }

  completeAssignment(expectedRevision, payload, now) {
    const id = String(payload.id || '');
    this.store.mutate(expectedRevision, 'assignment.completed', db => {
      const row = db.prepare("SELECT qu FROM assignments WHERE id = ? AND status = 'assigned'").get(id);
      if (!row) throw new CommandError('assignment_not_found', 404);
      db.prepare("UPDATE assignments SET status = 'completed', completed_at = ? WHERE id = ?").run(now, id);
      return { value: id, event: { id, qu: row.qu } };
    }, now);
  }

  releaseAssignment(expectedRevision, payload, now) {
    const id = String(payload.id || '');
    this.store.mutate(expectedRevision, 'assignment.released', db => {
      const row = db.prepare("SELECT queue_order_id AS queueOrderId, qu FROM assignments WHERE id = ? AND status = 'assigned'").get(id);
      if (!row) throw new CommandError('assignment_not_found', 404);
      const tail = Number(db.prepare("SELECT COALESCE(MAX(queue_position), 0) FROM queue_orders WHERE status = 'queued'").pluck().get()) + 1;
      db.prepare("UPDATE assignments SET status = 'released', released_at = ? WHERE id = ?").run(now, id);
      db.prepare("UPDATE queue_orders SET status = 'queued', queue_position = ?, updated_at = ? WHERE id = ?").run(tail, now, row.queueOrderId);
      return { value: id, event: { id, qu: row.qu, queuePosition: tail } };
    }, now);
  }
}

module.exports = { CommandError, Workspace, hasSensitiveValue };
