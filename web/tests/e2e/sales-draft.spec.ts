import { addProduct } from './sale-helpers.ts';
import { test, expect, authData } from './fixtures.ts';
import type { Page } from '@playwright/test';

async function enter(page: Page, password: string) {
  authData('products'); await page.goto('/#/ventas');
  await page.getByLabel('Usuario', { exact: true }).fill('e2e.admin');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  await addProduct(page, '00000000-0000-0000-0000-000000000001');
}

test.beforeEach(async ({ backend }) => { void backend; });

test('T63 edición guardada sin filas conserva advertencia nativa hasta descartar', async ({ page, credentials }) => {
  await enter(page, credentials.password); await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  await page.getByRole('button', { name: 'Quitar ACT-01' }).click();
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(0);
  let warnings = 0;
  page.on('dialog', async dialog => { expect(dialog.type()).toBe('beforeunload'); warnings++; await dialog.dismiss(); });
  await page.evaluate(() => { window.location.reload(); });
  await expect.poll(() => warnings).toBe(1);
  await expect(page.getByRole('button', { name: 'Guardar y revisar' })).toBeDisabled();
  await page.getByRole('button', { name: /^Descartar(?: edición)?$/, exact: true }).click();
  await page.reload(); expect(warnings).toBe(1);
  await expect(page.getByRole('cell', { name: /^ACT-01 · Producto activo/ })).toBeVisible();
});
test('T63 borrador conserva productos e identidad al consultar y navegar', async ({ page, credentials }) => {
  authData('products');
  await page.goto('/#/ventas');
  await page.getByLabel('Usuario', { exact: true }).fill('e2e.admin');
  await page.getByLabel('Contraseña', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Nueva venta', exact: true })).toBeVisible();
  const response = await page.request.post('/api/products', { headers: { Origin: 'http://127.0.0.1:5179' },
    data: { code: 'SEGUNDO', name: 'Segundo producto', description: '', price: '1.00', minimumStock: 0 } });
  expect(response.ok()).toBe(true);
  const other = (await response.json()).product.id as string;
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  const original = page.url();
  await addProduct(page, '00000000-0000-0000-0000-000000000001');
  await addProduct(page, other);
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(2);
  const consult = page.getByRole('button', { name: 'Consultar resultado', exact: true });
  if (await consult.count()) await consult.click();
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(2);
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click();
  await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
  await expect(page).toHaveURL(original);
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(2);
  const id = original.split('/').at(-1)!;
  expect((await page.request.get(`/api/sales/${id}`)).status()).toBe(404);
});

test('T63 edición guardada sobrevive consulta fallida, navegación y descarte explícito', async ({ page, credentials }) => {
  await enter(page, credentials.password);
  await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  const url = page.url(); const id = url.split('/').at(-1)!;
  await page.getByRole('button', { name: 'Quitar ACT-01', exact: true }).click();
  await addProduct(page, '00000000-0000-0000-0000-000000000001', '3');
  await page.route(`**/api/sales/${id}`, route => route.abort('failed'));
  await page.getByRole('button', { name: 'Consultar resultado' }).click();
  await expect(page.getByText(/^No pudimos consultar/)).toBeVisible();
  await page.unroute(`**/api/sales/${id}`);
  await page.getByRole('button', { name: 'Consultar resultado' }).click();
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('3');
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click();
  await page.getByRole('link', { name: `Ver venta ${id}`, exact: true }).click();
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('3');
  expect((await (await page.request.get(`/api/sales/${id}`)).json()).sale.items[0].quantity).toBe(1);
  await page.getByRole('button', { name: /^Descartar(?: edición)?$/, exact: true }).click();
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(0);
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked();
});

for (const persisted of [false, true]) test(`T63 doble guardado y respuesta perdida, persistida=${persisted}`, async ({ page, credentials }) => {
  await enter(page, credentials.password); const original = page.url(); const id = original.split('/').at(-1)!;
  let writes = 0;
  await page.route('**/api/sales', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes++; if (persisted) expect((await route.fetch()).ok()).toBe(true);
    await route.abort('failed');
  });
  await page.getByRole('button', { name: 'Guardar y revisar' }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(writes).toBe(1);
  await expect(page.getByRole('button', { name: 'Guardar y revisar' })).toBeDisabled();
  await page.unroute('**/api/sales');
  await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  if (persisted) {
    await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked();
    expect((await (await page.request.get(`/api/sales/${id}`)).json()).sale.payment).toBeNull();
  } else {
    await expect(page.getByRole('button', { name: 'Quitar ACT-01' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Guardar y revisar' })).toBeEnabled();
    await expect(page).toHaveURL(original);
    expect((await page.request.get(`/api/sales/${id}`)).status()).toBe(404);
  }
  expect((await (await page.request.get('/api/products/00000000-0000-0000-0000-000000000001')).json()).product.stock).toBe(7);
});

test('T63 recupera preparación perdida de 101 renglones y conserva edición al paginar', async ({ page, credentials }) => {
  await enter(page, credentials.password);
  const { id } = JSON.parse(authData('sale-lines')) as { id: string };
  await page.evaluate(id => { location.hash = `#/ventas/${id}`; }, id);
  await page.getByRole('button', { name: 'Más renglones', exact: true }).click();
  await expect(page.getByText('101 de 101 renglones consultados.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  // Existing active product is added as the 102nd historical line.
  await addProduct(page, '00000000-0000-0000-0000-000000000001');
  await page.getByRole('button', { name: 'Consultar resultado' }).click();
  await page.getByRole('button', { name: 'Más renglones', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(102);
  await expect(page.getByLabel(/^Acepto este detalle/)).toHaveCount(0);
  await page.route(`**/api/sales/${id}/preparation`, async route => { expect((await route.fetch()).ok()).toBe(true); await route.abort('failed'); });
  await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible();
  await page.unroute(`**/api/sales/${id}/preparation`);
  await page.getByRole('button', { name: 'Consultar resultado' }).click();
  await expect(page.getByText('102 de 102 renglones consultados.', { exact: true })).toBeVisible();
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked();
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(0);
});

test('T63 cancelación concurrente no permite editar historia ni elimina el borrador sin revisión', async ({ page, credentials }) => {
  await enter(page, credentials.password);
  await page.getByRole('button', { name: 'Guardar y revisar' }).click();
  await page.getByRole('button', { name: 'Editar productos y cantidades' }).click();
  const id = page.url().split('/').at(-1)!;
  const sale = (await (await page.request.get(`/api/sales/${id}`)).json()).sale;
  expect((await page.request.post(`/api/sales/${id}/cancel`, { headers: { Origin: 'http://127.0.0.1:5179' },
    data: { revisionId: sale.revisionId, paymentId: null, confirmed: true, noCashReceived: true } })).ok()).toBe(true);
  await page.getByRole('button', { name: 'Consultar resultado' }).click();
  await expect(page.getByRole('heading', { name: 'Edición local no aplicada' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Guardar y revisar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(0);
  await page.getByRole('button', { name: /^Descartar(?: edición)?$/, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edición local no aplicada' })).toHaveCount(0);
});
