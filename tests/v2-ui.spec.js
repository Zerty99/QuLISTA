const { expect, test } = require('@playwright/test');

function collectRuntimeErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
  return errors;
}

test('v2 dispatcher queues and issues a fresh candidate from one workspace', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Workflow behavior is viewport-independent');
  const errors = collectRuntimeErrors(page);
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('#candidateList')).toContainText('QU0000000001');

  await page.locator('[data-action="queue-add"]').click();
  await page.getByRole('tab', { name: /Черга|Kolejka|Очередь/ }).click();
  await expect(page.locator('#queueList')).toContainText('QU0000000001');

  await page.locator('#sorterRfid').fill('1234567890');
  await page.locator('#sorterPoz').fill('POZ0101');
  await page.locator('#btnConfirmSorter').click();
  await page.locator('#issueRfid').fill('1234567890');
  await page.locator('#btnIssue').click();

  await expect(page.locator('#assignmentList')).toContainText('PTL005A');
  await expect(page.locator('#assignmentList')).toContainText('POZ0101');
  expect(errors).toEqual([]);
});

test('v2 refresh keeps SISU Bearer in this tab and replaces the workspace atomically', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'SISU session behavior is viewport-independent');
  const errors = collectRuntimeErrors(page);
  const bearer = 'Bearer eyJhbGciOiJub25lIn0.eyJleHAiOjk5OTk5OTk5OTl9.signature';
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await page.getByRole('tab', { name: /Налаштування|Ustawienia|Настройки/ }).click();
  await page.locator('#sisuBearer').fill(bearer);
  await page.locator('#sisuCenter').fill('ZARAPOL');
  await page.locator('#sisuBrand').fill('ZARA');
  await page.locator('#btnSisuRefresh').click();

  await page.getByRole('tab', { name: /Огляд|Przegląd|Обзор/ }).click();
  await expect(page.locator('#stationList')).toContainText('PTL088A');
  await expect(page.locator('#candidateList')).toContainText('QU0000000088');
  expect(await page.evaluate(() => sessionStorage.getItem('qulista_v2_sisu_bearer'))).toBe(bearer);
  expect(await page.evaluate(() => localStorage.getItem('qulista_v2_sisu_bearer'))).toBe(null);
  expect(page.url()).not.toContain('eyJ');
  expect(await page.locator('body').textContent()).not.toContain('eyJ');

  await page.getByRole('tab', { name: /Історія|Historia|История/ }).click();
  expect(await page.locator('#historyList').textContent()).not.toContain('eyJ');
  expect(errors).toEqual([]);
});

test('v2 blocked workflow and primary navigation are keyboard reachable', async ({ page }, testInfo) => {
  const errors = collectRuntimeErrors(page);
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');

  const blockedTab = page.getByRole('tab', { name: /Заблоковані|Zablokowane|Заблокированные/ });
  await blockedTab.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#panel-blocked')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#panel-queue')).toBeVisible();
  await blockedTab.click();

  const suffix = testInfo.project.name === 'desktop' ? '42' : testInfo.project.name === 'tablet' ? '43' : '44';
  await page.locator('#blockedQu').fill(`QU${suffix}`);
  await page.locator('#blockedPtl').fill(`PTL${suffix}A`);
  await page.locator('#blockedReason').selectOption('container_not_parked');
  await page.locator('#btnAddBlocked').click();
  await expect(page.locator('#blockedList')).toContainText(`QU${suffix.padStart(10, '0')}`);
  expect(errors).toEqual([]);
});

test('v2 missing-item block opens an in-memory scanner report with search and CSV export', async ({ page }, testInfo) => {
  const errors = collectRuntimeErrors(page);
  const bearer = 'Bearer eyJhbGciOiJub25lIn0.eyJleHAiOjk5OTk5OTk5OTl9.signature';
  const suffix = testInfo.project.name === 'desktop' ? '82' : testInfo.project.name === 'tablet' ? '83' : '84';
  const expectedQu = `QU${suffix.padStart(10, '0')}`;
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await page.evaluate(value => sessionStorage.setItem('qulista_v2_sisu_bearer', value), bearer);

  await page.getByRole('tab', { name: /Заблоковані|Zablokowane|Заблокированные/ }).click();
  await page.locator('#blockedQu').fill(`QU${suffix}`);
  await page.locator('#blockedPtl').fill(`PTL${suffix}A`);
  await page.locator('#blockedReason').selectOption('missing_items');
  await page.locator('#blockedMissingQty').fill('2');
  await page.locator('#btnAddBlocked').click();
  await page.locator('#blockedList .record-row').filter({ hasText: expectedQu }).locator('[data-action="missing-skus"]').click();

  await expect(page.locator('#panel-scanner')).toBeVisible();
  await expect(page.locator('#scannerSummary')).toContainText('2');
  await expect(page.locator('#scannerTableBody')).toContainText('0123/456/800');
  await expect(page.locator('#scannerCompleteness')).toHaveAttribute('data-complete', 'false');

  await page.locator('#scannerSearch').fill('no-match');
  await expect(page.locator('#scannerTableBody')).not.toContainText('0123/456/800');
  await page.locator('#scannerSearch').fill('ORDER-3');
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#btnScannerCsv').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(`qulista-missing-${expectedQu}.csv`);
  expect(errors).toEqual([]);
});

test('v2 dense workspace stays inside every supported viewport', async ({ page }) => {
  const errors = collectRuntimeErrors(page);
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  const layout = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    headerRight: document.querySelector('.topbar').getBoundingClientRect().right,
    mainRight: document.querySelector('main').getBoundingClientRect().right,
  }));
  expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.headerRight).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.mainRight).toBeLessThanOrEqual(layout.viewportWidth + 1);
  await page.getByRole('tab', { name: /Налаштування|Ustawienia|Настройки/ }).click();
  const settingsLayout = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    importRight: document.querySelector('.import-panel').getBoundingClientRect().right,
  }));
  expect(settingsLayout.documentWidth).toBeLessThanOrEqual(settingsLayout.viewportWidth + 1);
  expect(settingsLayout.importRight).toBeLessThanOrEqual(settingsLayout.viewportWidth + 1);
  expect(errors).toEqual([]);
});
