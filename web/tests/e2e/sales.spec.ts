import { addProduct } from './sale-helpers.ts';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { test, expect, authData, submitLogin } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const productId = '00000000-0000-0000-0000-000000000001';
const headers = { Origin: 'http://127.0.0.1:5179' };
async function login(page: Page, password: string, username = 'e2e.admin', route = '/#/ventas/historial') {
  await page.goto(route);
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await submitLogin(page, username, password);
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
}
async function newSale(page: Page, quantity = '2') {
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  await addProduct(page, productId, quantity);
}
async function save(page: Page) {
  await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible();
  return page.url().split('/').at(-1)!;
}
async function start(page: Page) {
  await page.getByLabel(/^Acepto este detalle/).check();
  await page.getByRole('button', { name: 'Iniciar cobro en efectivo', exact: true }).click();
  await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible();
}
async function receive(page: Page) {
  await page.getByLabel(/^Declaro que recibí/).check();
  await page.getByRole('button', { name: 'Confirmar recepción del efectivo', exact: true }).click();
}
async function sale(page: Page, id: string) {
  const result = await page.request.get(`/api/sales/${id}`); expect(result.status()).toBe(200); return (await result.json()).sale;
}
async function stock(page: Page) { return (await (await page.request.get(`/api/products/${productId}`)).json()).product.stock; }
async function movements(page: Page) {
  const day = todayInBuenosAires();
  return (await (await page.request.get(`/api/stock/products/${productId}/movements?from=${day}&through=${day}`)).json()).movements as { type: string; saleId: string; responsible: { username: string } }[];
}
async function changePrice(page: Page, price: string) {
  const result = await page.request.post(`/api/products/${productId}/details`, { headers, data: { code: 'ACT-01', name: 'Nombre actualizado', description: 'Cambio posterior', price, minimumStock: 3 } });
  expect(result.status()).toBe(200);
}
async function setStock(page: Page, count: number) {
  const review = await page.request.post(`/api/stock/products/${productId}/adjustments`, { headers, data: { count, reason: 'Conteo concurrente de prueba' } });
  expect(review.status()).toBe(201);
  expect((await page.request.post(`/api/stock/adjustments/${(await review.json()).review.id}/confirm`, { headers, data: { confirmed: true } })).status()).toBe(200);
}
test.beforeEach(async ({ backend }) => { void backend; });

for (const { caseId, username, responsible } of [
  { caseId: 'UI-VEN-01', username: 'e2e.admin', responsible: 'Administrador de prueba' },
  { caseId: 'UI-VEN-02', username: 'e2e.cajero', responsible: 'Cajero de prueba' },
]) test(`${caseId} venta propia de ${username}: cobro, stock e historial`, { tag: '@ci' }, async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password, username); await newSale(page, '1');
  await addProduct(page, productId);
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('2');
  const id = await save(page); expect(await stock(page)).toBe(7);
  await expect(page.getByRole('button', { name: 'Iniciar cobro en efectivo' })).toBeDisabled();
  const total = page.locator('.review-total strong');
  await expect(total).toBeVisible();
  await expect(total).toHaveText('ARS 2.469,00');
  await page.screenshot({ path: info.outputPath('detalle-preparado.png'), fullPage: true });
  await start(page); expect((await sale(page, id)).payment.state).toBe('PENDIENTE'); expect(await stock(page)).toBe(7);
  await expect(page.getByRole('button', { name: 'Confirmar recepción del efectivo' })).toBeDisabled();
  let sent = 0; page.on('request', r => { if (r.url().endsWith('/receive')) sent++; });
  await page.getByLabel(/^Declaro que recibí/).check();
  await page.getByRole('button', { name: 'Confirmar recepción del efectivo' }).evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await expect(page.getByText(/^Venta confirmada$/)).toBeVisible(); expect(sent).toBe(1); expect(await stock(page)).toBe(5);
  await expect(page.getByText(/^Venta confirmada$/)).toHaveClass(/success/);
  await expect(page.getByRole('article', { name: 'Ticket comercial no fiscal' })).toContainText('Total: ARS 2.469,00');
  await expect(page.locator('.sale-confirmed')).toHaveCount(0, { timeout: 3500 });
  const confirmed = await sale(page, id); expect(confirmed.payment.state).toBe('APROBADO'); expect(confirmed.fiscalObligation).toBe('PENDIENTE');
  await expect(page.getByText('Sin comprobante almacenado.', { exact: true })).toBeVisible();
  if (username === 'e2e.admin') expect((await movements(page)).filter(m => m.type === 'VENTA' && m.saleId === id)).toHaveLength(1);
  await page.reload(); await expect(page.getByText('CONFIRMADA', { exact: true })).toBeVisible();
  await expect(page.locator('.sale-confirmed')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('venta-confirmada.png'), fullPage: true });

  const registeredDay = todayInBuenosAires(new Date(confirmed.createdAt));
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click();
  await expect(page).toHaveURL(/#\/ventas\/historial$/);
  await page.getByLabel('Desde', { exact: true }).fill(registeredDay);
  await page.getByLabel('Hasta', { exact: true }).fill(registeredDay);
  await page.getByLabel('Estado', { exact: true }).selectOption('CONFIRMADA');
  await page.getByRole('button', { name: 'Consultar ventas', exact: true }).click();
  await expect(page.getByText(`Consulta aplicada: ${registeredDay} al ${registeredDay} · CONFIRMADA.`, { exact: true })).toBeVisible();

  const detailLink = page.getByRole('link', { name: `Ver venta ${id}`, exact: true });
  const row = page.getByRole('row').filter({ has: detailLink });
  await expect(row).toHaveCount(1);
  for (const name of [responsible, 'CONFIRMADA', 'ARS 2.469,00', 'Efectivo · APROBADO']) {
    await expect(row.getByRole('cell', { name, exact: true })).toBeVisible();
  }
  await row.getByRole('link', { name: `Ver venta ${id}`, exact: true }).click();
  await expect(page).toHaveURL(url => url.hash === `#/ventas/${id}`);
  await expect(page.getByRole('heading', { name: 'Detalle de venta', exact: true })).toBeVisible();
  await expect(page.locator('.sale-review').getByText('CONFIRMADA', { exact: true })).toBeVisible();
  await expect(page.locator('.sale-confirmed')).toHaveCount(0);
});

test('T64 pago recibido antes de consolidar muestra advertencia sin declarar confirmación', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page); const id = await save(page); await start(page);
  authData('cash-approved-only'); await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  const warning = page.getByText(/^Pago aprobado, venta pendiente de confirmación comercial/);
  await expect(warning).toHaveClass(/warning/); await expect(warning).toContainText('No vuelvas a cobrar.');
  await expect(page.locator('.session-message.success')).toHaveCount(0);
  expect((await sale(page, id)).state).toBe('PENDIENTE'); expect(await stock(page)).toBe(7);
});

test('precio cambiado exige nueva revisión y aceptación; desistir conserva pendiente sin cobro', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page); const id = await save(page);
  await changePrice(page, '1500.25');
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText('Revisá estos productos antes de continuar', { exact: true })).toBeVisible(); expect((await sale(page, id)).payment).toBeNull();
  await page.getByRole('button', { name: 'Revisar precios y disponibilidad' }).click();
  await expect(page.getByLabel('Acepto este detalle y el total de ARS 3.000,50.')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Iniciar cobro en efectivo' })).toBeDisabled();
  await page.getByRole('link', { name: 'No aceptar y volver al historial' }).click();
  expect((await sale(page, id)).state).toBe('PENDIENTE'); expect((await sale(page, id)).payment).toBeNull(); expect(await stock(page)).toBe(7);
  await page.goto(`/#/ventas/${id}`); await start(page); await changePrice(page, '9999.00'); await receive(page);
  await expect(page.getByText(/^Venta confirmada/)).toBeVisible(); expect((await sale(page, id)).total).toBe('3000.50');
});

test('edición, cantidades inválidas y agotamiento antes del inicio no cobran ni descuentan', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page);
  await page.getByLabel('Cantidad de ACT-01').fill('1.5'); await page.getByLabel('Cantidad de ACT-01').press('Enter');
  await expect(page.getByText('Ingresá un entero entre 1 y 2147483647.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ir a pagar', exact: true })).toBeDisabled();
  await page.getByLabel('Cantidad de ACT-01').fill('1'); await page.getByLabel('Cantidad de ACT-01').press('Enter');
  const id = await save(page); await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  await page.getByRole('button', { name: 'Quitar ACT-01' }).click();
  await expect(page.getByRole('button', { name: 'Guardar y revisar' })).toBeDisabled();
  await addProduct(page, productId, '3'); await save(page);
  expect((await sale(page, id)).items[0].quantity).toBe(3); await setStock(page, 0);
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText('Revisá estos productos antes de continuar', { exact: true })).toBeVisible(); expect((await sale(page, id)).payment).toBeNull();
  expect((await movements(page)).filter(m => m.type === 'VENTA')).toHaveLength(0);
});

test('UI-VEN-06 efectivo recibido sin stock queda aprobado y requiere Administrador sin permitir otro cobro', async ({ page, browser, credentials }, info) => {
  authData('products'); await login(page, credentials.password, 'e2e.cajero'); await newSale(page); const id = await save(page); await start(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const admin = await context.newPage(); await login(admin, credentials.password); await setStock(admin, 0); await receive(page);
    const warning = page.getByRole('status').filter({ hasText: 'Pago aprobado, venta pendiente' });
    await expect(warning).toBeVisible();
    await expect(warning).toHaveClass(/warning/); await expect(warning).not.toHaveClass(/success/);
    await expect(warning).toContainText('Pago aprobado, venta pendiente. Stock insuficiente. Requiere resolución del Administrador. No vuelvas a cobrar.');
    await expect(page.getByRole('button', { name: /Confirmar recepción|Iniciar cobro|Reiterar declaración/ })).toHaveCount(0);
    const blocked = await sale(page, id);
    expect(blocked.payment.state).toBe('APROBADO');
    expect(blocked.consolidation.reason).toBe('INSUFFICIENT_STOCK');
    expect((await movements(admin)).filter(m => m.type === 'VENTA')).toHaveLength(0);
    await page.screenshot({ path: info.outputPath('impedimento-administrativo.png'), fullPage: true });
    await admin.goto(`/#/ventas/${id}`); await expect(admin.getByText(/^Pago aprobado, venta pendiente/)).toBeVisible();
    await expect(admin.getByRole('button', { name: /Confirmar recepción|Iniciar cobro/ })).toHaveCount(0);
    await expect(admin.getByRole('button', { name: 'Resolver confirmación', exact: true })).toBeVisible();
  } finally { await context.close(); }
});

for (const phase of ['create', 'cash-payment', 'receive']) test(`respuesta perdida en ${phase}: consulta la misma venta sin duplicar efectos`, async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page);
  let id = page.url().split('/').at(-1)!;
  if (phase !== 'create') id = await save(page);
  if (phase === 'receive') await start(page);
  const endpoint = phase === 'create' ? '/api/sales' : `/api/sales/${id}/cash-payment${phase === 'receive' ? '/receive' : ''}`;
  let requests = 0;
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    requests++; const response = await route.fetch(); expect(response.ok()).toBe(true); await route.abort('failed');
  });
  if (phase === 'create') await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  else if (phase === 'cash-payment') { await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click(); }
  else await receive(page);
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(requests).toBe(1);
  await page.unroute(`**${endpoint}`); await page.reload();
  if (phase === 'create') await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible();
  else if (phase === 'cash-payment') await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible();
  else await expect(page.getByText('CONFIRMADA', { exact: true })).toBeVisible();
  const stored = await sale(page, id); expect(stored.id).toBe(id);
  expect((await movements(page)).filter(m => m.type === 'VENTA')).toHaveLength(phase === 'receive' ? 1 : 0);
  expect(await stock(page)).toBe(phase === 'receive' ? 5 : 7);
});

test('historia ajena preservada, filtros, vacío, desconexión y revocación', async ({ page, browser, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page); const id = await save(page); await start(page); await receive(page);
  await expect(page.getByText(/^Venta confirmada/)).toBeVisible(); await changePrice(page, '1.00');
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const other = await context.newPage(); await login(other, credentials.password, 'e2e.cajero');
    await expect(other.getByRole('link', { name: `Ver venta ${id}` })).toBeVisible(); await other.getByRole('link', { name: `Ver venta ${id}` }).click();
    await expect(other.getByText('Venta de otro responsable: solo consulta.')).toBeVisible();
    await expect(other.getByRole('cell', { name: /ACT-01 · Producto activo/ })).toBeVisible();
    await expect(other.getByRole('button', { name: /Iniciar cobro|Confirmar recepción|Editar productos/ })).toHaveCount(0);
    const denied = await other.request.post(`/api/sales/${id}/cash-payment/receive`, { headers, data: { paymentId: (await sale(page, id)).payment.id, received: true } }); expect(denied.status()).toBe(404);
    await other.getByRole('link', { name: 'Historial de ventas', exact: true }).click();
    await other.getByLabel('Estado', { exact: true }).selectOption('CANCELADA'); await other.getByRole('button', { name: 'Consultar ventas' }).click();
    await expect(other.getByText(/^No hay ventas en esta página/)).toBeVisible();
    await other.getByLabel('Estado', { exact: true }).selectOption('CONFIRMADA');
    await other.getByRole('button', { name: 'Consultar ventas' }).press('Enter');
    await expect(other.getByRole('link', { name: `Ver venta ${id}` })).toBeVisible();
    await other.getByLabel('Desde', { exact: true }).fill('2027-01-01'); await other.getByRole('button', { name: 'Consultar ventas' }).click();
    await expect(other.getByText(/^Ingresá un período válido/)).toBeVisible();
    await other.getByLabel('Desde', { exact: true }).fill(todayInBuenosAires()); await other.getByLabel('Estado', { exact: true }).selectOption('');
    await other.route('**/api/sales?*', route => route.abort('failed')); await other.getByRole('button', { name: 'Consultar ventas' }).click();
    await expect(other.getByText(/^No pudimos consultar/)).toBeVisible(); await expect(other.locator('tbody tr')).toHaveCount(0);
    await other.unroute('**/api/sales?*'); authData('deactivate'); await other.getByRole('button', { name: 'Consultar ventas' }).click();
    await expect(other.getByRole('heading', { name: 'Ventas', exact: true })).toHaveCount(0);
  } finally { await context.close(); }
});

test('101 ventas y 101 renglones se consultan sin omisiones ni límite comercial nuevo', async ({ page, credentials }) => {
  authData('products'); authData('sales-pages'); const detail = JSON.parse(authData('sale-lines')) as { id: string };
  await login(page, credentials.password); await expect(page.locator('tbody tr')).toHaveCount(100);
  const first = await page.locator('tbody a').allTextContents(); await page.getByRole('button', { name: 'Siguiente página', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(2); const last = await page.locator('tbody a').allTextContents(); expect(new Set([...first, ...last]).size).toBe(102);
  await page.goto(`/#/ventas/${detail.id}`); await expect(page.getByText('100 de 101 renglones consultados.')).toBeVisible();
  await expect(page.getByLabel(/^Acepto este detalle/)).toBeDisabled(); await page.getByRole('button', { name: 'Más renglones' }).click();
  await expect(page.getByText('101 de 101 renglones consultados.')).toBeVisible(); await expect(page.locator('tbody tr')).toHaveCount(101);
  await expect(page.getByLabel(/^Acepto este detalle/)).toBeEnabled();
});

test('catálogo vacío y errores al preparar conservan cantidades sin simular una venta', async ({ page, credentials }) => {
  await login(page, credentials.password); await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  await page.getByRole('button', { name: 'Buscar producto', exact: true }).click();
  await expect(page.getByText('No hay productos activos para esta búsqueda.')).toBeVisible();
  await page.getByLabel('Nombre o código interno, código de barras o descripción').press('Escape');
  authData('products');
  await addProduct(page, productId, '8'); await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await expect(page.getByText('Revisá estos productos antes de continuar', { exact: true })).toBeVisible(); await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('8');
  expect(await stock(page)).toBe(7);
  expect((await page.request.get(`/api/sales/${page.url().split('/').at(-1)}`)).status()).toBe(404);
  await page.goto(`/#/ventas/${randomUUID()}`); await expect(page.getByText('Venta no encontrada.', { exact: true })).toBeVisible();
});


async function openCancel(page: Page) {
  await page.getByRole('button', { name: 'Cancelar venta', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirmar cancelación', exact: true })).toBeDisabled();
}
async function confirmCancel(page: Page) {
  await page.getByLabel(/^Declaro que no se recibió/).check();
  await page.getByRole('button', { name: 'Confirmar cancelación', exact: true }).click();
}
async function openResolve(page: Page) {
  await page.getByRole('button', { name: 'Resolver confirmación', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirmar resolución', exact: true })).toBeDisabled();
  await page.getByLabel(/^Confirmo la resolución administrativa/).check();
}
for (const username of ['e2e.admin', 'e2e.cajero']) test(`cancelación sin cobro de ${username}: desistimiento, doble envío e historia`, async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password, username); await newSale(page); const id = await save(page);
  await openCancel(page); await page.getByRole('button', { name: 'Desistir de resolver' }).click();
  expect((await sale(page, id)).state).toBe('PENDIENTE');
  await openCancel(page); await page.getByLabel(/^Declaro que no se recibió/).check();
  await page.screenshot({ path: info.outputPath('confirmar-cancelacion.png'), fullPage: true });
  let sent = 0; page.on('request', r => { if (r.url().endsWith('/cancel') && r.method() === 'POST') sent++; });
  await page.getByRole('button', { name: 'Confirmar cancelación', exact: true }).evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await expect(page.getByText(/^Venta cancelada\./)).toBeVisible(); expect(sent).toBe(1); expect(await stock(page)).toBe(7);
  const closed = await sale(page, id); expect(closed.resolution.responsible.username).toBe(username); expect(closed.payment).toBeNull();
  await expect(page.getByRole('button', { name: /Cancelar venta|Resolver confirmación|Iniciar cobro|Editar productos/ })).toHaveCount(0);
  await page.reload(); await expect(page.getByText(/^Venta cancelada\./)).toBeVisible();
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click();
  await page.getByLabel('Estado', { exact: true }).selectOption('CANCELADA'); await page.getByRole('button', { name: 'Consultar ventas' }).click();
  await expect(page.getByRole('link', { name: `Ver venta ${id}` })).toBeVisible();
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click(); expect(page.url().endsWith(id)).toBe(false);
});

test('cancelación de efectivo no recibido conserva el pago cancelado y no genera movimientos', async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password); await newSale(page); const id = await save(page); await start(page);
  const pending = await sale(page, id); await openCancel(page);
  await expect(page.getByText(/Si recibiste dinero o tenés dudas/)).toBeVisible(); await confirmCancel(page);
  await expect(page.getByText(/^Venta cancelada\./)).toBeVisible(); const closed = await sale(page, id);
  expect(closed.payment.id).toBe(pending.payment.id); expect(closed.payment.state).toBe('CANCELADO'); expect(closed.payment.receivedAt).toBeNull();
  expect(await stock(page)).toBe(7); expect(await movements(page)).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('efectivo-cancelado.png'), fullPage: true });
});

test('resolución administrativa exige condiciones reales y conserva historia del impedimento', async ({ page, browser, credentials }, info) => {
  authData('products'); await login(page, credentials.password, 'e2e.cajero'); await newSale(page); const id = await save(page); await start(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const admin = await context.newPage(); await login(admin, credentials.password); await setStock(admin, 0); await receive(page);
    await expect(page.getByText(/^Pago aprobado, venta pendiente/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Cancelar venta|Resolver confirmación/ })).toHaveCount(0);
    const before = await sale(page, id); await admin.goto(`/#/ventas/${id}`); await openResolve(admin);
    await admin.getByRole('button', { name: 'Confirmar resolución', exact: true }).click();
    await expect(admin.getByText(/^La resolución no fue aceptada/)).toBeVisible(); expect((await sale(admin, id)).state).toBe('PENDIENTE');
    expect((await movements(admin)).filter(m => m.type === 'VENTA')).toHaveLength(0);
    await setStock(admin, 3); await changePrice(admin, '9999.99');
    await admin.getByRole('button', { name: 'Consultar resultado', exact: true }).click(); await openResolve(admin);
    await admin.getByRole('button', { name: 'Desistir de resolver' }).click(); expect((await sale(admin, id)).state).toBe('PENDIENTE');
    await openResolve(admin); await admin.getByRole('button', { name: 'Confirmar resolución', exact: true }).evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
    await expect(admin.getByText(/^Venta confirmada$/)).toBeVisible(); const after = await sale(admin, id);
    expect(after.items).toEqual(before.items); expect(after.responsible).toEqual(before.responsible); expect(after.payment).toEqual(before.payment);
    expect(after.resolution.responsible.username).toBe('e2e.admin'); expect(after.resolution.previousBlocker).toBe('INSUFFICIENT_STOCK');
    expect(await stock(admin)).toBe(1); const recorded = (await movements(admin)).filter(m => m.type === 'VENTA');
    expect(recorded).toHaveLength(1); expect(recorded[0]!.responsible.username).toBe('e2e.admin');
    await expect(admin.getByText(/^Impedimento anterior:/)).toBeVisible();
    await admin.screenshot({ path: info.outputPath('confirmacion-administrativa.png'), fullPage: true });
    await page.reload(); await expect(page.getByRole('heading', { name: 'Resolución registrada' })).toBeVisible();
  } finally { await context.close(); }
});

for (const action of ['cancel','resolve']) test(`respuesta perdida en ${action}: recuperar mismo resultado sin repetir efectos`, async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page); const id = await save(page); await start(page);
  if (action === 'resolve') {
    await setStock(page, 0); await receive(page); await expect(page.getByText(/^Pago aprobado, venta pendiente/)).toBeVisible();
    await setStock(page, 3); await openResolve(page);
  } else { await openCancel(page); await page.getByLabel(/^Declaro que no se recibió/).check(); }
  const endpoint = `**/api/sales/${id}/${action}`; let count = 0;
  await page.route(endpoint, async route => { count++; const response = await route.fetch(); expect(response.ok()).toBe(true); await route.abort('failed'); });
  await page.getByRole('button', { name: action === 'cancel' ? 'Confirmar cancelación' : 'Confirmar resolución', exact: true }).click();
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(count).toBe(1);
  await expect(page.getByRole('button', { name: /Cancelar venta|Resolver confirmación|Confirmar cancelación|Confirmar resolución/ })).toHaveCount(0);
  await page.unroute(endpoint); await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByText(action === 'cancel' ? /^Venta cancelada\./ : /^Venta confirmada$/)).toBeVisible();
  expect((await movements(page)).filter(m => m.type === 'VENTA')).toHaveLength(action === 'cancel' ? 0 : 1);
});

test('Administración atiende Cajero desactivado y mantiene originador, sin cancelar operaciones ajenas activas', async ({ page, browser, credentials }) => {
  authData('products'); await login(page, credentials.password, 'e2e.cajero'); await newSale(page); const id = await save(page); await start(page);
  const before = await sale(page, id); const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const admin = await context.newPage(); await login(admin, credentials.password, 'e2e.admin', `/#/ventas/${id}`);
    await expect(admin.getByText('Venta de otro responsable: solo consulta.')).toBeVisible();
    await expect(admin.getByRole('button', { name: 'Cancelar venta', exact: true })).toHaveCount(0);
    const denied = await admin.request.post(`/api/sales/${id}/cancel`, { headers, data: { revisionId: before.revisionId, paymentId: before.payment.id, confirmed: true, noCashReceived: true } }); expect(denied.status()).toBe(403);
    authData('deactivate'); await admin.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
    await openCancel(admin); await confirmCancel(admin); await expect(admin.getByText(/^Venta cancelada\./)).toBeVisible();
    const after = await sale(admin, id); expect(after.responsible).toEqual(before.responsible); expect(after.resolution.responsible.username).toBe('e2e.admin');
    expect(after.payment.state).toBe('CANCELADO'); expect(await stock(admin)).toBe(7);
  } finally { await context.close(); }
});

test('la sesión de Cajero conserva la posición del historial en Mobile al recargar', async ({ page, credentials }) => {
  await page.setViewportSize({ width: 412, height: 823 });
  await login(page, credentials.password, 'e2e.cajero');
  await expect(page.getByRole('heading', { name: 'Historial de ventas' })).toBeVisible();

  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/session', async route => {
    await pending;
    await route.continue();
  }); // StrictMode may abort the first verification and start another; hold every verification until released.

  const mainTop = () => page.locator('#contenido').evaluate(element => element.getBoundingClientRect().top);
  let checkingTop: number;
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('status')).toHaveText('Comprobando sesión…');
    checkingTop = await mainTop();
  } finally {
    release();
  }

  await expect(page.getByRole('heading', { name: 'Historial de ventas' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cerrar sesión' })).toBeVisible();
  await expect(page.getByText(/^No hay ventas en esta página/)).toBeVisible();
  expect(Math.abs(await mainTop() - checkingTop)).toBeLessThan(1);
});

test('Fiscal en Ventas: exige confirmación y no anuncia un comprobante sin acuse válido', async ({ page, credentials }) => {
  authData('products');
  await login(page, credentials.password);
  await newSale(page, '1');
  const id = await save(page);
  await start(page);
  await receive(page);
  await expect(page.locator('.sale-confirmed')).toBeVisible();
  const confirmed = await sale(page, id);
  const revision = randomUUID();
  // El servidor Web ordinario no instala Fiscal. Sustituimos sólo los datos de la consulta y el acuse.
  await page.route('**/api/sales/' + id, route => route.fulfill({ json: {
    sale: { ...confirmed, assistedFiscal: { training: true, registered: false } },
  } }));
  const path = '**/api/fiscal/sales/' + id;
  await page.route(path, route => route.fulfill({ json: {
    id, revision, training: true, state: 'CONFIRMADA', refunded: false, documents: [],
    issuer: { name: 'Emisor de prueba', identity: '00000000000', condition: 'RI' },
    recipient: { name: 'Receptor de prueba', identity: '00000001', condition: 'CF' },
    amounts: { base: '1020.25', vat: '214.25' }, total: '1234.50', count: 1,
    lines: [{ product: productId, code: 'ACT-01', name: 'Producto', quantity: 1,
      price: '1234.50', base: '1020.25', vat: '214.25', gross: '1234.50' }], next: null,
  } }));
  await page.route(path + '/history', route => route.fulfill({ json: { documents: [], next: null } }));
  let writes = 0;
  await page.route(path + '/documents', route => {
    writes++;
    expect(route.request().postDataJSON()).toMatchObject({ confirmed: true, revision, cae: null, amount: '1234.50' });
    return route.fulfill({ status: 204 });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Registrar factura' }).press('Enter');
  await expect(page.getByRole('combobox', { name: 'Clase', exact: true })).toBeFocused();
  await page.getByLabel('Punto de venta', { exact: true }).fill('1');
  await page.getByLabel('Número', { exact: true }).fill('5');
  await page.getByLabel('Fecha de emisión').fill(todayInBuenosAires());
  await page.getByLabel('Importe total (ARS)').fill('1234,50');
  const saveDocument = page.getByRole('button', { name: 'Guardar registro' });
  await saveDocument.click();
  const confirmation = page.getByRole('checkbox', { name: /^Revisé el comprobante/ });
  await expect(confirmation).toBeFocused();
  expect(writes).toBe(0);
  await confirmation.check();
  await saveDocument.click();
  await expect(page.getByText(/Resultado incierto/)).toBeVisible();
  await expect(page.getByText('Registro guardado.')).toHaveCount(0);
  await page.locator('.fiscal-editor').getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('button', { name: 'Registrar factura' })).toBeVisible();
  expect(writes).toBe(1);
});
