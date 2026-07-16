'use strict';

const crypto = require('node:crypto');
const { normalizePtl, normalizeQu } = require('../domain/workflows');

const BLOCK_REASONS = new Set(['missing_items', 'container_not_parked', 'container_disappeared']);
const CREDENTIAL_KEY = /(?:authorization|bearer|access[_-]?token|refresh[_-]?token|id[_-]?token|cookie|password|secret)/i;
const CREDENTIAL_VALUE = /(?:Bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/i;

function containsCredential(value, key = '') {
  if (CREDENTIAL_KEY.test(key)) return true;
  if (typeof value === 'string') return CREDENTIAL_VALUE.test(value);
  if (Array.isArray(value)) return value.some(item => containsCredential(item));
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([childKey, child]) => containsCredential(child, childKey));
  }
  return false;
}

function safeTimestamp(value, fallback) {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function safeLegacyId(value, prefix) {
  const id = String(value || '').trim();
  if (/^[A-Za-z0-9:_-]{1,96}$/.test(id)) return id;
  return `${prefix}:${crypto.randomUUID()}`;
}

function projectV1Backup(backup) {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup) || Number(backup.schemaVersion) !== 2) {
    throw new Error('v1_schema_2_required');
  }
  if (containsCredential(backup)) throw new Error('sensitive_input_rejected');

  const blockedSource = Array.isArray(backup.blocked) ? backup.blocked : [];
  const orderSource = Array.isArray(backup.assignment?.orders) ? backup.assignment.orders : [];
  const mappingSource = Array.isArray(backup.sorter_mappings) ? backup.sorter_mappings : [];
  if (blockedSource.length > 5000 || orderSource.length > 20000 || mappingSource.length > 10000) {
    throw new Error('v1_export_too_large');
  }
  const exportedAt = safeTimestamp(backup.exportedAt, new Date().toISOString());

  const blockedByQu = new Map();
  for (const source of blockedSource) {
    const qu = normalizeQu(source?.qu);
    const ptl = normalizePtl(source?.ptl);
    const physicalPtl = source?.physicalPtl ? normalizePtl(source.physicalPtl) : null;
    const reason = BLOCK_REASONS.has(source?.reason) ? source.reason : 'missing_items';
    const missingQty = Number(source?.missingQty || 0);
    if (!qu || !ptl || (source?.physicalPtl && !physicalPtl) || !Number.isInteger(missingQty) || missingQty < 0) continue;
    const createdAt = safeTimestamp(source.createdAt, exportedAt);
    blockedByQu.set(qu, {
      id: safeLegacyId(source.id, 'v1-blocked'),
      qu,
      ptl,
      physicalPtl,
      reason,
      missingQty: Math.min(100000, missingQty),
      readyForResort: reason === 'container_not_parked' && source.readyForResort === true,
      createdAt,
      updatedAt: safeTimestamp(source.updatedAt || source.readyAt, createdAt),
    });
  }

  const queued = [];
  const assignments = [];
  const seenOpenQu = new Set();
  for (const source of orderSource) {
    const qu = normalizeQu(source?.qu);
    if (!qu || seenOpenQu.has(qu)) continue;
    const id = safeLegacyId(source.id, 'v1-order');
    const createdAt = safeTimestamp(source.createdAt || source.queuedAt, exportedAt);
    if (source.status === 'queued' && !source.completedAt) {
      queued.push({
        id,
        qu,
        queuePosition: Number.isInteger(Number(source.queuePosition)) && Number(source.queuePosition) > 0
          ? Number(source.queuePosition)
          : Number.MAX_SAFE_INTEGER,
        status: 'queued',
        createdAt,
        updatedAt: safeTimestamp(source.updatedAt, createdAt),
      });
      seenOpenQu.add(qu);
      continue;
    }
    if (source.status !== 'assigned' || source.completedAt) continue;
    const actualPtl = normalizePtl(source.actualPtl);
    const assignedToRfid = String(source.assignedToRefId || source.assignedToRfid || '').trim();
    const assignedToPoz = String(source.assignedToPrz || source.assignedToPoz || '').trim().toUpperCase();
    if (!actualPtl || !/^\d{4,32}$/.test(assignedToRfid) || !/^POZ\d{4}$/.test(assignedToPoz)) continue;
    assignments.push({
      id: safeLegacyId(source.assignmentId || source.id, 'v1-assignment'),
      queueOrderId: id,
      qu,
      actualPtl,
      assignedToRfid,
      assignedToPoz,
      status: 'assigned',
      assignedAt: safeTimestamp(source.assignedAt, createdAt),
    });
    seenOpenQu.add(qu);
  }
  queued.sort((a, b) => a.queuePosition - b.queuePosition || a.createdAt.localeCompare(b.createdAt));
  queued.forEach((item, index) => { item.queuePosition = index + 1; });

  const sortersByRfid = new Map();
  for (const source of mappingSource) {
    const rfid = String(source?.rfid || '').trim();
    const poz = String(source?.poz || '').trim().toUpperCase();
    const name = String(source?.name || '').trim().slice(0, 80);
    if (!/^\d{4,32}$/.test(rfid) || !/^POZ\d{4}$/.test(poz) || /[<>\r\n]/.test(name)) continue;
    sortersByRfid.set(rfid, {
      rfid,
      poz,
      name,
      confirmedAt: safeTimestamp(source.confirmedAt || source.updatedAt, exportedAt),
    });
  }
  for (const assignment of assignments) {
    if (!sortersByRfid.has(assignment.assignedToRfid)) {
      sortersByRfid.set(assignment.assignedToRfid, {
        rfid: assignment.assignedToRfid,
        poz: assignment.assignedToPoz,
        name: '',
        confirmedAt: assignment.assignedAt,
      });
    }
  }

  return {
    sourceSchemaVersion: 2,
    sourceExportedAt: exportedAt,
    blocked: [...blockedByQu.values()],
    queue: queued,
    assignments,
    sorters: [...sortersByRfid.values()],
  };
}

module.exports = { containsCredential, projectV1Backup };
