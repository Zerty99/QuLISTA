const { expect, test } = require('@playwright/test');

const ACCESS_KEY = 'playwright-access-key-2026';

function collectRuntimeErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return errors;
}

async function unlockNetworkMode(page, { verifyWrongKey = false } = {}) {
  await page.goto('/');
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

test('LAN access rejects a wrong key and keeps a valid key for the tab', async ({ page }) => {
  const runtimeErrors = collectRuntimeErrors(page);
  await unlockNetworkMode(page, { verifyWrongKey: true });

  await page.reload();
  await expect(page.locator('#modalNetworkAccess')).toBeHidden();
  const status = await page.evaluate(() => fetch('/api/auth/status').then(response => response.json()));
  expect(status).toEqual({ required: true, authenticated: true });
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

test('FSK import moves a ready quadrant through queue, issue, and print', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Workflow is viewport-independent');
  const runtimeErrors = collectRuntimeErrors(page);
  await page.addInitScript(() => {
    window.print = () => { window.__assignmentPrinted = true; };
  });
  await unlockNetworkMode(page);

  await page.evaluate(async () => {
    await fetch('/api/assignment?keepSorters=false', { method: 'DELETE' });
  });
  await page.locator('[data-tab="assignment"]').click();

  const capture = {
    content: [
      {
        parkingId: 'PK0014A',
        quadrantCode: 'QU0005555555',
        parkingPhase: 'CONSOLIDATED',
        countParkedContainers: 2,
        totalContainers: 2,
        parkedContainers: ['F00011', 'F00012'],
        containersInTransit: [],
        containersInWay: [],
        countPickedItems: 118,
        totalSkuInSortingOperation: 120,
      },
      {
        parkingId: 'PK0031A',
        quadrantCode: 'QU0006666666',
        parkingPhase: 'PICKING_IN_PROGRESS',
        countParkedContainers: 1,
        totalContainers: 3,
        parkedContainers: ['F00013'],
        containersInTransit: ['F00014'],
        containersInWay: ['F00014'],
        countPickedItems: 60,
        totalSkuInSortingOperation: 180,
      },
    ],
  };
  await page.locator('#assignmentImportFile').setInputFiles({
    name: 'fsk-capture.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(capture)),
  });

  await expect(page.locator('#assignmentImportStatus')).toContainText('Імпортовано: 2');
  await expect(page.locator('#assignmentPickingList')).toContainText('QU0006666666');
  await expect(page.locator('#assignmentReadyList')).toContainText('QU0005555555');
  await expect(page.locator('#assignmentPickingCount')).toHaveText('1');
  await expect(page.locator('#assignmentReadyCount')).toHaveText('1');

  await page.locator('#assignmentReadyList [data-assignment-action="enqueue"]').click();
  await expect(page.locator('#assignmentQueueList')).toContainText('QU0005555555');
  await expect(page.locator('#assignmentQueueCount')).toHaveText('1');

  await page.evaluate(async () => {
    await fetch('/api/assignment/sorters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refId: 'REF9555', prz: 'PRZ9555' }),
    });
  });
  await page.locator('#assignmentRefInput').fill('REF9555');
  await page.locator('#btnAssignmentIssue').click();

  await expect(page.locator('#assignmentActiveList')).toContainText('QU0005555555');
  await expect(page.locator('#assignmentActiveList')).toContainText('PTL014A');
  await expect(page.locator('#assignmentQueueCount')).toHaveText('0');
  await page.locator('#assignmentActiveList [data-assignment-action="print"]').click();
  await expect(page.locator('#assignmentPrintTicket')).toContainText('PTL014A');
  await expect(page.locator('#assignmentPrintTicket')).toContainText('QU0005555555');
  await expect.poll(() => page.evaluate(() => window.__assignmentPrinted === true)).toBe(true);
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
  await page.route('**/proxy?url=*', async route => {
    const target = new URL(route.request().url()).searchParams.get('url') || '';
    proxyTargets.push(target);
    if (target.endsWith('/sorting/status')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ sortingStation: 'PTL999A', status: 'EMPTY' }]),
      });
      return;
    }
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
  await expect.poll(() => proxyTargets.some(target => target.endsWith('/sorting/detail/PTL014A'))).toBe(true);
  await expect(page.locator('#blockedTableBody tr[data-id]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => {
    const history = await fetch('/api/history/blocked?limit=100', { cache: 'no-store' }).then(response => response.json());
    return history.some(record => record.qu === 'QU0001414143' && record.action === 'auto_closed');
  })).toBe(true);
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

  let proxyRequests = 0;
  await page.route('**/proxy?url=*', async route => {
    proxyRequests++;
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
  await page.locator('[data-tab="dashboard"]').click();
  await page.locator('#btnRefreshAll').click();

  await expect.poll(() => proxyRequests).toBe(1);
  await page.waitForTimeout(500);
  expect(proxyRequests).toBe(1);
  expect(runtimeErrors.filter(message => !message.includes('status of 403'))).toEqual([]);
});
