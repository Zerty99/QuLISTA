'use strict';

const { normalizePtl, normalizeQu } = require('./workflows');

const SISU_SORTING_BASE_PATH = '/sorting-ptl-api/v1/sorting';
const MAX_INCIDENT_WALLS = 64;
const MAX_INCIDENT_CELLS = 512;
const MAX_TEXT_LENGTH = 120;

function contractError(code) {
  const error = new Error(code);
  error.code = code;
  error.status = 502;
  return error;
}

function normalizeText(value, maxLength = MAX_TEXT_LENGTH) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

function normalizeCount(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 1_000_000 ? number : null;
}

function normalizeImageUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'sisuapi.inditex.com') return '';
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return '';
  }
}

function validateSortingOperation(payload, expected) {
  const operation = payload?.sortingOperation;
  const ptl = normalizePtl(payload?.parkingId);
  const qu = normalizeQu(operation?.id);
  const ffmCenterCode = normalizeText(operation?.ffmCenterCode, 32).toUpperCase();
  const brandId = normalizeText(operation?.brandId, 24);
  if (!operation || !brandId || !ptl || !qu || !ffmCenterCode) throw contractError('no_sorting_operation');
  if (ptl !== expected.ptl || qu !== expected.qu || ffmCenterCode !== expected.ffmCenterCode) {
    throw contractError('sorting_operation_mismatch');
  }
  return { brandId, ffmCenterCode, id: qu };
}

function normalizeWallCode(value) {
  const code = normalizeText(value, 40).toUpperCase();
  return /^[A-Z0-9_-]{1,40}$/.test(code) ? code : '';
}

function findIncidentWalls(payload) {
  if (!Array.isArray(payload?.walls)) throw contractError('wall_summary_invalid');
  const walls = payload.walls.flatMap(source => {
    const code = normalizeWallCode(source?.code);
    const incidenceCount = normalizeCount(source?.numberOfIncidences);
    if (!code || !incidenceCount) return [];
    return [{ code, color: normalizeText(source?.color, 40), incidenceCount }];
  });
  if (walls.length > MAX_INCIDENT_WALLS) throw contractError('missing_sku_response_too_large');
  return walls;
}

function findIncidentCells(payload, wallCode) {
  if (normalizeWallCode(payload?.wallCode) !== wallCode || !Array.isArray(payload?.wallCellsAlreadyRegistered)) {
    throw contractError('wall_detail_invalid');
  }
  return payload.wallCellsAlreadyRegistered.flatMap(source => {
    const expected = normalizeCount(source?.cellExpectedSkus);
    const scanned = normalizeCount(source?.cellScannedSkus);
    const cellId = normalizeText(source?.cellOrder ?? source?.cellPosition, 16);
    if (expected === null || scanned === null || expected <= scanned || !/^\d{1,6}$/.test(cellId)) return [];
    return [{
      cellId,
      cellPosition: normalizeText(source?.cellPosition ?? source?.cellOrder, 32),
      orderIdHint: normalizeText(source?.cellOrderId, 100),
    }];
  });
}

function normalizeMissingItems(payload, context) {
  if (normalizeWallCode(payload?.wallCode) !== context.wallCode || !Array.isArray(payload?.items)) {
    throw contractError('cell_detail_invalid');
  }
  const orderId = normalizeText(payload?.orderId || context.orderIdHint, 100);
  if (!orderId) throw contractError('cell_order_missing');
  return payload.items.flatMap(source => {
    const expectedQuantity = normalizeCount(source?.expectedQuantity);
    const scannedQuantity = normalizeCount(source?.scannedQuantity);
    if (expectedQuantity === null || scannedQuantity === null || expectedQuantity <= scannedQuantity) return [];
    const sku = normalizeText(source?.sku);
    if (!sku) throw contractError('incident_sku_missing');
    return [{
      cellPosition: context.cellPosition,
      orderId,
      sku,
      skuImageUrl: normalizeImageUrl(source?.skuImageUrl),
      expectedQuantity,
      scannedQuantity,
      missingQuantity: expectedQuantity - scannedQuantity,
    }];
  });
}

function deduplicateItems(items) {
  const unique = new Map();
  for (const item of items) {
    const key = [item.cellPosition, item.orderId, item.sku].join('\u0000');
    const previous = unique.get(key);
    unique.set(key, previous ? {
      ...previous,
      expectedQuantity: Math.max(previous.expectedQuantity, item.expectedQuantity),
      scannedQuantity: Math.max(previous.scannedQuantity, item.scannedQuantity),
      missingQuantity: Math.max(previous.missingQuantity, item.missingQuantity),
      skuImageUrl: previous.skuImageUrl || item.skuImageUrl,
    } : item);
  }
  return [...unique.values()].sort((left, right) => (
    left.cellPosition.localeCompare(right.cellPosition, undefined, { numeric: true })
      || left.orderId.localeCompare(right.orderId, undefined, { numeric: true })
      || left.sku.localeCompare(right.sku, undefined, { numeric: true })
  ));
}

function isAuthorizationError(error) {
  return Number(error?.status) === 401 || Number(error?.status) === 403;
}

function safeErrorCode(error) {
  const code = String(error?.code || 'sisu_request_failed').toLowerCase();
  return /^[a-z0-9_]{1,64}$/.test(code) ? code : 'sisu_request_failed';
}

async function collectMissingSkuReport(input = {}) {
  if (typeof input.request !== 'function') throw new TypeError('request_required');
  const ptl = normalizePtl(input.ptl);
  const qu = normalizeQu(input.qu);
  const ffmCenterCode = normalizeText(input.ffmCenterCode, 32).toUpperCase();
  if (!ptl || !qu || !/^[A-Z0-9_-]{1,32}$/.test(ffmCenterCode)) throw contractError('missing_sku_input_invalid');

  const operationPayload = await input.request({ method: 'GET', path: `${SISU_SORTING_BASE_PATH}/${ptl}` });
  const sortingOperationId = validateSortingOperation(operationPayload, { ptl, qu, ffmCenterCode });
  const summaryPayload = await input.request({
    method: 'POST', path: `${SISU_SORTING_BASE_PATH}/walls/summary`, body: { sortingOperationId },
  });
  const incidentWalls = findIncidentWalls(summaryPayload);
  const walls = [];
  const errors = [];
  let requestedCellCount = 0;

  for (const wall of incidentWalls) {
    let cells;
    try {
      const detail = await input.request({
        method: 'POST', path: `${SISU_SORTING_BASE_PATH}/walls/detail`,
        body: { sortingOperationId, wallCode: wall.code },
      });
      cells = findIncidentCells(detail, wall.code);
    } catch (error) {
      if (isAuthorizationError(error)) throw error;
      errors.push({ scope: 'wall', wallCode: wall.code, code: safeErrorCode(error) });
      continue;
    }
    requestedCellCount += cells.length;
    if (requestedCellCount > MAX_INCIDENT_CELLS) throw contractError('missing_sku_response_too_large');

    const items = [];
    for (const cell of cells) {
      try {
        const detail = await input.request({
          method: 'POST', path: `${SISU_SORTING_BASE_PATH}/cells/detail`,
          body: { sortingOperationId, wallCode: wall.code, cellId: cell.cellId },
        });
        items.push(...normalizeMissingItems(detail, { ...cell, wallCode: wall.code }));
      } catch (error) {
        if (isAuthorizationError(error)) throw error;
        errors.push({
          scope: 'cell', wallCode: wall.code, cellPosition: cell.cellPosition, code: safeErrorCode(error),
        });
      }
    }
    const normalizedItems = deduplicateItems(items);
    if (normalizedItems.length) {
      walls.push({
        code: wall.code,
        color: wall.color,
        incidenceCount: wall.incidenceCount,
        missingUnits: normalizedItems.reduce((total, item) => total + item.missingQuantity, 0),
        items: normalizedItems,
      });
    }
  }

  const allItems = walls.flatMap(wall => wall.items);
  return {
    ptl,
    qu,
    fetchedAt: input.fetchedAt || new Date().toISOString(),
    complete: errors.length === 0,
    summary: {
      wallsWithIncidences: walls.length,
      ordersWithIncidences: new Set(allItems.map(item => item.orderId)).size,
      uniqueSkus: new Set(allItems.map(item => item.sku)).size,
      missingUnits: allItems.reduce((total, item) => total + item.missingQuantity, 0),
      upstreamOrdersWithIncidences: normalizeCount(summaryPayload?.totalOrdersWithIncidences),
      upstreamItemsWithIncidences: normalizeCount(summaryPayload?.totalItemsWithIncidences),
    },
    walls,
    errors,
  };
}

module.exports = {
  SISU_SORTING_BASE_PATH,
  collectMissingSkuReport,
  findIncidentCells,
  findIncidentWalls,
  normalizeMissingItems,
  validateSortingOperation,
};
