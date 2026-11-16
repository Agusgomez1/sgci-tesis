// Synthetic data only, in a fresh HTTPS demonstration prepared by tools/demo.
// Keyboard events exercise the application; they do not certify a physical reader.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { chromium, expect } from '../../web/node_modules/@playwright/test/index.mjs';

const [configDir, chromeProfile, edgeProfile] = process.argv.slice(2);
assert.equal(process.env.SGCI_DEMO_TEST_ALLOW_RESET, 'yes');
const admin = parseEnv(await readFile(join(configDir, 'administrator.env'), 'utf8'));
const cashier = { username: `caja.${Date.now()}`, password: randomBytes(24).toString('hex') };
const origin = 'https://localhost:3443';
const headers = { Origin: origin };
const results = [];
let sharedProduct;
async function login(page, username, password) {
  const response = await page.goto(origin);
  assert.match((await response.securityDetails()).protocol, /^TLS 1\.[23]$/);
  assert.equal(await page.evaluate(() => window.isSecureContext), true);
  await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
}
async function logout(page) {
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeVisible();
}
async function product(page, id) {
  const response = await page.request.get(`${origin}/api/products/${id}`);
  assert.equal(response.status(), 200);
  return (await response.json()).product;
}
async function editBarcode(page, id, value, taken = false) {
  const code = (await product(page, id)).code;
  await page.goto(origin);
  await page.getByRole('link', { name: 'Productos', exact: true }).click();
  await page.getByRole('button', { name: `Ver detalle de ${code}`, exact: true }).click();
  await page.getByRole('button', { name: 'Editar producto', exact: true }).click();
  await page.getByLabel('Código de barras (opcional)', { exact: true }).fill(value ?? '');
  await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
  if (taken) await expect(page.getByText(/^Ese código de barras ya está asignado/)).toBeVisible();
  else {
    await expect(page.getByText('Datos del producto actualizados.', { exact: true })).toBeVisible();
    assert.equal((await product(page, id)).barcode, value);
  }
}
for (const [channel, profile] of [['chrome', chromeProfile], ['msedge', edgeProfile]]) {
  assert.equal(JSON.parse(await readFile(join(profile, 'sgci-demo-profile.json'), 'utf8')).channel, channel);
  const context = await chromium.launchPersistentContext(resolve(profile), { channel, headless: true, chromiumSandbox: true });
  try {
    for (const width of [1366, 1920]) {
      const page = await context.newPage();
      await page.setViewportSize({ width, height: width === 1366 ? 768 : 1080 });
      await login(page, admin.SGCI_ADMIN_USERNAME, admin.SGCI_ADMIN_PASSWORD);
      const cookie = (await context.cookies()).find(c => c.name === '__Host-sgci_session');
      assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict');
      if (!results.length) {
        const response = await page.request.post(`${origin}/api/cashiers`, { headers,
          data: { ...cashier, displayName: 'Cajero sintético T61' } });
        assert.equal(response.status(), 201);
      }
      const code = `T61-${channel}-${width}-${Date.now()}`;
      const barcode = `000Abc-_.${channel}${width}.${Date.now()}`;
      await page.getByRole('link', { name: 'Productos', exact: true }).click();
      await page.getByRole('button', { name: 'Nuevo producto', exact: true }).click();
      await page.getByLabel('Código del producto', { exact: true }).fill(code);
      await page.getByLabel('Código de barras (opcional)', { exact: true }).fill(barcode);
      await page.getByLabel('Nombre del producto', { exact: true }).fill('Producto compartido T61');
      await page.getByLabel('Precio final (ARS)', { exact: true }).fill('123.45');
      const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/products'));
      await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
      const creation = await created; assert.equal(creation.status(), 201);
      const id = (await creation.json()).product.id;
      assert.equal((await product(page, id)).barcode, barcode);
      await editBarcode(page, id, `${barcode}.E`);
      await editBarcode(page, id, barcode);
      if (!results.length) {
        await editBarcode(page, id, null);
        const reuse = await page.request.post(`${origin}/api/products`, { headers, data: {
          code: `${code}-R`, name: 'Reutilización sintética T61', description: '', price: '1.00', minimumStock: 0, barcode,
        } });
        assert.equal(reuse.status(), 201);
        const reusedId = (await reuse.json()).product.id;
        assert.equal((await page.request.post(`${origin}/api/products/${reusedId}/activation`, { headers, data: { active: false } })).status(), 200);
        assert.equal((await product(page, reusedId)).barcode, barcode);
        await editBarcode(page, id, barcode, true);
        assert.equal((await product(page, id)).barcode, null);
        await editBarcode(page, reusedId, null);
        await editBarcode(page, id, barcode);
        console.log('Aprobado HTTPS: edición, retiro, reutilización y unicidad en inactivos; mantenimiento por Administrador Web.');
      }
      const adjustment = await page.request.post(`${origin}/api/stock/products/${id}/adjustments`,
        { headers, data: { count: 20, reason: 'Conteo sintético T61' } });
      assert.equal(adjustment.status(), 201);
      assert.equal((await page.request.post(`${origin}/api/stock/adjustments/${(await adjustment.json()).review.id}/confirm`,
        { headers, data: { confirmed: true } })).status(), 200);
      for (const role of ['ADMINISTRADOR', 'CAJERO']) {
        if (role === 'CAJERO') {
          await logout(page); await login(page, cashier.username, cashier.password);
          assert.equal(await page.getByRole('link', { name: 'Cajeros', exact: true }).count(), 0);
        }
        const before = (await product(page, id)).stock;
        await page.getByRole('link', { name: 'Ventas', exact: true }).click();
        await page.getByRole('button', { name: 'Nueva venta', exact: true }).click();
        const field = page.getByLabel('Código de barras', { exact: true });
        await field.fill(barcode); await field.press('Enter'); // Manual entry.
        await expect(page.getByRole('cell', { name: '1 unidades', exact: true })).toBeVisible();
        // Three complete rapid readings, including real keydown/keyup events.
        for (let n = 0; n < 3; n++) {
          await field.pressSequentially(barcode, { delay: 0 }); await field.press('Enter');
        }
        await expect(page.getByRole('cell', { name: '4 unidades', exact: true })).toBeVisible();
        await expect(field).toBeFocused();
        await page.getByLabel('Producto', { exact: true }).selectOption(id);
        await page.getByLabel('Cantidad a agregar').fill('1');
        await page.getByRole('button', { name: 'Agregar producto', exact: true }).click();
        await expect(page.getByRole('cell', { name: '5 unidades', exact: true })).toBeVisible();
        const saleId = page.url().split('/').at(-1);
        assert.equal((await page.request.get(`${origin}/api/sales/${saleId}`)).status(), 404);
        assert.equal((await product(page, id)).stock, before);
        for (const bad of ['INEXISTENTE-T61', barcode.toLowerCase()]) { await field.fill(bad); await field.press('Enter'); }
        await expect(page.getByText(/Código sin producto disponible/)).toHaveCount(2);
        await expect(page.getByRole('cell', { name: '5 unidades', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Revisé los errores; continuar' }).click();
        await page.getByRole('button', { name: 'Guardar y revisar detalle' }).click();
        await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Iniciar cobro en efectivo' })).toBeDisabled();
        assert.equal((await product(page, id)).stock, before);
        await page.getByLabel(/^Acepto este detalle/).check();
        await page.getByRole('button', { name: 'Iniciar cobro en efectivo' }).click();
        await expect(page.getByLabel(/^Declaro que recibí/)).toBeVisible();
        assert.equal((await product(page, id)).stock, before);
        await page.getByLabel(/^Declaro que recibí/).check();
        await page.getByRole('button', { name: 'Confirmar recepción del efectivo' }).click();
        await expect(page.getByText(/^Venta confirmada/)).toBeVisible();
        assert.equal((await product(page, id)).stock, before - 5);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        results.push({ channel, version: context.browser().version(), width, role, manual: 1, simulated: 3, selected: 1, stock: before - 5 });
        console.log(`Aprobado HTTPS ${channel} ${width} ${role}: ingreso, producto compartido, teclado, repetición, selección, rechazos y efectivo.`);
      }
      sharedProduct = { code, name: 'Producto compartido T61', id, stock: 10 };
      await logout(page); await page.close();
    }
  } finally { await context.close(); }
}
await writeFile(join(configDir, 'barcodes-evidence.json'), JSON.stringify({ results, sharedProduct, physicalReaderVerified: false }, null, 2), { flag: 'wx' });
await writeFile(join(configDir, 'browser-evidence.json'), JSON.stringify(sharedProduct, null, 2), { flag: 'wx' });
