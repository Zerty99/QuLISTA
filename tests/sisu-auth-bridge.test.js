const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const utils = require('../tools/sisu-capture-extension/auth-bridge-utils');
const networkUtilsUrl = pathToFileURL(path.join(
  __dirname,
  '..',
  'tools',
  'sisu-capture-extension',
  'auth-network-token.mjs',
)).href;

function jwt(claims) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.signature`;
}

test('auth bridge accepts only exact local QuLISTA origins', () => {
  assert.equal(utils.isTrustedQuListaOrigin('http://localhost:3000'), true);
  assert.equal(utils.isTrustedQuListaOrigin('http://127.0.0.1:3100'), true);
  assert.equal(utils.isTrustedQuListaOrigin('http://127.0.0.1:3200'), true);
  for (const origin of [
    'http://localhost.evil.com:3000',
    'http://192.168.1.20:3000',
    'https://localhost:3000',
    'http://localhost:3000/path',
    'http://localhost:80',
    'file:///',
    'null',
  ]) assert.equal(utils.isTrustedQuListaOrigin(origin), false, origin);
});

test('auth bridge window configuration round-trips only valid origin and nonce', () => {
  const sessionNonce = 'a'.repeat(43);
  const encoded = utils.encodeBridgeWindowName({ appOrigin: 'http://localhost:3000', sessionNonce });
  assert.deepEqual(utils.parseBridgeWindowName(encoded), {
    version: 1,
    appOrigin: 'http://localhost:3000',
    sessionNonce,
  });
  assert.equal(utils.parseBridgeWindowName('qulista-auth:not-base64'), null);
  assert.throws(() => utils.encodeBridgeWindowName({ appOrigin: 'http://localhost.evil.com:3000', sessionNonce }));
});

test('token selection excludes id and refresh fields and requires ten minutes of validity', () => {
  const now = 1_800_000_000;
  const idToken = jwt({ exp: now + 7200, token_use: 'id' });
  const shortAccess = jwt({ exp: now + 300, token_use: 'access' });
  const accessToken = jwt({ exp: now + 1800, token_use: 'access' });
  const futureAccess = jwt({ exp: now + 1800, nbf: now + 120, token_use: 'access' });
  const entries = [{
    key: 'oidc.user',
    value: JSON.stringify({
      id_token: idToken,
      refresh_token: idToken,
      short_access_token: shortAccess,
      access_token: accessToken,
      future_access_token: futureAccess,
    }),
  }];
  assert.equal(utils.chooseFreshAccessToken(entries, now), accessToken);
  assert.equal(utils.chooseFreshAccessToken([{ key: 'id_token', value: idToken }], now), null);
  assert.equal(utils.chooseFreshAccessToken([{
    key: 'oidc.user',
    value: JSON.stringify({ id_token: idToken }),
  }], now), null);
  assert.equal(utils.chooseFreshAccessToken([{ key: 'oidc.user', value: idToken }], now), null);
  assert.equal(utils.chooseFreshAccessToken([{ key: 'access_token', value: shortAccess }], now), null);
});

test('challenge guard rejects expired, far-future, and replayed challenges', () => {
  let now = 10_000;
  const guard = utils.createChallengeGuard(() => now);
  const challenge = 'b'.repeat(43);
  assert.equal(guard.consume(challenge, now + 12_000), true);
  assert.equal(guard.consume(challenge, now + 12_000), false);
  assert.equal(guard.consume('c'.repeat(43), now - 1), false);
  assert.equal(guard.consume('d'.repeat(43), now + 20_001), false);
  now += 1000;
  assert.equal(guard.consume('e'.repeat(43), now + 1000), true);
});

test('network token reader accepts only fresh SISU API Bearer headers', async () => {
  const networkUtils = await import(networkUtilsUrl);
  const now = 1_800_000_000;
  const accessToken = jwt({ exp: now + 1800, token_use: 'access' });
  const candidate = networkUtils.readFreshNetworkBearer({
    url: 'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/stations/status',
    headers: { authorization: `Bearer ${accessToken}` },
  }, now);

  assert.equal(candidate.token, `Bearer ${accessToken}`);
  assert.equal(candidate.info.source, 'network');
  assert.equal(candidate.info.expiresInSec, 1800);
  assert.equal(candidate.info.exp, now + 1800);
  assert.equal(candidate.info.tokenLength, accessToken.length);
  assert.doesNotMatch(JSON.stringify(candidate.info), /eyJ|Bearer/i);

  for (const input of [
    { url: 'http://sisuapi.inditex.com/status', headers: { Authorization: `Bearer ${accessToken}` } },
    { url: 'https://sisuapi.inditex.com.evil.test/status', headers: { Authorization: `Bearer ${accessToken}` } },
    { url: 'https://sisu.inditex.com/status', headers: { Authorization: `Bearer ${accessToken}` } },
    { url: 'https://sisuapi.inditex.com/status', headers: { Authorization: 'Basic abc' } },
    { url: 'https://sisuapi.inditex.com/status', headers: { Authorization: `Bearer ${jwt({ exp: now - 1 })}` } },
  ]) assert.equal(networkUtils.readFreshNetworkBearer(input, now), null);
});

test('network token reader handles Chrome header arrays without exposing the token in metadata', async () => {
  const networkUtils = await import(networkUtilsUrl);
  const now = 1_800_000_000;
  const accessToken = jwt({ exp: now + 1200 });
  const candidate = networkUtils.readFreshNetworkBearer({
    url: 'https://sisuapi.inditex.com/sorting-runner-api/v1/parkings/details',
    headers: [
      { name: 'Accept', value: 'application/json' },
      { name: 'AUTHORIZATION', value: `Bearer ${accessToken}` },
    ],
  }, now);

  assert.equal(candidate.token, `Bearer ${accessToken}`);
  assert.deepEqual(Object.keys(candidate.info).sort(), [
    'exp',
    'expiresInSec',
    'source',
    'tokenLength',
  ]);
});

test('extension manifest and bridge scripts keep the Bearer path narrow', () => {
  const extensionDir = path.join(__dirname, '..', 'tools', 'sisu-capture-extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, '0.5.0');
  assert.ok(Number(manifest.minimum_chrome_version) >= 118);
  assert.deepEqual(manifest.content_scripts, [{
    matches: ['https://sisu.inditex.com/*'],
    js: ['auth-bridge-utils.js', 'auth-bridge-content.js'],
    run_at: 'document_start',
    all_frames: false,
    world: 'ISOLATED',
  }]);
  const content = fs.readFileSync(path.join(extensionDir, 'auth-bridge-content.js'), 'utf8');
  const serviceWorker = fs.readFileSync(path.join(extensionDir, 'service-worker.js'), 'utf8');
  assert.doesNotMatch(content, /navigator\.clipboard|chrome\.storage|console\.|KEEPALIVE/i);
  assert.match(content, /event\.source !== window\.opener/);
  assert.match(content, /event\.origin !== config\.appOrigin/);
  assert.match(content, /auth:bridge-open/);
  assert.match(content, /auth:get-token/);
  assert.match(serviceWorker, /readFreshNetworkBearer/);
  assert.match(serviceWorker, /authTokensByTab/);
  assert.match(serviceWorker, /authOwnersByTab/);
  assert.doesNotMatch(serviceWorker, /chrome\.storage\.(?:local|sync|session).*authTokensByTab/i);
  const authRead = serviceWorker.indexOf('const candidate = readFreshNetworkBearer');
  const captureGuard = serviceWorker.indexOf('if (!attachedTabs.has(tabId)) return;', authRead);
  const capturePending = serviceWorker.indexOf('pendingRequests.set(', authRead);
  assert.ok(authRead >= 0 && captureGuard > authRead && capturePending > captureGuard,
    'auth-only debugger traffic must stop before the capture body pipeline');

  const v2Client = fs.readFileSync(path.join(__dirname, '..', 'v2', 'public', 'app.js'), 'utf8');
  assert.match(v2Client, /event\.source !== authBridgeWindow/);
  assert.match(v2Client, /event\.origin !== SISU_AUTH_ORIGIN/);
  assert.match(v2Client, /pending\.challenge !== data\.challenge/);
  assert.doesNotMatch(v2Client, /localStorage\.setItem\(SISU_BEARER_KEY/);
});
