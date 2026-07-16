const { expect, test } = require('@playwright/test');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ACCESS_KEY = 'local-session-browser-test-2026';

async function getAvailablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForServer(url, child) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`QuLISTA exited with ${child.exitCode}`);
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for local-session test server');
}

test('the server computer opens QuLISTA without typing the LAN key', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Authentication behavior is viewport-independent');

  const port = await getAvailablePort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qulista-local-session-ui-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      QULISTA_ACCESS_KEY: ACCESS_KEY,
      QULISTA_DATA_DIR: dataDir,
      QULISTA_LOCAL_SESSION_BOOTSTRAP: '1',
      QULISTA_NO_OPEN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  const context = await browser.newContext();
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForServer(baseUrl, child);
    const page = await context.newPage();
    await page.goto(baseUrl);

    await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
    await expect(page.locator('#modalNetworkAccess')).not.toHaveClass(/open/);
    const storage = await page.evaluate(() => ({
      sessionToken: sessionStorage.getItem('qulista_server_access_key'),
      persistentToken: localStorage.getItem('qulista_server_access_key'),
    }));
    expect(storage.sessionToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(storage.sessionToken).not.toBe(ACCESS_KEY);
    expect(storage.persistentToken).toBeNull();

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-qulista-ready', 'true');
    await expect(page.locator('#modalNetworkAccess')).not.toHaveClass(/open/);
  } catch (error) {
    throw new Error(`${error.message}\nServer output:\n${output}`);
  } finally {
    await context.close();
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        once(child, 'exit'),
        new Promise(resolve => setTimeout(resolve, 1000)),
      ]);
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
