// Cross-channel evidence: operate the existing Web UI against the native suite's disposable DB.
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
const { chromium, expect } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test');
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { password } = JSON.parse(input);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.goto('http://127.0.0.1:5173/#/stock/00000000-0000-4000-8000-000000000001');
  await page.getByLabel('Usuario', { exact: true }).fill('mobile.admin');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await page.getByLabel('Conteo físico (unidades)', { exact: true }).fill('7');
  await page.getByLabel('Motivo del ajuste', { exact: true }).fill('Verificación compartida Web y Mobile');
  await page.getByRole('button', { name: 'Revisar ajuste', exact: true }).click();
  await expect(page.getByText('Aumenta el saldo a 7 unidades.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/Ajuste confirmado\. Se registró un único movimiento/)).toBeVisible();
  await page.getByRole('link', { name: 'Volver al producto', exact: true }).click();
  await expect(page.getByText('7 unidades', { exact: true })).toBeVisible();
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/web-stock.png', fullPage: true });
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  process.stdout.write(JSON.stringify({ code: 'P001', stock: 7 }));
} catch {
  console.error('Falló la comprobación Web del stock; no se imprimen credenciales ni entradas.'); process.exitCode = 1;
} finally { await browser.close(); }
