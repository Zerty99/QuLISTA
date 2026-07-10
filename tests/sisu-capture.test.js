const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const moduleUrl = pathToFileURL(path.join(__dirname, '..', 'tools', 'sisu-capture-extension', 'capture-utils.mjs')).href;

test('work capture limits collection to approved operational pages and API domains', async () => {
  const utils = await import(moduleUrl);
  assert.equal(utils.isSisuPageUrl('https://sisu.inditex.com/pda-sorting/show-stations'), true);
  assert.equal(utils.isCapturePageUrl('https://fsk.inditex.com/parking-administration'), true);
  assert.equal(utils.isCapturePageUrl('https://pl-waystation.inviteks.com/quadrants'), true);
  assert.equal(utils.isCapturePageUrl('https://login.inditex.com/oauth/authorize'), false);
  assert.equal(utils.isSisuPageUrl('https://example.com/sisu'), false);
  assert.equal(utils.isCapturePageUrl('https://example.com/fsk'), false);
  assert.equal(utils.isAllowedNetworkUrl('https://sisuapi.inditex.com/sorting/detail/PTL001A'), true);
  assert.equal(utils.isAllowedNetworkUrl('wss://events.inditex.com/sisu/updates'), true);
  assert.equal(utils.isAllowedNetworkUrl('https://login.inditex.com/oauth/token'), false);
  assert.equal(utils.isAllowedNetworkUrl('http://sisuapi.inditex.com/sorting/detail/PTL001A'), false);
});

test('SISU capture redacts credentials without removing operational codes', async () => {
  const utils = await import(moduleUrl);
  const payload = utils.sanitizePayload({
    accessToken: 'secret-token',
    nested: { authorization: 'Bearer abc.def.ghi' },
    quadrantCode: 'QU000123',
    parkingCode: 'PK2-0042',
  });
  assert.equal(payload.accessToken, utils.REDACTED);
  assert.equal(payload.nested.authorization, utils.REDACTED);
  assert.equal(payload.quadrantCode, 'QU000123');
  assert.equal(payload.parkingCode, 'PK2-0042');
});

test('SISU capture sanitizes URLs and headers', async () => {
  const utils = await import(moduleUrl);
  const url = utils.sanitizeUrl('https://sisuapi.inditex.com/details?access_token=secret&parkingCode=PK2#fragment');
  assert.match(url, /access_token=%5BREDACTED%5D/);
  assert.match(url, /parkingCode=PK2/);
  assert.doesNotMatch(url, /fragment/);

  const headers = utils.sanitizeHeaders({
    Authorization: 'Bearer secret',
    Cookie: 'session=secret',
    ffmcentercode: 'ZARAPOL',
  });
  assert.equal(headers.Authorization, utils.REDACTED);
  assert.equal(headers.Cookie, utils.REDACTED);
  assert.equal(headers.ffmcentercode, 'ZARAPOL');
});

test('SISU capture classifies PTL and parking workflows', async () => {
  const utils = await import(moduleUrl);
  assert.equal(utils.classifyCapture('https://sisuapi.inditex.com/show-stations/status'), 'ptl-list');
  assert.equal(utils.classifyCapture('https://sisuapi.inditex.com/sorting/detail/PTL021A'), 'ptl-detail');
  assert.equal(utils.classifyCapture('https://parkingapi.inditex.com/details', 'https://sisu.inditex.com/parking-admin/home'), 'pk2');
  assert.equal(utils.classifyCapture('https://fsk.inditex.com/api/quadrants'), 'fsk');
  assert.equal(utils.classifyCapture('https://api.inditex.com/quadrants', 'https://pl-waystation.inviteks.com/home'), 'pl-waystation');
  assert.equal(utils.classifyCapture('https://sisuapi.inditex.com/another-api'), 'sisu-api');
});
