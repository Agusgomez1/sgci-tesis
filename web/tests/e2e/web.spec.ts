import { test, expect } from './fixtures.ts';

test('navegación y disponibilidad contra backend real, sin desbordes ni errores del cliente', async ({ page, backend, browser }, info) => {
  void backend;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'La base de tu gestión comercial.' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('inicio.png'), fullPage: true });
  await page.getByRole('link', { name: 'Comprobar conexión' }).click();
  await expect(page.getByRole('heading', { name: 'Servicio disponible' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Conexión', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.screenshot({ path: info.outputPath('conexion.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Saltar al contenido' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Estado del servicio' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'La base de tu gestión comercial.' })).toBeVisible();
  expect(errors).toEqual([]);
  console.info(`Navegador verificado: ${info.project.name} ${browser.version()}`);
});

test('backend detenido reemplaza el éxito anterior y permite volver a consultar', async ({ page, backend }, info) => {
  await page.goto('/#/conexion');
  await expect(page.getByRole('heading', { name: 'Servicio disponible' })).toBeVisible();
  await backend.stop();
  await page.getByRole('button', { name: 'Volver a consultar' }).click();
  await expect(page.getByRole('heading', { name: 'Servicio no disponible' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Servicio disponible', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Volver a consultar' })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('backend-detenido.png'), fullPage: true });
});

test('carga visible y respuesta vacía controlada, con respuesta HTTP inducida', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/health', async route => { await gate; await route.fulfill({ status: 204 }); });
  await page.goto('/#/conexion');
  await expect(page.getByRole('heading', { name: 'Comprobando conexión' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Consultando…' })).toBeDisabled();
  release();
  await expect(page.getByRole('heading', { name: 'Sin datos de disponibilidad' })).toBeVisible();
});

test('errores y respuesta inesperada no se presentan como disponibilidad ni reflejan detalles', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ status: 503, body: 'detalle-interno-privado' }));
  await page.goto('/#/conexion');
  await expect(page.getByRole('heading', { name: 'Servicio no disponible' })).toBeVisible();
  await expect(page.getByText('detalle-interno-privado')).toHaveCount(0);
  await page.unroute('**/api/health');
  await page.route('**/api/health', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"down"}' }));
  await page.getByRole('button', { name: 'Volver a consultar' }).click();
  await expect(page.getByRole('heading', { name: 'Respuesta inesperada' })).toBeVisible();
});

test('desconexión del navegador y recuperación mediante nueva consulta', async ({ page, context }) => {
  await page.route('**/api/health', route => route.fulfill({ json: { status: 'ok' } }));
  await page.goto('/#/conexion');
  await expect(page.getByRole('heading', { name: 'Servicio disponible' })).toBeVisible();
  await page.unroute('**/api/health');
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Volver a consultar' }).click();
  await expect(page.getByRole('heading', { name: 'Sin conexión' })).toBeVisible();
  await context.setOffline(false);
  await page.route('**/api/health', route => route.fulfill({ json: { status: 'ok' } }));
  await page.getByRole('button', { name: 'Volver a consultar' }).click();
  await expect(page.getByRole('heading', { name: 'Servicio disponible' })).toBeVisible();
});

test('configuración ausente impide consultar y no informa éxito', async ({ page }, info) => {
  const requests: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()); });
  await page.goto('http://127.0.0.1:5180/#/conexion');
  await expect(page.getByRole('heading', { name: 'Configuración inválida' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Volver a consultar' })).toBeDisabled();
  expect(requests).toEqual([]);
  await page.screenshot({ path: info.outputPath('configuracion-invalida.png'), fullPage: true });
});

test('ruta desconocida permite regresar al inicio', async ({ page }) => {
  await page.goto('/#/no-existe');
  await expect(page.getByRole('heading', { name: 'Página no encontrada' })).toBeVisible();
  await page.getByRole('link', { name: 'Volver al inicio' }).click();
  await expect(page.getByRole('heading', { name: 'La base de tu gestión comercial.' })).toBeVisible();
});
