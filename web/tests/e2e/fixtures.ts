import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';

// Only starts/stops the child created here; never stops an existing backend.
export const test = base.extend<{ backend: { stop: () => Promise<void> } }>({
  backend: async ({ request }, provide) => {
    const child = spawn(process.execPath, ['--env-file-if-exists=.env', 'src/server.ts'], {
      cwd: fileURLToPath(new URL('../../../backend/', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3187', AUTH_WEB_ORIGIN: 'http://localhost:5179' },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    };
    try {
      await Promise.race([
        once(child.stdout, 'data'),
        once(child, 'exit').then(() => { throw new Error('El backend no inició. Preparar PostgreSQL, migraciones y backend/.env según el README.'); }),
      ]);
      const response = await request.get('http://127.0.0.1:3187/api/health');
      if (!response.ok() || (await response.json()).status !== 'ok') throw new Error('El backend real no está disponible.');
      await provide({ stop });
    } finally { await stop(); }
  },
});
export { expect } from '@playwright/test';
