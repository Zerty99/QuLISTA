'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { collectMissingSkuReport } = require('../v2/domain/missing-skus');

const CONTEXT = {
  ptl: 'PTL082A',
  qu: 'QU0000000082',
  ffmCenterCode: 'ZARAPOL',
  fetchedAt: '2026-07-15T10:00:00.000Z',
};

function operation() {
  return {
    parkingId: CONTEXT.ptl,
    sortingOperation: { brandId: '1', ffmCenterCode: CONTEXT.ffmCenterCode, id: CONTEXT.qu },
  };
}

test('v2 missing-SKU collector returns only normalized deficient rows and strips image secrets', async () => {
  const calls = [];
  const fixtures = [
    operation(),
    {
      totalItemsWithIncidences: 1,
      totalOrdersWithIncidences: 1,
      walls: [{ code: 'WU100', color: 'BLUE', numberOfIncidences: 1 }],
    },
    {
      wallCode: 'WU100',
      wallCellsAlreadyRegistered: [
        { cellOrder: 3, cellOrderId: 'ORDER-3', cellPosition: '3', cellExpectedSkus: 7, cellScannedSkus: 6 },
      ],
    },
    {
      wallCode: 'WU100', orderId: 'ORDER-3',
      items: [
        { sku: '0123/456/800', expectedQuantity: 2, scannedQuantity: 1, skuImageUrl: 'https://sisuapi.inditex.com/image/a.jpeg?token=private' },
        { sku: '0123/456/801', expectedQuantity: 1, scannedQuantity: 1 },
      ],
    },
  ];

  const report = await collectMissingSkuReport({
    ...CONTEXT,
    request: async call => {
      calls.push(call);
      return fixtures.shift();
    },
  });

  assert.deepEqual(calls.map(call => [call.method, call.path]), [
    ['GET', '/sorting-ptl-api/v1/sorting/PTL082A'],
    ['POST', '/sorting-ptl-api/v1/sorting/walls/summary'],
    ['POST', '/sorting-ptl-api/v1/sorting/walls/detail'],
    ['POST', '/sorting-ptl-api/v1/sorting/cells/detail'],
  ]);
  assert.equal(report.complete, true);
  assert.equal(report.summary.missingUnits, 1);
  assert.deepEqual(report.walls[0].items, [{
    cellPosition: '3', orderId: 'ORDER-3', sku: '0123/456/800',
    skuImageUrl: 'https://sisuapi.inditex.com/image/a.jpeg',
    expectedQuantity: 2, scannedQuantity: 1, missingQuantity: 1,
  }]);
  assert.equal(JSON.stringify(report).includes('private'), false);
});

test('v2 missing-SKU collector keeps successful walls and marks bounded non-auth failures partial', async () => {
  const report = await collectMissingSkuReport({
    ...CONTEXT,
    request: async call => {
      if (call.method === 'GET') return operation();
      if (call.path.endsWith('/walls/summary')) {
        return { walls: [
          { code: 'WU100', numberOfIncidences: 1 },
          { code: 'WU200', numberOfIncidences: 1 },
        ] };
      }
      if (call.path.endsWith('/walls/detail') && call.body.wallCode === 'WU200') {
        const error = new Error('upstream body must not escape');
        error.code = 'sisu_request_failed';
        error.status = 502;
        throw error;
      }
      if (call.path.endsWith('/walls/detail')) {
        return { wallCode: 'WU100', wallCellsAlreadyRegistered: [
          { cellOrder: 1, cellPosition: '1', cellOrderId: 'ORDER-1', cellExpectedSkus: 2, cellScannedSkus: 1 },
        ] };
      }
      return { wallCode: 'WU100', orderId: 'ORDER-1', items: [
        { sku: 'SKU-1', expectedQuantity: 2, scannedQuantity: 1 },
      ] };
    },
  });

  assert.equal(report.complete, false);
  assert.equal(report.walls.length, 1);
  assert.deepEqual(report.errors, [{ scope: 'wall', wallCode: 'WU200', code: 'sisu_request_failed' }]);
  assert.equal(JSON.stringify(report).includes('upstream body'), false);
});

test('v2 missing-SKU collector aborts the whole lookup on authorization failure', async () => {
  await assert.rejects(collectMissingSkuReport({
    ...CONTEXT,
    request: async call => {
      if (call.method === 'GET') return operation();
      const error = new Error('denied');
      error.status = 403;
      error.code = 'authorization_failed';
      throw error;
    },
  }), error => error.status === 403 && error.code === 'authorization_failed');
});
