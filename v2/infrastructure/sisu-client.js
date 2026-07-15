'use strict';

const crypto = require('node:crypto');
const { deriveReadyCandidate, normalizePtl, normalizeQu } = require('../domain/workflows');
const { collectMissingSkuReport, SISU_SORTING_BASE_PATH } = require('../domain/missing-skus');

const SISU_HOST = 'sisuapi.inditex.com';
const STATIONS_PATH = '/sorting-ptl-api/v1/sorting/stations/status';
const RUNNER_PATH = '/sorting-runner-api/v1/parkings/details';
const RUNNER_PAGE_SIZE = 20;
const MAX_RUNNER_PAGES = 100;
const MAX_RUNNER_RECORDS = 5000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

class SisuUpstreamError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'SisuUpstreamError';
    this.code = options.code || 'sisu_upstream_failed';
    this.status = Number(options.status) || 502;
    if (options.cause) this.cause = options.cause;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (!isPlainObject(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function fingerprint(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex');
}

function countCollection(value, fallback = 0) {
  if (Array.isArray(value)) return value.length;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : fallback;
}

function normalizeRunnerRecord(row, observedAt) {
  if (!isPlainObject(row)) throw new SisuUpstreamError('runner_record_invalid', { code: 'runner_record_invalid' });
  const pc = String(row.parkingId || row.parkingCode || row.pc || '').trim().toUpperCase();
  const qu = normalizeQu(row.quadrantCode || row.qu);
  const parkingPhase = String(row.parkingPhase || row.phase || '').trim().toUpperCase();
  const containersTotal = Number(row.totalContainers ?? row.containersTotal);
  const parkedContainers = Number.isInteger(Number(row.countParkedContainers))
    ? Number(row.countParkedContainers)
    : countCollection(row.parkedContainers);
  const containersInTransit = countCollection(row.containersInTransit, Number(row.countContainersInTransit) || 0);
  const containersInWay = countCollection(row.containersInWay, Number(row.countContainersInWay) || 0);
  if (!/^PK[A-Z0-9_-]{1,24}$/.test(pc)
      || !qu
      || !parkingPhase
      || !Number.isInteger(containersTotal)
      || containersTotal < 0
      || parkedContainers > containersTotal) {
    throw new SisuUpstreamError('runner_record_invalid', { code: 'runner_record_invalid' });
  }
  const normalized = {
    sourceKey: `runner:${pc}:${qu}`,
    pc,
    qu,
    parkingPhase,
    containersTotal,
    parkedContainers,
    containersInTransit,
    containersInWay,
    pickedItems: Number.isFinite(Number(row.countPickedItems)) ? Number(row.countPickedItems) : null,
    totalSku: Number.isFinite(Number(row.totalSkuInSortingOperation)) ? Number(row.totalSkuInSortingOperation) : null,
    observedAt,
  };
  return {
    ...normalized,
    readyForQueue: Boolean(deriveReadyCandidate(normalized, { now: observedAt })),
  };
}

function parseRunnerPage(payload, expectedPage, pageSize) {
  if (!isPlainObject(payload) || !Array.isArray(payload.content)) {
    throw new SisuUpstreamError('runner_page_invalid', { code: 'runner_page_invalid' });
  }
  const page = Number(payload.page);
  const size = Number(payload.size);
  if (!Number.isInteger(page)
      || page !== expectedPage
      || size !== pageSize
      || typeof payload.hasNext !== 'boolean'
      || typeof payload.hasPrevious !== 'boolean'
      || payload.content.length > size
      || (page === 0 && payload.hasPrevious)
      || (page > 0 && !payload.hasPrevious)
      || (payload.hasNext && payload.content.length === 0)) {
    throw new SisuUpstreamError('runner_page_invalid', { code: 'runner_page_invalid' });
  }
  return {
    page,
    size,
    hasNext: payload.hasNext,
    hasPrevious: payload.hasPrevious,
    content: payload.content,
  };
}

function parseStationsSnapshot(payload, ptlList, observedAt) {
  const content = payload?.content;
  const categories = ['createdPtls', 'sortingPtls', 'sortedPtls'];
  if (!isPlainObject(payload)
      || !isPlainObject(content)
      || !categories.every(key => Array.isArray(content[key]))) {
    throw new SisuUpstreamError('stations_snapshot_invalid', { code: 'stations_snapshot_invalid' });
  }
  const rawCount = categories.reduce((total, key) => total + content[key].length, 0);
  if (Number(payload.page) !== 0
      || Number(payload.totalPages) !== 1
      || Number(payload.totalElements) !== rawCount) {
    throw new SisuUpstreamError('stations_snapshot_incomplete', { code: 'stations_snapshot_incomplete' });
  }

  const activeByPtl = new Map();
  for (const category of ['createdPtls', 'sortingPtls']) {
    for (const item of content[category]) {
      const ptl = normalizePtl(item?.parkingId || item?.ptl);
      const qu = normalizeQu(item?.quadrantCode || item?.qu);
      if (!ptl || !qu) throw new SisuUpstreamError('stations_snapshot_invalid', { code: 'stations_snapshot_invalid' });
      activeByPtl.set(ptl, { ptl, qu });
    }
  }
  for (const item of content.sortedPtls) {
    if (!normalizePtl(item?.parkingId || item?.ptl)) {
      throw new SisuUpstreamError('stations_snapshot_invalid', { code: 'stations_snapshot_invalid' });
    }
  }

  const requested = Array.isArray(ptlList) && ptlList.length
    ? ptlList
    : Array.from({ length: 130 }, (_, index) => `PTL${String(index + 1).padStart(3, '0')}A`);
  if (requested.length > 500) throw new SisuUpstreamError('ptl_list_invalid', { status: 400, code: 'ptl_list_invalid' });
  const normalizedPtls = [...new Set(requested.map(normalizePtl))];
  if (normalizedPtls.some(ptl => !ptl) || normalizedPtls.length !== requested.length) {
    throw new SisuUpstreamError('ptl_list_invalid', { status: 400, code: 'ptl_list_invalid' });
  }
  return normalizedPtls.map(ptl => {
    const active = activeByPtl.get(ptl);
    return {
      ptl,
      qu: active?.qu || null,
      status: active ? 'active' : 'empty',
      checkStatus: 'success',
      observedAt,
      users: [],
      sorted: null,
      total: null,
      msd: null,
    };
  });
}

function createSisuClient(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || (() => new Date().toISOString());
  const timeoutMs = Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS;
  if (typeof fetchImpl !== 'function') throw new Error('fetch_implementation_required');

  async function requestJson(url, { authorization, ffmCenterCode, body, method = 'POST' }) {
    const hasBody = body !== undefined;
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          Authorization: authorization,
          ffmcentercode: ffmCenterCode,
        },
        body: hasBody ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new SisuUpstreamError('sisu_network_failed', { status: 502, code: 'sisu_network_failed', cause: error });
    }
    const declaredBytes = Number(response.headers.get('content-length') || 0);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_RESPONSE_BYTES) {
      throw new SisuUpstreamError('sisu_response_too_large', { code: 'sisu_response_too_large' });
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
      throw new SisuUpstreamError('sisu_response_too_large', { code: 'sisu_response_too_large' });
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new SisuUpstreamError('sisu_json_invalid', { code: 'sisu_json_invalid' });
    }
    if (!response.ok) {
      throw new SisuUpstreamError('sisu_request_failed', {
        status: response.status,
        code: response.status === 401 || response.status === 403 ? 'authorization_failed' : 'sisu_request_failed',
      });
    }
    return payload;
  }

  async function collectRunner({ authorization, ffmCenterCode, brandName, observedAt }) {
    async function readPass() {
      const pages = [];
      const rows = [];
      for (let page = 0; page < MAX_RUNNER_PAGES; page += 1) {
        const url = new URL(`https://${SISU_HOST}${RUNNER_PATH}`);
        url.searchParams.set('page', String(page));
        url.searchParams.set('size', String(RUNNER_PAGE_SIZE));
        const payload = await requestJson(url, {
          authorization,
          ffmCenterCode,
          body: { brandName, ffmCenterCode },
        });
        const parsed = parseRunnerPage(payload, page, RUNNER_PAGE_SIZE);
        pages.push(parsed);
        rows.push(...parsed.content);
        if (rows.length > MAX_RUNNER_RECORDS) {
          throw new SisuUpstreamError('runner_snapshot_too_large', { code: 'runner_snapshot_too_large' });
        }
        if (!parsed.hasNext) return { pages, rows, fingerprint: fingerprint(pages) };
      }
      throw new SisuUpstreamError('runner_snapshot_too_large', { code: 'runner_snapshot_too_large' });
    }

    const first = await readPass();
    const second = await readPass();
    if (first.fingerprint !== second.fingerprint) {
      throw new SisuUpstreamError('runner_snapshot_changed', { code: 'runner_snapshot_changed', status: 409 });
    }
    const parking = second.rows.map(row => normalizeRunnerRecord(row, observedAt));
    const identities = new Set();
    for (const record of parking) {
      if (identities.has(record.sourceKey)) {
        throw new SisuUpstreamError('runner_snapshot_duplicate', { code: 'runner_snapshot_duplicate' });
      }
      identities.add(record.sourceKey);
    }
    return { parking, pageCount: second.pages.length };
  }

  return {
    async refresh(input = {}) {
      const authorization = String(input.authorization || '').trim();
      const ffmCenterCode = String(input.ffmCenterCode || '').trim().toUpperCase();
      const brandName = String(input.brandName || 'ZARA').trim().toUpperCase();
      if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
        throw new SisuUpstreamError('authorization_required', { status: 400, code: 'authorization_required' });
      }
      if (!/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode) || !/^[A-Z0-9_-]{1,24}$/.test(brandName)) {
        throw new SisuUpstreamError('refresh_input_invalid', { status: 400, code: 'refresh_input_invalid' });
      }
      const observedAt = now();
      const stationsPayload = await requestJson(`https://${SISU_HOST}${STATIONS_PATH}`, {
        authorization,
        ffmCenterCode,
        body: { ffmCenterCode },
      });
      const dashboard = parseStationsSnapshot(stationsPayload, input.ptlList, observedAt);
      const runner = await collectRunner({ authorization, ffmCenterCode, brandName, observedAt });
      return {
        observedAt,
        stable: true,
        dashboard,
        parking: runner.parking,
        runnerPageCount: runner.pageCount,
      };
    },

    async missingSkus(input = {}) {
      const authorization = String(input.authorization || '').trim();
      const ffmCenterCode = String(input.ffmCenterCode || '').trim().toUpperCase();
      const ptl = normalizePtl(input.ptl);
      const qu = normalizeQu(input.qu);
      if (!/^Bearer\s+eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) {
        throw new SisuUpstreamError('authorization_required', { status: 400, code: 'authorization_required' });
      }
      if (!/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode) || !ptl || !qu) {
        throw new SisuUpstreamError('missing_sku_input_invalid', { status: 400, code: 'missing_sku_input_invalid' });
      }
      const allowedPostPaths = new Set([
        `${SISU_SORTING_BASE_PATH}/walls/summary`,
        `${SISU_SORTING_BASE_PATH}/walls/detail`,
        `${SISU_SORTING_BASE_PATH}/cells/detail`,
      ]);
      return collectMissingSkuReport({
        ptl,
        qu,
        ffmCenterCode,
        fetchedAt: now(),
        request: async request => {
          const expectedGetPath = `${SISU_SORTING_BASE_PATH}/${ptl}`;
          const allowed = (request.method === 'GET' && request.path === expectedGetPath)
            || (request.method === 'POST' && allowedPostPaths.has(request.path));
          if (!allowed) {
            throw new SisuUpstreamError('unexpected_sisu_path', { code: 'unexpected_sisu_path' });
          }
          return requestJson(`https://${SISU_HOST}${request.path}`, {
            method: request.method,
            authorization,
            ffmCenterCode,
            body: request.body,
          });
        },
      });
    },
  };
}

module.exports = {
  MAX_RESPONSE_BYTES,
  RUNNER_PATH,
  SISU_HOST,
  STATIONS_PATH,
  SisuUpstreamError,
  createSisuClient,
  normalizeRunnerRecord,
  parseRunnerPage,
  parseStationsSnapshot,
  stableStringify,
};
