import { addProduct } from './sale-helpers.ts';
import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';

async function login(page: Page, password: string, username = 'e2e.cajero') {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await submitLogin(page, username, password);
}

test.beforeEach(async ({ backend }) => { void backend; });

for (const [username, name, role] of [['e2e.admin', 'Administrador de prueba', 'Administrador'], ['e2e.cajero', 'Cajero de prueba', 'Cajero']]) {
  test(`ingreso, recarga y cierre real como ${role}`, { tag: '@ci' }, async ({ page, context, request, credentials }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await login(page, credentials.password, username);
    await expect(page.getByText(name!, { exact: true })).toBeVisible();
    await expect(page.getByText(role!, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Panel principal' })).toBeVisible();
    const cookies = await context.cookies();
    const session = cookies.find(cookie => cookie.name === 'sgci_session');
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe('Strict');
    expect(await page.evaluate(() => document.cookie)).not.toContain('sgci_session');
    expect(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length }))).toEqual({ local: 0, session: 0 });
    await page.reload();
    await expect(page.getByText(name!, { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Conexión', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Servicio disponible' })).toBeVisible();
    await expect(page.getByText(name!, { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Inicio', exact: true }).click();
    await expect(page.getByText(name!, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`sesion-${role}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByText('Sesión cerrada.', { exact: true })).toBeVisible();
    await expect(page.getByText(name!, { exact: true })).toHaveCount(0);
    const after = await request.get('http://127.0.0.1:3187/api/auth/session', { headers: { Cookie: `sgci_session=${session!.value}` } });
    expect(after.status()).toBe(401);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
    await expect(page.getByText(name!, { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('credenciales incorrectas y quinto fallo bloqueado sin mostrar detalles privados', { tag: '@ci' }, async ({ page }, info) => {
  await login(page, 'Incorrecta para este ensayo');
  await expect(page.getByText(/No se pudo ingresar/)).toBeVisible();
  await expect(page.getByLabel('Contraseña', { exact: true })).toHaveValue('');
  for (let i = 1; i < 5; i++) {
    await page.getByLabel('Contraseña', { exact: true }).fill('Incorrecta para este ensayo');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  }
  await expect(page.getByText(/Acceso bloqueado temporalmente/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Panel principal' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('acceso-bloqueado.png'), fullPage: true });
});

for (const action of ['deactivate', 'expire-idle', 'expire-absolute'] as const) {
  test(`sesión rechazada por el servidor: ${action}`, { tag: '@ci' }, async ({ page, credentials }) => {
    await login(page, credentials.password);
    await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
    authData(action);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
    await expect(page.getByText(/sesión anterior puede haber vencido o sido revocada/)).toBeVisible();
    await expect(page.getByText('Cajero de prueba', { exact: true })).toHaveCount(0);
  });
}

test('cierre desde otra pestaña se reconoce al volver a verificar', { tag: '@ci' }, async ({ page, context, credentials }) => {
  await login(page, credentials.password);
  await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
  await other.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(other.getByText('Sesión cerrada.', { exact: true })).toBeVisible();
  await page.bringToFront();
  await page.getByRole('link', { name: 'Conexión', exact: true }).click();
  await page.getByRole('link', { name: 'Inicio', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await expect(page.getByText('Cajero de prueba', { exact: true })).toHaveCount(0);
});

test('sin conexión no acredita ingreso; verificación explícita permite recuperar la sesión', { tag: '@ci' }, async ({ page, context, credentials }, info) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  // Induced transport failure, without fabricating an authentication response.
  await page.route('**/api/auth/web/login', route => route.abort('connectionfailed'));
  await page.getByLabel('Usuario', { exact: true }).fill('e2e.cajero');
  await page.getByLabel('Contraseña', { exact: true }).fill(credentials.password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByText(/No pudimos comprobar la sesión/)).toBeVisible();
  await expect(page.getByText('Cajero de prueba', { exact: true })).toHaveCount(0);
  await page.unroute('**/api/auth/web/login');
  await page.getByRole('button', { name: 'Verificar sesión', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await login(page, credentials.password);
  await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText(/No pudimos comprobar la sesión/)).toBeVisible();
  await expect(page.getByText('Cajero de prueba', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('sesion-desconectada.png'), fullPage: true });
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Verificar sesión', exact: true }).click();
  await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
});

test('cierre sin respuesta mantiene incertidumbre y admite reintento sin reabrir sesión', { tag: '@ci' }, async ({ page, credentials, request }) => {
  await login(page, credentials.password);
  await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
  // The real API applies logout, then its response is deliberately lost.
  await page.route('**/api/auth/logout', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    await route.abort('connectionfailed');
  });
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByText(/No pudimos confirmar el cierre/)).toBeVisible();
  await expect(page.getByText('Cajero de prueba', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Verificar sesión', exact: true })).toHaveCount(0);
  await page.unroute('**/api/auth/logout');
  await page.getByRole('button', { name: 'Reintentar cierre', exact: true }).click();
  await expect(page.getByText('Sesión cerrada.', { exact: true })).toBeVisible();
  expect((await request.get('/api/auth/session')).status()).toBe(401);
});

test('doble envío no duplica solicitudes y permite completar ingreso con teclado', { tag: '@ci' }, async ({ page, credentials }, info) => {
  let count = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/web/login', async route => { count++; await gate; await route.continue(); });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('ingreso.png'), fullPage: true });
  await page.getByLabel('Usuario', { exact: true }).focus();
  await page.keyboard.type('e2e.cajero');
  await page.keyboard.press('Tab');
  await page.keyboard.type(credentials.password);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeDisabled();
  await page.keyboard.press('Enter');
  release();
  await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
  expect(count).toBe(1);
});

async function recheck(page: Page, during: () => Promise<void>) {
  let reads = 0;
  let complete!: () => void;
  const gate = new Promise<void>(resolve => { complete = resolve; });
  await page.route('**/auth/session', async route => { reads++; await gate; await route.continue(); });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  try {
    await expect(page.locator('.app-shell')).toHaveAttribute('inert', '');
    await during();
    await expect.poll(() => reads).toBe(1);
  } finally { complete(); }
  await expect(page.locator('.app-shell')).not.toHaveAttribute('inert', '');
  await page.unroute('**/auth/session');
}

test('volver a Ventas conserva el campo, el borrador y el foco durante una sola verificación', { tag: '@ci' }, async ({page, credentials}) => {
  await login(page, credentials.password);
  await page.getByRole('link', { name: 'Ventas', exact: true }).click();
  const field = page.locator('#sale-barcode');
  await field.fill('001234');
  await field.focus();
  const original = await field.elementHandle();
  const scroll = await page.evaluate(() => window.scrollY);
  await recheck(page, async () => {
    await expect(page.locator('#login-title')).toHaveCount(0);
    expect(await original!.evaluate(el => el.isConnected)).toBe(true);
  });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('001234');
  expect(await original!.evaluate(el => el === document.activeElement)).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  await page.keyboard.type('5');
  await expect(field).toHaveValue('0012345');
});

test('el diálogo y la cantidad sin aplicar sobreviven al bloqueo de sesión', { tag: '@ci' }, async ({ page, credentials }) => {
  authData('products');
  await login(page, credentials.password);
  await page.getByRole('link', { name: 'Ventas', exact: true }).click();
  await page.getByRole('button', { name: 'Buscar producto' }).click();
  const search = page.getByLabel('Nombre o código interno, código de barras o descripción');
  await search.fill('ACT-01');
  await recheck(page, async () => {
    await expect(page.locator('dialog[open]')).toHaveAttribute('inert', '');
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(1);
  });
  await expect(search).toHaveValue('ACT-01');
  await search.press('Escape');
  await addProduct(page, '00000000-0000-0000-0000-000000000001');
  const quantity = page.getByLabel('Cantidad de ACT-01', { exact: true });
  await quantity.fill('03');
  await recheck(page, async () => { await expect(quantity).toHaveValue('03'); });
  await expect(quantity).toBeFocused();
  await expect(quantity).toHaveValue('03');
  await expect(page.getByRole('button', { name: 'Guardar y revisar' })).toBeDisabled();
  await quantity.press('Enter');
  await expect(quantity).toHaveValue('3');
});
