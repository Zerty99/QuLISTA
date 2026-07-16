const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const { collectMissingSkuReport } = require('../missing-skus');

describe('missing SKU report', () => {
  test('collects only deficient SKU rows from incident walls and cells', async () => {
    const calls = [];
    const fixtures = [
      {
        parkingId: 'PTL082A',
        sortingOperation: { brandId: '1', ffmCenterCode: 'ZARAPOL', id: 'QU0000000082' },
      },
      {
        totalItemsWithIncidences: 1,
        totalOrdersWithIncidences: 1,
        walls: [
          { code: 'WU100', color: 'BLUE', numberOfIncidences: 1 },
          { code: 'WU200', color: 'RED', numberOfIncidences: 0 },
        ],
      },
      {
        wallCode: 'WU100',
        wallCellsAlreadyRegistered: [
          { cellOrder: 3, cellOrderId: 'ORDER-3', cellPosition: '3', cellExpectedSkus: 7, cellScannedSkus: 6 },
          { cellOrder: 4, cellOrderId: 'ORDER-4', cellPosition: '4', cellExpectedSkus: 2, cellScannedSkus: 2 },
        ],
      },
      {
        wallCode: 'WU100',
        orderId: 'ORDER-3',
        items: [
          { sku: '0123/456/800', expectedQuantity: 2, scannedQuantity: 1, skuImageUrl: 'https://sisuapi.inditex.com/image/a.jpeg?token=private' },
          { sku: '0123/456/801', expectedQuantity: 1, scannedQuantity: 1, skuImageUrl: 'https://sisuapi.inditex.com/image/b.jpeg' },
        ],
      },
    ];
    const report = await collectMissingSkuReport({
      ptl: 'PTL082A',
      qu: 'QU0000000082',
      ffmCenterCode: 'ZARAPOL',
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
    assert.equal(calls[3].body.cellId, '3');
    assert.deepEqual(report.summary, {
      wallsWithIncidences: 1,
      ordersWithIncidences: 1,
      uniqueSkus: 1,
      missingUnits: 1,
      upstreamOrdersWithIncidences: 1,
      upstreamItemsWithIncidences: 1,
    });
    assert.equal(report.walls[0].code, 'WU100');
    assert.deepEqual(report.walls[0].items, [{
      cellPosition: '3',
      orderId: 'ORDER-3',
      sku: '0123/456/800',
      skuImageUrl: 'https://sisuapi.inditex.com/image/a.jpeg',
      expectedQuantity: 2,
      scannedQuantity: 1,
      missingQuantity: 1,
    }]);
  });

  test('rejects a sorting operation for a different quadrant', async () => {
    await assert.rejects(() => collectMissingSkuReport({
      ptl: 'PTL082A',
      qu: 'QU0000000082',
      ffmCenterCode: 'ZARAPOL',
      request: async () => ({
        parkingId: 'PTL082A',
        sortingOperation: { brandId: '1', ffmCenterCode: 'ZARAPOL', id: 'QU0000000099' },
      }),
    }), error => error.code === 'SORTING_OPERATION_MISMATCH');
  });

  test('does not request wall details when SISU reports no incidences', async () => {
    let calls = 0;
    const report = await collectMissingSkuReport({
      ptl: 'PTL082A',
      qu: 'QU0000000082',
      ffmCenterCode: 'ZARAPOL',
      request: async () => {
        calls++;
        if (calls === 1) {
          return {
            parkingId: 'PTL082A',
            sortingOperation: { brandId: '1', ffmCenterCode: 'ZARAPOL', id: 'QU0000000082' },
          };
        }
        return { totalItemsWithIncidences: 0, totalOrdersWithIncidences: 0, walls: [] };
      },
    });
    assert.equal(calls, 2);
    assert.equal(report.walls.length, 0);
    assert.equal(report.summary.missingUnits, 0);
  });
});
