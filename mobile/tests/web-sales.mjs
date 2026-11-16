// Existing Web UI and the same PostgreSQL data as the native Android suite.
import { createRequire } from 'node:module';
const { chromium, expect } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test');
let input = ''; for await (const chunk of process.stdin) input += chunk;
const { password, id, action, username = 'mobile.cajero' } = JSON.parse(input);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let stage = 'ingreso';
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.goto(`http://127.0.0.1:5173/#/ventas/${action === 'create' ? 'nueva/' : ''}${id}`);
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  if (action === 'create') {
    stage = 'selección de producto';
    await page.getByLabel('Producto', { exact: true }).selectOption('00000000-0000-4000-8000-000000000001');
    stage = 'preparación del detalle';
    await page.getByLabel('Cantidad a agregar', { exact: true }).fill('2');
    await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
    await page.getByRole('button', { name: 'Guardar y revisar detalle', exact: true }).click();
    stage = 'aceptación disponible';
    await expect(page.getByRole('checkbox', { name: /^Acepto este detalle/ })).toBeVisible();
  } else if (action === 'receive') {
    stage = 'inicio de cobro';
    await page.getByRole('checkbox', { name: /^Acepto este detalle/ }).check();
    await page.getByRole('button', { name: 'Iniciar cobro en efectivo', exact: true }).click();
    stage = 'recepción de efectivo';
    await page.getByRole('checkbox', { name: /^Declaro que recibí el total/ }).check();
    await page.getByRole('button', { name: 'Confirmar recepción del efectivo', exact: true }).click();
    await expect(page.getByText(/Venta confirmada\. El cobro y los movimientos/)).toBeVisible();
  } else if (action !== 'inspect') throw new Error('Unknown action');
  stage = 'detalle histórico';
  await expect(page.getByRole('heading', { name: 'Detalle de venta', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /^P001 · Producto 001/ })).toBeVisible();
  stage = 'consulta API de la misma venta';
  const response = await page.request.get(`http://127.0.0.1:5173/api/sales/${id}`); if (!response.ok()) throw new Error('Consulta no disponible');
  const { sale } = await response.json();
  await expect(page.getByText(sale.state, { exact: true })).toBeVisible();
  await page.screenshot({ path: `test-results/web-sale-${action}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  const historical = { ...sale }; delete historical.actions;
  process.stdout.write(JSON.stringify(historical));
} catch {
  console.error('Falló el recorrido Web de ventas en: ' + stage + '.'); process.exitCode = 1;
} finally { await browser.close(); }
