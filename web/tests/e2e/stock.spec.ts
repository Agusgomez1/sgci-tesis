import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { test, expect, authData, submitLogin } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const productId = '00000000-0000-0000-0000-000000000001';
const inactiveId = '00000000-0000-0000-0000-000000000002';
const productRoute = `/#/stock/${productId}`;
async function login(page: Page, password: string, route = productRoute, username = 'e2e.admin') {
  await page.goto(route);
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await submitLogin(page, username, password);
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
}
async function review(page: Page, count: string, reason = 'Conteo físico de prueba') {
  await page.getByLabel('Conteo físico (unidades)', { exact: true }).fill(count);
  await page.getByLabel('Motivo del ajuste', { exact: true }).fill(reason);
  await page.getByRole('button', { name: 'Revisar ajuste', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirmar ajuste', exact: true })).toBeEnabled();
}
async function balance(page: Page, id = productId) {
  const response = await page.request.get(`/api/products/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()).product;
}
async function history(page: Page, id = productId) {
  const day = todayInBuenosAires();
  const response = await page.request.get(`/api/stock/products/${id}/movements?from=${day}&through=${day}`);
  expect(response.status()).toBe(200); return (await response.json()).movements as Array<{ id: string }>;
}
test.beforeEach(async ({ backend }) => { void backend; });

test('validación, revisión, desistimiento y confirmación explícita conservan un único ajuste', async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password);
  await page.getByRole('button', { name: 'Revisar ajuste', exact: true }).click();
  await expect(page.getByText(/Ingresá un conteo entero/)).toBeVisible();
  await page.getByRole('button', { name: 'Sumar una unidad' }).click();
  await expect(page.getByText('Diferencia: +1 unidad')).toBeVisible();
  await page.getByRole('button', { name: 'Restar una unidad' }).click();
  await expect(page.getByLabel('Conteo físico (unidades)')).toHaveValue('7');
  await page.getByLabel('Conteo físico (unidades)').fill('0');
  await expect(page.getByRole('button', { name: 'Restar una unidad' })).toBeDisabled();
  await review(page, '10');
  await expect(page.getByText('Aumenta el saldo a 10 unidades.', { exact: true })).toBeVisible();
  await expect(page.getByText('+3 unidades', { exact: true })).toBeVisible();
  expect((await balance(page)).stock).toBe(7); expect(await history(page)).toHaveLength(0);
  await page.screenshot({ path: info.outputPath('revision-conteo.png'), fullPage: true });
  await page.getByRole('link', { name: 'Desistir', exact: true }).click();
  await expect(page.getByLabel('Conteo físico (unidades)')).toBeVisible();
  expect((await balance(page)).stock).toBe(7);
  await review(page, '10');
  let confirmations = 0;
  page.on('request', request => { if (request.url().endsWith('/confirm')) confirmations++; });
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByText(/Ajuste confirmado\. Se registró un único movimiento/)).toBeVisible();
  expect(confirmations).toBe(1); expect((await balance(page)).stock).toBe(10); expect(await history(page)).toHaveLength(1);
  await page.getByRole('link', { name: 'Volver al producto', exact: true }).click();
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.getByRole('cell', { name: /Administrador de prueba/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver ajuste de origen' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('historial-ajuste.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('conteo igual no genera movimiento y ajustar un inactivo a cero no lo reactiva', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password);
  await review(page, '7'); await expect(page.getByText('Sin cambio de saldo ni movimiento.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/Conteo confirmado sin cambios/)).toBeVisible();
  expect(await history(page)).toHaveLength(0);
  await page.goto(`/#/stock/${inactiveId}`); await review(page, '0', 'Conteo del producto inactivo');
  await expect(page.getByText('Reduce el saldo a 0 unidades.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
  const product = await balance(page, inactiveId); expect(product.stock).toBe(0); expect(product.active).toBe(false);
});

test('venta confirmada por API actualiza saldo e historial Web sin presentarse como ajuste', async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password);
  const id = randomUUID(); const headers = { Origin: 'http://127.0.0.1:5179' };
  const created = await page.request.post('/api/sales', { headers, data: { id, items: [{ productId, quantity: 2 }] } });
  expect(created.status()).toBe(201);
  const prepared = (await created.json()).sale;
  const started = await page.request.post(`/api/sales/${id}/cash-payment`, { headers, data: { revisionId: prepared.revisionId, accepted: true } });
  expect(started.status()).toBe(200);
  const pending = (await started.json()).sale;
  const received = await page.request.post(`/api/sales/${id}/cash-payment/receive`, { headers, data: { paymentId: pending.payment.id, received: true } });
  expect(received.status()).toBe(200); expect((await received.json()).sale.state).toBe('CONFIRMADA');
  await page.reload(); await expect(page.getByText('5 unidades', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.getByText('Confirmación de venta', { exact: true })).toBeVisible();
  await expect(page.getByText(`Venta de origen: ${id}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver ajuste de origen' })).toHaveCount(0);
  expect((await balance(page)).stock).toBe(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('historial-venta.png'), fullPage: true });
});

test('dos sesiones: un saldo cambiado invalida la confirmación y exige revisar el nuevo efecto', async ({ page, browser, credentials }, info) => {
  authData('products'); await login(page, credentials.password); await review(page, '10');
  const secondContext = await browser.newContext({ baseURL: 'http://127.0.0.1:5179', viewport: page.viewportSize()! });
  try {
    const second = await secondContext.newPage(); await login(second, credentials.password); await review(second, '12');
    await second.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
    await expect(second.getByText(/Ajuste confirmado/)).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
    await expect(page.getByText(/El saldo cambió desde la revisión/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirmar ajuste', exact: true })).toHaveCount(0);
    expect((await balance(page)).stock).toBe(12);
    await page.screenshot({ path: info.outputPath('revision-desactualizada.png'), fullPage: true });
    await page.getByRole('button', { name: 'Revisar nuevamente', exact: true }).click();
    await expect(page.getByText('-2 unidades', { exact: true })).toBeVisible();
    await expect(page.getByText('Reduce el saldo a 10 unidades.', { exact: true })).toBeVisible();
    expect((await balance(page)).stock).toBe(12);
    await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
    await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
    expect((await balance(page)).stock).toBe(10); expect(await history(page)).toHaveLength(2);
  } finally { await secondContext.close(); }
});

test('respuesta perdida después de persistir: recupera el mismo ajuste, incluso al recargar', async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password); await review(page, '4');
  const reference = page.url(); let writes = 0;
  await page.route('**/api/stock/adjustments/*/confirm', async route => {
    writes++; expect((await route.fetch()).status()).toBe(200); await route.abort('connectionfailed');
  });
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/El ajuste puede haberse aplicado/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar ajuste', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('ajuste-resultado-incierto.png'), fullPage: true });
  expect(writes).toBe(1); expect(await history(page)).toHaveLength(1);
  await page.unroute('**/api/stock/adjustments/*/confirm');
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
  await page.reload(); await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
  expect(page.url()).toBe(reference); expect((await balance(page)).stock).toBe(4); expect(await history(page)).toHaveLength(1);
});

test('confirmación que no llegó: consulta pendiente y reenvío explícito de la misma revisión', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await review(page, '4');
  const reference = page.url(); let writes = 0;
  await page.route('**/api/stock/adjustments/*/confirm', async route => { writes++; await route.abort('connectionfailed'); });
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/El ajuste puede haberse aplicado/)).toBeVisible();
  expect(writes).toBe(1); expect((await balance(page)).stock).toBe(7);
  await page.unroute('**/api/stock/adjustments/*/confirm');
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirmar ajuste', exact: true })).toBeEnabled();
  expect(page.url()).toBe(reference);
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/Ajuste confirmado/)).toBeVisible(); expect(await history(page)).toHaveLength(1);
});

test('historial con períodos válidos, vacío, páginas y conservación del producto histórico', async ({ page, credentials }) => {
  authData('products'); authData('stock-history'); await login(page, credentials.password);
  const product = await balance(page);
  expect((await page.request.post(`/api/products/${productId}/details`, { headers: { Origin: 'http://127.0.0.1:5179' },
    data: { code: product.code, name: 'Nombre actualizado', description: product.description, price: product.price, minimumStock: product.minimumStock } })).status()).toBe(200);
  await page.getByLabel('Desde', { exact: true }).fill('2026-02-02'); await page.getByLabel('Hasta', { exact: true }).fill('2026-01-01');
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click();
  await expect(page.getByText(/Ingresá fechas válidas/)).toBeVisible(); await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByLabel('Desde', { exact: true }).fill('1999-01-01'); await page.getByLabel('Hasta', { exact: true }).fill('1999-12-31');
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click();
  await expect(page.getByText('No hay movimientos para este producto y período.', { exact: true })).toBeVisible();
  const day = todayInBuenosAires(); await page.getByLabel('Desde', { exact: true }).fill(day); await page.getByLabel('Hasta', { exact: true }).fill(day);
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(25);
  await page.getByLabel('Registros por página', { exact: true }).selectOption('100');
  await expect(page.locator('tbody tr')).toHaveCount(100);
  await expect(page.getByRole('cell', { name: /Conteo histórico 101/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Producto activo/ })).toHaveCount(100);
  await expect(page.getByRole('cell', { name: /Nombre actualizado/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Siguiente página', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1); await expect(page.getByRole('cell', { name: /Conteo histórico 1\b/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Siguiente página', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Primera página', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(100);
  await page.getByRole('link', { name: 'Ver ajuste de origen' }).first().click(); await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
});

test('catálogo de stock y bajo stock paginados; umbral inclusivo e inactivos excluidos', async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password, '/#/stock/bajo');
  await expect(page.getByText('No hay productos con bajo stock en esta página.', { exact: true })).toBeVisible();
  authData('products-pages');
  const inactive = await balance(page, inactiveId);
  expect((await page.request.post(`/api/products/${inactiveId}/details`, { headers: { Origin: 'http://127.0.0.1:5179' },
    data: { code: inactive.code, name: inactive.name, description: inactive.description, price: inactive.price, minimumStock: 9 } })).status()).toBe(200);
  await page.goto(productRoute); await review(page, '3'); await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
  await page.getByRole('link', { name: 'Bajo stock', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(25);
  await page.getByLabel('Registros por página', { exact: true }).selectOption('100');
  await expect(page.locator('tbody tr')).toHaveCount(100);
  await expect(page.getByRole('cell', { name: 'ACT-01', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'INA-01', exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('bajo-stock.png') });
  await page.getByRole('button', { name: 'Siguiente página', exact: true }).click(); await expect(page.locator('tbody tr')).toHaveCount(2);
  await page.getByRole('link', { name: 'Todos los productos', exact: true }).click(); await expect(page.locator('tbody tr')).toHaveCount(25);
  await page.getByLabel('Registros por página', { exact: true }).selectOption('100'); await expect(page.locator('tbody tr')).toHaveCount(100);
  await expect(page.getByRole('cell', { name: 'INA-01', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Siguiente página', exact: true }).click(); await expect(page.locator('tbody tr')).toHaveCount(3);
});

test('Cajero sin navegación de stock ni acciones; rutas y API administrativas denegadas', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password, '/#/productos', 'e2e.cajero');
  await expect(page.getByRole('link', { name: 'Stock', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ver detalle de ACT-01', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Ajustar o consultar stock', exact: true })).toHaveCount(0);
  for (const route of ['/#/stock', '/#/stock/bajo', productRoute]) {
    await page.goto(route); await expect(page.getByRole('heading', { name: 'Acceso no autorizado', exact: true })).toBeVisible();
    await expect(page.getByLabel('Conteo físico (unidades)')).toHaveCount(0);
  }
  expect((await page.request.get('/api/products/low-stock')).status()).toBe(403);
  expect((await page.request.get(`/api/stock/products/${productId}/movements?from=2026-01-01&through=2026-12-31`)).status()).toBe(403);
  expect((await page.request.post(`/api/stock/products/${productId}/adjustments`, { headers: { Origin: 'http://127.0.0.1:5179' }, data: { count: 9, reason: 'Prohibido' } })).status()).toBe(403);
  expect((await balance(page)).stock).toBe(7);
});

test('fallos de consulta distinguen datos anteriores y nunca se muestran como vacío', async ({ page, credentials, backend }, info) => {
  authData('products'); await login(page, credentials.password); await review(page, '0');
  await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click(); await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();
  await page.getByRole('link', { name: 'Volver al producto', exact: true }).click();
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click(); await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.route('**/api/stock/products/*/movements?*', route => route.fulfill({ json: { movements: [], next: 'incorrecto' } }));
  await page.getByRole('button', { name: 'Consultar movimientos', exact: true }).click();
  await expect(page.getByText(/No pudimos consultar/)).toBeVisible(); await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByText('No hay movimientos para este producto y período.', { exact: true })).toHaveCount(0);
  await page.unroute('**/api/stock/products/*/movements?*');
  await page.getByRole('link', { name: 'Bajo stock', exact: true }).click(); await expect(page.locator('tbody tr')).toHaveCount(1);
  await backend.stop(); await page.getByRole('button', { name: 'Actualizar', exact: true }).click();
  await expect(page.getByText(/No pudimos consultar/)).toBeVisible(); await expect(page.getByRole('table')).toHaveCount(1);
  await expect(page.getByText(/^Datos de la consulta anterior, sin actualizar/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar', exact: true })).toBeEnabled();
  await expect(page.getByRole('link', { name: /^Gestionar stock de/ })).toHaveCount(0);
  await expect(page.getByText('No hay productos con bajo stock en esta página.', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('stock-sin-conexion.png'), fullPage: true });
});

test('sesión vencida oculta la revisión y no permite confirmar', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await review(page, '10');
  authData('expire-idle'); await page.getByRole('button', { name: 'Confirmar ajuste', exact: true }).click();
  await expect(page.getByText('Volvé a verificar tu acceso a stock.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Revisión del ajuste', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirmar ajuste', exact: true })).toHaveCount(0);
});
