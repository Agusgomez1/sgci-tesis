import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test as base, type Page } from '@playwright/test';

export async function submitLogin(page: Page, username: string, password: string) {
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
}

// Only starts/stops the child created here; never stops an existing backend.
export function authData(action: 'external-payments' | 'prepare' | 'deactivate' | 'expire-idle' | 'expire-absolute' | 'products' | 'products-pages' | 'products-search' | 'products-tables' | 'hide-product' | 'stock-history' | 'stock-tables' | 'sales-pages' | 'sale-lines' | 'cash-approved-only' | 'expenses-pages' | 'expense-tables' | 'expenses-total') {
  return execFileSync(process.execPath, [fileURLToPath(new URL('./auth-database.mjs', import.meta.url)), action],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 });
}

export const test = base.extend<{ backend: { stop: () => Promise<void> }; credentials: { password: string } }>({
  // Playwright requires destructuring to identify fixture dependencies; this fixture has none.
  // eslint-disable-next-line no-empty-pattern
  credentials: async ({}, provide) => {
    const credentials = JSON.parse(authData('prepare')) as { password: string };
    await provide(credentials);
  },
  backend: async ({ request, credentials }, provide) => {
    void credentials;
    const child = spawn(process.execPath, ['--env-file-if-exists=.env', 'src/server.ts'], {
      cwd: fileURLToPath(new URL('../../../backend/', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3187', AUTH_WEB_ORIGIN: 'http://127.0.0.1:5179' },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stopping = false;
    let unexpectedExit: Error | undefined;
    child.once('exit', (code, signal) => {
      if (!stopping) {
        unexpectedExit = new Error(`La API de pruebas terminó antes del cierre: code=${code}, signal=${signal}.`);
        console.error(unexpectedExit.message);
      }
    });
    const stop = async () => {
      stopping = true;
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
    if (unexpectedExit) throw unexpectedExit;
  },
});
export { expect } from '@playwright/test';
