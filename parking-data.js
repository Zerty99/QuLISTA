'use strict';

const crypto = require('crypto');
const { normalizeParkingRow } = require('./assignment-fsk');

const RUNNER_PARKINGS_HOST = 'sisuapi.inditex.com';
const RUNNER_PARKINGS_PATH = '/sorting-runner-api/v1/parkings/details';
const MAX_CAPTURE_IMPORT_BYTES = 32 * 1024 * 1024;
const MAX_CAPTURE_RECORDS = 100000;
const MAX_RUNNER_PAGES = 100;
const MAX_RUNNER_RECORDS = 5000;
const DEFAULT_RUNNER_PAGE_SIZE = 20;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function unwrapCaptureBody(value) {
  if (isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, 'value')) {
    return value.value;
  }
  return value;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (!isPlainObject(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function normalizeSnapshotRecord(row, observedAt) {
  const normalized = normalizeParkingRow(row, observedAt);
  if (!normalized) return null;
  return {
    ...normalized,
    observedAt,
  };
}

function makeParkingStateHash(record, context = {}) {
  const input = { ...(record || {}), ...(context || {}) };
  const ids = value => (Array.isArray(value) ? value.map(item => String(item || '')).filter(Boolean).sort() : []);
  const comparable = {
    sourceKey: input.sourceKey || '',
    sourceParkingId: input.sourceParkingId || '',
    pc: input.pc || '',
    qu: input.qu || '',
    sourceCenterCode: input.sourceCenterCode || '',
    sourceBrandName: input.sourceBrandName || '',
    parkingPhase: input.parkingPhase || '',
    status: input.status || '',
    readyForQueue: Boolean(input.readyForQueue),
    containersReady: input.containersReady ?? null,
    containersTotal: input.containersTotal ?? null,
    parkedContainers: ids(input.parkedContainers),
    containersInTransit: input.containersInTransit ?? 0,
    containersInTransitIds: ids(input.containersInTransitIds),
    containersInWay: input.containersInWay ?? 0,
    containersInWayIds: ids(input.containersInWayIds),
  };
  return sha256(stableStringify(comparable));
}

function normalizeSnapshotRecords(rows, observedAt) {
  const byKey = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const normalized = normalizeSnapshotRecord(row, observedAt);
    if (!normalized) continue;
    byKey.set(normalized.sourceKey, normalized);
  }
  return Array.from(byKey.values());
}

function parseRunnerPage(payload, expectedPage = null) {
  if (!isPlainObject(payload) || !Array.isArray(payload.content)) {
    throw new Error('Runner response must contain a content array');
  }
  const page = Number(payload.page);
  const size = Number(payload.size);
  if (!Number.isInteger(page) || page < 0) throw new Error('Runner response has an invalid page');
  if (expectedPage != null && page !== expectedPage) throw new Error('Runner response page does not match the request');
  if (!Number.isInteger(size) || size < 1 || size > 1000) throw new Error('Runner response has an invalid size');
  if (typeof payload.hasNext !== 'boolean' || typeof payload.hasPrevious !== 'boolean') {
    throw new Error('Runner response pagination flags are missing');
  }
  if (payload.content.length > size) throw new Error('Runner response contains more records than its page size');
  return {
    content: payload.content,
    page,
    size,
    hasNext: payload.hasNext,
    hasPrevious: payload.hasPrevious,
  };
}

async function collectCompleteRunnerSnapshot(fetchPage, options = {}) {
  if (typeof fetchPage !== 'function') throw new Error('Runner snapshot requires a page fetcher');
  const observedAt = options.observedAt || new Date().toISOString();
  const pageSize = Number.isInteger(options.pageSize) ? options.pageSize : DEFAULT_RUNNER_PAGE_SIZE;
  const maxPages = Number.isInteger(options.maxPages) ? options.maxPages : MAX_RUNNER_PAGES;
  const maxRecords = Number.isInteger(options.maxRecords) ? options.maxRecords : MAX_RUNNER_RECORDS;
  const verifyStable = options.verifyStable !== false;

  async function readPass(verification) {
    const pages = verifyStable ? [] : null;
    const rows = [];
    let pageCount = 0;
    for (let page = 0; page < maxPages; page++) {
      const parsed = parseRunnerPage(await fetchPage({ page, size: pageSize, verification }), page);
      if (parsed.size !== pageSize) throw new Error('Runner response page size changed during refresh');
      if (page === 0 && parsed.hasPrevious) throw new Error('Runner first page unexpectedly reports a previous page');
      if (page > 0 && !parsed.hasPrevious) throw new Error('Runner later page is missing its previous-page flag');
      if (parsed.hasNext && parsed.content.length === 0) throw new Error('Runner returned an empty page with a next-page flag');
      if (pages) pages.push(parsed);
      pageCount++;
      rows.push(...parsed.content);
      if (rows.length > maxRecords) throw new Error('Runner snapshot exceeds the record limit');
      if (!parsed.hasNext) {
        return {
          pageCount,
          rows,
          fingerprint: pages ? sha256(stableStringify(pages)) : null,
        };
      }
    }
    throw new Error('Runner snapshot exceeds the page limit');
  }

  const firstPass = await readPass(false);
  let acceptedPass = firstPass;
  if (verifyStable) {
    const verificationPass = await readPass(true);
    if (verificationPass.fingerprint !== firstPass.fingerprint) {
      throw new Error('Runner snapshot changed during pagination');
    }
    acceptedPass = verificationPass;
  }

  const records = acceptedPass.rows.map(row => normalizeSnapshotRecord(row, observedAt));
  if (records.some(record => !record)) throw new Error('Runner snapshot contains an invalid parking record');
  const sourceKeys = new Set();
  const parkingIds = new Set();
  const quadrants = new Set();
  for (const record of records) {
    const parkingId = String(record.sourceParkingId || record.pc || '');
    if (sourceKeys.has(record.sourceKey) || parkingIds.has(parkingId) || quadrants.has(record.qu)) {
      throw new Error('Runner snapshot contains duplicate parking or quadrant records');
    }
    sourceKeys.add(record.sourceKey);
    parkingIds.add(parkingId);
    quadrants.add(record.qu);
  }
  return {
    complete: true,
    stable: verifyStable,
    observedAt,
    pageCount: acceptedPass.pageCount,
    rawRecordCount: acceptedPass.rows.length,
    records,
  };
}

function readCaptureUrl(record) {
  try {
    return new URL(String(record?.request?.url || ''));
  } catch {
    return null;
  }
}

function captureRequestFilter(record) {
  const body = unwrapCaptureBody(record?.request?.body);
  if (!isPlainObject(body)) return { brandName: '', parkingPhases: [] };
  return {
    brandName: String(body.brandName || '').trim().toUpperCase(),
    ffmCenterCode: String(body.ffmCenterCode || '').trim().toUpperCase(),
    parkingPhases: Array.isArray(body.parkingPhases)
      ? body.parkingPhases.map(value => String(value || '').trim().toUpperCase()).filter(Boolean).sort()
      : [],
  };
}

function isRunnerCaptureRecord(record) {
  const url = readCaptureUrl(record);
  return Boolean(
    record?.kind === 'http'
    && String(record?.request?.method || '').toUpperCase() === 'POST'
    && Number(record?.response?.status) === 200
    && url
    && url.protocol === 'https:'
    && url.hostname.toLowerCase() === RUNNER_PARKINGS_HOST
    && url.pathname === RUNNER_PARKINGS_PATH
  );
}

function makeHistoricalSnapshot(fileHash, group, index) {
  const pages = group.pages.slice().sort((a, b) => a.page - b.page);
  const pageNumbers = pages.map(page => page.page);
  const startsAtZero = pageNumbers[0] === 0;
  const contiguous = pageNumbers.every((page, pageIndex) => page === pageIndex);
  const complete = startsAtZero && contiguous && pages.length > 0 && pages[pages.length - 1].hasNext === false;
  const rows = pages.flatMap(page => page.content);
  const observedAt = group.lastCapturedAt || group.firstCapturedAt || new Date().toISOString();
  const sourceContext = {
    sourceCenterCode: group.filter.ffmCenterCode || '',
    sourceBrandName: group.filter.brandName || '',
  };
  const records = normalizeSnapshotRecords(rows, observedAt).map(record => ({
    ...record,
    ...sourceContext,
    sourceStateHash: makeParkingStateHash(record, sourceContext),
  }));
  const identity = stableStringify({
    fileHash,
    index,
    sessionId: group.sessionId,
    firstCapturedAt: group.firstCapturedAt,
    lastCapturedAt: group.lastCapturedAt,
    pageNumbers,
    filter: group.filter,
  });
  return {
    snapshotId: `parking_hist_${sha256(identity).slice(0, 32)}`,
    source: 'historical_capture',
    observedAt,
    startedAt: group.firstCapturedAt || observedAt,
    complete,
    pageCount: pages.length,
    rawRecordCount: rows.length,
    records,
    filter: group.filter,
  };
}

function extractHistoricalParkingSnapshots(captureText, options = {}) {
  const text = String(captureText || '');
  if (Buffer.byteLength(text, 'utf8') > MAX_CAPTURE_IMPORT_BYTES) {
    const error = new Error('Capture file exceeds 32 MB');
    error.code = 'CAPTURE_TOO_LARGE';
    throw error;
  }
  if (/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(text)) {
    const error = new Error('Capture contains an unredacted JWT');
    error.code = 'CAPTURE_CONTAINS_SECRET';
    throw error;
  }

  let capture;
  try {
    capture = JSON.parse(text);
  } catch {
    throw new Error('Capture is not valid JSON');
  }
  if (!isPlainObject(capture) || capture.format !== 'qulista-work-capture/v2' || !Array.isArray(capture.records)) {
    throw new Error('Unsupported capture format');
  }
  if (capture.records.length > MAX_CAPTURE_RECORDS) throw new Error('Capture contains too many records');
  const safety = capture.safety || {};
  if (!safety.authenticationTrafficExcluded
      || !safety.authorizationHeadersRedacted
      || !safety.cookiesRedacted
      || !safety.jwtRedacted) {
    const error = new Error('Capture safety guarantees are missing');
    error.code = 'CAPTURE_UNSAFE';
    throw error;
  }

  const fileHash = sha256(text);
  const groups = [];
  const activeByKey = new Map();
  const records = capture.records
    .filter(isRunnerCaptureRecord)
    .slice()
    .sort((a, b) => String(a.capturedAt || '').localeCompare(String(b.capturedAt || '')) || Number(a.sequence || 0) - Number(b.sequence || 0));

  function finalize(key) {
    const group = activeByKey.get(key);
    if (!group) return;
    groups.push(group);
    activeByKey.delete(key);
  }

  for (const record of records) {
    const body = unwrapCaptureBody(record.response?.body);
    let page;
    try {
      page = parseRunnerPage(body);
    } catch {
      continue;
    }
    const filter = captureRequestFilter(record);
    const filterKey = sha256(stableStringify(filter)).slice(0, 16);
    const key = `${String(record.sessionId || 'session')}|${filterKey}`;
    let group = activeByKey.get(key);
    const expectedPage = group ? group.pages.length : 0;
    if (page.page === 0 || !group || page.page !== expectedPage) {
      finalize(key);
      group = {
        sessionId: String(record.sessionId || ''),
        filter,
        firstCapturedAt: record.capturedAt || null,
        lastCapturedAt: record.capturedAt || null,
        pages: [],
      };
      activeByKey.set(key, group);
    }
    group.pages.push(page);
    group.lastCapturedAt = record.capturedAt || group.lastCapturedAt;
    if (!page.hasNext) finalize(key);
  }
  for (const key of Array.from(activeByKey.keys())) finalize(key);

  const snapshots = groups.map((group, index) => makeHistoricalSnapshot(fileHash, group, index));
  const summary = {
    captureRecords: capture.records.length,
    runnerResponses: records.length,
    snapshots: snapshots.length,
    completeSnapshots: snapshots.filter(snapshot => snapshot.complete).length,
    incompleteSnapshots: snapshots.filter(snapshot => !snapshot.complete).length,
    observations: snapshots.reduce((total, snapshot) => total + snapshot.records.length, 0),
  };
  return {
    fileHash,
    fileName: String(options.fileName || '').slice(0, 160),
    snapshots,
    summary,
  };
}

module.exports = {
  DEFAULT_RUNNER_PAGE_SIZE,
  MAX_CAPTURE_IMPORT_BYTES,
  MAX_RUNNER_PAGES,
  MAX_RUNNER_RECORDS,
  RUNNER_PARKINGS_HOST,
  RUNNER_PARKINGS_PATH,
  collectCompleteRunnerSnapshot,
  extractHistoricalParkingSnapshots,
  isRunnerCaptureRecord,
  makeParkingStateHash,
  normalizeSnapshotRecord,
  normalizeSnapshotRecords,
  parseRunnerPage,
  sha256,
  stableStringify,
  unwrapCaptureBody,
};
