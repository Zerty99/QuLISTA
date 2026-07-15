'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { collectMissingSkuReport } = require('../v2/domain/missing-skus');
const { createV2App } = require('../v2/http/create-app');
const { createSisuClient } = require('../v2/infrastructure/sisu-client');

const CONTEXT = {
  ptl: 'PTL082A',
  qu: 'QU0000000082',
  ffmCenterCode: 'ZARAPOL',
  fetchedAt: '2026-07-15T10:00:00.000Z',
};
const BEARER = 'Bearer eyJhbGciOiJub25lIn0.eyJleHAiOjk5OTk5OTk5OTl9.signature';

async function withServer(sisuClient, run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qulista-v2-missing-'));
  const instance = createV2App({ dataDir, localMode: true, sisuClient, clock: () => CONTEXT.fetchedAt });
  const server = http.createServer(instance.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run({ ...instance, baseUrl: `http://127.0.0.1:${server.address().port}` });
  } finally {
    await new Promise(resolve => server.close(resolve));
    instance.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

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

test('v2 missing-SKU API is read-only, block-bound, and keeps Bearer request-scoped', async () => {
  const received = [];
  const report = {
    ptl: CONTEXT.ptl, qu: CONTEXT.qu, fetchedAt: CONTEXT.fetchedAt, complete: true,
    summary: { wallsWithIncidences: 1, ordersWithIncidences: 1, uniqueSkus: 1, missingUnits: 1 },
    walls: [{ code: 'WU100', missingUnits: 1, items: [{
      cellPosition: '3', orderId: 'ORDER-3', sku: 'SKU-1', skuImageUrl: '',
      expectedQuantity: 2, scannedQuantity: 1, missingQuantity: 1,
    }] }], errors: [],
  };
  const sisuClient = {
    async missingSkus(input) {
      received.push(input);
      return report;
    },
  };

  await withServer(sisuClient, async ({ baseUrl, workspace }) => {
    let state = workspace.execute({
      type: 'blocked.add', expectedRevision: workspace.snapshot().revision,
      payload: { qu: 'QU82', ptl: 'PTL82A', reason: 'missing_items', missingQty: 1 },
    });
    const missingBlockId = state.work.blocked[0].id;
    state = workspace.execute({
      type: 'blocked.add', expectedRevision: state.revision,
      payload: { qu: 'QU83', ptl: 'PTL83A', reason: 'container_not_parked' },
    });
    const otherBlockId = state.work.blocked.find(item => item.qu === 'QU0000000083').id;
    const revision = state.revision;

    const response = await fetch(`${baseUrl}/api/v2/missing-skus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-SISU-Authorization': BEARER },
      body: JSON.stringify({ blockedId: missingBlockId, ffmCenterCode: CONTEXT.ffmCenterCode }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.report, report);
    assert.equal(workspace.snapshot().revision, revision, 'read-only lookup does not mutate workflow state');
    assert.deepEqual(received, [{
      authorization: BEARER, blockedId: missingBlockId,
      ptl: CONTEXT.ptl, qu: CONTEXT.qu, ffmCenterCode: CONTEXT.ffmCenterCode,
    }]);
    assert.equal(JSON.stringify(body).includes(BEARER), false);

    const wrongReason = await fetch(`${baseUrl}/api/v2/missing-skus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QuLISTA-SISU-Authorization': BEARER },
      body: JSON.stringify({ blockedId: otherBlockId, ffmCenterCode: CONTEXT.ffmCenterCode }),
    });
    assert.equal(wrongReason.status, 409);
    assert.equal((await wrongReason.json()).error.code, 'missing_sku_block_required');
    assert.equal(received.length, 1);
  });
});

test('v2 typed SISU client uses only the exact missing-SKU GET and POST routes', async () => {
  const calls = [];
  const client = createSisuClient({
    now: () => CONTEXT.fetchedAt,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      const pathname = new URL(url).pathname;
      const payload = pathname.endsWith('/PTL082A') ? operation() : {
        totalItemsWithIncidences: 0,
        totalOrdersWithIncidences: 0,
        walls: [],
      };
      const body = JSON.stringify(payload);
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
      });
    },
  });

  const report = await client.missingSkus({
    authorization: BEARER,
    ptl: CONTEXT.ptl,
    qu: CONTEXT.qu,
    ffmCenterCode: CONTEXT.ffmCenterCode,
  });

  assert.equal(report.complete, true);
  assert.deepEqual(calls.map(call => [call.options.method, new URL(call.url).pathname]), [
    ['GET', '/sorting-ptl-api/v1/sorting/PTL082A'],
    ['POST', '/sorting-ptl-api/v1/sorting/walls/summary'],
  ]);
  assert.equal(calls[0].options.body, undefined);
  assert.equal(calls[0].options.headers.Authorization, BEARER);
  assert.equal(JSON.stringify(report).includes(BEARER), false);
});
