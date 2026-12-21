import { addProduct } from './sale-helpers.ts';
import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const id = '00000000-0000-0000-0000-000000000001';
const inactiveId = '00000000-0000-0000-0000-000000000002';
const headers = { Origin: 'http://127.0.0.1:5179' };
const field = (page: Page) => page.getByLabel('Código de barras', { exact: true });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Guardar y revisar' });
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/ventas');
  await submitLogin(page, username, password);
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
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click(); await expect(field(page)).toBeVisible();
  await expect(page.locator('.sale-editor')).toBeEnabled();
}
async function scan(page: Page, barcode = '000Abc', wait = true) {
  await field(page).fill(barcode); await field(page).press('Enter');
  if (wait) await expect(page.getByText(/^Lecturas pendientes:/)).toHaveCount(0);
}
async function manual(page: Page, quantity: string) { await addProduct(page, id, quantity); }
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
    await expect(operator.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('4'); await expect(field(operator)).toBeFocused();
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
  for (let n = 0; n < 3; n++) await scan(page, '000Abc', false);
  await expect.poll(() => held.length).toBe(3);
  await expect(page.getByText('Lecturas pendientes: 3.', { exact: false })).toBeVisible();
  await manual(page, '1'); await manual(page, '1'); await expect(saveButton(page)).toBeDisabled(); await expect(page.getByRole('button', { name: 'Quitar ACT-01' })).toBeDisabled();
  await held[2]!(); await held[0]!(); await held[1]!();
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('5');
  await page.unroute('**/api/products/by-barcode?*');
  await field(page).fill('000Abc'); await field(page).dispatchEvent('keydown', { key: 'Enter', repeat: true });
  await expect(field(page)).toHaveValue('000Abc'); await expect(saveButton(page)).toBeDisabled();
  await field(page).dispatchEvent('keyup', { key: 'Enter' });
  await field(page).press('Enter'); await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('6');
  expect((await sale(page, await save(page))).items[0].quantity).toBe(6);
});

test('consulta fuera de la primera página y distingue ceros y mayúsculas sin fallback al interno', async ({ page, credentials }) => {
  await prepared(page, credentials.password); authData('products-pages');
  const targets = ['000abc', 'Abc', '0', 'X'.repeat(64)];
  const targetIds = targets.map((_value, n) => `10000000-0000-0000-0000-${String(98 + n).padStart(12, '0')}`);
  for (let n = 0; n < targets.length; n++) await update(page, targetIds[n]!, { barcode: targets[n] });
  await newSale(page);
  await expect(page.getByLabel('Producto', { exact: true })).toHaveCount(0);
  for (const barcode of ['000Abc', ...targets]) await scan(page, barcode);
  await expect(page.locator('tbody tr')).toHaveCount(5);
  for (const code of ['ACT-01', 'P-098', 'P-099', 'P-100', 'P-101']) await expect(page.getByLabel(`Cantidad de ${code}`, { exact: true })).toHaveValue('1');
  await scan(page, 'ACT-01', false); await expect(page.getByText(/Código sin producto disponible/)).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(5); await expect(saveButton(page)).toBeDisabled();
});

test('rechazos de formato, inactivo, inexistente, ambigüedad, respuesta inválida y red conservan errores', async ({ page, credentials }, info) => {
  await prepared(page, credentials.password); await update(page, inactiveId, { barcode: 'INACTIVO' }); await newSale(page); await scan(page);
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('1');
  let queries = 0; page.on('request', r => { if (r.url().includes('/by-barcode?')) queries++; });
  for (const barcode of [' ABC', 'á', 'A'.repeat(65)]) await scan(page, barcode, false);
  expect(queries).toBe(0);
  for (const barcode of ['INACTIVO', 'INEXISTENTE']) await scan(page, barcode, false);
  await expect(page.getByText(/Código sin producto disponible/)).toHaveCount(1);
  await expect(page.getByText(/Producto inactivo. Revisá el catálogo/)).toBeVisible();
  await page.route('**/api/products/by-barcode?*', route => route.fulfill({ status: 409, json: { error: { code: 'PRODUCT_BARCODE_AMBIGUOUS' } } }));
  await scan(page, '000Abc', false); await expect(page.getByText(/Código ambiguo/)).toBeVisible(); await page.unroute('**/api/products/by-barcode?*');
  await page.route('**/api/products/by-barcode?*', route => route.fulfill({ status: 200, json: { product: {} } }));
  await scan(page, '000Abc', false); await expect(page.getByText(/No pudimos verificar este código/)).toHaveCount(1); await page.unroute('**/api/products/by-barcode?*');
  await page.route('**/api/products/by-barcode?*', route => route.abort('failed'));
  await scan(page, '000Abc', false); await expect(page.getByText(/No pudimos verificar este código/)).toHaveCount(2); await page.unroute('**/api/products/by-barcode?*');
  await scan(page); await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('2');
  await expect(page.getByText(/^Lecturas sin agregar: 8\./)).toBeVisible(); await expect(saveButton(page)).toBeDisabled();
  await page.screenshot({ path: info.outputPath('lecturas-rechazadas.png'), fullPage: true });
  await page.getByRole('button', { name: 'Revisé los errores; continuar' }).click(); await expect(saveButton(page)).toBeEnabled();
  expect((await sale(page, await save(page))).items[0].quantity).toBe(2);
});

for (const destination of ['ida al historial', 'cierre de sesión', 'descartar edición']) test(`respuesta tardía no se traslada tras ${destination}`, async ({ page, credentials }) => {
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
  await scan(page, '000Abc', false); await expect.poll(() => received).toBe(true);
  if (destination === 'ida al historial') { await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click(); await newSale(page); }
  else if (destination === 'cierre de sesión') {
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeVisible();
    await login(page, credentials.password, 'e2e.cajero'); await newSale(page);
  } else { await page.getByRole('button', { name: /^Descartar(?: edición)?$/ }).click(); await page.getByRole('button', { name: 'Editar productos y cantidades' }).click(); }
  release(); await page.unrouteAll({ behavior: 'wait' });
  await expect(page.getByText(/^Lecturas pendientes:/)).toHaveCount(0);
  // A fresh real lookup acts as a completion barrier and must contribute exactly one unit.
  await scan(page); await expect(page.getByRole('button', { name: 'Quitar ACT-01' })).toBeVisible();
  await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue(destination === 'descartar edición' ? '2' : '1');
});

test('revocación durante lecturas retira el editor y descarta otras respuestas', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); authData('expire-absolute'); await scan(page, '000Abc', false);
  await expect(field(page)).toHaveCount(0); await expect(page.getByRole('button', { name: /Verificar sesión|Ingresar/ })).toBeVisible();
});

test('retiro y reutilización de barras conservan los UUID del detalle y se permite editar solo lo propio no fijado', async ({ page, browser, credentials }) => {
  await prepared(page, credentials.password); await activate(page, inactiveId, true); await newSale(page); await scan(page);
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('1');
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
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('1'); await activate(page, id, false);
  await saveButton(page).click(); await expect(page.getByText('Producto inactivo al validar.', { exact: true })).toBeVisible();
  expect((await page.request.get(`/api/sales/${page.url().split('/').at(-1)}`)).status()).toBe(404);
  await activate(page, id, true); await stock(page, 0); await saveButton(page).click();
  await expect(page.getByText('Solicitaste 1 unidad; disponibles al validar: 0.', { exact: true })).toBeVisible(); expect((await movements(page)).filter(m => m.type === 'VENTA')).toHaveLength(0);
  await stock(page, 7); await update(page, id, { price: '1500.25' }); const saleId = await save(page);
  expect((await sale(page, saleId)).total).toBe('1500.25'); await update(page, id, { price: '1600.50' });
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText('Precio cambiado: anterior ARS 1.500,25; vigente al validar ARS 1.600,50. Revisá y aceptá nuevamente antes de cobrar.', { exact: true })).toBeVisible(); expect((await sale(page, saleId)).payment).toBeNull();
  await page.getByRole('button', { name: 'Revisar precios y disponibilidad' }).click();
  await expect(page.getByLabel('Acepto este detalle y el total de ARS 1.600,50.')).not.toBeChecked();
  await stock(page, 0); await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
  await expect(page.getByText('Solicitaste 1 unidad; disponibles al validar: 0.', { exact: true })).toBeVisible(); expect((await sale(page, saleId)).payment).toBeNull();
});

test('lectura al límite de cantidad no desborda ni elimina lo ingresado', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); await manual(page, '2147483647'); await scan(page);
  await expect(page.getByText(/No se agregó la lectura: revisá la cantidad/)).toBeVisible();
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('2147483647'); await expect(saveButton(page)).toBeDisabled();
});


test('T67 A,A,B rápido agrega A2/B1, Enter vacío no actúa y los importes son exactos', async ({ page, credentials }, info) => {
  await prepared(page, credentials.password); await activate(page, inactiveId, true);
  await update(page, id, { price: '0.10' }); await update(page, inactiveId, { barcode: 'B', price: '0.20' }); await newSale(page);
  await expect(field(page)).toBeFocused(); let writes = 0;
  page.on('request', request => { if (request.method() === 'POST') writes++; });
  // Dispatch two complete same-code readings without any temporal protection interval.
  await field(page).pressSequentially('000Abc'); await field(page).press('Enter');
  await field(page).pressSequentially('000Abc'); await field(page).press('Enter'); await scan(page, 'B');
  const quantity = page.getByLabel('Cantidad de ACT-01'); await expect(quantity).toHaveValue('2');
  await expect(page.getByLabel('Cantidad de INA-01')).toHaveValue('1'); await expect(field(page)).toBeFocused();
  await field(page).press('Enter'); await field(page).press('Enter'); await expect(quantity).toHaveValue('2');
  await expect(page.locator('.sale-checkout')).toContainText('ARS 0,40');
  await quantity.fill('5'); await expect(saveButton(page)).toBeDisabled(); await quantity.press('Enter');
  await expect(quantity).toHaveValue('5'); await expect(field(page)).toBeFocused();
  await expect(page.locator('.sale-checkout')).toContainText('ARS 0,70');
  await page.getByRole('button', { name: 'Sumar una unidad de ACT-01' }).click(); await expect(quantity).toHaveValue('6');
  const minus = page.getByRole('button', { name: 'Restar una unidad de ACT-01' }); for (let n = 0; n < 5; n++) await minus.click();
  await expect(minus).toBeDisabled(); await expect(quantity).toHaveValue('1');
  await page.screenshot({ path: info.outputPath('mostrador-tabla.png'), fullPage: true });
  await page.getByRole('button', { name: 'Quitar ACT-01' }).click(); await expect(quantity).toHaveCount(0);
  await expect(page.locator('.sale-checkout')).toContainText('ARS 0,20');
  await page.getByRole('button', { name: 'Quitar INA-01' }).click(); await expect(saveButton(page)).toBeDisabled();
  expect(writes).toBe(0); expect((await product(page)).stock).toBe(7); expect(await movements(page)).toHaveLength(0);
});

test('T67 tecla sostenida agrega una vez y una lectura completa posterior sigue válida', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); await field(page).fill('000Abc');
  await page.keyboard.down('Enter'); await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('1');
  await page.keyboard.down('Enter'); await page.keyboard.down('Enter'); await expect(field(page)).toHaveValue('');
  await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('1'); await page.keyboard.up('Enter');
  await scan(page); await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('2');
  await expect(page.getByLabel('Cantidad a agregar')).toHaveCount(0); await expect(field(page)).toBeFocused();
});

test('T67 cantidades inválidas y navegación conservan edición total sin permitir guardar ni pagar', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); await manual(page, '3');
  const original = page.url(); const quantity = page.getByLabel('Cantidad de ACT-01');
  for (const value of ['0', '-1', '1.5', '2147483648', '']) {
    await quantity.fill(value); await quantity.press('Enter'); await expect(quantity).toHaveValue(value);
    await expect(quantity).toHaveAttribute('aria-invalid', 'true'); await expect(saveButton(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Ir a pagar', exact: true })).toBeDisabled();
  }
  await quantity.fill('1.5'); await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click(); await newSale(page);
  await expect(page).toHaveURL(original); await expect(quantity).toHaveValue('1.5'); await expect(saveButton(page)).toBeDisabled();
  await quantity.fill('5'); await quantity.press('Enter'); await expect(quantity).toHaveValue('5'); await expect(field(page)).toBeFocused();
  await expect(saveButton(page)).toBeEnabled(); expect((await page.request.get(`/api/sales/${original.split('/').at(-1)}`)).status()).toBe(404);
});

test('T67 lectura demorada no roba foco y cancelación remota conserva cantidad local no aplicada', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await newSale(page); await manual(page, '1'); const saleId = await save(page);
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  let release!: () => void; let arrived = false; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/products/by-barcode?*', async route => { const response = await route.fetch(); arrived = true; await gate; await route.fulfill({ response }); });
  await scan(page, '000Abc', false); await expect.poll(() => arrived).toBe(true);
  const quantity = page.getByLabel('Cantidad de ACT-01'); await expect(quantity).toBeDisabled();
  await page.getByRole('button', { name: 'Buscar producto', exact: true }).click();
  const search = page.getByLabel('Nombre o código interno, código de barras o descripción'); await search.fill('Producto');
  release(); await page.unrouteAll({ behavior: 'wait' }); await expect(quantity).toHaveValue('2'); await expect(search).toBeFocused();
  await search.press('Escape'); await expect(field(page)).toBeFocused();
  await quantity.fill('2.5'); await quantity.press('Enter');
  const stored = await sale(page, saleId);
  expect((await page.request.post(`/api/sales/${saleId}/cancel`, { headers,
    data: { revisionId: stored.revisionId, paymentId: null, confirmed: true, noCashReceived: true } })).ok()).toBe(true);
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edición local no aplicada' })).toBeVisible();
  await expect(page.getByText('Cantidad sin aplicar: 2.5', { exact: true })).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0); expect((await product(page)).stock).toBe(7);
});

test('T67 resolver cantidades al salir no deja un retorno de foco diferido', async ({ page, credentials }) => {
  await prepared(page, credentials.password); await activate(page, inactiveId, true); await newSale(page);
  await manual(page, '1'); await addProduct(page, inactiveId);
  const first = page.getByLabel('Cantidad de ACT-01'); const second = page.getByLabel('Cantidad de INA-01');
  await first.fill('1.5'); await second.fill('2.5');
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click(); await newSale(page);
  await first.fill('3'); await first.press('Enter'); await expect(first).toBeFocused();
  await expect(field(page)).toBeDisabled();
  await second.fill('5');
  const reference = page.getByRole('link', { name: 'Inicio', exact: true }); await reference.focus();
  await expect(reference).toBeFocused(); await expect(field(page)).toBeEnabled();
  await expect(first).toHaveValue('3'); await expect(second).toHaveValue('5'); await expect(saveButton(page)).toBeEnabled();
});

test('A4 búsqueda parcial de barras, A A B exactas y error persistente tras otra lectura', async ({ page, credentials }) => {
  await prepared(page, credentials.password);
  await update(page, inactiveId, { barcode: '001B' });
  await activate(page, inactiveId, true);
  await newSale(page);
  await page.getByRole('button', { name: 'Buscar producto' }).click();
  const search = page.locator('#sale-search');
  await search.fill('00ab');
  await expect(page.getByRole('button', { name: /^Seleccionar ACT-01/ })).toBeVisible();
  await search.press('Escape');
  await scan(page, '000Abc', false);
  await scan(page, '000Abc', false);
  await scan(page, '001B');
  await expect(page.getByLabel('Cantidad de ACT-01')).toHaveValue('2');
  await expect(page.getByLabel('Cantidad de INA-01')).toHaveValue('1');
  await scan(page, '1B', false);
  await scan(page, '001B');
  await expect(page.getByRole('alert')).toContainText('Código sin producto disponible');
  await expect(page.getByLabel('Cantidad de INA-01')).toHaveValue('2');
  await expect(saveButton(page)).toBeDisabled();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
  expect((await product(page)).stock).toBe(7);
  expect(await movements(page)).toHaveLength(0);
});
