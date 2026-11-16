import { test, expect, authData } from './fixtures.ts';

test.beforeEach(async ({ backend }) => { void backend; });

test('Inicio administrativo ofrece los seis accesos y conserva navegación, teclado y cierre', async ({ page, credentials }, info) => {
  authData('products');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('ingreso.png'), fullPage: true });
  await page.getByLabel('Usuario', { exact: true }).fill('e2e.admin');
  await page.getByLabel('Contraseña', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Panel principal', exact: true })).toBeVisible();
  const shortcuts = page.getByRole('region', { name: 'Accesos rápidos' });
  const navigation = page.getByRole('navigation', { name: 'Navegación principal' });
  await expect(shortcuts.getByRole('link')).toHaveCount(6);
  await expect(page.getByRole('main').getByRole('link', { name: /conexión/i })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('inicio-admin.png'), fullPage: true });
  for (const [section, heading, ready] of [
    ['Productos', 'Productos', 'Catálogo de productos'],
    ['Ventas', 'Ventas', 'Historial de ventas'],
    ['Stock', 'Stock', 'Seleccionar producto'],
    ['Cajeros', 'Cajeros', 'Cuentas de Cajeros'],
    ['Gastos', 'Gastos', 'Resultados de gastos'],
    ['Resumen', 'Resumen comercial', 'Resultados del período'],
  ] as const) {
    const link = shortcuts.getByRole('link', { name: `Ir a ${section}`, exact: true });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: heading, exact: true, level: 1 })).toBeVisible();
    if (section === 'Ventas') await expect(page.getByText('No hay ventas en esta página para el período y estado consultados.', { exact: true })).toBeVisible();
    else await expect(page.getByRole('region', { name: ready, exact: true })).toBeVisible();
    await expect(navigation.getByRole('link', { name: section, exact: true })).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`${section.toLowerCase()}.png`), fullPage: true });
    await navigation.getByRole('link', { name: 'Inicio', exact: true }).click();
    await expect(shortcuts).toBeVisible();
  }
  await page.getByRole('link', { name: 'Saltar al contenido' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(shortcuts.getByRole('link').first()).toBeFocused();
  expect(await shortcuts.getByRole('link').first().evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
  await page.screenshot({ path: info.outputPath('inicio-foco.png'), fullPage: true });
  await navigation.getByRole('link', { name: 'Conexión', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Servicio disponible', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByText('Sesión cerrada.', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Accesos rápidos' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Inicio de Cajero conserva solo Productos y Ventas y rechaza rutas administrativas', async ({ page, credentials }, info) => {
  await page.goto('/');
  await page.getByLabel('Usuario', { exact: true }).fill('e2e.cajero');
  await page.getByLabel('Contraseña', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  const shortcuts = page.getByRole('region', { name: 'Accesos rápidos' });
  await expect(shortcuts.getByRole('link')).toHaveCount(2);
  await expect(shortcuts.getByRole('link', { name: 'Ir a Productos', exact: true })).toBeVisible();
  await expect(shortcuts.getByRole('link', { name: 'Ir a Ventas', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('inicio-cajero.png'), fullPage: true });
  for (const section of ['Stock', 'Cajeros', 'Gastos', 'Resumen']) {
    await expect(page.getByRole('link', { name: section, exact: true })).toHaveCount(0);
    await page.goto(`/#/${section.toLowerCase()}`);
    await expect(page.getByRole('heading', { name: 'Acceso no autorizado', exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByText('Sesión cerrada.', { exact: true })).toBeVisible();
});
