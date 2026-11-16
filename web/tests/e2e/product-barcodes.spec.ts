import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';

const origin = 'http://127.0.0.1:5179';
const activeId = '00000000-0000-0000-0000-000000000001';
const inactiveId = '00000000-0000-0000-0000-000000000002';
const barcodeField = (page: Page) => page.getByLabel('Código de barras (opcional)', { exact: true });
const saveButton = (page: Page) => page.getByRole('button', { name: 'Guardar producto', exact: true });
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto(`${origin}/#/productos`);
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Productos', exact: true })).toBeVisible();
}
async function createForm(page: Page, code = 'NUE-59') {
  await page.getByRole('button', { name: 'Nuevo producto', exact: true }).click();
  await page.getByLabel('Código del producto', { exact: true }).fill(code);
  await page.getByLabel('Nombre del producto', { exact: true }).fill('Producto con barras');
  await page.getByLabel('Precio final (ARS)', { exact: true }).fill('25,50');
}
async function edit(page: Page, code = 'ACT-01') {
  await page.getByRole('button', { name: `Ver detalle de ${code}`, exact: true }).click();
  await page.getByRole('button', { name: 'Editar producto', exact: true }).click();
}
async function getProduct(page: Page, id = activeId) {
  const response = await page.request.get(`${origin}/api/products/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()).product;
}
async function assign(page: Page, id: string, barcode: string | null) {
  const p = await getProduct(page, id);
  const response = await page.request.post(`${origin}/api/products/${id}/details`, {
    headers: { Origin: origin }, data: { code: p.code, name: p.name, description: p.description, price: p.price,
      minimumStock: p.minimumStock, barcode, expectedBarcodeVersion: p.barcodeVersion },
  });
  expect(response.status()).toBe(200);
}

test.beforeEach(async ({ backend }) => { void backend; });

test('alta y edición conservan ceros, caso y 64 caracteres con foco y detalle legibles', async ({ page, credentials }, info) => {
  await login(page, credentials.password);
  await createForm(page);
  await page.getByLabel('Código del producto', { exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(barcodeField(page)).toBeFocused();
  expect(await barcodeField(page).evaluate(el => (el as HTMLInputElement).type)).toBe('text');
  await barcodeField(page).fill('000Abc-_.09');
  await page.screenshot({ path: info.outputPath('barras-alta.png'), fullPage: true });
  const write = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/api/products'));
  await saveButton(page).click();
  expect((await write).postDataJSON().barcode).toBe('000Abc-_.09');
  expect((await write).postDataJSON()).not.toHaveProperty('expectedBarcodeVersion');
  await expect(page.getByText('Producto creado con stock inicial cero.', { exact: true })).toBeVisible();
  await expect(page.locator('dd').filter({ hasText: /^000Abc-_.09$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Editar producto', exact: true }).click();
  await expect(barcodeField(page)).toHaveValue('000Abc-_.09');
  await barcodeField(page).fill('0'.repeat(61) + 'aZ.');
  await saveButton(page).click();
  await expect(page.getByText('Datos del producto actualizados.', { exact: true })).toBeVisible();
  await expect(page.locator('dd').filter({ hasText: '0'.repeat(61) + 'aZ.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('barras-detalle.png'), fullPage: true });
});

test('formato inválido conserva el formulario sin enviar; dato vacío permite crear', async ({ page, credentials }) => {
  await login(page, credentials.password);
  await createForm(page);
  let writes = 0;
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/products')) writes++; });
  for (const value of [' A', 'A ', 'á', 'Ａ', 'A/B', 'A'.repeat(65)]) {
    await barcodeField(page).fill(value); await saveButton(page).click();
    await expect(page.getByRole('alert')).toContainText('El código de barras admite');
    await expect(barcodeField(page)).toHaveValue(value);
    await expect(page.getByLabel('Nombre del producto')).toHaveValue('Producto con barras');
  }
  expect(writes).toBe(0);
  await barcodeField(page).fill(''); await saveButton(page).click();
  await expect(page.getByText('Sin código de barras.', { exact: true })).toBeVisible();
  expect(writes).toBe(1);
});

test('duplicado inactivo tiene mensaje propio y comparación distingue caso, ceros y código interno', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password);
  await assign(page, inactiveId, '001AbC');
  await createForm(page);
  await barcodeField(page).fill('001AbC'); await saveButton(page).click();
  await expect(page.getByText(/Ese código de barras ya está asignado/)).toBeVisible();
  await expect(barcodeField(page)).toHaveValue('001AbC');
  await expect(page.getByLabel('Precio final (ARS)')).toHaveValue('25,50');
  const products = await page.request.get(`${origin}/api/products`);
  expect((await products.json()).products).toHaveLength(2);
  for (const [index, value] of ['001abc', '1AbC', 'ACT-01'].entries()) {
    if (index) { await page.getByRole('button', { name: 'Volver al catálogo', exact: true }).click(); await createForm(page, `DIST-${index}`); }
    await barcodeField(page).fill(value); await saveButton(page).click();
    await expect(page.getByText('Producto creado con stock inicial cero.', { exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Volver al catálogo', exact: true }).click(); await createForm(page, 'ACT-01');
  await barcodeField(page).fill('LIBRE'); await saveButton(page).click();
  await expect(page.getByText(/Ese código ya está registrado/)).toBeVisible();
  await expect(page.getByText(/Ese código de barras ya está asignado/)).toHaveCount(0);
});

test('retiro explícito en inactivo libera el valor sin cambiar saldo ni actividad', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password);
  await assign(page, inactiveId, '000LIBRE');
  await edit(page, 'INA-01');
  await page.getByRole('button', { name: 'Quitar código de barras', exact: true }).click();
  await expect(barcodeField(page)).toHaveValue('');
  await expect(page.getByText(/Al guardar se quitará/)).toBeVisible();
  // Desistir conserva la asignación; retirarla exige guardar.
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect((await getProduct(page, inactiveId)).barcode).toBe('000LIBRE');
  await page.getByRole('button', { name: 'Editar producto', exact: true }).click();
  await page.getByRole('button', { name: 'Quitar código de barras', exact: true }).click();
  await saveButton(page).click();
  await expect(page.getByText('Datos del producto actualizados.', { exact: true })).toBeVisible();
  expect(await getProduct(page, inactiveId)).toMatchObject({ barcode: null, barcodeVersion: '2', stock: 5, active: false });
  await page.getByRole('button', { name: 'Volver al catálogo', exact: true }).click();
  await edit(page); await barcodeField(page).fill('000LIBRE'); await saveButton(page).click();
  await expect(page.getByText('Datos del producto actualizados.', { exact: true })).toBeVisible();
  expect(await getProduct(page)).toMatchObject({ barcode: '000LIBRE', stock: 7, active: true });
});

test('dos formularios rechazan versión antigua y requieren consulta y revisión explícita sin perder propuesta', async ({ page, context, credentials }, info) => {
  authData('products'); await login(page, credentials.password); await edit(page);
  const other = await context.newPage();
  try {
    await other.goto(`${origin}/#/productos`); await edit(other);
    await barcodeField(other).fill('OTRO'); await saveButton(other).click();
    await expect(other.getByText('Datos del producto actualizados.', { exact: true })).toBeVisible();
    await barcodeField(page).fill('MI-PROPUESTA');
    await page.getByLabel('Nombre del producto').fill('Nombre propuesto');
    await saveButton(page).click();
    await expect(page.getByText(/No se guardó ningún dato/)).toBeVisible();
    await expect(saveButton(page)).toBeDisabled();
    expect(await getProduct(other)).toMatchObject({ barcode: 'OTRO', name: 'Producto activo' });
    await page.route(`**/api/products/${activeId}`, route => route.abort('connectionfailed'));
    await page.getByRole('button', { name: 'Consultar código vigente', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('No pudimos consultar el código vigente');
    await expect(barcodeField(page)).toHaveValue('MI-PROPUESTA');
    await page.unroute(`**/api/products/${activeId}`);
    await page.getByRole('button', { name: 'Consultar código vigente', exact: true }).click();
    await expect(page.getByText('Código de barras vigente: OTRO', { exact: true })).toBeVisible();
    await expect(saveButton(page)).toBeDisabled();
    await page.screenshot({ path: info.outputPath('barras-conflicto.png'), fullPage: true });
    await page.getByRole('button', { name: 'Revisé el código vigente; continuar editando', exact: true }).click();
    expect((await getProduct(other)).barcode).toBe('OTRO');
    await assign(other, activeId, 'OTRO-NUEVO'); // Otra escritura posterior a la revisión sigue protegida.
    await saveButton(page).click(); await expect(saveButton(page)).toBeDisabled();
    await page.getByRole('button', { name: 'Consultar código vigente', exact: true }).click();
    await expect(page.getByText('Código de barras vigente: OTRO-NUEVO', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Revisé el código vigente; continuar editando', exact: true }).click();
    await expect(page.getByLabel('Nombre del producto')).toHaveValue('Nombre propuesto');
    await saveButton(page).click();
    await expect(page.getByText('Datos del producto actualizados.', { exact: true })).toBeVisible();
    expect(await getProduct(other)).toMatchObject({ barcode: 'MI-PROPUESTA', name: 'Nombre propuesto', barcodeVersion: '3', stock: 7 });
  } finally { await other.close(); }
});

test('sesión vencida durante revisión impide conservar el editor o reenviar cambios', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await edit(page);
  await assign(page, activeId, 'OTRO');
  await barcodeField(page).fill('PROPUESTA'); await saveButton(page).click();
  await expect(saveButton(page)).toBeDisabled();
  authData('expire-idle');
  await page.getByRole('button', { name: 'Consultar código vigente', exact: true }).click();
  await expect(page.getByText('Volvé a verificar tu acceso al catálogo.', { exact: true })).toBeVisible();
  await expect(barcodeField(page)).toHaveCount(0);
});

test('respuesta perdida al editar barras exige consultar y no reintenta la escritura', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await edit(page);
  await barcodeField(page).fill('000GUARDADO');
  let writes = 0;
  await page.route(`**/api/products/${activeId}/details`, async route => {
    writes++; expect((await route.fetch()).status()).toBe(200); await route.abort('connectionfailed');
  });
  await saveButton(page).click();
  await expect(page.getByText(/No pudimos confirmar el cambio/)).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0); expect(writes).toBe(1);
  await page.unroute(`**/api/products/${activeId}/details`);
  await page.getByRole('button', { name: 'Consultar estado en el catálogo', exact: true }).click();
  await page.getByRole('button', { name: 'Ver detalle de ACT-01', exact: true }).click();
  await expect(page.getByText('000GUARDADO', { exact: true })).toBeVisible();
  expect(await getProduct(page)).toMatchObject({ barcode: '000GUARDADO', barcodeVersion: '1', stock: 7 });
});

test('Cajero consulta barras de activos sin mantenimiento; API rechaza escritura', async ({ page, credentials }, info) => {
  authData('products'); await login(page, credentials.password);
  await assign(page, activeId, '000CAJERO'); await assign(page, inactiveId, '000INACTIVO');
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await login(page, credentials.password, 'e2e.cajero');
  await expect(page.getByRole('button', { name: 'Nuevo producto', exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'INA-01', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ver detalle de ACT-01', exact: true }).click();
  await expect(page.getByText('000CAJERO', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Editar producto', exact: true })).toHaveCount(0);
  await expect(barcodeField(page)).toHaveCount(0);
  const response = await page.request.post(`${origin}/api/products/${activeId}/details`, { headers: { Origin: origin }, data: {
    code: 'ACT-01', name: 'No permitido', description: '', price: '1.00', minimumStock: 0, barcode: null, expectedBarcodeVersion: '1',
  } });
  expect(response.status()).toBe(403); expect((await getProduct(page)).barcode).toBe('000CAJERO');
  await page.screenshot({ path: info.outputPath('barras-cajero.png'), fullPage: true });
});
