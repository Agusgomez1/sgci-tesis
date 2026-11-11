import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { test, expect, authData } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const productId = '00000000-0000-0000-0000-000000000001';
const headers = { Origin: 'http://127.0.0.1:5179' };
async function login(page: Page, password: string, username = 'e2e.admin', route = '/#/ventas') {
  await page.goto(route);
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await page.getByLabel('Usuario', { exact: true }).fill(username); await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
}
async function newSale(page: Page, quantity = '2') {
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  await expect(page.getByLabel('Producto', { exact: true }).locator('option')).toHaveCount(2);
  await page.getByLabel('Producto', { exact: true }).selectOption(productId);
  await page.getByLabel('Cantidad a agregar').fill(quantity);
  await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole('button', { name: 'Guardar y revisar detalle' }).click();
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

for (const username of ['e2e.admin', 'e2e.cajero']) test(`venta propia de ${username}: acumulación, recepción explícita y único efecto`, async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password, username); await newSale(page, '1');
  await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
  await expect(page.getByRole('cell', { name: '2 unidades', exact: true })).toBeVisible();
  const id = await save(page); expect(await stock(page)).toBe(7);
  await expect(page.getByRole('button', { name: 'Iniciar cobro en efectivo' })).toBeDisabled();
  await expect(page.getByText('ARS 2.469,00', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('detalle-preparado.png'), fullPage: true });
  await start(page); expect((await sale(page, id)).payment.state).toBe('PENDIENTE'); expect(await stock(page)).toBe(7);
  await expect(page.getByRole('button', { name: 'Confirmar recepción del efectivo' })).toBeDisabled();
  let sent = 0; page.on('request', r => { if (r.url().endsWith('/receive')) sent++; });
  await page.getByLabel(/^Declaro que recibí/).check();
  await page.getByRole('button', { name: 'Confirmar recepción del efectivo' }).evaluate((b: HTMLButtonElement) => { b.click(); b.click(); });
  await expect(page.getByText(/^Venta confirmada\. El cobro/)).toBeVisible(); expect(sent).toBe(1); expect(await stock(page)).toBe(5);
  const confirmed = await sale(page, id); expect(confirmed.payment.state).toBe('APROBADO'); expect(confirmed.fiscalObligation).toBe('PENDIENTE');
  await expect(page.getByText('Sin comprobante almacenado.', { exact: true })).toBeVisible();
  if (username === 'e2e.admin') expect((await movements(page)).filter(m => m.type === 'VENTA' && m.saleId === id)).toHaveLength(1);
  await page.reload(); await expect(page.getByText(/^Venta confirmada\. El cobro/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('venta-confirmada.png'), fullPage: true });
});

test('precio cambiado exige nueva revisión y aceptación; desistir conserva pendiente sin cobro', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await newSale(page); const id = await save(page);
  await changePrice(page, '1500.25');
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible(); expect((await sale(page, id)).payment).toBeNull();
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
  await page.getByLabel('Cantidad a agregar').fill('1.5'); await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
  await expect(page.getByText(/^Elegí un producto activo/)).toBeVisible();
  const id = await save(page); await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  await page.getByRole('button', { name: 'Quitar ACT-01' }).click();
  await expect(page.getByRole('button', { name: 'Guardar y revisar detalle' })).toBeDisabled();
  await expect(page.getByLabel('Producto', { exact: true }).locator('option')).toHaveCount(2);
  await page.getByLabel('Producto', { exact: true }).selectOption(productId); await page.getByLabel('Cantidad a agregar').fill('3');
  await page.getByRole('button', { name: 'Agregar producto', exact: true }).click(); await save(page);
  expect((await sale(page, id)).items[0].quantity).toBe(3); await setStock(page, 0);
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible(); expect((await sale(page, id)).payment).toBeNull();
  expect((await movements(page)).filter(m => m.type === 'VENTA')).toHaveLength(0);
});

test('efectivo recibido sin stock queda aprobado y requiere Administrador sin permitir otro cobro', async ({ page, browser, credentials }, info) => {
  authData('products'); await login(page, credentials.password, 'e2e.cajero'); await newSale(page); const id = await save(page); await start(page);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const admin = await context.newPage(); await login(admin, credentials.password); await setStock(admin, 0); await receive(page);
    await expect(page.getByText(/^Pago aprobado, venta pendiente/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Confirmar recepción|Iniciar cobro|Reiterar declaración/ })).toHaveCount(0);
    expect((await sale(page, id)).consolidation.reason).toBe('INSUFFICIENT_STOCK');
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
  if (phase === 'create') await page.getByRole('button', { name: 'Guardar y revisar detalle' }).click();
  else if (phase === 'cash-payment') { await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click(); }
  else await receive(page);
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(requests).toBe(1);
  await page.unroute(`**${endpoint}`); await page.reload();
  if (phase === 'create') await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible();
  else if (phase === 'cash-payment') await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible();
  else await expect(page.getByText(/^Venta confirmada/)).toBeVisible();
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
  await expect(page.getByText('No hay productos activos en esta página.')).toBeVisible();
  authData('products'); await page.getByRole('button', { name: 'Actualizar catálogo' }).click();
  await expect(page.getByLabel('Producto', { exact: true }).locator('option')).toHaveCount(2);
  await page.getByLabel('Producto', { exact: true }).selectOption(productId); await page.getByLabel('Cantidad a agregar').fill('8');
  await page.getByRole('button', { name: 'Agregar producto', exact: true }).click(); await page.getByRole('button', { name: 'Guardar y revisar detalle' }).click();
  await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible(); await expect(page.getByRole('cell', { name: '8 unidades' })).toBeVisible();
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
    await expect(admin.getByText(/^Venta confirmada\./)).toBeVisible(); const after = await sale(admin, id);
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
  await expect(page.getByText(action === 'cancel' ? /^Venta cancelada\./ : /^Venta confirmada\./)).toBeVisible();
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
