import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';

async function openCatalog(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/productos');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await submitLogin(page, username, password);
  await expect(page.getByRole('heading', { name: 'Productos', exact: true })).toBeVisible();
}
async function fields(page: Page, code = 'NUE-01', price = '25,50') {
  await page.getByLabel('Código del producto', { exact: true }).fill(code);
  await page.getByLabel('Nombre del producto', { exact: true }).fill('Nuevo producto de prueba');
  await page.getByLabel('Descripción', { exact: true }).fill('Detalle comercial\nSegunda línea');
  await page.getByLabel('Precio final (ARS)', { exact: true }).fill(price);
  await page.getByLabel('Stock mínimo (unidades)', { exact: true }).fill('4');
}
test.beforeEach(async ({ backend }) => { void backend; });

test('Administrador crea, consulta y edita con importes exactos y stock de solo lectura', async ({ page, credentials }, info) => {
  await openCatalog(page, credentials.password);
  await expect(page.getByText('No hay productos disponibles en esta página.')).toBeVisible();
  await page.getByRole('button', { name: 'Nuevo producto', exact: true }).click();
  await expect(page.getByLabel('Código del producto')).toBeFocused();
  await fields(page, 'NUE-01', '9007199254740993,99');
  await page.screenshot({ path: info.outputPath('producto-alta.png'), fullPage: true });
  const sent = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/products'));
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ code: 'NUE-01', name: 'Nuevo producto de prueba', description: 'Detalle comercial\nSegunda línea', price: '9007199254740993.99', minimumStock: 4, barcode: null });
  await expect(page.getByText('Producto creado con stock inicial cero.', { exact: true })).toBeVisible();
  await expect(page.locator('dd').filter({ hasText: /^ARS 9\.007\.199\.254\.740\.993,99/ })).toBeVisible();
  await expect(page.getByText('0 unidades', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar producto', exact: true }).click();
  await page.getByLabel('Nombre del producto').fill('Cambio cancelado');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo producto de prueba', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar producto', exact: true }).click();
  await page.getByLabel('Código del producto').fill('NUE-02');
  await page.getByLabel('Nombre del producto').fill('Nombre actualizado');
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nombre actualizado', exact: true })).toBeVisible();
  await expect(page.getByText('0 unidades', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('producto-detalle.png'), fullPage: true });
  await page.getByRole('button', { name: 'Volver al catálogo', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'NUE-02', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('desactivación exige confirmación y conserva saldo positivo; reactivación disponible', async ({ page, credentials }, info) => {
  authData('products');
  await openCatalog(page, credentials.password);
  await expect(page.getByRole('cell', { name: 'INA-01', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('catalogo-administrador.png'), fullPage: true });
  await page.getByRole('button', { name: 'Ver detalle de ACT-01', exact: true }).click();
  await expect(page.getByText('7 unidades', { exact: true })).toBeVisible();
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Producto activo (ACT-01)'); expect(dialog.message()).toContain('7 unidades'); await dialog.dismiss(); });
  await page.getByRole('button', { name: 'Desactivar producto', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Desactivar producto', exact: true })).toBeVisible();
  page.once('dialog', async dialog => { await dialog.accept(); });
  await page.getByRole('button', { name: 'Desactivar producto', exact: true }).click();
  await expect(page.getByText('Producto desactivado. Su saldo e historial se conservan.', { exact: true })).toBeVisible();
  await expect(page.getByText('7 unidades', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Activar producto', exact: true }).click();
  await expect(page.getByText('Producto activado.', { exact: true })).toBeVisible();
  await expect(page.getByText('7 unidades', { exact: true })).toBeVisible();
});

test('Cajero consulta solo activos y pierde acceso al detalle que se desactiva', async ({ page, credentials }, info) => {
  authData('products');
  await openCatalog(page, credentials.password, 'e2e.cajero');
  await expect(page.getByRole('cell', { name: 'ACT-01', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'INA-01', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nuevo producto', exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('catalogo-cajero.png'), fullPage: true });
  await page.getByRole('button', { name: 'Ver detalle de ACT-01', exact: true }).click();
  await expect(page.getByText('Descripción de prueba', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Editar producto', exact: true })).toHaveCount(0);
  expect((await page.request.post('/api/products', { headers: { Origin: 'http://127.0.0.1:5179' }, data: { code: 'PROHIBIDO', name: 'Prohibido', description: '', price: '1.00', minimumStock: 0 } })).status()).toBe(403);
  await page.getByRole('button', { name: 'Volver al catálogo' }).click();
  await expect(page.getByRole('button', { name: 'Ver detalle de ACT-01' })).toBeVisible();
  authData('hide-product');
  await page.getByRole('button', { name: 'Ver detalle de ACT-01' }).click();
  await expect(page.getByText(/El producto no está disponible para tu cuenta/)).toBeVisible();
  await expect(page.getByText('Descripción de prueba', { exact: true })).toHaveCount(0);
});

test('validación y código ocupado conservan datos corregibles sin guardar parcialmente', async ({ page, credentials }) => {
  authData('products');
  await openCatalog(page, credentials.password);
  await page.getByRole('button', { name: 'Nuevo producto', exact: true }).click();
  await fields(page, 'ACT-01', '-1');
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('precio positivo');
  await expect(page.getByLabel('Nombre del producto')).toHaveValue('Nuevo producto de prueba');
  await page.getByLabel('Precio final (ARS)').fill('25,50');
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  await expect(page.getByText(/Ese código ya está registrado/)).toBeVisible();
  await expect(page.getByLabel('Precio final (ARS)')).toHaveValue('25,50');
  await expect(page.getByLabel('Descripción', { exact: true })).toHaveValue('Detalle comercial\nSegunda línea');
  await page.getByLabel('Código del producto').fill('LIBRE');
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  await expect(page.getByText('Producto creado con stock inicial cero.', { exact: true })).toBeVisible();
});

test('paginación real conserva todos los productos y permite regresar al inicio', async ({ page, credentials }) => {
  authData('products-pages');
  await openCatalog(page, credentials.password);
  await expect(page.getByRole('cell', { name: 'P-001', exact: true })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(25);
  await page.getByLabel('Registros por página', { exact: true }).selectOption('100');
  await expect(page.locator('tbody tr')).toHaveCount(100);
  await page.getByRole('button', { name: 'Siguiente página', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.getByRole('cell', { name: 'P-101', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Siguiente página', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Primera página', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'P-001', exact: true })).toBeVisible();
});

test('fallo de lectura y respuesta inválida ocultan la lista anterior y permiten recuperar', async ({ page, credentials, backend }, info) => {
  authData('products');
  await openCatalog(page, credentials.password);
  await expect(page.getByRole('cell', { name: 'ACT-01', exact: true })).toBeVisible();
  let intercepted = 0;
  await page.route('**/api/products?*', route => { intercepted++; return route.fulfill({ json: { products: [], next: 'invalido' } }); });
  await page.getByLabel('Buscar en esta tabla').fill('ACT');
  await expect(page.getByText(/No pudimos consultar los productos/)).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(intercepted).toBe(1);
  await expect(page.getByText('No hay productos disponibles en esta página.')).toHaveCount(0);
  await page.unroute('**/api/products?*');
  await page.getByRole('button', { name: 'Volver a consultar', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'ACT-01', exact: true })).toBeVisible();
  await backend.stop();
  await page.getByLabel('Buscar en esta tabla').fill('A');
  await expect(page.getByText(/No pudimos consultar los productos/)).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nuevo producto', exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('catalogo-sin-conexion.png'), fullPage: true });
});

test('respuesta de alta perdida no produce éxito ni reintento automático', async ({ page, credentials }) => {
  await openCatalog(page, credentials.password);
  await page.getByRole('button', { name: 'Nuevo producto', exact: true }).click();
  await fields(page);
  let writes = 0;
  await page.route('**/api/products', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes++; expect((await route.fetch()).status()).toBe(201); await route.abort('connectionfailed');
  });
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  await expect(page.getByText(/No pudimos confirmar el cambio/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Guardar producto', exact: true })).toHaveCount(0);
  expect(writes).toBe(1);
  await page.unroute('**/api/products');
  await page.getByRole('button', { name: 'Consultar estado en el catálogo', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'NUE-01', exact: true })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(1);
});

test('sesión revocada en una consulta no conserva datos del catálogo', async ({ page, credentials }) => {
  authData('products');
  await openCatalog(page, credentials.password, 'e2e.cajero');
  await expect(page.getByRole('cell', { name: 'ACT-01', exact: true })).toBeVisible();
  authData('deactivate');
  await page.getByLabel('Buscar en esta tabla').fill('A');
  await expect(page.getByText('Volvé a verificar tu acceso al catálogo.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Verificar sesión', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
});

for (const editing of [false, true]) test('borrador de producto tras revalidar y volver al módulo: ' + (editing ? 'edición' : 'alta'), async ({ page, credentials }) => {
  authData('products');
  await openCatalog(page, credentials.password);
  if (editing) await page.getByRole('button', { name: 'Ver detalle de ACT-01' }).click();
  await page.getByRole('button', { name: editing ? 'Editar producto' : 'Nuevo producto' }).click();
  const field = page.getByLabel('Nombre del producto');
  await field.fill('Propuesta local');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(field).toHaveCount(0);
  await page.getByRole('button', { name: 'Verificar sesión' }).click();
  await expect(field).toHaveValue('Propuesta local');
  await expect(field).toBeFocused();
  await page.getByRole('link', { name: 'Inicio', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Panel principal' })).toBeVisible();
  await page.getByRole('link', { name: 'Productos', exact: true }).click();
  await expect(field).toHaveValue('Propuesta local');
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await submitLogin(page, 'e2e.admin', credentials.password);
  await page.getByRole('link', { name: 'Productos', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Nuevo producto' })).toBeEnabled();
  await expect(field).toHaveCount(0);
});
