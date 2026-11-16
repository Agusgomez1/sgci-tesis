import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const id = '00000000-0000-0000-0000-000000000001';
const inactiveId = '00000000-0000-0000-0000-000000000002';
const headers = { Origin: 'http://127.0.0.1:5179' };
const field = (page: Page) => page.getByLabel('Código de barras', { exact: true });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Guardar y revisar detalle' });
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/ventas');
  await page.getByLabel('Usuario', { exact: true }).fill(username); await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Nueva venta', exact: true })).toBeVisible();
}
async function product(page: Page, productId = id) {
  const response = await page.request.get(`/api/products/${productId}`); expect(response.status()).toBe(200); return (await response.json()).product;
}
async function update(page: Page, productId: string, changes: Record<string, unknown>) {
  const p = await product(page, productId);
  const response = await page.request.post(`/api/products/${productId}/details`, { headers,
    data: { code: p.code, name: p.name, description: p.description, price: p.price, minimumStock: p.minimumStock,
      barcode: p.barcode, expectedBarcodeVersion: p.barcodeVersion, ...changes } });
  expect(response.status()).toBe(200);
}
async function activate(page: Page, productId: string, active: boolean) {
  expect((await page.request.post(`/api/products/${productId}/activation`, { headers, data: { active } })).status()).toBe(200);
}
async function newSale(page: Page) {
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click(); await expect(field(page)).toBeEnabled();
}
async function scan(page: Page, barcode = '000Abc') { await field(page).fill(barcode); await field(page).press('Enter'); }
async function manual(page: Page, quantity: string) {
  await page.getByLabel('Producto', { exact: true }).selectOption(id);
  await page.getByLabel('Cantidad a agregar').fill(quantity); await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
}
async function save(page: Page) {
  await saveButton(page).click(); await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible(); return page.url().split('/').at(-1)!;
}
async function sale(page: Page, saleId: string) {
  const response = await page.request.get(`/api/sales/${saleId}`); expect(response.status()).toBe(200); return (await response.json()).sale;
}
async function movements(page: Page) {
  const day = todayInBuenosAires(); const response = await page.request.get(`/api/stock/products/${id}/movements?from=${day}&through=${day}`);
  expect(response.status()).toBe(200); return (await response.json()).movements as { type: string; saleId: string }[];
}
async function stock(page: Page, count: number) {
  const response = await page.request.post(`/api/stock/products/${id}/adjustments`, { headers, data: { count, reason: 'Conteo de prueba T60' } });
  expect(response.status()).toBe(201);
  expect((await page.request.post(`/api/stock/adjustments/${(await response.json()).review.id}/confirm`, { headers, data: { confirmed: true } })).status()).toBe(200);
}
async function prepared(page: Page, password: string) { authData('products'); await login(page, password); await update(page, id, { barcode: '000Abc' }); }
test.beforeEach(async ({ backend }) => { void backend; });

for (const username of ['e2e.admin', 'e2e.cajero']) test(`lecturas y selección manual de ${username}: sin efectos hasta recibir efectivo una sola vez`, async ({ page, browser, credentials }, info) => {
  await prepared(page, credentials.password);
  const admin = page;
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const operator = username === 'e2e.admin' ? page : await context.newPage();
    if (operator !== page) await login(operator, credentials.password, username);
    await newSale(operator); await manual(operator, '1');
    let writes = 0; operator.on('request', request => { if (request.method() === 'POST' && request.url().includes('/api/sales')) writes++; });
    for (let n = 0; n < 3; n++) await scan(operator);
    await expect(operator.getByRole('cell', { name: '4 unidades', exact: true })).toBeVisible(); await expect(field(operator)).toBeFocused();
    expect(writes).toBe(0); expect((await product(admin)).stock).toBe(7); expect(await movements(admin)).toHaveLength(0);
    const reference = operator.url().split('/').at(-1)!; expect((await operator.request.get(`/api/sales/${reference}`)).status()).toBe(404);
    expect(await operator.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await operator.screenshot({ path: info.outputPath('lecturas-detalle.png'), fullPage: true });
    const saleId = await save(operator); expect((await sale(operator, saleId)).total).toBe('4938.00');
    await expect(operator.getByRole('button', { name: 'Iniciar cobro en efectivo' })).toBeDisabled();
    await operator.getByLabel(/^Acepto este detalle/).check(); await operator.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
    await expect(field(operator)).toHaveCount(0); expect((await product(admin)).stock).toBe(7);
    await operator.getByLabel(/^Declaro que recibí/).check();
    await operator.getByRole('button', { name: 'Confirmar recepción del efectivo' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    await expect(operator.getByText(/^Venta confirmada/)).toBeVisible();
    expect(writes).toBe(3); expect((await product(admin)).stock).toBe(3);
    expect((await movements(admin)).filter(m => m.type === 'VENTA' && m.saleId === saleId)).toHaveLength(1);
  } finally { await context.close(); }
});

test('lecturas rápidas demoradas fuera de orden, mezcla manual y Enter sostenido', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page);
  const held: (() => Promise<void>)[] = [];
  await page.route('**/api/products/by-barcode?*', async route => {
    const response = await route.fetch(); await new Promise<void>(resolve => { held.push(async () => { await route.fulfill({ response }); resolve(); }); });
  });
  for (let n = 0; n < 3; n++) await scan(page);
  await expect.poll(() => held.length).toBe(3);
  await expect(page.getByText('Lecturas pendientes: 3.', { exact: false })).toBeVisible();
  await manual(page, '2'); await expect(saveButton(page)).toBeDisabled(); await expect(page.getByRole('button', { name: 'Quitar ACT-01' })).toBeDisabled();
  await held[2]!(); await held[0]!(); await held[1]!();
  await expect(page.getByRole('cell', { name: '5 unidades', exact: true })).toBeVisible();
  await page.unroute('**/api/products/by-barcode?*');
  await field(page).fill('000Abc'); await field(page).dispatchEvent('keydown', { key: 'Enter', repeat: true });
  await expect(field(page)).toHaveValue('000Abc'); await expect(saveButton(page)).toBeDisabled();
  await field(page).press('Enter'); await expect(page.getByRole('cell', { name: '6 unidades', exact: true })).toBeVisible();
  expect((await sale(page, await save(page))).items[0].quantity).toBe(6);
});

test('consulta fuera de la primera página y distingue ceros y mayúsculas sin fallback al interno', async ({ page, credentials }) => {
  await prepared(page, credentials.password); authData('products-pages');
  const targets = ['000abc', 'Abc', '0', 'X'.repeat(64)];
  const targetIds = targets.map((_value, n) => `10000000-0000-0000-0000-${String(98 + n).padStart(12, '0')}`);
  for (let n = 0; n < targets.length; n++) await update(page, targetIds[n]!, { barcode: targets[n] });
  await newSale(page); await expect(page.getByLabel('Producto', { exact: true }).locator('option')).toHaveCount(100);
  await expect(page.getByLabel('Producto', { exact: true }).locator(`option[value="${targetIds[3]}"]`)).toHaveCount(0);
  for (const barcode of ['000Abc', ...targets]) await scan(page, barcode);
  await expect(page.locator('tbody tr')).toHaveCount(5);
  for (const code of ['ACT-01', 'P-098', 'P-099', 'P-100', 'P-101']) await expect(page.getByRole('cell', { name: new RegExp(`^${code} ·`) })).toBeVisible();
  await scan(page, 'ACT-01'); await expect(page.getByText(/Código sin producto disponible/)).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(5); await expect(saveButton(page)).toBeDisabled();
});

test('rechazos de formato, inactivo, inexistente, ambigüedad, respuesta inválida y red conservan errores', async ({ page, credentials }, info) => {
  await prepared(page, credentials.password); await update(page, inactiveId, { barcode: 'INACTIVO' }); await newSale(page); await scan(page);
  await expect(page.getByRole('cell', { name: '1 unidades', exact: true })).toBeVisible();
  let queries = 0; page.on('request', r => { if (r.url().includes('/by-barcode?')) queries++; });
  for (const barcode of [' ABC', 'á', 'A'.repeat(65)]) await scan(page, barcode);
  expect(queries).toBe(0);
  for (const barcode of ['INACTIVO', 'INEXISTENTE']) await scan(page, barcode);
  await expect(page.getByText(/Código sin producto disponible/)).toHaveCount(2);
  await page.route('**/api/products/by-barcode?*', route => route.fulfill({ status: 409, json: { error: { code: 'PRODUCT_BARCODE_AMBIGUOUS' } } }));
  await scan(page); await expect(page.getByText(/Código ambiguo/)).toBeVisible(); await page.unroute('**/api/products/by-barcode?*');
  await page.route('**/api/products/by-barcode?*', route => route.fulfill({ status: 200, json: { product: {} } }));
  await scan(page); await expect(page.getByText(/No pudimos verificar este código/)).toHaveCount(1); await page.unroute('**/api/products/by-barcode?*');
  await page.route('**/api/products/by-barcode?*', route => route.abort('failed'));
  await scan(page); await expect(page.getByText(/No pudimos verificar este código/)).toHaveCount(2); await page.unroute('**/api/products/by-barcode?*');
  await scan(page); await expect(page.getByRole('cell', { name: '2 unidades', exact: true })).toBeVisible();
  await expect(page.getByText(/^Lecturas sin agregar: 8\./)).toBeVisible(); await expect(saveButton(page)).toBeDisabled();
  await page.screenshot({ path: info.outputPath('lecturas-rechazadas.png'), fullPage: true });
  await page.getByRole('button', { name: 'Revisé los errores; continuar' }).click(); await expect(saveButton(page)).toBeEnabled();
  expect((await sale(page, await save(page))).items[0].quantity).toBe(2);
});

for (const destination of ['nueva venta', 'cierre de sesión', 'descartar edición']) test(`respuesta tardía no se traslada tras ${destination}`, async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page);
  if (destination === 'descartar edición') {
    await scan(page); await save(page); await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  }
  let release!: () => void; let received = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/products/by-barcode?*', async route => {
    const response = await route.fetch(); received = true; await gate;
    // The editor deliberately aborts this request when it is abandoned.
    await route.fulfill({ response }).catch(() => {});
  });
  await scan(page); await expect.poll(() => received).toBe(true);
  if (destination === 'nueva venta') await newSale(page);
  else if (destination === 'cierre de sesión') {
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeVisible();
    await login(page, credentials.password, 'e2e.cajero'); await newSale(page);
  } else { await page.getByRole('button', { name: 'Descartar edición' }).click(); await page.getByRole('button', { name: 'Editar productos y cantidades' }).click(); }
  release(); await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByText(/^Lecturas pendientes:/)).toHaveCount(0);
  // A fresh real lookup acts as a completion barrier and must contribute exactly one unit.
  await scan(page); await expect(page.getByRole('button', { name: 'Quitar ACT-01' })).toBeVisible();
  const editor = page.getByRole('heading', { name: 'Detalle a preparar' }).locator('..');
  await expect(editor.getByRole('cell', { name: `${destination === 'descartar edición' ? 2 : 1} unidades`, exact: true })).toBeVisible();
});

test('revocación durante lecturas retira el editor y descarta otras respuestas', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); authData('expire-absolute'); await scan(page);
  await expect(field(page)).toHaveCount(0); await expect(page.getByRole('button', { name: /Verificar sesión|Ingresar/ })).toBeVisible();
});

test('retiro y reutilización de barras conservan los UUID del detalle y se permite editar solo lo propio no fijado', async ({ page, browser, credentials }) => {
  await prepared(page, credentials.password); await activate(page, inactiveId, true); await newSale(page); await scan(page);
  await expect(page.getByRole('cell', { name: '1 unidades', exact: true })).toBeVisible();
  await update(page, id, { barcode: null }); await update(page, inactiveId, { barcode: '000Abc' }); await scan(page);
  await expect(page.locator('tbody tr')).toHaveCount(2); const saleId = await save(page);
  expect((await sale(page, saleId)).items.map((item: { productId: string }) => item.productId).sort()).toEqual([id, inactiveId]);
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click(); await scan(page); await save(page);
  expect((await sale(page, saleId)).items.find((item: { productId: string }) => item.productId === inactiveId).quantity).toBe(2);
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5179' });
  try {
    const other = await context.newPage(); await login(other, credentials.password, 'e2e.cajero'); await other.goto(`/#/ventas/${saleId}`);
    await expect(other.getByText('Venta de otro responsable: solo consulta.')).toBeVisible(); await expect(field(other)).toHaveCount(0);
    expect((await other.request.post(`/api/sales/${saleId}/preparation`, { headers, data: { expectedRevisionId: (await sale(page, saleId)).revisionId, items: [{ productId: id, quantity: 2 }] } })).status()).toBe(404);
  } finally { await context.close(); }
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible(); await expect(field(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Editar productos y cantidades' })).toHaveCount(0);
});

test('actividad, precio y stock cambiados después de leer se revalidan en preparación e inicio', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); await scan(page);
  await expect(page.getByRole('cell', { name: '1 unidades', exact: true })).toBeVisible(); await activate(page, id, false);
  await saveButton(page).click(); await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible();
  expect((await page.request.get(`/api/sales/${page.url().split('/').at(-1)}`)).status()).toBe(404);
  await activate(page, id, true); await stock(page, 0); await saveButton(page).click();
  await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible(); expect((await movements(page)).filter(m => m.type === 'VENTA')).toHaveLength(0);
  await stock(page, 7); await update(page, id, { price: '1500.25' }); const saleId = await save(page);
  expect((await sale(page, saleId)).total).toBe('1500.25'); await update(page, id, { price: '1600.50' });
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible(); expect((await sale(page, saleId)).payment).toBeNull();
  await page.getByRole('button', { name: 'Revisar precios y disponibilidad' }).click();
  await expect(page.getByLabel('Acepto este detalle y el total de ARS 1.600,50.')).not.toBeChecked();
  await stock(page, 0); await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText(/^El detalle, precio o disponibilidad cambió/)).toBeVisible(); expect((await sale(page, saleId)).payment).toBeNull();
});

test('lectura al límite de cantidad no desborda ni elimina lo ingresado', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); await manual(page, '2147483647'); await scan(page);
  await expect(page.getByText(/se alcanzó el límite de cantidad/)).toBeVisible();
  await expect(page.getByRole('cell', { name: '2147483647 unidades', exact: true })).toBeVisible(); await expect(saveButton(page)).toBeDisabled();
});
