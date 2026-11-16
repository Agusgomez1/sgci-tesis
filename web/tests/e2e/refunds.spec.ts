import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const productId = '00000000-0000-0000-0000-000000000001';
const headers = { Origin: 'http://127.0.0.1:5179' };
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/ventas'); await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password); await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Historial de ventas', exact: true })).toBeVisible();
}
async function read(page: Page, id: string) {
  const response = await page.request.get(`/api/sales/${id}`); expect(response.ok()).toBe(true); return (await response.json()).sale;
}
async function stock(page: Page) { return (await (await page.request.get(`/api/products/${productId}`)).json()).product.stock; }
async function prepare(page: Page, confirmed = false) {
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  await expect(page.getByLabel('Producto', { exact: true }).locator('option')).toHaveCount(2);
  await page.getByLabel('Producto', { exact: true }).selectOption(productId); await page.getByLabel('Cantidad a agregar').fill('2');
  await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
  await page.getByRole('button', { name: 'Guardar y revisar detalle' }).click(); await page.getByLabel(/^Acepto este detalle/).check();
  const id = page.url().split('/').at(-1)!;
  await page.getByRole('button', { name: 'Iniciar cobro en efectivo', exact: true }).click();
  await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible();
  if (!confirmed) {
    const review = await page.request.post(`/api/stock/products/${productId}/adjustments`, { headers, data: { count: 0, reason: 'Conteo de prueba previo a recepción' } }); expect(review.status()).toBe(201);
    expect((await page.request.post(`/api/stock/adjustments/${(await review.json()).review.id}/confirm`, { headers, data: { confirmed: true } })).ok()).toBe(true);
  }
  await page.getByLabel(/^Declaro que recibí/).check();
  await page.getByRole('button', { name: 'Confirmar recepción del efectivo', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Registrar devolución', exact: true })).toBeVisible();
  return id;
}
async function openRefund(page: Page) {
  await page.getByRole('button', { name: 'Registrar devolución', exact: true }).click();
  await page.getByLabel('Fecha de devolución', { exact: true }).fill(todayInBuenosAires());
  await page.getByLabel('Motivo de devolución', { exact: true }).fill('Total devuelto al cliente en efectivo');
}
async function record(page: Page) {
  await page.getByLabel(/^Declaro que el total de/).check(); await page.getByRole('button', { name: 'Registrar devolución realizada', exact: true }).click();
}
async function recordAndWait(page: Page, id: string) {
  const responsePromise = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/sales/${id}/refund`);
  await record(page);
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  expect(await response.finished()).toBeNull();
}
async function openClose(page: Page) { await page.getByRole('button', { name: 'Cerrar pendiente devuelta', exact: true }).click(); }
async function close(page: Page) {
  await page.getByLabel(/^Confirmo cerrar esta pendiente/).check(); await page.getByRole('button', { name: 'Confirmar cierre por devolución', exact: true }).click();
}
test.beforeEach(async ({ backend }) => { void backend; authData('products'); });

test('devolución y cierre separados: desistir, confirmaciones, doble clic e historia conservada', async ({ page, credentials }, info) => {
  await login(page, credentials.password); const id = await prepare(page); const before = await read(page, id);
  await openRefund(page); await expect(page.getByRole('button', { name: 'Registrar devolución realizada', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Desistir de registrar' }).click(); expect((await read(page, id)).refund).toBeNull();
  await openRefund(page); await page.getByLabel('Referencia de constancia (opcional)', { exact: true }).fill('Constancia interna de prueba');
  let posts = 0; page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/refund')) posts++; });
  await page.getByLabel(/^Declaro que el total de/).check();
  await page.getByRole('button', { name: 'Registrar devolución realizada', exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByRole('heading', { name: 'Devolución registrada', exact: true })).toBeVisible(); expect(posts).toBe(1);
  const returned = await read(page, id); expect(returned.state).toBe('PENDIENTE'); expect(returned.payment).toEqual(before.payment);
  expect(returned.resolution).toBeNull(); expect(await stock(page)).toBe(0);
  await expect(page.getByRole('button', { name: /Resolver confirmación|Reiterar declaración registrada|Confirmar recepción/ })).toHaveCount(0);
  await openClose(page); await expect(page.getByRole('button', { name: 'Confirmar cierre por devolución', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Desistir del cierre' }).click(); expect((await read(page, id)).state).toBe('PENDIENTE');
  await page.reload(); await expect(page.getByText(/^Pendiente devuelta:/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('devolucion-pendiente.png'), fullPage: true });
  await openClose(page); await close(page); await expect(page.getByText(/^Venta cancelada\./)).toBeVisible();
  const closed = await read(page, id); expect(closed.payment).toEqual(before.payment); expect(closed.refund).toEqual(returned.refund);
  expect(closed.items).toEqual(before.items); expect(closed.resolution.refundId).toBe(returned.refund.id); expect(closed.resolution.noCashReceived).toBe(false);
  expect(closed.resolution.previousBlocker).toBe('INSUFFICIENT_STOCK'); expect(await stock(page)).toBe(0);
  await page.reload(); await expect(page.getByText('Cierre separado por devolución registrada. Se conserva el pago aprobado.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('cierre-devuelta.png'), fullPage: true });
});
test('confirmada devuelta conserva confirmación, obligación y stock, con anulación pendiente', async ({ page, credentials }, info) => {
  await login(page, credentials.password); const id = await prepare(page, true); const before = await read(page, id);
  expect(await stock(page)).toBe(5); await openRefund(page); await record(page);
  await expect(page.getByText(/^Confirmada devuelta:/)).toBeVisible(); const after = await read(page, id);
  expect(after.state).toBe('CONFIRMADA'); expect(after.confirmedAt).toBe(before.confirmedAt); expect(after.payment).toEqual(before.payment);
  expect(after.fiscalObligation).toBe('PENDIENTE'); expect(after.invoice).toBeNull(); expect(await stock(page)).toBe(5);
  await expect(page.getByRole('button', { name: /Cerrar pendiente|Cancelar venta|Anular venta|Registrar devolución/ })).toHaveCount(0);
  await page.reload(); await expect(page.getByText(/^Confirmada devuelta:/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('confirmada-devuelta.png'), fullPage: true });
});
for (const action of ['refund','cancel-refunded']) test(`respuesta perdida tras ${action}: exige consultar sin reenvío automático`, async ({ page, credentials }) => {
  await login(page, credentials.password); const id = await prepare(page); await openRefund(page);
  if (action === 'cancel-refunded') { await record(page); await openClose(page); }
  let count = 0; const endpoint = `**/api/sales/${id}/${action}`;
  await page.route(endpoint, async route => { count++; const response = await route.fetch(); expect(response.ok()).toBe(true); await route.abort('failed'); });
  if (action === 'refund') await record(page); else await close(page);
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(count).toBe(1);
  await expect(page.getByRole('button', { name: /Registrar devolución|Cerrar pendiente|Confirmar cierre/ })).toHaveCount(0);
  await page.unroute(endpoint); await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByText(action === 'refund' ? /^Pendiente devuelta:/ : /^Venta cancelada\./)).toBeVisible();
  expect((await read(page, id)).payment.state).toBe('APROBADO'); expect(await stock(page)).toBe(0);
});
test('corte antes del cierre conserva devolución y pendiente; reconsulta permite cierre posterior', async ({ page, credentials }) => {
  await login(page, credentials.password); const id = await prepare(page); await openRefund(page); await recordAndWait(page, id);
  const before = await read(page, id); await openClose(page); const endpoint = `**/api/sales/${id}/cancel-refunded`;
  await page.route(endpoint, route => route.abort('failed')); await close(page); await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible();
  expect(await read(page, id)).toEqual(before); await page.unroute(endpoint); await page.reload();
  await expect(page.getByText(/^Pendiente devuelta:/)).toBeVisible(); await openClose(page); await close(page);
  await expect(page.getByText(/^Venta cancelada\./)).toBeVisible(); expect((await read(page, id)).refund).toEqual(before.refund);
});
test('dos formularios de Administrador registran una sola devolución y un cierre idéntico', async ({ page, context, credentials }) => {
  await login(page, credentials.password); const id = await prepare(page); const second = await context.newPage(); await second.goto(`/#/ventas/${id}`);
  await openRefund(page); await openRefund(second); await record(page); await record(second);
  await expect(page.getByText(/^Pendiente devuelta:/)).toBeVisible(); await expect(second.getByText(/^Pendiente devuelta:/)).toBeVisible();
  const before = await read(page, id); await openClose(page); await openClose(second); await close(page); await close(second);
  await expect(page.getByText(/^Venta cancelada\./)).toBeVisible(); await expect(second.getByText(/^Venta cancelada\./)).toBeVisible();
  expect((await read(second, id)).refund).toEqual(before.refund); expect(await read(second, id)).toEqual(await read(page, id));
});
test('Cajero consulta la devolución pero no puede registrarla ni cerrar por UI o petición directa', async ({ page, browser, credentials }) => {
  await login(page, credentials.password); const id = await prepare(page); await openRefund(page); await recordAndWait(page, id); const before = await read(page, id);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const cashier = await context.newPage(); await login(cashier, credentials.password, 'e2e.cajero'); await cashier.goto(`/#/ventas/${id}`);
    await expect(cashier.getByText(/^Pendiente devuelta:/)).toBeVisible();
    await expect(cashier.getByRole('button', { name: /Registrar devolución|Cerrar pendiente|Resolver confirmación|Cancelar venta/ })).toHaveCount(0);
    const refund = before.refund;
    expect((await cashier.request.post(`/api/sales/${id}/refund`, { headers, data: { paymentId: refund.paymentId, amount: refund.amount, refundedOn: refund.refundedOn, reason: refund.reason, returned: true, receiptReference: null, missingReceiptReason: null } })).status()).toBe(403);
    expect((await cashier.request.post(`/api/sales/${id}/cancel-refunded`, { headers, data: { revisionId: before.revisionId, paymentId: refund.paymentId, refundId: refund.id, confirmed: true } })).status()).toBe(403);
    expect(await read(page, id)).toEqual(before);
  } finally { await context.close(); }
});
test('fecha futura no se envía; rechazo de datos conserva formulario y exige nueva confirmación', async ({ page, credentials }) => {
  await login(page, credentials.password); const id = await prepare(page); await openRefund(page);
  let count = 0; page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/refund')) count++; });
  await page.getByLabel('Fecha de devolución', { exact: true }).fill('9999-12-31'); await record(page); expect(count).toBe(0);
  await page.getByLabel('Fecha de devolución', { exact: true }).fill(todayInBuenosAires());
  await page.getByLabel('Motivo de devolución', { exact: true }).fill('Motivo\u0007inválido'); await record(page);
  await expect(page.getByText(/^No se aceptaron los datos de devolución/)).toBeVisible();
  await expect(page.getByLabel('Motivo de devolución', { exact: true })).toHaveValue('Motivo\u0007inválido');
  await expect(page.getByLabel(/^Declaro que el total de/)).not.toBeChecked(); expect((await read(page, id)).refund).toBeNull();
  await page.getByLabel('Motivo de devolución', { exact: true }).fill('Motivo corregido'); await record(page);
  await expect(page.getByRole('heading', { name: 'Devolución registrada', exact: true })).toBeVisible();
});
