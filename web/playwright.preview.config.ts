import { defineConfig } from '@playwright/test';
import base from './playwright.config.ts';

// Validate the compiled client while preserving the existing browser matrix and assertions.
export default defineConfig({
  ...base,
  webServer: [5179, 5180].map(port => ({
    command: `node node_modules/vite/bin/vite.js build --outDir dist/e2e-${port} && node node_modules/vite/bin/vite.js preview --outDir dist/e2e-${port} --port ${port}`,
    url: `http://127.0.0.1:${port}`, reuseExistingServer: false, timeout: 120000,
    env: { CI: 'true', NODE_ENV: 'production', VITE_API_BASE_URL: port === 5179 ? '/api' : '', SGCI_API_PROXY_TARGET: 'http://127.0.0.1:3187' },
  })),
});
