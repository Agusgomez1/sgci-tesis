import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';

async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
}
async function create(page: Page, password: string, username = 'caja.nueva') {
  await page.getByRole('button', { name: 'Nuevo Cajero', exact: true }).click();
  await page.getByLabel('Usuario del Cajero').fill(username);
  await page.getByLabel('Nombre identificatorio').fill('Nueva cajera');
  await page.getByLabel('Contraseña inicial').fill(password);
  await page.getByRole('button', { name: 'Guardar Cajero' }).click();
}
test.beforeEach(async ({ backend }) => { void backend; });

test('alta, consulta, edición, cancelación de baja y desactivación/activación', async ({ page, credentials }, info) => {
  await login(page, credentials.password);
  await page.getByRole('link', { name: 'Cajeros', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'e2e.cajero', exact: true })).toBeVisible();
  await create(page, credentials.password);
  await expect(page.getByText('Cajero creado y habilitado.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar caja.nueva', exact: true }).click();
  await page.getByLabel('Nombre identificatorio').fill('Nombre cancelado');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Nueva cajera', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Editar caja.nueva', exact: true }).click();
  await page.getByLabel('Nombre identificatorio').fill('Caja principal');
  await page.getByRole('button', { name: 'Guardar Cajero' }).click();
  await expect(page.getByRole('cell', { name: 'Caja principal', exact: true })).toBeVisible();
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Caja principal (caja.nueva)'); await dialog.dismiss(); });
  await page.getByRole('button', { name: 'Desactivar caja.nueva', exact: true }).click();
  await page.reload();
  const row = page.getByRole('row').filter({ hasText: 'caja.nueva' });
  await expect(row.getByText('Habilitado', { exact: true })).toBeVisible();
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('Su historial se conserva'); await dialog.accept(); });
  await page.getByRole('button', { name: 'Desactivar caja.nueva', exact: true }).click();
  await expect(row.getByText('Desactivado', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('cajeros.png'), fullPage: true });
  await page.getByRole('button', { name: 'Habilitar caja.nueva', exact: true }).click();
  await expect(row.getByText('Habilitado', { exact: true })).toBeVisible();
});

test('restablecer contraseña desde Web revoca sesiones Web y Mobile reales', async ({ page, browser, request, credentials }, info) => {
  const cashierContext = await browser.newContext();
  try {
    const cashierPage = await cashierContext.newPage();
    await login(cashierPage, credentials.password, 'e2e.cajero');
    const mobile = await request.post('http://127.0.0.1:3187/api/auth/mobile/login', { data: { username: 'e2e.cajero', password: credentials.password } });
    expect(mobile.status()).toBe(200);
    const { sessionToken } = await mobile.json();
    await login(page, credentials.password);
    await page.getByRole('link', { name: 'Cajeros', exact: true }).click();
    await page.getByRole('button', { name: 'Restablecer contraseña de e2e.cajero', exact: true }).click();
    await expect(page.getByLabel('Nueva contraseña')).toBeFocused();
    await page.screenshot({ path: info.outputPath('restablecer.png'), fullPage: true });
    await page.getByLabel('Nueva contraseña').fill('Una nueva frase privada para E2E');
    await page.getByRole('button', { name: 'Confirmar restablecimiento' }).click();
    await expect(page.getByText('Contraseña restablecida. Todas las sesiones anteriores quedaron invalidadas.', { exact: true })).toBeVisible();
    await cashierPage.reload();
    await expect(cashierPage.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
    expect((await request.get('http://127.0.0.1:3187/api/auth/session', { headers: { Authorization: `Bearer ${sessionToken}` } })).status()).toBe(401);
    await login(cashierPage, 'Una nueva frase privada para E2E', 'e2e.cajero');
    await expect(cashierPage.getByText('Cajero de prueba', { exact: true })).toBeVisible();
  } finally { await cashierContext.close(); }
});

test('acceso directo requiere sesión de Administrador y no ofrece gestión al Cajero', async ({ page, credentials }) => {
  await page.goto('/#/cajeros');
  await expect(page.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
  await login(page, credentials.password, 'e2e.cajero');
  await expect(page.getByRole('link', { name: 'Cajeros', exact: true })).toHaveCount(0);
  await page.goto('/#/cajeros');
  await expect(page.getByRole('heading', { name: 'Acceso no autorizado' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('duplicados y respuesta perdida no se presentan como un guardado exitoso', async ({ page, credentials }) => {
  await login(page, credentials.password);
  await page.getByRole('link', { name: 'Cajeros', exact: true }).click();
  await create(page, credentials.password, 'E2E.CAJERO');
  await expect(page.getByText('Ese usuario ya existe. Elegí otro nombre de usuario.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Contraseña inicial')).toHaveValue('');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  let writes = 0;
  await page.route('**/api/cashiers', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes++;
    await route.fetch();
    await route.abort('failed');
  });
  await create(page, credentials.password);
  await expect(page.getByText(/No pudimos confirmar el cambio/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nuevo Cajero', exact: true })).toBeDisabled();
  expect(writes).toBe(1);
  await page.unroute('**/api/cashiers');
  await page.getByRole('button', { name: 'Volver a cargar la lista' }).click();
  await expect(page.getByRole('cell', { name: 'caja.nueva', exact: true })).toBeVisible();
});
