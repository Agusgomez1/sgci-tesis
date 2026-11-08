import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';

async function login(page: Page, password: string, username = 'e2e.cajero') {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
}

test.beforeEach(async ({ backend }) => { void backend; });

for (const [username, name, role] of [['e2e.admin', 'Administrador de prueba', 'Administrador'], ['e2e.cajero', 'Cajero de prueba', 'Cajero']]) {
  test(`ingreso, recarga y cierre real como ${role}`, async ({ page, context, request, credentials }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await login(page, credentials.password, username);
    await expect(page.getByText(name!, { exact: true })).toBeVisible();
    await expect(page.getByText(role!, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'La base de tu gestión comercial.' })).toBeVisible();
    const cookies = await context.cookies();
    const session = cookies.find(cookie => cookie.name === 'sgci_session');
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe('Strict');
    expect(await page.evaluate(() => document.cookie)).not.toContain('sgci_session');
    expect(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length }))).toEqual({ local: 0, session: 0 });
    await page.reload();
    await expect(page.getByText(name!, { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Comprobar conexión' }).click();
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

test('credenciales incorrectas y quinto fallo bloqueado sin mostrar detalles privados', async ({ page }, info) => {
  await login(page, 'Incorrecta para este ensayo');
  await expect(page.getByText(/No se pudo ingresar/)).toBeVisible();
  await expect(page.getByLabel('Contraseña', { exact: true })).toHaveValue('');
  for (let i = 1; i < 5; i++) {
    await page.getByLabel('Contraseña', { exact: true }).fill('Incorrecta para este ensayo');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  }
  await expect(page.getByText(/Acceso bloqueado temporalmente/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'La base de tu gestión comercial.' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('acceso-bloqueado.png'), fullPage: true });
});

for (const action of ['deactivate', 'expire-idle', 'expire-absolute'] as const) {
  test(`sesión rechazada por el servidor: ${action}`, async ({ page, credentials }) => {
    await login(page, credentials.password);
    await expect(page.getByText('Cajero de prueba', { exact: true })).toBeVisible();
    authData(action);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
    await expect(page.getByText(/sesión anterior puede haber vencido o sido revocada/)).toBeVisible();
    await expect(page.getByText('Cajero de prueba', { exact: true })).toHaveCount(0);
  });
}

test('cierre desde otra pestaña se reconoce al volver a verificar', async ({ page, context, credentials }) => {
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

test('sin conexión no acredita ingreso; verificación explícita permite recuperar la sesión', async ({ page, context, credentials }, info) => {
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

test('cierre sin respuesta mantiene incertidumbre y admite reintento sin reabrir sesión', async ({ page, credentials, request }) => {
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

test('doble envío no duplica solicitudes y permite completar ingreso con teclado', async ({ page, credentials }, info) => {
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
