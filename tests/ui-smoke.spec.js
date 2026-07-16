const { expect, test } = require('@playwright/test');
const path = require('node:path');
const { createHistoryStore } = require('../history-store');

const ACCESS_KEY = 'playwright-access-key-2026';

function collectRuntimeErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return errors;
}

async function unlockNetworkMode(page, { verifyWrongKey = false, url = '/' } = {}) {
  await page.goto(url);
  await expect(page.locator('#modalNetworkAccess')).toBeVisible();

  if (verifyWrongKey) {
    await page.locator('#networkAccessKey').fill('wrong-access-key-0000');
    await page.getByRole('button', { name: /Увійти/ }).click();
    await expect(page.locator('#networkAccessStatus')).toContainText('Невірний');
  }

  await page.locator('#networkAccessKey').fill(ACCESS_KEY);
  await page.getByRole('button', { name: /Увійти/ }).click();
  await expect(page.locator('#modalNetworkAccess')).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await expect(page.locator('#tabsNav')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/sisu/runner/parkings/refresh', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      snapshot: {
        snapshotId: `ui-runner-${Date.now()}`,
        observedAt: new Date().toISOString(),
        complete: true,
        pageCount: 1,
        recordCount: 0,
      },
      current: [],
      stats: { current: 0, ready: 0, events: 0, snapshots: 1, imports: 0 },
    }),
  }));
});

test('LAN access rejects a wrong key and keeps a valid key for the tab', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page, { verifyWrongKey: true });

  await page.reload();
  await expect(page.locator('#modalNetworkAccess')).toBeHidden();
  const status = await page.evaluate(() => fetch('/api/auth/status').then(response => response.json()));
  expect(status).toEqual({ required: true, authenticated: true });
  expect(runtimeErrors).toEqual([]);
});

test('server address is available in settings without a top banner', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);

  await expect(page.locator('.app > .server-banner')).toHaveCount(0);
  await expect(page.locator('.app > #serverConnectionSettings')).toHaveCount(0);

  await page.locator('[data-tab="settings"]').click();
  const connectionSettings = page.locator('#serverConnectionSettings');
  await expect(connectionSettings).toBeVisible();
  await expect(page.locator('#serverConnectionTitle')).toContainText('Мережевий режим');
  await expect(page.locator('#serverConnectionLabel')).toHaveText('Посилання для інших:');
  await expect(page.locator('#serverURL')).toHaveText(/^http:\/\/[^/]+:3100$/);
  await expect(page.locator('#btnCopyURL')).toHaveText('📋 Копіювати');

  await page.locator('#langSelect').selectOption('pl');
  await expect(page.locator('#serverConnectionTitle')).toContainText('Tryb sieciowy');
  await expect(page.locator('#serverConnectionLabel')).toHaveText('Link dla innych:');
  expect(runtimeErrors).toEqual([]);
});

test('SISU bridge uses a one-time challenge and keeps Bearer only in this tab', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Auth protocol is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const clientLogs = [];
  const makeBearer = (marker, ttlSeconds) => {
    const payload = Buffer.from(JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
      token_use: 'access',
      marker,
    })).toString('base64url');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  };
  const bearerA = makeBearer('bridge-ui-token-a', 3600);
  const bearerB = makeBearer('bridge-ui-token-b', 5400);

  await page.route('**/api/log/client', async route => {
    try {
      clientLogs.push(JSON.parse(route.request().postData() || '{}'));
    } catch {}
    await route.continue();
  });

  await page.context().route('https://sisu.inditex.com/**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><meta charset="utf-8"><title>SISU bridge fixture</title><script>
        const encoded = window.name.slice('qulista-auth:'.length).replace(/-/g, '+').replace(/_/g, '/');
        const config = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
        const documentNonce = 'd'.repeat(43);
        let token = ${JSON.stringify(bearerA)};
        const send = payload => window.opener.postMessage({
          version: 1,
          sessionNonce: config.sessionNonce,
          documentNonce,
          ...payload,
        }, config.appOrigin);
        const authInfo = () => {
          const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(token.split('.')[1].length / 4) * 4, '=')));
          return { source: 'network', exp: claims.exp, expiresInSec: claims.exp - Math.floor(Date.now() / 1000), tokenLength: token.length - 7, revision: token === ${JSON.stringify(bearerA)} ? 1 : 2 };
        };
        window.addEventListener('message', event => {
          const data = event.data || {};
          if (event.source !== window.opener || event.origin !== config.appOrigin || data.type !== 'qulista-auth-challenge') return;
          send({ type: 'qulista-auth-token', challenge: 'x'.repeat(43), token, source: 'network', auth: authInfo() });
          window.__lastResponse = { type: 'qulista-auth-token', challenge: data.challenge, token, source: 'network', auth: authInfo() };
          setTimeout(() => send(window.__lastResponse), 20);
        });
        window.__replay = () => window.__lastResponse && send(window.__lastResponse);
        window.__rotate = () => {
          token = ${JSON.stringify(bearerB)};
          send({ type: 'qulista-auth-token-available', source: 'network', auth: authInfo() });
        };
        send({ type: 'qulista-auth-ready', extensionVersion: '0.4.0', capabilities: { network: true, storage: true }, networkMode: 'auth' });
      <\/script>`,
    });
  });
  await page.route('**/api/sisu/stations/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      content: {
        createdPtls: [],
        sortingPtls: [{ parkingId: 'PTL099A', quadrantCode: 'QU9999999999', sortingStationStatus: 'SORTING' }],
        sortedPtls: [],
      },
      page: 0, size: 10000, totalElements: 1, totalPages: 1,
    }),
  }));
  await page.route('**/proxy?url=*', route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    const ptl = target.match(/PTL\d{3}A/)?.[0] || 'PTL000A';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ sortingStation: ptl, sortingStationStatus: 'EMPTY', totalSku: 0, sortedSku: 0 }),
    });
  });
  await page.route('**/api/sisu/runner/parkings/refresh', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      snapshot: { snapshotId: 'bridge-ui-snapshot', observedAt: new Date().toISOString(), complete: true, pageCount: 1, recordCount: 0 },
      current: [],
      stats: { current: 0, ready: 0, events: 0, snapshots: 1, imports: 0 },
    }),
  }));

  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    await fetch('/api/ptl-list', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '[]' });
    await fetch('/api/dashboard', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await fetch('/api/blocked', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '[]' });
    localStorage.setItem('qulista_prepopulated', 'true');
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="settings"]').click();
  await expect(page.locator('#tab-settings')).toBeVisible();

  const popupPromise = page.waitForEvent('popup');
  await page.locator('#btnAutoGetToken').click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qulista_auth_token'))).toBe(bearerA);
  await expect(page.locator('#apiTestStatus')).toContainText('SISU підключено');
  await expect(page.locator('#settingsAuthToken')).toHaveValue('');
  expect(await page.evaluate(() => localStorage.getItem('qulista_auth_token'))).toBe(null);
  expect(page.url()).not.toContain('token');

  await popup.evaluate(() => window.__rotate());
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qulista_auth_token'))).toBe(bearerB);
  await expect.poll(() => clientLogs.some(entry => entry.event === 'auth_bridge_token_available')).toBe(true);
  await expect.poll(() => clientLogs.filter(entry => entry.event === 'auth_bridge_token_accepted').length).toBeGreaterThanOrEqual(2);
  const serializedLogs = JSON.stringify(clientLogs);
  expect(serializedLogs).not.toContain(bearerA);
  expect(serializedLogs).not.toContain(bearerB);
  expect(serializedLogs).not.toContain('bridge-ui-token-a');
  expect(serializedLogs).not.toContain('bridge-ui-token-b');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="settings"]').click();
  await expect(page.locator('#apiTestStatus')).toContainText('після перезавантаження');
  expect(await page.evaluate(() => sessionStorage.getItem('qulista_auth_token'))).toBe(bearerB);

  await page.locator('#btnDisconnectSisu').click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qulista_auth_token'))).toBe(null);
  await popup.evaluate(() => window.__replay());
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => sessionStorage.getItem('qulista_auth_token'))).toBe(null);
  await expect(page.locator('#apiTestStatus')).toContainText('відключено');
  expect(runtimeErrors).toEqual([]);
});

test('all primary tabs render and support keyboard navigation', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);

  const tabs = ['blocked', 'dashboard', 'runner', 'assignment', 'scanner', 'settings', 'history'];
  for (const tab of tabs) {
    await page.locator(`[data-tab="${tab}"]`).click();
    await expect(page.locator(`#tab-${tab}`)).toBeVisible();
    await expect(page.locator(`[data-tab="${tab}"]`)).toHaveAttribute('aria-selected', 'true');
  }

  const blockedTab = page.locator('[data-tab="blocked"]');
  await blockedTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-tab="dashboard"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-dashboard')).toBeVisible();
  expect(runtimeErrors).toEqual([]);
});

test('runner task closes immediately without asking for a parking login', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Runner completion behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  let runnerListRequests = 0;
  await page.addInitScript(() => {
    const originalSetInterval = window.setInterval.bind(window);
    window.setInterval = (callback, delay, ...args) => (
      originalSetInterval(callback, delay === 10000 ? 150 : delay, ...args)
    );
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/runner-tasks' && request.method() === 'GET') runnerListRequests++;
  });
  await unlockNetworkMode(page);

  const taskId = `runner-fast-complete-${Date.now()}`;
  const task = {
    id: taskId,
    sourceKey: taskId,
    status: 'open',
    ptl: 'PTL087A',
    qu: 'QU8700000001',
    createdAt: new Date().toISOString(),
  };
  await page.evaluate(async taskToCreate => {
    const response = await fetch('/api/runner-tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(taskToCreate),
    });
    if (!response.ok) throw new Error(`Cannot seed runner task: HTTP ${response.status}`);
  }, task);

  let releaseCompletion;
  const completionReleased = new Promise(resolve => { releaseCompletion = resolve; });
  let observeCompletion;
  const completionObserved = new Promise(resolve => { observeCompletion = resolve; });
  await page.route(`**/api/runner-tasks/${taskId}/complete`, async route => {
    observeCompletion();
    await completionReleased;
    await route.continue();
  });

  const dialogs = [];
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="runner"]').click();
  await expect(page.locator('#runnerName')).toHaveCount(0);
  const runnerCard = page.locator('.runner-card', { hasText: task.ptl });
  await expect(runnerCard).toBeVisible();

  await runnerCard.getByRole('button', { name: /Запарковано|Zaparkowane/ }).click();
  await completionObserved;
  await expect(runnerCard).toHaveCount(0);
  expect(dialogs).toEqual([]);
  const runnerReadsBeforeHeldSync = runnerListRequests;
  await expect.poll(() => runnerListRequests).toBeGreaterThan(runnerReadsBeforeHeldSync);
  await expect(runnerCard).toHaveCount(0);

  releaseCompletion();
  await expect(page.locator('#toastContainer')).toContainText(/Завдання закрито|Zadanie zamknięte/);
  await expect.poll(() => page.evaluate(async id => {
    const tasks = await fetch('/api/runner-tasks?limit=2000', { cache: 'no-store' }).then(response => response.json());
    const history = await fetch('/api/history/sessions?qu=QU8700000001&limit=100', { cache: 'no-store' })
      .then(response => response.json());
    return {
      operational: tasks.some(item => item.id === id),
      completedInHistory: history.some(item => item.taskId === id && item.event === 'runner_completed'),
    };
  }, taskId)).toEqual({ operational: false, completedInHistory: true });
  expect(runtimeErrors).toEqual([]);
});

test('history stays lazy, paginates, and reuses the loaded page', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'History loading is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const calls = [];
  const historyPaths = new Set([
    '/api/history/notes',
    '/api/history/blocked',
    '/api/history/ptl',
    '/api/history/checks',
    '/api/history/sessions',
    '/api/history/assignment',
  ]);

  await page.route('**/api/history/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET' || !historyPaths.has(url.pathname)) return route.continue();
    calls.push({
      path: url.pathname,
      limit: url.searchParams.get('limit'),
      offset: url.searchParams.get('offset'),
    });
    const offset = Number(url.searchParams.get('offset') || 0);
    const records = url.pathname === '/api/history/checks'
      ? Array.from({ length: offset === 0 ? 51 : 1 }, (_, index) => ({
        id: `lazy-check-${offset + index}`,
        timestamp: new Date(Date.UTC(2026, 6, 12, 10, 0, offset + index)).toISOString(),
        ptl: 'PTL042A',
        qu: `QU${String(offset + index).padStart(10, '0')}`,
        result: 'ok',
        status: 'active',
        sorted: 1,
        total: 2,
        users: [],
      }))
      : [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(records) });
  });

  await unlockNetworkMode(page);
  await page.waitForTimeout(150);
  expect(calls).toEqual([]);
  await expect(page.locator('#tab-history tbody tr')).toHaveCount(0);
  await expect(page.locator('#historyNotesList > *')).toHaveCount(0);

  await page.locator('[data-tab="blocked"]').focus();
  await page.keyboard.press('End');
  await expect(page.locator('[data-tab="history"]')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => calls.length).toBe(6);
  expect(new Set(calls.map(call => call.path))).toEqual(historyPaths);
  expect(calls.every(call => call.limit === '51' && call.offset === '0')).toBe(true);
  await expect(page.locator('#historyChecksBody tr')).toHaveCount(50);
  await expect(page.locator('#historyPageLabel')).toContainText('1');
  await expect(page.locator('#btnHistoryNext')).toBeEnabled();

  const callsAfterFirstPage = calls.length;
  await page.locator('#langSelect').selectOption('pl');
  await page.waitForTimeout(100);
  expect(calls).toHaveLength(callsAfterFirstPage);
  await expect(page.locator('.history-pagination')).toHaveAttribute('aria-label', 'Strony historii');

  await page.locator('#btnHistoryNext').click();
  await expect.poll(() => calls.length).toBe(12);
  expect(calls.slice(6).every(call => call.limit === '51' && call.offset === '50')).toBe(true);
  await expect(page.locator('#historyChecksBody tr')).toHaveCount(1);
  await expect(page.locator('#historyPageLabel')).toContainText('2');
  await expect(page.locator('#btnHistoryPrev')).toBeEnabled();
  await expect(page.locator('#btnHistoryNext')).toBeDisabled();

  await page.locator('[data-tab="blocked"]').click();
  await page.locator('[data-tab="history"]').click();
  await page.waitForTimeout(100);
  expect(calls).toHaveLength(12);
  expect(runtimeErrors).toEqual([]);
});

test('history coalesces repeated renders while one page is loading', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'History loading is viewport-independent');
  const historyPaths = new Set([
    '/api/history/notes',
    '/api/history/blocked',
    '/api/history/ptl',
    '/api/history/checks',
    '/api/history/sessions',
    '/api/history/assignment',
  ]);
  const counts = new Map(Array.from(historyPaths, path => [path, 0]));
  let releaseRequests;
  const requestGate = new Promise(resolve => { releaseRequests = resolve; });

  await page.route('**/api/history/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET' || !historyPaths.has(url.pathname)) return route.continue();
    counts.set(url.pathname, counts.get(url.pathname) + 1);
    await requestGate;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  await unlockNetworkMode(page);
  await page.locator('[data-tab="history"]').click();
  await expect.poll(() => Array.from(counts.values()).reduce((sum, count) => sum + count, 0)).toBe(6);
  await page.locator('#langSelect').selectOption('pl');
  await page.locator('[data-tab="history"]').click();
  await page.locator('[data-tab="history"]').click();
  await page.waitForTimeout(100);
  expect(Array.from(counts.values())).toEqual([1, 1, 1, 1, 1, 1]);

  releaseRequests();
  await expect(page.locator('#historyPageLabel')).toContainText('1');
  expect(Array.from(counts.values())).toEqual([1, 1, 1, 1, 1, 1]);
});

test('history retries the server after a temporary fallback', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'History loading is viewport-independent');
  const historyPaths = new Set([
    '/api/history/notes',
    '/api/history/blocked',
    '/api/history/ptl',
    '/api/history/checks',
    '/api/history/sessions',
    '/api/history/assignment',
  ]);
  let calls = 0;

  await page.route('**/api/history/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET' || !historyPaths.has(url.pathname)) return route.continue();
    calls++;
    if (url.pathname === '/api/history/notes' && calls <= historyPaths.size) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"temporary"}' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  await unlockNetworkMode(page);
  await page.locator('[data-tab="history"]').click();
  await expect.poll(() => calls).toBe(6);
  await page.locator('[data-tab="blocked"]').click();
  await page.locator('[data-tab="history"]').click();
  await expect.poll(() => calls).toBe(12);
  await expect(page.locator('#historyPageLabel')).toContainText('1');
});

test('legacy browser history migrates only after the application is ready', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Startup migration is viewport-independent');
  let releaseMigration;
  let migrationRequests = 0;
  const migrationGate = new Promise(resolve => { releaseMigration = resolve; });

  await page.addInitScript(() => {
    localStorage.setItem('qulista_history_checks', JSON.stringify([{
      id: 'deferred-browser-history',
      timestamp: '2026-07-11T08:00:00.000Z',
      ptl: 'PTL008A',
      qu: 'QU0000000008',
      result: 'ok',
    }]));
  });
  await page.route('**/api/history/checks', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    migrationRequests++;
    await migrationGate;
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"count":1}' });
  });

  await unlockNetworkMode(page);
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await expect.poll(() => migrationRequests).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('qulista_history_checks'))).not.toBe(null);
  releaseMigration();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('qulista_history_checks'))).toBe(null);
});

test('direct history hash loads exactly one page after access is unlocked', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'History loading is viewport-independent');
  const calls = [];
  await page.route('**/api/history/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') return route.continue();
    calls.push(url.pathname);
    const body = url.pathname === '/api/history/blocked'
      ? JSON.stringify([{ id: 'hash-history-entry', timestamp: '2026-07-12T10:00:00.000Z', action: 'added', ptl: 'PTL077A', qu: 'QU0000000077' }])
      : '[]';
    return route.fulfill({ status: 200, contentType: 'application/json', body });
  });

  await unlockNetworkMode(page, { url: '/#history' });
  await expect(page.locator('[data-tab="history"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-history')).toBeVisible();
  await expect(page.locator('#historyBlockedBody')).toContainText('QU0000000077');
  await expect.poll(() => calls.length).toBe(6);
  expect(new Set(calls).size).toBe(6);
});

test('old browser current state stays empty until this server runtime provides live data', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Runtime state contract is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await page.addInitScript(() => {
    localStorage.setItem('qulista_prepopulated', 'true');
    localStorage.setItem('qulista_dashboard_data', JSON.stringify({
      PTL077A: { ptl: 'PTL077A', qu: 'QU7777777777', status: 'active' },
    }));
  });
  await page.route('**/api/dashboard/state', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ runtimeId: 'empty-browser-runtime', current: {}, meta: { lastSuccessfulAt: null } }),
  }));
  await page.route('**/api/parking/state*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      runtimeId: 'empty-browser-runtime', current: [], events: [], snapshots: [],
      latestLiveSnapshot: null, stats: { current: 0, ready: 0, events: 0, snapshots: 0, imports: 0 },
    }),
  }));

  await unlockNetworkMode(page);
  await page.locator('[data-tab="dashboard"]').click();
  await expect(page.locator('#ptlGrid')).not.toContainText('QU7777777777');
  await page.locator('[data-tab="assignment"]').click();
  await expect(page.locator('#assignmentParkedCount')).toHaveText('0');
  await expect(page.locator('#assignmentPickedCount')).toHaveText('0');
  await expect(page.locator('#assignmentPickingCount')).toHaveText('0');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('qulista_dashboard_data'))).toBe(null);
  expect(runtimeErrors).toEqual([]);
});

test('a delayed QU card response cannot restore an older server runtime', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Runtime race is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  let runtimeId = 'card-runtime-a';
  await page.route('**/api/dashboard/state', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ runtimeId, current: {}, meta: { lastSuccessfulAt: null } }),
  }));
  await page.route('**/api/parking/state*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ runtimeId, current: [], events: [], snapshots: [], latestLiveSnapshot: null, stats: {} }),
  }));
  await page.route('**/api/quadrants/search*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, runtimeId: 'card-runtime-a', count: 1, items: [{ qu: 'QU1111111111' }] }),
  }));
  await page.route('**/api/quadrants/QU1111111111', async route => {
    await new Promise(resolve => setTimeout(resolve, 250));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true, runtimeId: 'card-runtime-a', qu: 'QU1111111111',
        live: { fresh: true, stage: 'ready', parking: { pc: 'PK011' }, ptl: null },
        blocked: null, sorters: [], summary: { lastRecordedStage: 'ready' }, timeline: [],
      }),
    });
  });

  await unlockNetworkMode(page);
  await page.locator('[data-tab="history"]').click();
  const oldCardRequest = page.waitForRequest(request => request.url().includes('/api/quadrants/QU1111111111'));
  await page.locator('#quadrantLookupInput').fill('QU1111111111');
  await page.locator('#quadrantLookupForm').press('Enter');
  await oldCardRequest;
  runtimeId = 'card-runtime-b';
  await page.locator('[data-tab="assignment"]').click();
  await page.waitForTimeout(400);
  await page.locator('[data-tab="history"]').click();
  await expect(page.locator('#quadrantCard')).toBeHidden();
  await expect(page.locator('#tab-history')).not.toContainText('QU1111111111');
  expect(runtimeErrors).toEqual([]);
});

test('partial QU search opens one historical card and clears it for an unknown QU', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  const dataDir = path.join(__dirname, '..', 'test-results', 'runtime-data');
  const store = createHistoryStore({ dataDir });
  store.confirmSorterMapping({
    rfid: '000000009000',
    poz: 'POZ9000',
    name: 'Card test sorter',
    confirmedAt: new Date().toISOString(),
    confirmedBy: 'playwright',
    source: 'playwright',
  });
  store.appendQuadrantEvents([{
    eventId: 'playwright-quadrant-card-issued',
    qu: 'QU9090909090',
    sourceKey: 'playwright-card-order',
    eventType: 'issued_to_sorter',
    source: 'assignment',
    observedAt: new Date().toISOString(),
    timePrecision: 'manual',
    pk: 'PK014',
    ptl: 'PTL014A',
    rfid: '000000009000',
    poz: 'POZ9000',
    actors: ['POZ9000'],
    payload: { actualPtl: 'PTL014A' },
  }]);
  store.close();

  await unlockNetworkMode(page);
  await page.locator('[data-tab="history"]').click();
  await page.locator('#quadrantLookupInput').fill('909090');
  await page.locator('#quadrantLookupForm').press('Enter');
  const result = page.locator('[data-quadrant-result="QU9090909090"]');
  await expect(result).toBeVisible();
  await result.click();
  await expect(page.locator('#quadrantCardTitle')).toHaveText('QU9090909090');
  await expect(page.locator('#quadrantCardTitle')).toBeFocused();
  await expect(page.locator('#quadrantCard')).toContainText('PK014');
  await expect(page.locator('#quadrantCard')).toContainText('PTL014A');
  await expect(page.locator('#quadrantCard')).toContainText('POZ9000');
  await expect(page.locator('#quadrantCard')).toContainText('000000009000');
  const width = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
  expect(width.document).toBeLessThanOrEqual(width.viewport + 1);

  await page.locator('#quadrantLookupInput').fill('QU8765432109');
  await page.locator('#quadrantLookupForm').press('Enter');
  await expect(page.locator('#quadrantCard')).toBeHidden();
  await expect(page.locator('#quadrantLookupStatus')).toContainText(/не знайдено|nie znaleziono/i);
  expect(runtimeErrors).toEqual([]);
});

test('assignment accepts exactly four POZ digits without RFID registration', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'POZ validation is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  let issuePayload = null;
  await page.route('**/api/assignment/issue', async route => {
    issuePayload = JSON.parse(route.request().postData() || '{}');
    await route.continue();
  });
  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    await fetch('/api/assignment?keepSorters=false', { method: 'DELETE' });
    const created = await fetch('/api/assignment/orders', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ qu: 'QU0007777777', pc: 'PK077', status: 'ready' }),
    }).then(response => response.json());
    await fetch(`/api/assignment/orders/${encodeURIComponent(created.order.id)}/queue`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'enqueue' }),
    });
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="assignment"]').click();
  await expect(page.locator('#btnAssignmentReset')).toHaveCount(0);
  await expect(page.locator('#assignmentRegister')).toHaveCount(0);
  await expect(page.locator('#assignmentPrzInput')).toHaveCount(0);

  for (const invalid of ['777', 'ABCD']) {
    await page.locator('#assignmentRefInput').fill(invalid);
    await page.locator('#btnAssignmentIssue').click();
    await expect(page.locator('#assignmentRefInput')).toHaveAttribute('aria-invalid', 'true');
  }

  await page.locator('#assignmentRefInput').fill('7777');
  await page.locator('#btnAssignmentIssue').click();
  await expect.poll(() => issuePayload).toEqual({ pozDigits: '7777' });
  await expect(page.locator('#assignmentRefInput')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#assignmentActiveList')).toContainText('QU0007777777');
  await expect(page.locator('#assignmentActiveList')).toContainText('POZ7777');
  expect(runtimeErrors).toEqual([]);
});

test('assignment result keeps the issued QU and PK when the UI language changes', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Language behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/assignment?keepSorters=false', { method: 'DELETE', headers });
    for (const [qu, pc] of [['QU0001111111', 'PK011'], ['QU0002222222', 'PK022']]) {
      const created = await fetch('/api/assignment/orders', {
        method: 'POST',
        headers,
        body: JSON.stringify({ qu, pc, status: 'ready' }),
      }).then(response => response.json());
      await fetch(`/api/assignment/orders/${encodeURIComponent(created.order.id)}/queue`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ action: 'enqueue' }),
      });
    }
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="assignment"]').click();

  await page.locator('#assignmentRefInput').fill('1111');
  await page.locator('#btnAssignmentIssue').click();
  await expect(page.locator('#assignmentResult')).toContainText('QU0001111111');
  await page.locator('#assignmentRefInput').fill('2222');
  await page.locator('#btnAssignmentIssue').click();
  await expect(page.locator('#assignmentResult')).toContainText('QU0002222222');
  await expect(page.locator('#assignmentResult')).toContainText('PK022');

  await page.locator('[data-tab="settings"]').click();
  await page.locator('#langSelect').selectOption('pl');
  await expect(page.locator('#assignmentResult')).toContainText('QU0002222222');
  await expect(page.locator('#assignmentResult')).toContainText('PK022');
  await expect(page.locator('#assignmentResult')).not.toContainText('QU0001111111');
  expect(runtimeErrors).toEqual([]);
});

test('live PK candidates use three groups and manual button-only FIFO workflow', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Workflow is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const observedAt = new Date().toISOString();
  const samePickingMsd = new Date(Date.now() + 2 * 3600000).toISOString();
  const records = [
    {
      source: 'fsk', sourceKey: 'fsk:PK014:QU0005555555', sourceParkingId: 'PK0014A',
      pc: 'PK014', qu: 'QU0005555555', msd: new Date(Date.now() + 30 * 60000).toISOString(),
      parkingPhase: 'CONSOLIDATED', status: 'ready', readyForQueue: true,
      containersReady: 2, containersTotal: 2, parkedContainers: ['F00011', 'F00012'],
      containersInTransit: 0, containersInTransitIds: [], containersInWay: 0, containersInWayIds: [],
      pickedItems: 120, totalSku: 120, qty: 120, sourceCenterCode: 'ZARAPOL',
      sourceBrandName: 'ZARA', sourceStateHash: 'ui-parked-state', observedAt,
    },
    {
      source: 'fsk', sourceKey: 'fsk:PK022:QU0006666666', sourceParkingId: 'PK0022A',
      pc: 'PK022', qu: 'QU0006666666', msd: new Date(Date.now() + 60 * 60000).toISOString(),
      parkingPhase: 'PICKED', status: 'picking', readyForQueue: false,
      containersReady: 1, containersTotal: 2, parkedContainers: ['F00021'],
      containersInTransit: 1, containersInTransitIds: ['F00022'], containersInWay: 0, containersInWayIds: [],
      pickedItems: 100, totalSku: 100, qty: 100, sourceCenterCode: 'ZARAPOL',
      sourceBrandName: 'ZARA', sourceStateHash: 'ui-picked-state', observedAt,
    },
    {
      source: 'fsk', sourceKey: 'fsk:PK031:QU0007777777', sourceParkingId: 'PK0031A',
      pc: 'PK031', qu: 'QU0007777777', msd: samePickingMsd,
      parkingPhase: 'PICKING_IN_PROGRESS', status: 'picking', readyForQueue: false,
      containersReady: 1, containersTotal: 3, parkedContainers: ['F00031'],
      containersInTransit: 1, containersInTransitIds: ['F00032'], containersInWay: 1, containersInWayIds: ['F00033'],
      pickedItems: 80, totalSku: 100, qty: 100, sourceCenterCode: 'ZARAPOL',
      sourceBrandName: 'ZARA', sourceStateHash: 'ui-picking-80-state', observedAt,
    },
    {
      source: 'fsk', sourceKey: 'fsk:PK032:QU0008888888', sourceParkingId: 'PK0032A',
      pc: 'PK032', qu: 'QU0008888888', msd: samePickingMsd,
      parkingPhase: 'PICKING_IN_PROGRESS', status: 'picking', readyForQueue: false,
      containersReady: 0, containersTotal: 2, parkedContainers: [],
      containersInTransit: 0, containersInTransitIds: [], containersInWay: 0, containersInWayIds: [],
      pickedItems: 20, totalSku: 100, qty: 100, sourceCenterCode: 'ZARAPOL',
      sourceBrandName: 'ZARA', sourceStateHash: 'ui-picking-20-state', observedAt,
    },
    {
      source: 'fsk', sourceKey: 'fsk:PK033:QU0009999999', sourceParkingId: 'PK0033A',
      pc: 'PK033', qu: 'QU0009999999', msd: new Date(Date.now() + 3 * 3600000).toISOString(),
      parkingPhase: 'PICKING_IN_PROGRESS', status: 'picking', readyForQueue: false,
      containersReady: 0, containersTotal: 2, parkedContainers: [],
      containersInTransit: 0, containersInTransitIds: [], containersInWay: 0, containersInWayIds: [],
      pickedItems: 90, totalSku: 100, qty: 100, sourceCenterCode: 'ZARAPOL',
      sourceBrandName: 'ZARA', sourceStateHash: 'ui-picking-90-state', observedAt,
    },
  ];
  const store = createHistoryStore({ dataDir: path.join(__dirname, '..', 'test-results', 'runtime-data') });
  store.applyLiveParkingSnapshot({
    snapshotId: `ui-live-${Date.now()}`, source: 'live_runner', observedAt,
    complete: true, pageCount: 1, rawRecordCount: records.length,
    filter: { brandName: 'ZARA', ffmCenterCode: 'ZARAPOL' }, records,
  });
  store.close();
  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    await fetch('/api/assignment?keepSorters=false', { method: 'DELETE' });
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="assignment"]').click();
  await expect(page.locator('#assignmentFreshness')).toHaveAttribute('data-state', 'fresh');
  await expect(page.locator('#assignmentParkedList')).toContainText('QU0005555555');
  await expect(page.locator('#assignmentPickedList')).toContainText('QU0006666666');
  await expect(page.locator('#assignmentPickingCount')).toHaveText('3');
  const pickingOrder = await page.locator('#assignmentPickingList [data-assignment-order-id] .assignment-order-card__qu').allTextContents();
  expect(pickingOrder).toEqual(['QU0007777777', 'QU0008888888', 'QU0009999999']);
  await expect(page.locator('#assignmentPickingList')).toContainText('80%');
  await expect(page.locator('#assignmentPickingList')).toContainText('20%');

  for (const [list, qu] of [
    ['#assignmentParkedList', 'QU0005555555'],
    ['#assignmentPickedList', 'QU0006666666'],
    ['#assignmentPickingList', 'QU0007777777'],
  ]) {
    const card = page.locator(`${list} [data-assignment-order-id]`).filter({ hasText: qu });
    await card.locator('[data-assignment-action="enqueue-candidate"]').click();
  }
  await expect(page.locator('#assignmentQueueCount')).toHaveText('3');
  const queuedCards = page.locator('#assignmentQueueList [data-assignment-order-id]');
  await expect(queuedCards).toHaveCount(3);
  expect(await queuedCards.evaluateAll(cards => cards.every(card => !card.hasAttribute('draggable')))).toBe(true);
  await expect(queuedCards.first().locator('[data-assignment-action]')).toHaveCount(2);
  await expect(queuedCards.first().locator('[data-assignment-action="queue-up"]')).toBeDisabled();
  await expect(queuedCards.last().locator('[data-assignment-action="queue-down"]')).toBeDisabled();
  await queuedCards.filter({ hasText: 'QU0007777777' }).locator('[data-assignment-action="queue-up"]').click();
  await expect.poll(() => page.locator('#assignmentQueueList .assignment-order-card__qu').allTextContents())
    .toEqual(['QU0005555555', 'QU0007777777', 'QU0006666666']);

  await page.locator('#assignmentRefInput').fill('9555');
  await page.locator('#btnAssignmentIssue').click();
  await expect(page.locator('#assignmentActiveList')).toContainText('QU0005555555');
  await expect(page.locator('#assignmentActiveList')).toContainText('POZ9555');
  await expect(page.locator('#assignmentResult')).toContainText('PK014');
  await expect(page.locator('#assignmentResult')).toContainText('QU0005555555');
  await expect(page.locator('#assignmentResult')).not.toContainText(/PTL\d{3}A/);
  await expect(page.locator('#assignmentActiveList')).not.toContainText(/Рекоменд|Rekom/i);
  const activeActions = page.locator('#assignmentActiveList [data-assignment-action]');
  await expect(activeActions).toHaveCount(1);
  await expect(activeActions).toHaveAttribute('data-assignment-action', 'release');
  await activeActions.click();
  await expect(page.locator('#assignmentActiveCount')).toHaveText('0');
  await expect.poll(() => page.locator('#assignmentQueueList .assignment-order-card__qu').allTextContents())
    .toEqual(['QU0007777777', 'QU0006666666', 'QU0005555555']);
  expect(runtimeErrors).toEqual([]);
});

test('active dashboard PTL can be queued for shift handoff from its action modal', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Handoff behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/assignment?keepSorters=false', { method: 'DELETE', headers });
    await fetch('/api/ptl-list', {
      method: 'PUT', headers, body: JSON.stringify(['PTL044A']),
    });
    await fetch('/api/dashboard', {
      method: 'PUT', headers,
      body: JSON.stringify({
        PTL044A: {
          ptl: 'PTL044A', qu: 'QU0004444444', status: 'active', total: 120, sorted: 40,
          fetchedAt: new Date().toISOString(), lastActivity: new Date(Date.now() - 10000).toISOString(),
          users: ['POZ4000'], sourceCenterCode: 'ZARAPOL',
        },
      }),
    });
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="dashboard"]').click();
  await page.locator('.ptl-card[data-ptl="PTL044A"]').click();
  await expect(page.locator('#btnActionQueueQu')).toBeEnabled();
  await page.locator('#btnActionQueueQu').click();
  await expect(page.locator('#modalPtlAction')).not.toHaveClass(/open/);
  await page.locator('[data-tab="assignment"]').click();
  await expect(page.locator('#assignmentQueueList')).toContainText('QU0004444444');

  await page.evaluate(async () => {
    await fetch('/api/dashboard', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        PTL044A: { ptl: 'PTL044A', status: 'empty', total: 0, fetchedAt: new Date().toISOString(), users: [] },
      }),
    });
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="dashboard"]').click();
  await page.locator('.ptl-card[data-ptl="PTL044A"]').click();
  await expect(page.locator('#btnActionQueueQu')).toBeDisabled();
  expect(runtimeErrors).toEqual([]);
});

test('empty PTL never keeps the previous quadrant click time on the dashboard', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Dashboard state behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/ptl-list', {
      method: 'PUT', headers, body: JSON.stringify(['PTL045A']),
    });
    await fetch('/api/dashboard', {
      method: 'PUT', headers,
      body: JSON.stringify({
        PTL045A: {
          ptl: 'PTL045A', status: 'empty', qu: null, total: 0,
          fetchedAt: new Date().toISOString(),
          lastActivity: new Date(Date.now() - 103 * 60000).toISOString(),
          users: [],
        },
      }),
    });
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await page.locator('[data-tab="dashboard"]').click();
  const card = page.locator('.ptl-card[data-ptl="PTL045A"]');
  await expect(card).toBeVisible();
  await expect(card).not.toContainText('103');
  const lastMove = card.locator('.ptl-card__info-item').filter({ hasText: /Останній рух|Ostatni ruch/ });
  await expect(lastMove).toContainText('—');
  expect(runtimeErrors).toEqual([]);
});

test('PK refresh runs every minute only with a tab-scoped Bearer and still supports the button', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Timer behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  let runnerRequests = 0;
  let parkingStateRequests = 0;
  let refreshedAssignment = null;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/parking/state') parkingStateRequests++;
  });
  await page.addInitScript(() => {
    const originalSetInterval = window.setInterval.bind(window);
    window.__parkingMinuteCallbacks = [];
    window.setInterval = (callback, delay, ...args) => {
      if (delay === 60000) window.__parkingMinuteCallbacks.push(callback);
      if (delay === 10000) return 0;
      return originalSetInterval(callback, delay, ...args);
    };
  });
  await page.route('**/api/sisu/runner/parkings/refresh', route => {
    runnerRequests++;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        snapshot: {
          snapshotId: `minute-${runnerRequests}`, observedAt: new Date().toISOString(),
          complete: true, pageCount: 1, recordCount: 0,
        },
        current: [],
        stats: { current: 0, ready: 0, events: 0, snapshots: runnerRequests, imports: 0 },
        assignment: refreshedAssignment,
      }),
    });
  });
  await page.route('**/api/sisu/stations/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      content: { createdPtls: [], sortingPtls: [], sortedPtls: [] },
      page: 0, size: 10000, totalElements: 0, totalPages: 0,
    }),
  }));
  await page.route('**/proxy?url=*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sortingStationStatus: 'EMPTY', totalSku: 0, sortedSku: 0 }),
  }));
  await unlockNetworkMode(page);
  refreshedAssignment = await page.evaluate(async () => {
    const now = new Date().toISOString();
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/assignment?keepSorters=false', { method: 'DELETE', headers });
    const created = await fetch('/api/assignment/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source: 'fsk-live',
        sourceKey: 'fsk:PK061:QU0006161616',
        qu: 'QU0006161616',
        pc: 'PK061',
        status: 'ready',
        createdAt: now,
        updatedAt: now,
        msd: new Date(Date.now() + 3600000).toISOString(),
        containersReady: 0,
        containersTotal: 2,
        parkedContainers: [],
        pickedItems: 10,
        totalSku: 100,
        liveCandidatePresent: true,
      }),
    }).then(result => result.json());
    const response = await fetch(`/api/assignment/orders/${encodeURIComponent(created.order.id)}/queue`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'enqueue' }),
    }).then(result => result.json());
    return response.assignment;
  });
  refreshedAssignment.orders[0] = {
    ...refreshedAssignment.orders[0],
    pickedItems: 80,
    totalSku: 100,
    containersReady: 1,
    containersTotal: 2,
    liveCandidatePresent: true,
    lastCandidateSyncAt: new Date().toISOString(),
  };
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await expect.poll(() => page.evaluate(() => window.__parkingMinuteCallbacks.length)).toBeGreaterThan(0);
  await page.evaluate(() => window.__parkingMinuteCallbacks.at(-1)());
  await page.waitForTimeout(150);
  expect(runnerRequests).toBe(0);

  const bearer = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, token_use: 'access' }))
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#settingsAuthToken').fill(bearer);
  await page.locator('#btnSaveAPIAuth').click();
  await expect.poll(() => runnerRequests).toBeGreaterThanOrEqual(1);
  const afterSave = runnerRequests;
  await expect(page.locator('#assignmentQueueCount')).toHaveText('1');
  await expect(page.locator('#assignmentQueueList')).toContainText('QU0006161616');
  await expect(page.locator('#assignmentQueueList')).toContainText('80%');
  await expect(page.locator('#assignmentQueueList')).toContainText(/Поточний статус PK|Aktualny status PK/);

  const parkingReadsBeforeTimerRefresh = parkingStateRequests;
  await page.evaluate(() => window.__parkingMinuteCallbacks.at(-1)());
  await expect.poll(() => runnerRequests).toBe(afterSave + 1);
  expect(parkingStateRequests).toBe(parkingReadsBeforeTimerRefresh);
  const parkingReadsBeforeOpeningAssignment = parkingStateRequests;
  await page.locator('[data-tab="assignment"]').click();
  await expect.poll(() => parkingStateRequests).toBeGreaterThan(parkingReadsBeforeOpeningAssignment);
  const parkingReadsBeforeButtonRefresh = parkingStateRequests;
  await page.locator('#btnAssignmentRefresh').click();
  await expect.poll(() => runnerRequests).toBe(afterSave + 2);
  expect(parkingStateRequests).toBe(parkingReadsBeforeButtonRefresh);
  expect(await page.evaluate(() => sessionStorage.getItem('qulista_auth_token'))).toBe(bearer);
  expect(await page.evaluate(() => localStorage.getItem('qulista_auth_token'))).toBe(null);
  expect(runtimeErrors).toEqual([]);
});

test('blocked form shows readiness and auto-closes a disappeared quadrant', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'State transition is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);
  await page.evaluate(async () => {
    await fetch('/api/blocked', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '[]',
    });
    await fetch('/api/dashboard', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    localStorage.setItem('qulista_blocked', '[]');
    localStorage.setItem('qulista_dashboard_data', '{}');
  });
  await page.reload();
  await expect(page.locator('#modalNetworkAccess')).toBeHidden();

  await page.locator('#btnAddEntry').click();
  await expect(page.locator('#inputMissingQty')).toBeVisible();
  await expect(page.locator('#inputBlockReason')).toBeVisible();
  await page.locator('#inputPTL').fill('14');
  await page.locator('#inputQty').fill('120');
  await page.locator('#inputMissingQty').fill('7');
  await page.locator('#inputBlockReason').selectOption('container_not_parked');
  await page.locator('#inputPhysicalPtlDifferent').check();
  await expect(page.locator('#physicalPtlGroup')).toBeVisible();
  await page.locator('#inputPhysicalPtl').fill('99');
  await page.locator('#inputQU').fill('QU0001414141');
  await page.locator('#formAddEntry button[type="submit"]').click();

  const row = page.locator('#blockedTableBody tr[data-id]');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('PTL014A');
  await expect(row).toContainText('PTL099A');
  await expect(row).toContainText('7');
  await expect(row).not.toHaveClass(/blocked-row--ready/);

  await page.evaluate(async () => {
    await fetch('/api/dashboard', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        PTL099A: {
          ptl: 'PTL099A',
          qu: 'QU0001414141',
          status: 'active',
          allContainersInSorting: true,
          totalContainers: 6,
          fetchedAt: new Date().toISOString(),
        },
      }),
    });
  });
  await expect.poll(() => page.evaluate(async () => {
    const blocked = await fetch('/api/blocked', { cache: 'no-store' }).then(response => response.json());
    return blocked[0]?.readyForResort || false;
  })).toBe(true);

  await page.reload();
  await expect(page.locator('#modalNetworkAccess')).toBeHidden();
  const readyRow = page.locator('#blockedTableBody tr[data-id]');
  await expect(readyRow).toHaveClass(/blocked-row--ready/);
  await expect(readyRow).toContainText('Готовий до досортування');

  const autoCloseResult = await page.evaluate(async () => {
    const response = await fetch('/api/dashboard/refresh', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dashboard: {
          PTL099A: {
            ptl: 'PTL099A',
            qu: null,
            status: 'empty',
            fetchedAt: new Date().toISOString(),
          },
        },
        checkedPtls: ['PTL099A'],
        refreshRunId: 'ui-auto-close',
      }),
    });
    return response.json();
  });
  expect(autoCloseResult.blocked).toEqual([]);
  expect(autoCloseResult.closedHistory).toHaveLength(1);

  await page.reload();
  await expect(page.locator('#blockedTableBody tr[data-id]')).toHaveCount(0);
  await page.locator('[data-tab="history"]').click();
  const historyRow = page.locator('#historyBlockedBody tr', { hasText: 'QU0001414141' }).first();
  await expect(historyRow).toContainText('Закрито авто');
  await expect(historyRow).toContainText('PTL099A');
  expect(runtimeErrors).toEqual([]);

  await page.evaluate(async () => {
    await fetch('/api/blocked', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '[]',
    });
    await fetch('/api/dashboard', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
  });
});

test('missing-item blocked row expands SKU incidents and generates wall barcodes', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  const forbiddenResponses = [];
  page.on('response', response => {
    if (response.status() === 403) forbiddenResponses.push(new URL(response.url()).pathname);
  });
  await unlockNetworkMode(page);
  let lookupCalls = 0;
  await page.route('**/api/sisu/missing-skus', async route => {
    lookupCalls++;
    const body = JSON.parse(route.request().postData() || '{}');
    expect(body.blockedId).toBe('blocked-missing-skus');
    expect(route.request().headers()['x-forward-auth']).toMatch(/^Bearer eyJ/);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        report: {
          ptl: 'PTL082A',
          qu: 'QU0000000082',
          fetchedAt: new Date().toISOString(),
          complete: true,
          summary: {
            wallsWithIncidences: 2,
            ordersWithIncidences: 2,
            uniqueSkus: 2,
            missingUnits: 3,
          },
          walls: [{
            code: 'WU32040506',
            incidenceCount: 1,
            missingUnits: 1,
            items: [{
              cellPosition: '3', orderId: 'ORDER-100', sku: '0123/456/800',
              expectedQuantity: 2, scannedQuantity: 1, missingQuantity: 1,
            }],
          }, {
            code: 'WU30300506',
            incidenceCount: 1,
            missingUnits: 2,
            items: [{
              cellPosition: '14', orderId: 'ORDER-200', sku: '0456/789/250',
              expectedQuantity: 3, scannedQuantity: 1, missingQuantity: 2,
            }],
          }],
        },
      }),
    });
  });
  await page.route('**/api/sisu/stations/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      content: {
        createdPtls: [],
        sortingPtls: [
          { parkingId: 'PTL082A', quadrantCode: 'QU0000000082', sortingStationStatus: 'SORTING' },
          { parkingId: 'PTL014A', quadrantCode: 'QU0000000014', sortingStationStatus: 'SORTING' },
        ],
        sortedPtls: [],
      },
      page: 0, size: 10000, totalElements: 2, totalPages: 1,
    }),
  }));
  await page.route('**/proxy?url=*', route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    const ptl = target.match(/PTL\d{3}A/)?.[0] || 'PTL000A';
    const qu = ptl === 'PTL082A' ? 'QU0000000082' : 'QU0000000014';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        sortingStation: ptl,
        sortingStationStatus: 'SORTING',
        quadrantCode: qu,
        allContainersInSorting: true,
        totalContainer: 1,
        sortedContainer: 0,
        containerInfo: [],
      }),
    });
  });

  const token = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.evaluate(async authToken => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/blocked', {
      method: 'PUT',
      headers,
      body: JSON.stringify([{
        id: 'blocked-missing-skus', ptl: 'PTL082A', qu: 'QU0000000082',
        reason: 'missing_items', missingQty: 3, createdAt: new Date().toISOString(),
      }, {
        id: 'blocked-container-wait', ptl: 'PTL014A', qu: 'QU0000000014',
        reason: 'container_not_parked', missingQty: 1, createdAt: new Date().toISOString(),
      }]),
    });
    sessionStorage.setItem('qulista_auth_token', authToken);
  }, token);
  await page.reload();

  const missingRow = page.locator('#blockedTableBody tr[data-id="blocked-missing-skus"]');
  const otherRow = page.locator('#blockedTableBody tr[data-id="blocked-container-wait"]');
  const toggle = missingRow.locator('.btn-toggle-missing-skus');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(otherRow.locator('.btn-toggle-missing-skus')).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator('#blocked-missing-blocked-missing-skus');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('WU32040506');
  await expect(panel).toContainText('ORDER-100');
  await expect(panel).toContainText('0123/456/800');
  await expect(panel.locator('.blocked-missing-wall')).toHaveCount(2);
  await expect(panel.locator('.blocked-missing-table tbody tr')).toHaveCount(2);
  expect(lookupCalls).toBe(1);

  const wallBarcode = panel.locator('.btn-wall-barcode').first();
  await wallBarcode.click();
  await expect(page.locator('#modalBarcode')).toHaveClass(/open/);
  await expect(page.locator('#barcodeTitle')).toContainText('WU32040506');
  await expect(page.locator('#barcodeSvg rect')).not.toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#modalBarcode')).not.toHaveClass(/open/);
  await expect(wallBarcode).toBeFocused();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await missingRow.locator('td').first().click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(lookupCalls).toBe(1);
  expect(forbiddenResponses).toEqual([]);
  expect(runtimeErrors).toEqual([]);

  await page.evaluate(async () => {
    await fetch('/api/blocked', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '[]',
    });
  });
});

test('expanded blocked modal stays inside every viewport', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);
  await page.locator('#btnAddEntry').click();
  await page.locator('#inputPhysicalPtlDifferent').check();
  await expect(page.locator('#physicalPtlGroup')).toBeVisible();

  const layout = await page.evaluate(() => {
    const modal = document.querySelector('#modalAdd .modal');
    const rect = modal.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      left: rect.left,
      right: rect.right,
      modalWidth: rect.width,
    };
  });
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.left).toBeGreaterThanOrEqual(-1);
  expect(layout.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.modalWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(runtimeErrors).toEqual([]);
});

test('dashboard checks a blocked PTL even when the regular PTL list is empty', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'State transition is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const proxyTargets = [];
  await unlockNetworkMode(page);
  await page.route('**/api/sisu/stations/status', async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({
      ffmCenterCode: 'ZARAPOL',
      url: 'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/stations/status',
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: {
          createdPtls: [],
          sortingPtls: [{ parkingId: 'PTL999A', quadrantCode: 'QU9999999999', sortingStationStatus: 'SORTING', sortingOperationStatus: 'SORTING' }],
          sortedPtls: [],
        },
        page: 0,
        size: 10000,
        totalElements: 1,
        totalPages: 1,
      }),
    });
  });
  await page.route('**/proxy?url=*', async route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    proxyTargets.push(target);
    if (target.endsWith('/sorting/detail/PTL014A')) {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 40111,
          title: 'ParkingEmptyException',
          detail: 'Station PTL014A is empty',
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });

  const token = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.evaluate(async authToken => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/ptl-list', { method: 'PUT', headers, body: '[]' });
    await fetch('/api/dashboard', { method: 'PUT', headers, body: '{}' });
    await fetch('/api/blocked', {
      method: 'PUT',
      headers,
      body: JSON.stringify([{
        id: 'blocked-refresh-target',
        ptl: 'PTL014A',
        qu: 'QU0001414143',
        missingQty: 2,
        reason: 'missing_items',
        createdAt: new Date().toISOString(),
      }]),
    });
    sessionStorage.setItem('qulista_auth_token', authToken);
  }, token);

  await page.reload();
  await page.locator('[data-tab="dashboard"]').click();
  await page.locator('#btnRefreshAll').click();
  await expect(page.locator('#blockedTableBody tr[data-id]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const history = await fetch('/api/history/blocked?limit=100', { cache: 'no-store' }).then(response => response.json());
    return history.some(record => record.qu === 'QU0001414143' && record.action === 'auto_closed');
  })).toBe(true);
  expect(proxyTargets.some(target => target.endsWith('/sorting/detail/PTL014A'))).toBe(false);
  expect(runtimeErrors.filter(message => !message.includes('status of 409'))).toEqual([]);

  await page.evaluate(async () => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/blocked', { method: 'PUT', headers, body: '[]' });
    await fetch('/api/dashboard', { method: 'PUT', headers, body: '{}' });
  });
});

test('layout stays inside the viewport and header actions remain reachable', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);

  const layout = await page.evaluate(() => {
    const viewportWidth = window.innerWidth;
    const actionRects = Array.from(document.querySelectorAll('.header__actions > *')).map(element => {
      const rect = element.getBoundingClientRect();
      return { id: element.id || element.className, left: rect.left, right: rect.right };
    });
    return {
      viewportWidth,
      documentWidth: document.documentElement.scrollWidth,
      actionRects,
    };
  });

  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  for (const rect of layout.actionRects) {
    expect(rect.left, rect.id).toBeGreaterThanOrEqual(-1);
    expect(rect.right, rect.id).toBeLessThanOrEqual(layout.viewportWidth + 1);
  }
  await expect(page.locator('#btnAddEntry')).toBeVisible();
  expect(runtimeErrors).toEqual([]);
});

test('assignment movement board remains usable at every viewport', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);
  await page.locator('[data-tab="assignment"]').click();
  await expect(page.locator('#tab-assignment')).toBeVisible();
  await expect(page.locator('#assignmentFlow .assignment-flow__step')).toHaveCount(6);
  await expect(page.locator('#btnAssignmentRefresh')).toBeVisible();
  const layout = await page.evaluate(() => {
    const flow = document.querySelector('#assignmentFlow').getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      flowLeft: flow.left,
      flowRight: flow.right,
      flowScrollWidth: document.querySelector('#assignmentFlow').scrollWidth,
      flowClientWidth: document.querySelector('#assignmentFlow').clientWidth,
    };
  });
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.flowLeft).toBeGreaterThanOrEqual(-1);
  expect(layout.flowRight).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.flowScrollWidth).toBeGreaterThanOrEqual(layout.flowClientWidth);
  expect(runtimeErrors).toEqual([]);
});

test('dashboard stops a bulk refresh after SISU rejects authorization', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page);

  await page.evaluate(async () => {
    await fetch('/api/ptl-list', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['PTL001A', 'PTL002A', 'PTL003A']),
    });
  });

  let statusRequests = 0;
  await page.route('**/api/sisu/stations/status', async route => {
    statusRequests++;
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Forbidden' }),
    });
  });
  await page.reload();
  const token = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#settingsAuthToken').fill(token);
  await page.locator('#btnSaveAPIAuth').click();

  await expect.poll(() => statusRequests).toBe(1);
  await expect(page.locator('#dashboardFreshness')).toHaveAttribute('data-state', 'stale');
  await page.waitForTimeout(500);
  expect(statusRequests).toBe(1);
  expect(runtimeErrors.filter(message => !message.includes('status of 403'))).toEqual([]);
});

test('partial dashboard refresh stays stale without inventing a full-success time', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const detailTargets = [];
  const checkHistoryBatches = [];

  await unlockNetworkMode(page);
  await page.route('**/api/history/checks', async route => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    const records = route.request().postDataJSON();
    if (!Array.isArray(records) || !records.some(record => record?.refreshRunId)) {
      await route.continue();
      return;
    }
    checkHistoryBatches.push(records);
    if (checkHistoryBatches.length <= 2) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Synthetic history failure' }),
      });
      return;
    }
    await route.continue();
  });
  await page.route('**/api/sisu/stations/status', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: {
          createdPtls: [{ parkingId: 'PTL071A', quadrantCode: 'QU9000000071' }],
          sortingPtls: [{ parkingId: 'PTL072A', quadrantCode: 'QU9000000072' }],
          sortedPtls: [],
        },
        page: 0,
        size: 10000,
        totalElements: 2,
        totalPages: 1,
      }),
    });
  });
  await page.route('**/proxy?url=*', async route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    detailTargets.push(target);
    if (target.endsWith('/sorting/detail/PTL072A')) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic failure' }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        sortingStation: 'PTL071A',
        quadrantCode: 'QU9000000071',
        sortingStationStatus: 'CREATED',
        totalSku: 10,
        sortedSku: 2,
        totalContainers: 1,
        sortedContainers: 0,
        maxPackingDate: '2099-01-01T00:00:00.000Z',
      }),
    });
  });
  await page.evaluate(async () => {
    const headers = { 'Content-Type': 'application/json' };
    await fetch('/api/ptl-list', {
      method: 'PUT',
      headers,
      body: JSON.stringify(['PTL071A', 'PTL072A']),
    });
    await fetch('/api/dashboard', { method: 'PUT', headers, body: '{}' });
  });
  await page.reload();
  const token = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, marker: 'partial-test' }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#settingsAuthToken').fill(token);
  await page.locator('#btnSaveAPIAuth').click();

  await expect.poll(() => {
    return ['PTL071A', 'PTL072A'].every(ptl => detailTargets.some(target => target.endsWith(`/sorting/detail/${ptl}`)));
  }).toBe(true);
  await expect.poll(() => checkHistoryBatches.length, { timeout: 10_000 }).toBe(3);
  expect(checkHistoryBatches[0].map(record => record.id)).toEqual(checkHistoryBatches[2].map(record => record.id));
  await expect(page.locator('#dashboardFreshness')).toHaveAttribute('data-state', 'stale');
  await expect(page.locator('#dashboardFreshness')).toHaveAttribute('data-last-success', '');
  expect(runtimeErrors.filter(message => !message.includes('status of 500'))).toEqual([]);
});

test('dashboard survives storage quota and checks created plus sorting PTLs from the captured contract', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const detailTargets = [];
  let statusRequests = 0;

  await unlockNetworkMode(page);
  await page.route('**/api/sisu/stations/status', async route => {
    statusRequests++;
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({
      ffmCenterCode: 'ZARAPOL',
      url: 'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/stations/status',
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: {
          createdPtls: [{
            parkingId: 'PTL091A',
            quadrantCode: 'QU9000000091',
            sortingStationStatus: 'CREATED',
            sortingOperationStatus: 'ASSIGNING_WALL',
          }],
          sortingPtls: [{
            parkingId: 'PTL092A',
            quadrantCode: 'QU9000000092',
            sortingStationStatus: 'SORTING',
            sortingOperationStatus: 'CONTAINER_SORTING_FINISHED',
          }],
          sortedPtls: [{
            parkingId: 'PTL093A',
            quadrantCode: 'QU9000000093',
            sortingStationStatus: 'SORTED',
            sortingOperationStatus: 'FINISHED',
          }],
        },
        page: 0,
        size: 10000,
        totalElements: 3,
        totalPages: 1,
      }),
    });
  });
  await page.route('**/proxy?url=*', async route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    detailTargets.push(target);
    const ptl = target.match(/PTL\d{3}A/)?.[0] || 'PTL000A';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        sortingStation: ptl,
        quadrantCode: ptl === 'PTL091A' ? 'QU9000000091' : 'QU9000000092',
        sortingStationStatus: 'SORTING',
        totalSku: 10,
        sortedSku: 2,
        totalContainers: 1,
        sortedContainers: 0,
        allContainersInSorting: ptl === 'PTL091A',
        maxPackingDate: '2099-01-01T00:00:00.000Z',
      }),
    });
  });

  await page.evaluate(async () => {
    localStorage.setItem(
      'qulista_ptl_status_api',
      'https://sisuapi.inditex.com/sorting-ptl-api/v1/sorting/status'
    );
    localStorage.setItem('qulista_history_checks', JSON.stringify([{
      id: 'legacy-browser-check',
      timestamp: '2026-07-11T01:00:00.000Z',
      ptl: 'PTL094A',
      qu: 'QU9000000094',
      result: 'ok',
    }]));
    await fetch('/api/ptl-list', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['PTL091A', 'PTL092A', 'PTL093A', 'PTL094A']),
    });
    await fetch('/api/dashboard', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        PTL094A: {
          ptl: 'PTL094A',
          qu: 'QU9000000094',
          status: 'active',
          total: 10,
          sorted: 10,
          fetchedAt: new Date().toISOString(),
          firstSeenAt: new Date().toISOString(),
        },
      }),
    });
    await fetch('/api/blocked', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([{
        id: 'quota-blocked-readiness',
        ptl: 'PTL091A',
        qu: 'QU9000000091',
        missingQty: 1,
        reason: 'container_not_parked',
        createdAt: '2026-07-11T01:00:00.000Z',
      }]),
    });
  });
  await page.addInitScript(() => {
    window.__quotaWriteAttempts = 0;
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.localStorage) {
        window.__quotaWriteAttempts++;
        throw new DOMException(`Quota blocked for ${key}`, 'QuotaExceededError');
      }
      return originalSetItem.call(this, key, value);
    };
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('qulista_history_checks'))).toBe(null);
  await expect.poll(() => page.evaluate(async () => {
    const records = await fetch('/api/history/checks?qu=QU9000000094&from=2026-07-11T00%3A00%3A00.000Z&to=2026-07-11T23%3A59%3A59.999Z&limit=20', { cache: 'no-store' }).then(response => response.json());
    return records.some(record => record.id === 'legacy-browser-check');
  })).toBe(true);
  const token = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, marker: 'quota-test' }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#settingsAuthToken').fill(token);
  await page.locator('#btnSaveAPIAuth').click();

  await expect.poll(() => statusRequests).toBe(1);
  await expect.poll(() => {
    const detailPtls = detailTargets
      .filter(target => target.includes('/sorting/detail/'))
      .map(target => target.match(/PTL\d{3}A/)?.[0]);
    return ['PTL091A', 'PTL092A'].every(ptl => detailPtls.includes(ptl));
  }).toBe(true);
  expect(detailTargets.some(target => target.endsWith('/sorting/detail/PTL091A'))).toBe(true);
  expect(detailTargets.some(target => target.endsWith('/sorting/detail/PTL092A'))).toBe(true);
  expect(detailTargets.some(target => target.endsWith('/sorting/detail/PTL093A'))).toBe(false);
  await expect(page.locator('#dashboardFreshness')).toHaveAttribute('data-state', 'success');
  await expect(page.locator('#dashboardFreshness')).not.toHaveAttribute('data-last-success', '');
  expect(await page.evaluate(() => window.__quotaWriteAttempts)).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(async () => {
    const blocked = await fetch('/api/blocked', { cache: 'no-store' }).then(response => response.json());
    return blocked.some(entry => entry.id === 'quota-blocked-readiness' && entry.readyForResort === true);
  })).toBe(true);
  await page.locator('#btnSaveAPIAuth').click();
  await page.waitForTimeout(400);
  expect(statusRequests).toBe(1);
  await expect.poll(() => page.evaluate(async () => {
    const records = await fetch('/api/history/checks?qu=QU9000000091&limit=20', { cache: 'no-store' }).then(response => response.json());
    return records.some(record => record.qu === 'QU9000000091');
  })).toBe(true);
  expect(runtimeErrors).toEqual([]);
});

test('dashboard falls back to full scan when station-status pagination is incomplete', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Behavior is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  const detailTargets = [];

  await unlockNetworkMode(page);
  await page.route('**/api/sisu/stations/status', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: {
          createdPtls: [],
          sortingPtls: [{ parkingId: 'PTL081A', quadrantCode: 'QU9000000081' }],
          sortedPtls: [],
        },
        page: 0,
        size: 1,
        totalElements: 2,
        totalPages: 2,
      }),
    });
  });
  await page.route('**/proxy?url=*', async route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    detailTargets.push(target);
    const ptl = target.match(/PTL\d{3}A/)?.[0] || 'PTL000A';
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ code: 40111, title: 'ParkingEmptyException', detail: `Station ${ptl} is empty` }),
    });
  });
  await page.evaluate(async () => {
    await fetch('/api/ptl-list', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['PTL081A', 'PTL082A']),
    });
    await fetch('/api/dashboard', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  });
  await page.reload();
  const token = await page.evaluate(() => {
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, marker: 'pagination-test' }))
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    return `Bearer eyJhbGciOiJub25lIn0.${payload}.signature`;
  });
  await page.locator('[data-tab="settings"]').click();
  await page.locator('#settingsAuthToken').fill(token);
  await page.locator('#btnSaveAPIAuth').click();

  await expect.poll(() => {
    const detailPtls = detailTargets
      .filter(target => target.includes('/sorting/detail/'))
      .map(target => target.match(/PTL\d{3}A/)?.[0]);
    return ['PTL081A', 'PTL082A'].every(ptl => detailPtls.includes(ptl));
  }).toBe(true);
  expect(detailTargets.some(target => target.endsWith('/sorting/detail/PTL081A'))).toBe(true);
  expect(detailTargets.some(target => target.endsWith('/sorting/detail/PTL082A'))).toBe(true);
  await expect(page.locator('#dashboardFreshness')).toHaveAttribute('data-state', 'success');
  expect(runtimeErrors.filter(message => !message.includes('status of 409'))).toEqual([]);
});
