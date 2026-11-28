import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';
import { addProduct } from './sale-helpers.ts';

const productId = '00000000-0000-0000-0000-000000000001';
const headers = { Origin: 'http://127.0.0.1:5179' };
async function enter(page: Page, password: string, username = 'e2e.admin') {
  authData('products'); await page.goto('/#/ventas');
  await page.getByLabel('Usuario', { exact: true }).fill(username); await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByLabel('Código de barras', { exact: true })).toBeEnabled();
}
async function setStock(page: Page, id: string, count: number) {
  const response = await page.request.post(`/api/stock/products/${id}/adjustments`, { headers, data: { count, reason: 'Conteo físico de prueba T76' } });
  expect(response.status()).toBe(201); const { review } = await response.json();
  expect((await page.request.post(`/api/stock/adjustments/${review.id}/confirm`, { headers, data: { confirmed: true } })).status()).toBe(200);
}
async function stored(page: Page) {
  const response = await page.request.get(`/api/sales/${page.url().split('/').at(-1)}`); expect(response.status()).toBe(200); return (await response.json()).sale;
}
async function save(page: Page) {
  await page.getByRole('button', { name: 'Ir a pagar', exact: true }).click(); await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible();
}
test.beforeEach(async ({ backend }) => { void backend; });

test('T76 varios motivos por fila, navegación, corrección y revalidación conservan UUID y cantidades', async ({ page, credentials }, info) => {
  await enter(page, credentials.password); await addProduct(page, productId, '8');
  const response = await page.request.post('/api/products', { headers, data: { code: 'SIN-STOCK', name: 'Segundo producto', description: '', price: '2.50', minimumStock: 0, barcode: null } });
  expect(response.status()).toBe(201); const second = (await response.json()).product.id;
  await addProduct(page, second, '2'); const id = page.url().split('/').at(-1)!;
  await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await expect(page.getByText('Revisá estos productos antes de continuar', { exact: true })).toBeVisible();
  const firstRow = page.locator('.sale-cart tbody tr').filter({ hasText: 'ACT-01' });
  const secondRow = page.locator('.sale-cart tbody tr').filter({ hasText: 'SIN-STOCK' });
  await expect(firstRow).toContainText('Solicitaste 8 unidades; disponibles al validar: 7.');
  await expect(secondRow).toContainText('Solicitaste 2 unidades; disponibles al validar: 0.');
  await expect(firstRow).toHaveClass(/sale-invalid-row/); await expect(page.getByLabel('Cantidad de ACT-01')).toHaveAttribute('aria-describedby', /product-issue/);
  expect((await page.request.get(`/api/sales/${id}`)).status()).toBe(404);
  await page.screenshot({ path: info.outputPath('motivos-por-producto.png'), fullPage: true });
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click();
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click(); expect(page.url().endsWith(id)).toBe(true);
  await expect(firstRow).toContainText('disponibles al validar: 7'); await expect(page.getByLabel('Cantidad de SIN-STOCK')).toHaveValue('2');
  await page.getByLabel('Cantidad de ACT-01').fill('7'); await page.getByLabel('Cantidad de ACT-01').press('Enter');
  await expect(firstRow.locator('.sale-product-issues')).toHaveCount(0); await expect(secondRow.locator('.sale-product-issues')).toBeVisible();
  await page.getByRole('button', { name: 'Quitar SIN-STOCK', exact: true }).click(); await expect(page.locator('.sale-validation')).toHaveCount(0);
  await save(page); const sale = await stored(page); expect(sale.id).toBe(id); expect(sale.items[0].quantity).toBe(7); expect(sale.payment).toBeNull();
  expect((await (await page.request.get(`/api/products/${productId}`)).json()).product.stock).toBe(7);
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked();
});

for (const username of ['e2e.admin', 'e2e.cajero']) test(`T76 inactividad se explica conforme al rol: ${username}`, async ({ page, credentials }) => {
  await enter(page, credentials.password, username); await addProduct(page, productId); authData('hide-product');
  await page.getByRole('button', { name: 'Ir a pagar', exact: true }).click();
  await expect(page.locator('.sale-product-issues')).toHaveText(username === 'e2e.admin' ? 'Producto inactivo al validar.' : 'Producto no disponible al validar.');
  await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('1'); await expect(page.locator('.sale-product-issues')).not.toContainText('stock');
});

test('T76 precio verificado, revisión concurrente y aceptación explícita se distinguen', async ({ page, credentials }, info) => {
  await enter(page, credentials.password); await addProduct(page, productId); await save(page); const original = await stored(page);
  expect((await page.request.post(`/api/products/${productId}/details`, { headers, data: { code: 'ACT-01', name: 'Producto activo', description: 'Descripción de prueba', price: '1300.25', minimumStock: 3 } })).status()).toBe(200);
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.locator('.sale-product-issues')).toContainText('Precio cambiado: anterior ARS 1.234,50; vigente al validar ARS 1.300,25.');
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked(); expect((await stored(page)).payment).toBeNull();
  await page.screenshot({ path: info.outputPath('precio-verificado.png'), fullPage: true });
  expect((await page.request.post(`/api/sales/${original.id}/review`, { headers, data: { expectedRevisionId: original.revisionId } })).status()).toBe(200);
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText('Esta revisión quedó desactualizada. Consultá la venta vigente antes de continuar.', { exact: true })).toBeVisible();
  await expect(page.locator('.sale-product-issues')).toHaveCount(0);
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByLabel('Acepto este detalle y el total de ARS 1.300,25.')).not.toBeChecked();
  await expect(page.locator('.sale-validation')).toHaveCount(0);
});

for (const persisted of [false, true]) test(`T76 conexión perdida se recupera sin diagnóstico comercial ni duplicación: persistida=${persisted}`, async ({ page, credentials }) => {
  await enter(page, credentials.password); await addProduct(page, productId, '2'); const id = page.url().split('/').at(-1)!; let writes = 0;
  await page.route('**/api/sales', async route => { writes++; if (persisted) expect((await route.fetch()).status()).toBe(201); await route.abort('failed'); });
  await page.getByRole('button', { name: 'Ir a pagar', exact: true }).click();
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); await expect(page.locator('.sale-validation')).toHaveCount(0);
  await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('2'); expect(writes).toBe(1);
  await page.unrouteAll(); await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  if (!persisted) await save(page); else await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible();
  const sale = await stored(page); expect(sale.id).toBe(id); expect(sale.items[0].quantity).toBe(2); expect(sale.payment).toBeNull();
});

test('T76 pago aprobado conserva evidencia al recargar y rechazar resolución; no vuelve a cobrar', async ({ page, credentials }) => {
  await enter(page, credentials.password); await addProduct(page, productId, '2'); await save(page);
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible(); await setStock(page, productId, 1);
  await page.getByLabel(/^Declaro que recibí/).check(); await page.getByRole('button', { name: 'Confirmar recepción del efectivo' }).click();
  await expect(page.getByText(/^Pago aprobado, venta pendiente\./)).toContainText('No vuelvas a cobrar.');
  await expect(page.locator('.sale-product-issues')).toContainText('disponibles al validar: 1'); const blocked = await stored(page);
  await setStock(page, productId, 0); await page.reload(); await expect(page.locator('.sale-product-issues')).toContainText('disponibles al validar: 1');
  await expect(page.getByRole('button', { name: 'Iniciar cobro en efectivo' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Resolver confirmación' }).click();
  await page.getByLabel('Confirmo la resolución administrativa de esta venta con el detalle pagado.').check();
  await page.getByRole('button', { name: 'Confirmar resolución', exact: true }).click();
  await expect(page.getByText(/^La resolución no fue aceptada/)).toBeVisible(); await expect(page.locator('.sale-product-issues')).toContainText('disponibles al validar: 0');
  const after = await stored(page); expect(after.payment.id).toBe(blocked.payment.id); expect(after.payment.state).toBe('APROBADO');
  expect(after.consolidation.validation).toEqual(blocked.consolidation.validation);
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click(); await expect(page.locator('.sale-product-issues')).toContainText('disponibles al validar: 1');
});

test('T76 respuesta de rechazo demorada no se aplica a otra venta', async ({ page, credentials }) => {
  await enter(page, credentials.password); await addProduct(page, productId, '8');
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let observed!: () => void; const observedResponse = new Promise<void>(resolve => { observed = resolve; });
  await page.route('**/api/sales', async route => { const response = await route.fetch(); expect(response.status()).toBe(409); observed(); await gate; await route.fulfill({ response }); });
  await page.getByRole('button', { name: 'Guardar y revisar' }).click(); await observedResponse;
  await page.evaluate(() => { window.location.hash = `#/ventas/nueva/${crypto.randomUUID()}`; });
  await expect(page.getByLabel('Código de barras', { exact: true })).toBeEnabled(); release();
  await page.unrouteAll({ behavior: 'wait' }); await expect(page.locator('.sale-product-issues')).toHaveCount(0); await expect(page.locator('.sale-cart tbody tr')).toHaveCount(0);
});

test('T76 evidencia de renglón posterior a100 puede localizarse y mostrarse sin nuevo efecto comercial', async ({ page, credentials }) => {
  await enter(page, credentials.password); const { id } = JSON.parse(authData('sale-lines')) as { id: string };
  const initial = (await (await page.request.get(`/api/sales/${id}`)).json()).sale;
  expect((await page.request.post(`/api/sales/${id}/cash-payment`, { headers, data: { revisionId: initial.revisionId, accepted: true } })).status()).toBe(200);
  const payment = (await (await page.request.get(`/api/sales/${id}`)).json()).sale.payment;
  const last = '10000000-0000-0000-0000-000000000101'; await setStock(page, last, 0);
  expect((await page.request.post(`/api/sales/${id}/cash-payment/receive`, { headers, data: { paymentId: payment.id, received: true } })).status()).toBe(200);
  await page.goto(`/#/ventas/${id}`); await expect(page.locator('.sale-validation')).toContainText(last);
  await expect(page.locator('.sale-validation')).toContainText('renglones aún no mostrados');
  let writes = 0; page.on('request', request => { if (request.method() === 'POST') writes++; });
  await page.getByRole('button', { name: 'Más renglones', exact: true }).click();
  await expect(page.locator('tr').filter({ hasText: 'L-101' })).toContainText('Solicitaste 1 unidad; disponibles al validar: 0.');
  await expect(page.locator('.sale-validation')).not.toContainText('renglones aún no mostrados'); expect(writes).toBe(0);
});

test('T76 edición local concurrente no oculta motivos del detalle pagado y bloqueado', async ({ page, credentials }) => {
  await enter(page, credentials.password); await addProduct(page, productId, '2'); await save(page); const sale = await stored(page);
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  await page.getByLabel('Cantidad de ACT-01').fill('3'); await page.getByLabel('Cantidad de ACT-01').press('Enter');
  const paymentResponse = await page.request.post(`/api/sales/${sale.id}/cash-payment`, { headers, data: { revisionId: sale.revisionId, accepted: true } });
  expect(paymentResponse.status()).toBe(200); const paid = (await paymentResponse.json()).sale;
  await setStock(page, productId, 1);
  expect((await page.request.post(`/api/sales/${sale.id}/cash-payment/receive`, { headers, data: { paymentId: paid.payment.id, received: true } })).status()).toBe(200);
  await page.getByRole('button', { name: 'Guardar y revisar' }).click(); await expect(page.getByText('El detalle ya está fijado por un cobro iniciado. Consultá esta misma operación.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edición local no aplicada' })).toBeVisible();
  await expect(page.getByText('ACT-01 · Producto activo: 3 unidades', { exact: true })).toBeVisible();
  await expect(page.locator('.sale-product-issues')).toHaveText('Solicitaste 2 unidades; disponibles al validar: 1.');
  await expect(page.getByText(/^Pago aprobado, venta pendiente\./)).toContainText('No vuelvas a cobrar.');
  expect((await stored(page)).payment.id).toBe(paid.payment.id);
});

test('T76 otra página con nuevo pago retira el rechazo anterior y presenta la evidencia del cobro', async ({ page, credentials }) => {
  await enter(page, credentials.password); const { id } = JSON.parse(authData('sale-lines')) as { id: string };
  await page.goto(`/#/ventas/${id}`); await expect(page.getByRole('button', { name: 'Más renglones', exact: true })).toBeVisible();
  const original = await stored(page); const first = '10000000-0000-0000-0000-000000000001'; const last = '10000000-0000-0000-0000-000000000101';
  await setStock(page, first, 0); await page.getByRole('button', { name: 'Revisar precios y disponibilidad' }).click();
  await expect(page.locator('tr').filter({ hasText: 'L-001' }).locator('.sale-product-issues')).toBeVisible();
  await setStock(page, first, 3);
  const pending = await page.request.post(`/api/sales/${id}/cash-payment`, { headers, data: { revisionId: original.revisionId, accepted: true } });
  expect(pending.status()).toBe(200); const payment = (await pending.json()).sale.payment;
  await setStock(page, last, 0);
  expect((await page.request.post(`/api/sales/${id}/cash-payment/receive`, { headers, data: { paymentId: payment.id, received: true } })).status()).toBe(200);
  await page.getByRole('button', { name: 'Más renglones', exact: true }).click();
  await expect(page.locator('tr').filter({ hasText: 'L-101' }).locator('.sale-product-issues')).toHaveText('Solicitaste 1 unidad; disponibles al validar: 0.');
  await expect(page.locator('tr').filter({ hasText: 'L-001' }).locator('.sale-product-issues')).toHaveCount(0);
  await expect(page.getByText(/^Pago aprobado, venta pendiente\./)).toContainText('No vuelvas a cobrar.');
});
