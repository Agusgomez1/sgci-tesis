import { test, expect, authData, submitLogin } from './fixtures.ts';
import type { Page } from '@playwright/test';
const id = (n: number) => `10000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const searchInput = (page: Page) => page.getByLabel('Nombre o código interno, código de barras o descripción', { exact: true });
const options = (page: Page) => page.getByRole('button', { name: /^Seleccionar / });
async function enter(page: Page, password: string, username = 'e2e.admin') {
  authData('products'); authData('products-search'); await page.goto('/#/ventas');
  await submitLogin(page, username, password); await expect(page.getByLabel('Código de barras')).toBeEnabled();
}
async function search(page: Page, term: string) {
  if (!await page.getByRole('dialog', { name: 'Buscar producto' }).count()) await page.getByRole('button', { name: 'Buscar producto', exact: true }).click();
  await searchInput(page).fill(term);
}

test.beforeEach(async ({ backend }) => { void backend; });
for (const username of ['e2e.admin','e2e.cajero']) test(`T66 buscador secundario más allá de100/1000, teclado y carrito: ${username}`, async ({ page, credentials }, info) => {
  await enter(page, credentials.password, username); const saleId = page.url().split('/').at(-1)!;
  await expect(searchInput(page)).toHaveCount(0); await expect(page.getByLabel('Producto',{exact:true})).toHaveCount(0);
  await search(page, 'cripción de prueba');
  await expect(options(page)).toHaveCount(1);
  await expect(options(page)).toContainText('ACT-01');
  await searchInput(page).press('Escape');
  const queries: string[] = []; page.on('request', r => { if (r.url().includes('/products/search?')) queries.push(r.url()); });
  for (const n of [101,1001,1201]) {
    await search(page, `P-${String(n).padStart(4,'0')}`); await expect(options(page)).toHaveCount(1);
    await searchInput(page).press('ArrowDown'); await expect(options(page).first()).toBeFocused(); await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByLabel('Código de barras')).toBeFocused();
  }
  await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(3);
  await search(page, 'inexistente'); await expect(page.getByText('No hay productos activos para esta búsqueda.')).toBeVisible();
  await expect(options(page)).toHaveCount(0); await search(page, 'INA-01'); await expect(page.getByText('No hay productos activos para esta búsqueda.')).toBeVisible();
  await searchInput(page).press('Escape'); await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(3);
  const targeted = queries.filter(q => new URL(q).searchParams.get('q'));
  expect(targeted).toHaveLength(5); expect(targeted.every(q => !new URL(q).searchParams.has('after'))).toBe(true);
  expect((await page.request.get(`/api/sales/${saleId}`)).status()).toBe(404);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('busqueda-y-compra.png'), fullPage: true });
});

test('T66 paginación interna, errores y respuesta vieja no reemplazan el término vigente', async ({ page, credentials }) => {
  await enter(page, credentials.password); await search(page, 'Producto'); await expect(options(page)).toHaveCount(100);
  await searchInput(page).press('ArrowUp'); await expect(options(page).last()).toBeFocused();
  await page.getByRole('button', { name: 'Más productos', exact: true }).press('Enter');
  await page.getByRole('button', { name: /^Seleccionar P-0101 ·/ }).click();
  let release!: () => void; let arrived = false; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/products/search?*', async route => {
    if (new URL(route.request().url()).searchParams.get('q') !== 'P-1001') { await route.continue(); return; }
    const response = await route.fetch(); arrived = true; await gate; await route.fulfill({ response }).catch(() => {});
  });
  await search(page, 'P-1001'); await expect.poll(() => arrived).toBe(true); await expect(options(page)).toHaveCount(0);
  await search(page, 'P-1201'); await expect(page.getByRole('button', { name: /^Seleccionar P-1201 ·/ })).toBeVisible();
  release(); await page.unrouteAll({ behavior: 'wait' }); await expect(page.getByRole('button', { name: /^Seleccionar P-1001 ·/ })).toHaveCount(0);
  await page.route('**/api/products/search?*', route => route.abort('failed')); await search(page, 'P-1002');
  await expect(page.getByText(/^No pudimos buscar productos/)).toBeVisible(); await expect(options(page)).toHaveCount(0);
  await page.unrouteAll(); await page.getByRole('button', { name: 'Reintentar búsqueda' }).click();
  await expect(page.getByRole('button', { name: /^Seleccionar P-1002 ·/ })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(page.getByRole('button', { name: 'Quitar P-0101' })).toBeVisible();
});

test('T66 cerrar, navegar y cambiar cuenta durante búsqueda no agrega ni transfiere resultados', async ({ page, credentials }) => {
  await enter(page, credentials.password); let release!: () => void; let arrived = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/products/search?*', async route => { const response = await route.fetch(); arrived = true; await gate; await route.fulfill({ response }).catch(() => {}); });
  await search(page, 'P-1001'); await expect.poll(() => arrived).toBe(true); await page.keyboard.press('Escape');
  await expect(page.getByLabel('Código de barras')).toBeFocused();
  await page.getByRole('link', { name: 'Historial de ventas', exact: true }).click(); await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  release(); await page.unrouteAll({ behavior: 'wait' });
  await page.getByLabel('Usuario', { exact: true }).fill('e2e.cajero'); await page.getByLabel('Contraseña', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Ventas', exact: true }).click();
  await expect(searchInput(page)).toHaveCount(0); await expect(page.getByRole('button', { name: /^Quitar / })).toHaveCount(0);
  await search(page, ''); await expect(searchInput(page)).toHaveValue(''); await expect(options(page)).toHaveCount(100);
  await page.evaluate(() => { location.hash = '#/ventas/historial'; }); await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('T66 reabrir consulta nombre/precio vigentes y acumula por UUID', async ({ page, credentials }) => {
  await enter(page, credentials.password); await search(page, 'P-1001'); await page.getByRole('button', { name: /^Seleccionar P-1001 ·/ }).click();
  const response = await page.request.post(`/api/products/${id(1001)}/details`, { headers: { Origin: 'http://127.0.0.1:5179' },
    data: { code: 'P-1001', name: 'Nombre actualizado del producto', description: '', price: '1.25', minimumStock: 0 } }); expect(response.ok()).toBe(true);
  await search(page, 'P-1001'); await page.getByRole('button', { name: 'Seleccionar P-1001 · Nombre actualizado del producto', exact: true }).click();
  await expect(page.getByText('Nombre actualizado del producto', { exact: true })).toBeVisible(); await expect(page.getByLabel('Cantidad de P-1001')).toHaveValue('2');
});

test('T66 resultados largos, contraste hover y foco no se desbordan', async ({ page, credentials }, info) => {
  await enter(page, credentials.password);
  const code='L'.repeat(64), name='N'.repeat(120);
  expect((await page.request.post(`/api/products/${id(1001)}/details`, { headers: { Origin: 'http://127.0.0.1:5179' },
    data: { code, name, description: '', price: '9007199254740993.31', minimumStock: 0 } })).ok()).toBe(true);
  await search(page, code); const result=page.getByRole('button', { name: `Seleccionar ${code} · ${name}`, exact:true }); await expect(result).toBeVisible(); await result.hover();
  expect(await result.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(231, 239, 251)');
  expect(await page.getByRole('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('buscador-compacto.png'),fullPage:true}); await result.click();
  await expect(page.locator('.sale-checkout')).toContainText('ARS 9.007.199.254.740.993,31');
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('.sale-cart thead').evaluate(el=>el.getBoundingClientRect().height)).toBeLessThan(90);
  await page.screenshot({path:info.outputPath('compra-angosta.png'),fullPage:true});
});
