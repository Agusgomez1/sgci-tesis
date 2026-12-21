import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 20000,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5179', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: process.env.SGCI_CI_CHROMIUM === '1' ? [{ name: 'ci-chromium', use: { browserName: 'chromium', viewport: { width: 1366, height: 768 } } }] : ['chrome', 'msedge'].flatMap(channel => [
    { name: `${channel}-1366`, use: { channel, viewport: { width: 1366, height: 768 } } },
    { name: `${channel}-1920`, use: { channel, viewport: { width: 1920, height: 1080 } } },
  ]),
  webServer: [
    {
      command: 'node node_modules/vite/bin/vite.js --port 5179',
      url: 'http://127.0.0.1:5179', reuseExistingServer: false,
      // Vite must not exit when the non-interactive runner closes stdin.
      env: { CI: 'true', VITE_API_BASE_URL: '/api', SGCI_API_PROXY_TARGET: 'http://127.0.0.1:3187' },
    },
    {
      command: 'node node_modules/vite/bin/vite.js --port 5180',
      url: 'http://127.0.0.1:5180', reuseExistingServer: false,
      env: { CI: 'true', VITE_API_BASE_URL: '', SGCI_API_PROXY_TARGET: 'http://127.0.0.1:3187' },
    },
  ],
});
