'use strict';

const MAX_IMPORT_TEXT_BYTES = 8 * 1024 * 1024;

function normalizeUpper(value) {
  return String(value ?? '').trim().toUpperCase();
}

function parseNumberOrNull(value) {
  if (value === '' || value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeParkingLocation(value) {
  const text = normalizeUpper(value);
  const match = text.match(/(?:PK|PC|ПК)?\s*0*(\d{1,3})A?\b/);
  if (!match) return '';
  return `PK${match[1].padStart(3, '0')}`;
}

function stringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => normalizeUpper(
    item && typeof item === 'object'
      ? (item.id || item.containerId || item.code || '')
      : item
  )).filter(Boolean);
}

function transitContainerArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (item && typeof item === 'object') {
      const id = normalizeUpper(item.id || item.containerId || item.code || '');
      if (!id) return null;
      return {
        id,
        pickedAtDateTime: item.pickedAtDateTime || item.pickedAt || null,
      };
    }
    const id = normalizeUpper(item);
    return id ? { id, pickedAtDateTime: null } : null;
  }).filter(Boolean);
}

function isParkingRow(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!value.parkingId || !value.quadrantCode) return false;
  return [
    'parkingPhase',
    'parkedContainers',
    'countParkedContainers',
    'totalContainers',
    'countPickedItems',
    'totalSkuInSortingOperation',
  ].some(key => Object.prototype.hasOwnProperty.call(value, key));
}

function extractJsonValues(text) {
  const input = String(text || '').replace(/^\uFEFF/, '');
  if (Buffer.byteLength(input, 'utf8') > MAX_IMPORT_TEXT_BYTES) {
    const error = new Error('Import file exceeds 8 MB');
    error.code = 'IMPORT_TOO_LARGE';
    throw error;
  }

  try {
    return [JSON.parse(input)];
  } catch {}

  const values = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (start < 0) {
      if (character === '{' || character === '[') {
        start = index;
        depth = 1;
      }
      continue;
    }

    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }

    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === '{' || character === '[') depth++;
    else if (character === '}' || character === ']') depth--;

    if (depth !== 0) continue;
    try {
      values.push(JSON.parse(input.slice(start, index + 1)));
    } catch {}
    start = -1;
  }

  return values;
}

function collectParkingRows(value, rows, metadata, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);

  if (Array.isArray(value)) {
    const parkingRows = value.filter(isParkingRow);
    if (parkingRows.length) {
      rows.push(...parkingRows);
      return;
    }
    value.forEach(item => collectParkingRows(item, rows, metadata, seen));
    return;
  }

  if (Array.isArray(value.content) && value.content.some(isParkingRow)) {
    rows.push(...value.content.filter(isParkingRow));
    metadata.pages.push({
      page: parseNumberOrNull(value.page),
      size: parseNumberOrNull(value.size),
      hasNext: Boolean(value.hasNext),
      hasPrevious: Boolean(value.hasPrevious),
    });
    return;
  }

  for (const child of Object.values(value)) {
    collectParkingRows(child, rows, metadata, seen);
  }
}

function normalizeParkingRow(row, importedAt) {
  const pc = normalizeParkingLocation(row.parkingId);
  const qu = normalizeUpper(row.quadrantCode);
  if (!pc || !qu) return null;

  const parkedContainers = stringArray(row.parkedContainers);
  const inTransitEntries = transitContainerArray(row.containersInTransit);
  const inTransitIds = inTransitEntries.map(item => item.id);
  const inWayIds = stringArray(row.containersInWay);
  const containersReady = parseNumberOrNull(row.countParkedContainers) ?? parkedContainers.length;
  const containersTotal = parseNumberOrNull(row.totalContainers);
  const parkingPhase = normalizeUpper(row.parkingPhase);
  const readyForQueue = parkingPhase === 'CONSOLIDATED'
    && containersTotal != null
    && containersTotal > 0
    && containersReady === containersTotal
    && parkedContainers.length === containersReady
    && inTransitIds.length === 0
    && inWayIds.length === 0;

  return {
    source: 'fsk',
    sourceKey: `fsk:${pc}:${qu}`,
    sourceParkingId: normalizeUpper(row.parkingId),
    qu,
    pc,
    msd: row.maxPackingDateTime || row.maxPackingDate || null,
    maxExpeditionDateTime: row.maxExpeditionDateTime || null,
    sourceUpdatedAt: row.lastUpdateDateTime || null,
    qty: parseNumberOrNull(row.totalSkuInSortingOperation),
    pickedItems: parseNumberOrNull(row.countPickedItems),
    skuInParkedContainers: parseNumberOrNull(row.countSkuInParkedContainers),
    containersReady,
    containersTotal,
    parkedContainers,
    containersInTransit: inTransitIds.length,
    containersInTransitIds: inTransitIds,
    containersInTransitEntries: inTransitEntries,
    containersInWay: inWayIds.length,
    containersInWayIds: inWayIds,
    parkingPhase,
    packingDateStatus: normalizeUpper(row.packingDateStatus),
    consumable: String(row.consumable || '').trim(),
    approximateQty: Boolean(row.isNumberItemsApproximate),
    isPtToSort: Boolean(row.isPtToSort),
    priority: parseNumberOrNull(row.priority) ?? 0,
    status: readyForQueue ? 'ready' : 'picking',
    readyForQueue,
    importedAt,
  };
}

function parseFskImport(text, { now = new Date().toISOString() } = {}) {
  const documents = extractJsonValues(text);
  const rows = [];
  const metadata = { pages: [] };
  documents.forEach(document => collectParkingRows(document, rows, metadata));

  const byKey = new Map();
  let skipped = 0;
  for (const row of rows) {
    const normalized = normalizeParkingRow(row, now);
    if (!normalized) {
      skipped++;
      continue;
    }
    byKey.set(normalized.sourceKey, normalized);
  }

  const orders = Array.from(byKey.values());
  return {
    orders,
    summary: {
      documents: documents.length,
      rowCandidates: rows.length,
      imported: orders.length,
      duplicates: Math.max(0, rows.length - orders.length - skipped),
      skipped,
      ready: orders.filter(order => order.status === 'ready').length,
      picking: orders.filter(order => order.status === 'picking').length,
      pages: metadata.pages,
    },
  };
}

module.exports = {
  MAX_IMPORT_TEXT_BYTES,
  extractJsonValues,
  isParkingRow,
  normalizeParkingLocation,
  normalizeParkingRow,
  parseFskImport,
  transitContainerArray,
};
