'use strict';

const SISU_SORTING_BASE_PATH = '/sorting-ptl-api/v1/sorting';
const MAX_INCIDENT_WALLS = 64;
const MAX_INCIDENT_CELLS = 512;

function contractError(message, code = 'INVALID_SISU_CONTRACT') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeText(value, maxLength = 120) {
  return String(value == null ? '' : value).trim().slice(0, maxLength);
}

function normalizeUpper(value, maxLength = 120) {
  return normalizeText(value, maxLength).toUpperCase();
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

function validateSortingOperation(payload, expectedPtl, expectedQu, expectedCenter) {
  const operation = payload?.sortingOperation;
  const ptl = normalizeUpper(payload?.parkingId, 16);
  const qu = normalizeUpper(operation?.id, 80);
  const ffmCenterCode = normalizeUpper(operation?.ffmCenterCode, 32);
  const brandId = normalizeText(operation?.brandId, 24);
  if (!operation || !brandId || !qu || !ffmCenterCode) {
    throw contractError('SISU did not return an active sorting operation', 'NO_SORTING_OPERATION');
  }
  if (ptl !== expectedPtl || qu !== expectedQu || ffmCenterCode !== expectedCenter) {
    throw contractError('The active SISU sorting operation does not match the blocked quadrant', 'SORTING_OPERATION_MISMATCH');
  }
  return { brandId, ffmCenterCode, id: qu };
}

function validateWallCode(value) {
  const code = normalizeUpper(value, 40);
  return /^[A-Z0-9_-]{1,40}$/.test(code) ? code : '';
}

function findIncidentWalls(summary) {
  if (!Array.isArray(summary?.walls)) {
    throw contractError('SISU wall summary is missing the walls list');
  }
  const walls = summary.walls
    .map(wall => ({
      code: validateWallCode(wall?.code),
      color: normalizeText(wall?.color, 40),
      numberOfIncidences: normalizeCount(wall?.numberOfIncidences),
    }))
    .filter(wall => wall.code && Number(wall.numberOfIncidences) > 0);
  if (walls.length > MAX_INCIDENT_WALLS) {
    throw contractError('SISU returned too many incident walls', 'SISU_RESPONSE_TOO_LARGE');
  }
  return walls;
}

function findIncidentCells(detail, expectedWallCode) {
  if (validateWallCode(detail?.wallCode) !== expectedWallCode || !Array.isArray(detail?.wallCellsAlreadyRegistered)) {
    throw contractError('SISU wall detail does not match the requested wall');
  }
  return detail.wallCellsAlreadyRegistered.flatMap(cell => {
    const expected = normalizeCount(cell?.cellExpectedSkus);
    const scanned = normalizeCount(cell?.cellScannedSkus);
    const cellId = normalizeText(cell?.cellOrder ?? cell?.cellPosition, 16);
    const position = normalizeText(cell?.cellPosition ?? cell?.cellOrder, 32);
    if (expected == null || scanned == null || expected <= scanned || !/^\d{1,6}$/.test(cellId)) return [];
    return [{
      cellId,
      position,
      orderIdHint: normalizeText(cell?.cellOrderId, 100),
      expectedSkus: expected,
      scannedSkus: scanned,
    }];
  });
}

function normalizeMissingItems(cellDetail, context) {
  if (validateWallCode(cellDetail?.wallCode) !== context.wallCode || !Array.isArray(cellDetail?.items)) {
    throw contractError('SISU cell detail does not match the requested wall');
  }
  const orderId = normalizeText(cellDetail?.orderId || context.orderIdHint, 100);
  if (!orderId) throw contractError('SISU cell detail is missing the order number');

  const rows = [];
  for (const item of cellDetail.items) {
    const expectedQuantity = normalizeCount(item?.expectedQuantity);
    const scannedQuantity = normalizeCount(item?.scannedQuantity);
    if (expectedQuantity == null || scannedQuantity == null || expectedQuantity <= scannedQuantity) continue;
    const sku = normalizeText(item?.sku, 120);
    if (!sku) throw contractError('SISU incident item is missing its SKU');
    rows.push({
      cellPosition: context.position,
      orderId,
      sku,
      skuImageUrl: normalizeImageUrl(item?.skuImageUrl),
      expectedQuantity,
      scannedQuantity,
      missingQuantity: expectedQuantity - scannedQuantity,
    });
  }
  return rows;
}

function deduplicateItems(items) {
  const rows = new Map();
  for (const item of items) {
    const key = [item.cellPosition, item.orderId, item.sku].join('\u0000');
    const previous = rows.get(key);
    if (!previous) {
      rows.set(key, item);
      continue;
    }
    rows.set(key, {
      ...previous,
      expectedQuantity: Math.max(previous.expectedQuantity, item.expectedQuantity),
      scannedQuantity: Math.max(previous.scannedQuantity, item.scannedQuantity),
      missingQuantity: Math.max(previous.missingQuantity, item.missingQuantity),
      skuImageUrl: previous.skuImageUrl || item.skuImageUrl,
    });
  }
  return Array.from(rows.values()).sort((left, right) => {
    return left.cellPosition.localeCompare(right.cellPosition, undefined, { numeric: true })
      || left.orderId.localeCompare(right.orderId, undefined, { numeric: true })
      || left.sku.localeCompare(right.sku, undefined, { numeric: true });
  });
}

async function collectMissingSkuReport({ ptl, qu, ffmCenterCode, request }) {
  if (typeof request !== 'function') throw new TypeError('request must be a function');
  const operationPayload = await request({
    method: 'GET',
    path: `${SISU_SORTING_BASE_PATH}/${encodeURIComponent(ptl)}`,
  });
  const sortingOperationId = validateSortingOperation(operationPayload, ptl, qu, ffmCenterCode);
  const summary = await request({
    method: 'POST',
    path: `${SISU_SORTING_BASE_PATH}/walls/summary`,
    body: { sortingOperationId },
  });
  const incidentWalls = findIncidentWalls(summary);
  const walls = [];
  let requestedCellCount = 0;

  for (const wall of incidentWalls) {
    const wallDetail = await request({
      method: 'POST',
      path: `${SISU_SORTING_BASE_PATH}/walls/detail`,
      body: { sortingOperationId, wallCode: wall.code },
    });
    const incidentCells = findIncidentCells(wallDetail, wall.code);
    requestedCellCount += incidentCells.length;
    if (requestedCellCount > MAX_INCIDENT_CELLS) {
      throw contractError('SISU returned too many incident cells', 'SISU_RESPONSE_TOO_LARGE');
    }
    const items = [];
    for (const cell of incidentCells) {
      const cellDetail = await request({
        method: 'POST',
        path: `${SISU_SORTING_BASE_PATH}/cells/detail`,
        body: {
          sortingOperationId,
          wallCode: wall.code,
          cellId: cell.cellId,
        },
      });
      items.push(...normalizeMissingItems(cellDetail, { ...cell, wallCode: wall.code }));
    }
    const normalizedItems = deduplicateItems(items);
    if (normalizedItems.length) {
      walls.push({
        code: wall.code,
        color: wall.color,
        incidenceCount: wall.numberOfIncidences,
        missingUnits: normalizedItems.reduce((sum, item) => sum + item.missingQuantity, 0),
        items: normalizedItems,
      });
    }
  }

  const allItems = walls.flatMap(wall => wall.items);
  return {
    ptl,
    qu,
    fetchedAt: new Date().toISOString(),
    complete: true,
    summary: {
      wallsWithIncidences: walls.length,
      ordersWithIncidences: new Set(allItems.map(item => item.orderId)).size,
      uniqueSkus: new Set(allItems.map(item => item.sku)).size,
      missingUnits: allItems.reduce((sum, item) => sum + item.missingQuantity, 0),
      upstreamOrdersWithIncidences: normalizeCount(summary?.totalOrdersWithIncidences),
      upstreamItemsWithIncidences: normalizeCount(summary?.totalItemsWithIncidences),
    },
    walls,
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
