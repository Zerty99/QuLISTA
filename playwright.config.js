const path = require('node:path');
const { defineConfig } = require('@playwright/test');

const PORT = 3100;
const ACCESS_KEY = 'playwright-access-key-2026';

module.exports = defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.js',
  testIgnore: '**/v2-*.spec.js',
  fullyParallel: false,
  // All viewport projects exercise one server and one persisted runtime state.
  // Keep them serial so one project cannot overwrite another project's PTL data.
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 30_000,
  outputDir: 'test-results/playwright',
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: 'msedge',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'tablet', use: { viewport: { width: 768, height: 1024 } } },
    { name: 'mobile', use: { viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: 'node server.js',
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 15_000,
    env: {
      PORT: String(PORT),
      QULISTA_ACCESS_KEY: ACCESS_KEY,
      QULISTA_LOCAL_SESSION_BOOTSTRAP: '0',
      QULISTA_DATA_DIR: path.join(__dirname, 'test-results', 'runtime-data'),
      QULISTA_NO_OPEN: '1',
      QULISTA_TEST_ASSIGNMENT_RESET: '1',
      QULISTA_TEST_SQLITE_PARKING_SEED: '1',
    },
  },
});
