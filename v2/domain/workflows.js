'use strict';

const DEFAULT_FRESHNESS_MS = 15 * 60 * 1000;
const SENSITIVE_KEY = /(?:authorization|bearer|token|cookie|headers?|secret|password|raw(?:Users)?)/i;
const SENSITIVE_VALUE = /(?:Bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/i;

function parseTime(value) {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function isFresh(value, now, freshnessMs = DEFAULT_FRESHNESS_MS) {
  const observed = parseTime(value);
  const current = parseTime(now);
  return observed !== null
    && current !== null
    && observed <= current
    && current - observed <= freshnessMs;
}

function normalizeQu(value) {
  const digits = String(value || '').trim().toUpperCase().replace(/^QU/, '').replace(/\D/g, '');
  if (!digits || digits.length > 10) return '';
  return `QU${digits.padStart(10, '0')}`;
}

function normalizePtl(value) {
  const match = String(value || '').trim().toUpperCase().match(/^PTL0*(\d{1,3})([A-Z])?$/);
  if (!match) return '';
  const number = Number(match[1]);
  if (!Number.isInteger(number) || number < 1 || number > 999) return '';
  return `PTL${String(number).padStart(3, '0')}${match[2] || 'A'}`;
}

function sanitizeSnapshotValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return SENSITIVE_VALUE.test(value) ? '[REDACTED]' : value;
  if (Array.isArray(value)) return value.map(sanitizeSnapshotValue);
  if (typeof value !== 'object') return value;

  const safe = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) continue;
    safe[key] = sanitizeSnapshotValue(item);
  }
  return safe;
}

function buildOperationalSnapshot(input = {}) {
  const revision = Number(input.revision);
  return {
    schemaVersion: 2,
    runtimeId: String(input.runtimeId || ''),
    revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    generatedAt: input.generatedAt || new Date().toISOString(),
    refresh: sanitizeSnapshotValue(input.refresh || { status: 'idle', observedAt: null }),
    work: sanitizeSnapshotValue({
      dashboard: Array.isArray(input.dashboard) ? input.dashboard : [],
      parking: Array.isArray(input.parking) ? input.parking : [],
      blocked: Array.isArray(input.blocked) ? input.blocked : [],
      queue: Array.isArray(input.queue) ? input.queue : [],
      assignments: Array.isArray(input.assignments) ? input.assignments : [],
    }),
  };
}

function deriveReadyCandidate(record, options = {}) {
  if (!record || typeof record !== 'object') return null;
  const now = options.now || new Date().toISOString();
  const freshnessMs = Number.isFinite(options.freshnessMs) ? options.freshnessMs : DEFAULT_FRESHNESS_MS;
  const qu = normalizeQu(record.qu);
  const total = Number(record.containersTotal);
  const parked = Number(record.parkedContainers);
  const transit = Number(record.containersInTransit || 0);
  const inWay = Number(record.containersInWay || 0);

  if (!qu
      || String(record.parkingPhase || '').toUpperCase() !== 'CONSOLIDATED'
      || !Number.isInteger(total)
      || total <= 0
      || parked !== total
      || transit !== 0
      || inWay !== 0
      || !isFresh(record.observedAt, now, freshnessMs)) {
    return null;
  }

  return {
    ...sanitizeSnapshotValue(record),
    qu,
    containersTotal: total,
    parkedContainers: parked,
    containersInTransit: transit,
    containersInWay: inWay,
    readyForQueue: true,
  };
}

function requireConfirmedSorter(sorter) {
  const poz = String(sorter?.poz || '').trim().toUpperCase();
  const rfid = String(sorter?.rfid || '').trim();
  if (sorter?.confirmed !== true || !/^POZ\d{4}$/.test(poz) || !/^\d{4,32}$/.test(rfid)) {
    throw new Error('confirmed_sorter_mapping_required');
  }
  return { poz, rfid };
}

function issueNextQueued(input = {}) {
  const now = input.now || new Date().toISOString();
  const freshnessMs = Number.isFinite(input.freshnessMs) ? input.freshnessMs : DEFAULT_FRESHNESS_MS;
  const sorter = requireConfirmedSorter(input.sorter);
  const queue = (Array.isArray(input.queue) ? input.queue : [])
    .filter(item => item && item.status === 'queued' && normalizeQu(item.qu))
    .sort((a, b) => {
      const position = Number(a.queuePosition || Number.MAX_SAFE_INTEGER)
        - Number(b.queuePosition || Number.MAX_SAFE_INTEGER);
      return position || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  if (queue.length === 0) throw new Error('queued_order_required');

  const freePtl = (Array.isArray(input.dashboard) ? input.dashboard : [])
    .filter(item => item
      && item.checkStatus === 'success'
      && item.status === 'empty'
      && normalizePtl(item.ptl)
      && isFresh(item.observedAt, now, freshnessMs))
    .sort((a, b) => normalizePtl(a.ptl).localeCompare(normalizePtl(b.ptl)))[0];
  if (!freePtl) throw new Error('fresh_free_ptl_required');

  const selected = queue[0];
  return {
    order: {
      ...sanitizeSnapshotValue(selected),
      qu: normalizeQu(selected.qu),
      status: 'assigned',
      assignedAt: now,
      assignedToRfid: sorter.rfid,
      assignedToPoz: sorter.poz,
      actualPtl: normalizePtl(freePtl.ptl),
    },
    reservation: {
      ptl: normalizePtl(freePtl.ptl),
      orderId: String(selected.id || ''),
      reservedAt: now,
    },
  };
}

function parkedEvidenceReady(record, now, freshnessMs) {
  if (!record
      || record.checkStatus !== 'success'
      || !isFresh(record.observedAt, now, freshnessMs)) return false;
  if (record.allContainersInSorting === true) return true;
  const total = Number(record.containersTotal);
  return Number.isInteger(total)
    && total > 0
    && Number(record.parkedContainers) === total
    && Number(record.containersInTransit || 0) === 0
    && Number(record.containersInWay || 0) === 0;
}

function reconcileBlockedEntries(entries, evidence = {}) {
  const now = evidence.now || new Date().toISOString();
  const freshnessMs = Number.isFinite(evidence.freshnessMs) ? evidence.freshnessMs : DEFAULT_FRESHNESS_MS;
  const parking = Array.isArray(evidence.parking) ? evidence.parking : [];
  const dashboard = Array.isArray(evidence.dashboard) ? evidence.dashboard : [];
  const active = [];
  const closed = [];

  for (const source of Array.isArray(entries) ? entries : []) {
    if (!source || typeof source !== 'object') continue;
    const qu = normalizeQu(source.qu);
    if (!qu) continue;
    const entry = { ...sanitizeSnapshotValue(source), qu };

    if (entry.reason === 'container_not_parked') {
      const arrival = parking.find(item => normalizeQu(item?.qu) === qu && parkedEvidenceReady(item, now, freshnessMs));
      if (arrival) {
        entry.readyForResort = true;
        entry.readyAt = entry.readyAt || now;
      }
    }

    const assignedPtl = normalizePtl(entry.physicalPtl || entry.ptl);
    const targetCheck = dashboard.find(item => normalizePtl(item?.ptl) === assignedPtl);
    const successfulTarget = targetCheck
      && targetCheck.checkStatus === 'success'
      && isFresh(targetCheck.observedAt, now, freshnessMs);
    const seenElsewhere = dashboard.some(item => item
      && item.checkStatus === 'success'
      && isFresh(item.observedAt, now, freshnessMs)
      && normalizeQu(item.qu) === qu);

    if (successfulTarget && normalizeQu(targetCheck.qu) !== qu && !seenElsewhere) {
      closed.push({
        ...entry,
        closure: 'auto_closed',
        closedAt: now,
        checkedPtl: assignedPtl,
      });
    } else {
      active.push(entry);
    }
  }

  return { active, closed };
}

function recordRefreshOutcome(previous = {}, outcome = {}) {
  const now = outcome.now || new Date().toISOString();
  const statusCode = Number(outcome.status);
  if (statusCode === 401 || statusCode === 403) {
    const failures = Math.max(0, Number(previous.consecutiveAuthFailures) || 0) + 1;
    const backoffMs = Math.min(5 * 60 * 1000, 30 * 1000 * (2 ** (failures - 1)));
    return {
      status: 'auth_required',
      observedAt: now,
      consecutiveAuthFailures: failures,
      retryAt: new Date(new Date(now).getTime() + backoffMs).toISOString(),
    };
  }
  if (statusCode >= 200 && statusCode < 300) {
    return {
      status: 'ok',
      observedAt: now,
      consecutiveAuthFailures: 0,
      retryAt: null,
    };
  }
  return {
    status: 'error',
    observedAt: now,
    consecutiveAuthFailures: Math.max(0, Number(previous.consecutiveAuthFailures) || 0),
    retryAt: previous.retryAt || null,
  };
}

module.exports = {
  DEFAULT_FRESHNESS_MS,
  buildOperationalSnapshot,
  deriveReadyCandidate,
  issueNextQueued,
  normalizePtl,
  normalizeQu,
  reconcileBlockedEntries,
  recordRefreshOutcome,
};
