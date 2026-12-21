import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';

const headers = { Origin: 'http://127.0.0.1:5179' };
const total = () => JSON.parse(authData('expenses-total')) as { count: number; total: string };
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/gastos');
  await submitLogin(page, username, password);
  await expect(page.getByRole('heading', { name: username === 'e2e.admin' ? 'Gastos' : 'Acceso no autorizado', exact: true })).toBeVisible();
}
async function fields(page: Page, amount = '0,10', concept = 'Electricidad de prueba') {
  await page.getByLabel('Fecha del gasto', { exact: true }).fill('2024-02-29');
  await page.getByLabel('Concepto', { exact: true }).fill(concept); await page.getByLabel('Importe (ARS)', { exact: true }).fill(amount);
}
async function start(page: Page) {
  await page.getByRole('button', { name: 'Nuevo gasto', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nuevo gasto', exact: true })).toBeVisible();
  await expect(page.getByText(/Referencia de la carga/)).toHaveCount(0);
  await fields(page); return page.url().split('/').at(-1)!;
}
async function record(page: Page) { await page.getByRole('button', { name: 'Registrar gasto', exact: true }).click(); }
async function saved(page: Page) { await expect(page.getByRole('region', { name: 'Gasto registrado', exact: true })).toBeVisible(); }
async function read(page: Page, id: string) {
  const response = await page.request.get(`/api/expenses/${id}`); expect(response.ok()).toBe(true); return (await response.json()).expense;
}
async function openVoid(page: Page) { await page.getByRole('button', { name: 'Revisar baja', exact: true }).click(); }
async function voidExpense(page: Page) {
  await page.getByLabel('Confirmo la baja definitiva de este gasto.').check(); await page.getByRole('button', { name: 'Confirmar baja', exact: true }).click();
}
async function period(page: Page, from = '2024-02-29', through = from, state = '') {
  await page.getByLabel('Desde', { exact: true }).fill(from); await page.getByLabel('Hasta', { exact: true }).fill(through);
  await page.getByLabel('Estado', { exact: true }).selectOption(state); await expect(page.getByRole('button', { name: 'Consultar gastos' })).toHaveCount(0);
}
test.beforeEach(async ({ backend }) => { void backend; });

test('B2 observaciones sólo en el detalle, incluso tras la baja', {tag:'@ci'}, async ({page,credentials},info) => {
  await login(page, credentials.password);
  const id = await start(page);
  const note = page.getByLabel('Observaciones (opcional)');
  const text = 'Luz del depósito · referencia de prueba';
  await note.fill('a'.repeat(501));
  await expect(page.getByRole('button',{name:'Registrar gasto',exact:true})).toBeDisabled();
  await note.fill('💡'.repeat(500));
  await expect(page.getByRole('button',{name:'Registrar gasto',exact:true})).toBeEnabled();
  await note.fill(text);
  await record(page); await saved(page);
  await expect(page.getByText(text,{exact:true})).toBeVisible();
  await expect(note).toHaveCount(0);
  await page.screenshot({path:info.outputPath('observaciones.png'),fullPage:true});
  await openVoid(page); await voidExpense(page);
  await expect(page.getByText('Dado de baja',{exact:true})).toBeVisible();
  expect((await read(page,id)).observations).toBe(text);
  await page.getByRole('link',{name:'Volver a gastos',exact:true}).click(); await period(page);
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.getByText(text,{exact:true})).toHaveCount(0);
  await page.getByRole('link',{name:'Ver gasto Electricidad de prueba'}).click();
  await expect(page.getByText(text,{exact:true})).toBeVisible();
});

test('alta, desistimiento, baja explícita y nueva carga separada conservan historia y total vigente', async ({ page, credentials }, info) => {
  await login(page, credentials.password); const id = await start(page);
  let posts = 0; page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/expenses')) posts++; });
  await page.getByRole('button', { name: 'Registrar gasto', exact: true }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await saved(page); expect(posts).toBe(1); const original = await read(page, id); expect(original.amount).toBe('0.10'); expect(total()).toEqual({ count: 1, total: '0.10' });
  await openVoid(page); await expect(page.getByRole('button', { name: 'Confirmar baja', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Desistir de la baja' }).click(); expect(await read(page, id)).toEqual(original);
  await openVoid(page); await page.screenshot({ path: info.outputPath('revision-baja.png'), fullPage: true });
  await voidExpense(page); await expect(page.getByText('Dado de baja', { exact: true })).toBeVisible();
  const closed = await read(page, id); expect({ ...closed, state: 'VIGENTE', void: null }).toEqual(original); expect(total()).toEqual({ count: 1, total: '0.00' });
  await page.getByRole('button', { name: 'Nueva carga independiente' }).click(); await fields(page, '0,20');
  await page.getByRole('button', { name: 'Desistir de la carga' }).click(); expect(await read(page, id)).toEqual(closed); expect(total()).toEqual({ count: 1, total: '0.00' });
  await start(page); await fields(page, '0,20', 'Importe corregido'); await record(page); await saved(page);
  expect(total()).toEqual({ count: 2, total: '0.20' }); expect(await read(page, id)).toEqual(closed);
  await page.getByRole('link', { name: 'Volver a gastos', exact: true }).click(); await period(page);
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('gastos-historia.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('validaciones y rechazo del servidor preservan campos; importe exacto más allá del entero seguro', async ({ page, credentials }) => {
  await login(page, credentials.password); const id = await start(page); await fields(page, '0'); await record(page);
  await expect(page.getByText(/^Revisá fecha, concepto/)).toBeVisible(); expect(total().count).toBe(0);
  await fields(page, '9007199254740993,01');
  await page.route('**/api/expenses', route => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":{"code":"INVALID_INPUT"}}' }));
  await record(page); await expect(page.getByText(/^No se aceptaron los datos/)).toBeVisible();
  await expect(page.getByLabel('Importe (ARS)', { exact: true })).toHaveValue('9007199254740993,01');
  await expect(page.getByLabel('Concepto', { exact: true })).toHaveValue('Electricidad de prueba');
  await expect(page.getByLabel('Fecha del gasto', { exact: true })).toHaveValue('2024-02-29');
  await page.unroute('**/api/expenses'); await record(page); await saved(page);
  await expect(page.getByText('ARS 9.007.199.254.740.993,01', { exact: true })).toBeVisible(); expect((await read(page, id)).amount).toBe('9007199254740993.01');
});
test('períodos inclusivos, estados, páginas de 100 sin omisiones y consulta vacía', { tag: '@ci' }, async ({ page, credentials }) => {
  authData('expenses-pages'); await login(page, credentials.password); await period(page);
  await expect(page.getByLabel('Registros por página')).toHaveValue('25'); await expect(page.locator('tbody tr')).toHaveCount(25);
  await page.getByLabel('Registros por página').selectOption('100');
  await expect(page.locator('tbody tr')).toHaveCount(100); const first = await page.locator('tbody a').evaluateAll(links => links.map(link => link.getAttribute('href')));
  await page.getByRole('button', { name: 'Siguiente página' }).click(); await expect(page.locator('tbody tr')).toHaveCount(1);
  const last = await page.locator('tbody a').getAttribute('href'); expect(first).not.toContain(last); expect(new Set([...first, last]).size).toBe(101);
  await page.locator('tbody a').click(); await saved(page); await openVoid(page); await voidExpense(page);
  await expect(page.getByText('Dado de baja', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Volver a gastos', exact: true }).click(); await period(page, '2024-02-29', '2024-02-29', 'BAJA');
  await expect(page.locator('tbody tr')).toHaveCount(1); await period(page, '2024-02-29', '2024-02-29', 'VIGENTE');
  await expect(page.locator('tbody tr')).toHaveCount(100); await expect(page.getByRole('button', { name: 'Siguiente página' })).toBeDisabled();
  await period(page, '2024-03-01', '2024-02-29'); await expect(page.getByText(/^Revisá el período/)).toBeVisible(); await expect(page.locator('tbody tr')).toHaveCount(0);
  await period(page, '2024-03-01'); await expect(page.getByText('No hay gastos para esta búsqueda, período y estado.')).toBeVisible();
});
test('fallo de lectura oculta resultados anteriores y permite consultar otra vez', async ({ page, credentials }) => {
  await login(page, credentials.password); await start(page); await record(page); await saved(page);
  await page.getByRole('link', { name: 'Volver a gastos', exact: true }).click(); await period(page); await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.route('**/api/expenses?*', route => route.abort('failed')); await period(page);
  await expect(page.getByText(/^No pudimos actualizar los gastos/)).toBeVisible(); await expect(page.locator('tbody tr')).toHaveCount(0);
  await page.unroute('**/api/expenses?*'); await period(page); await expect(page.locator('tbody tr')).toHaveCount(1);
});
for (const persisted of [false, true]) test(`respuesta de alta perdida ${persisted ? 'después' : 'antes'} de persistir: consulta misma referencia sin duplicar`, async ({ page, credentials }) => {
  await login(page, credentials.password); const id = await start(page); let writes = 0;
  await page.route('**/api/expenses', async route => { writes++; if (persisted) expect((await route.fetch()).status()).toBe(201); await route.abort('failed'); });
  await record(page); await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(writes).toBe(1);
  await expect(page.getByRole('button', { name: 'Registrar gasto', exact: true })).toHaveCount(0);
  await page.unroute('**/api/expenses');
  if (persisted) { await page.reload(); await saved(page); }
  else {
    await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
    await expect(page.getByLabel('Concepto', { exact: true })).toHaveValue('Electricidad de prueba');
    await record(page); await saved(page);
  }
  expect(page.url()).toContain(id); expect(total()).toEqual({ count: 1, total: '0.10' }); expect((await read(page, id)).state).toBe('VIGENTE');
});
for (const persisted of [false, true]) test(`respuesta de baja perdida ${persisted ? 'después' : 'antes'} de persistir: historia y resultado consultables`, async ({ page, credentials }) => {
  await login(page, credentials.password); const id = await start(page); await record(page); await saved(page); const original = await read(page, id); await openVoid(page);
  let writes = 0; const endpoint = `**/api/expenses/${id}/void`;
  await page.route(endpoint, async route => { writes++; if (persisted) expect((await route.fetch()).ok()).toBe(true); await route.abort('failed'); });
  await voidExpense(page); await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(writes).toBe(1);
  await expect(page.getByRole('button', { name: 'Confirmar baja', exact: true })).toHaveCount(0);
  await page.unroute(endpoint); await page.reload(); await saved(page);
  if (!persisted) { expect(await read(page, id)).toEqual(original); await openVoid(page); await voidExpense(page); }
  await expect(page.getByText('Dado de baja', { exact: true })).toBeVisible(); expect(total()).toEqual({ count: 1, total: '0.00' });
  expect({ ...await read(page, id), state: 'VIGENTE', void: null }).toEqual(original);
});
test('nueva carga interrumpida conserva baja previa y permite recuperar el mismo formulario', async ({ page, credentials }) => {
  await login(page, credentials.password); const originalId = await start(page); await record(page); await saved(page); await openVoid(page); await voidExpense(page);
  await expect(page.getByText('Dado de baja', { exact: true })).toBeVisible(); const original = await read(page, originalId);
  await page.getByRole('button', { name: 'Nueva carga independiente' }).click(); await fields(page, '0,20'); const replacementId = page.url().split('/').at(-1)!;
  await page.route('**/api/expenses', route => route.abort('failed')); await record(page); await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible();
  expect(await read(page, originalId)).toEqual(original); expect(total()).toEqual({ count: 1, total: '0.00' });
  await page.unroute('**/api/expenses'); await page.getByRole('button', { name: 'Consultar resultado', exact: true }).click();
  await expect(page.getByLabel('Importe (ARS)', { exact: true })).toHaveValue('0,20'); await record(page); await saved(page);
  expect(page.url()).toContain(replacementId); expect(total()).toEqual({ count: 2, total: '0.20' }); expect(await read(page, originalId)).toEqual(original);
});
test('dos formularios de la misma carga y bajas repetidas conservan un solo registro', async ({ page, context, credentials }) => {
  await login(page, credentials.password); const id = await start(page); const second = await context.newPage(); await second.goto(page.url()); await fields(second);
  await record(page); await saved(page); await record(second); await saved(second); expect(total()).toEqual({ count: 1, total: '0.10' });
  await openVoid(page); await openVoid(second); await voidExpense(page); await expect(page.getByText('Dado de baja', { exact: true })).toBeVisible(); const closed = await read(page, id);
  await voidExpense(second); await expect(second.getByText('Dado de baja', { exact: true })).toBeVisible(); expect(await read(page, id)).toEqual(closed);
  expect(total()).toEqual({ count: 1, total: '0.00' });
});
test('Cajero no ve navegación ni puede consultar o escribir gastos con peticiones directas', async ({ page, credentials }) => {
  await login(page, credentials.password, 'e2e.cajero'); await expect(page.getByRole('link', { name: 'Gastos', exact: true })).toHaveCount(0);
  const id = randomUUID();
  for (const path of ['/api/expenses?from=2024-02-29&through=2024-02-29', `/api/expenses/${id}`]) expect((await page.request.get(path)).status()).toBe(403);
  expect((await page.request.post('/api/expenses', { headers, data: { id, spentOn: '2024-02-29', concept: 'Intento no autorizado', amount: '1.00' } })).status()).toBe(403);
  expect((await page.request.post(`/api/expenses/${id}/void`, { headers, data: { confirmed: true } })).status()).toBe(403);
  await page.goto(`/#/gastos/nuevo/${id}`); await expect(page.getByRole('heading', { name: 'Acceso no autorizado', exact: true })).toBeVisible(); expect(total().count).toBe(0);
});
test('sesión vencida impide registrar y un gasto inexistente no ofrece baja', async ({ page, credentials }) => {
  await login(page, credentials.password); await page.goto(`/#/gastos/${randomUUID()}`);
  await expect(page.getByText('No se encontró este gasto.')).toBeVisible(); await expect(page.getByRole('button', { name: 'Revisar baja', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Volver a gastos', exact: true }).click(); await start(page);
  authData('expire-idle'); await record(page); await expect(page.getByRole('region', { name: 'Gasto registrado', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Registrar gasto', exact: true })).toHaveCount(0); expect(total().count).toBe(0);
});
test('conflicto entre formularios con la misma referencia exige consultar sin sobrescribir el gasto', async ({ page, context, credentials }) => {
  await login(page, credentials.password); const id = await start(page); const second = await context.newPage(); await second.goto(page.url());
  await fields(second, '0,20', 'Otro contenido'); await record(page); await saved(page); const original = await read(page, id);
  await record(second); await expect(second.getByText(/^Resultado sin confirmar/)).toBeVisible();
  await expect(second.getByRole('button', { name: 'Registrar gasto', exact: true })).toHaveCount(0);
  await second.getByRole('button', { name: 'Consultar resultado', exact: true }).click(); await saved(second);
  await expect(second.getByRole('heading', { name: original.concept, exact: true })).toBeVisible();
  expect(await read(second, id)).toEqual(original); expect(total()).toEqual({ count: 1, total: '0.10' });
});
