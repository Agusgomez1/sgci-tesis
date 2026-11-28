import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { resolve, join } from 'node:path';
import { chromium, expect } from '../../web/node_modules/@playwright/test/index.mjs';

const [configDir, chromeProfile, edgeProfile] = process.argv.slice(2);
const credentials = parseEnv(await readFile(join(configDir, 'administrator.env'), 'utf8'));
const backend = parseEnv(await readFile(join(configDir, 'backend.env'), 'utf8'));
const origin = backend.AUTH_WEB_ORIGIN;
assert.equal(origin, `https://localhost:${backend.PORT}`);
const code = `DEMO-${Date.now()}`; const name = 'Producto de demostración TLS';
const results = [];
for (const [channel, profile] of [['chrome', chromeProfile], ['msedge', edgeProfile]]) {
  const marker = JSON.parse(await readFile(join(profile, 'sgci-demo-profile.json'), 'utf8'));
  assert.equal(marker.channel, channel);
  assert.equal(marker.origin ?? 'https://localhost:3443', origin);
  const context = await chromium.launchPersistentContext(resolve(profile), { channel, headless: true, chromiumSandbox: true });
  try {
    for (const width of [1366, 1920]) {
      const page = await context.newPage(); await page.setViewportSize({ width, height: width === 1366 ? 768 : 1080 });
      const response = await page.goto(origin);
      const security = await response.securityDetails(); assert.match(security.protocol, /^TLS 1\.[23]$/);
      assert.equal(await page.evaluate(() => window.isSecureContext), true);
      await page.getByLabel('Usuario', { exact: true }).fill(credentials.SGCI_ADMIN_USERNAME);
      await page.getByLabel('Contraseña', { exact: true }).fill(credentials.SGCI_ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
      const cookie = (await context.cookies()).find(c => c.name === '__Host-sgci_session');
      assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Strict');
      await page.getByRole('link', { name: 'Productos', exact: true }).click();
      if (channel === 'chrome' && width === 1366) {
        await page.getByRole('button', { name: 'Nuevo producto', exact: true }).click();
        await page.getByLabel('Código del producto', { exact: true }).fill(code);
        await page.getByLabel('Nombre del producto', { exact: true }).fill(name);
        await page.getByLabel('Precio final (ARS)', { exact: true }).fill('123.45');
        await page.getByLabel('Stock mínimo (unidades)', { exact: true }).fill('2');
        await page.getByRole('button', { name: 'Guardar producto', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Editar producto', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Volver al catálogo', exact: true }).click();
      }
      await expect(page.getByRole('cell', { name: code, exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeVisible();
      results.push({ channel, version: context.browser().version(), width, tls: security.protocol, login: true, sharedProduct: code, logout: true });
      await page.close();
    }
  } finally { await context.close(); }
}
await writeFile(join(configDir, 'browser-evidence.json'), JSON.stringify({ results, code, name }, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ results }, null, 2));
