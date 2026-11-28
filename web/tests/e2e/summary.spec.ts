import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';

const headers = { Origin: 'http://127.0.0.1:5179' };
const productId = '00000000-0000-0000-0000-000000000001';
const results = (page: Page) => page.getByRole('region', { name: 'Resultados del período' });
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/resumen'); await page.getByLabel('Usuario', { exact: true }).fill(username);
  await page.getByLabel('Contraseña', { exact: true }).fill(password); await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  await expect(page.getByRole('heading', { name: username === 'e2e.admin' ? 'Resumen comercial' : 'Acceso no autorizado', exact: true })).toBeVisible();
  if (username === 'e2e.admin') await expect(results(page)).toBeVisible();
}
async function period(page: Page, from: string, through = from) {
  await page.getByLabel('Desde', { exact: true }).fill(from); await page.getByLabel('Hasta', { exact: true }).fill(through);
  await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
}
async function values(page: Page, count: string, sold: string, expenses: string, difference: string) {
  await expect(results(page).locator('dd')).toHaveText([count, sold, expenses, difference]);
}
async function post(page: Page, path: string, data: unknown) {
  const response = await page.request.post(`/api/${path}`, { headers, data });
  expect(response.ok(), await response.text()).toBe(true); return response.json();
}
async function prepare(page: Page) {
  return (await post(page, 'sales', { id: randomUUID(), items: [{ productId, quantity: 1 }] })).sale;
}
async function confirm(page: Page) {
  const prepared = await prepare(page);
  const collecting = (await post(page, `sales/${prepared.id}/cash-payment`, { revisionId: prepared.revisionId, accepted: true })).sale;
  const sale = (await post(page, `sales/${prepared.id}/cash-payment/receive`, { paymentId: collecting.payment.id, received: true })).sale;
  expect(sale.state).toBe('CONFIRMADA'); return sale;
}
async function expense(page: Page, date: string, amount: string) {
  return (await post(page, 'expenses', { id: randomUUID(), spentOn: date, concept: 'Gasto de prueba del resumen', amount })).expense;
}
test.beforeEach(async ({ backend }) => { void backend; });

test('resumen coincide con API, excluye pendientes/canceladas y refleja baja Web sin excluir devolución de confirmada', async ({ page, context, credentials }, info) => {
  authData('products'); await login(page, credentials.password); const day = todayInBuenosAires();
  const confirmed = await confirm(page); await confirm(page); const pending = await prepare(page); const cancelled = await prepare(page);
  expect((await post(page, `sales/${cancelled.id}/cancel`, { revisionId: cancelled.revisionId, paymentId: null, confirmed: true, noCashReceived: true })).sale.state).toBe('CANCELADA');
  const original = await expense(page, day, '0.10'); await expense(page, day, '0.20');
  await period(page, day); await values(page, '2', 'ARS 2.469,00', 'ARS 0,30', 'ARS 2.468,70');
  const correction = await context.newPage(); await correction.goto(`/#/gastos/${original.id}`);
  await correction.getByRole('button', { name: 'Revisar baja', exact: true }).click();
  await correction.getByLabel('Confirmo la baja definitiva de este gasto.').check();
  await correction.getByRole('button', { name: 'Confirmar baja', exact: true }).click();
  await expect(correction.getByText('Dado de baja', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
  await values(page, '2', 'ARS 2.469,00', 'ARS 0,20', 'ARS 2.468,80');
  await post(page, `sales/${confirmed.id}/refund`, { paymentId: confirmed.payment.id, amount: confirmed.total,
    refundedOn: day, reason: 'Declaración de prueba', returned: true, receiptReference: null, missingReceiptReason: null });
  await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
  await values(page, '2', 'ARS 2.469,00', 'ARS 0,20', 'ARS 2.468,80');
  const response = await page.request.get(`/api/summary?from=${day}&through=${day}`); expect(response.status()).toBe(200);
  expect((await response.json()).summary).toMatchObject({ salesCount: '2', salesTotal: '2469.00', expensesTotal: '0.20', difference: '2468.80' });
  expect((await (await page.request.get(`/api/sales/${pending.id}`)).json()).sale.state).toBe('PENDIENTE');
  expect((await (await page.request.get(`/api/sales/${confirmed.id}`)).json()).sale.state).toBe('CONFIRMADA');
  await page.screenshot({ path: info.outputPath('resumen-comercial.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('períodos inclusivos, ceros e intervalo invertido sin presentar un error como ausencia de operaciones', async ({ page, credentials }) => {
  await login(page, credentials.password);
  await expense(page, '2024-02-28', '9.00'); await expense(page, '2024-02-29', '0.10'); await expense(page, '2024-03-01', '0.20'); await expense(page, '2024-03-02', '9.00');
  await period(page, '2024-02-29', '2024-03-01'); await values(page, '0', 'ARS 0,00', 'ARS 0,30', 'ARS -0,30');
  await expect(results(page).getByText('Del 29/02/2024 al 01/03/2024, ambos días incluidos.')).toBeVisible();
  await period(page, '2024-03-01', '2024-02-29'); await expect(page.getByRole('alert')).toContainText('Revisá el período');
  await expect(results(page)).toHaveCount(0); await expect(page.getByLabel('Desde', { exact: true })).toHaveValue('2024-03-01');
  expect((await page.request.get('/api/summary?from=2024-03-01&through=2024-02-29')).status()).toBe(400);
  await period(page, '1900-01-01'); await values(page, '0', 'ARS 0,00', 'ARS 0,00', 'ARS 0,00');
  await expect(page.getByText('No hay ventas confirmadas ni gastos vigentes en este período.')).toBeVisible();
});

test('importes persistidos superiores al entero seguro conservan todos sus centavos y signo', async ({ page, credentials }, info) => {
  await login(page, credentials.password); await expense(page, '2024-02-29', '9007199254740993.31');
  await period(page, '2024-02-29'); await values(page, '0', 'ARS 0,00', 'ARS 9.007.199.254.740.993,31', 'ARS -9.007.199.254.740.993,31');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('resumen-importes-exactos.png'), fullPage: true });
});

for (const failure of ['offline', 'server', 'malformed', 'other-period']) test(`fallo ${failure} oculta totales previos y permite una nueva consulta real`, async ({ page, credentials }) => {
  await login(page, credentials.password); await expense(page, '2024-02-29', '0.10');
  await period(page, '2024-02-29'); await values(page, '0', 'ARS 0,00', 'ARS 0,10', 'ARS -0,10');
  await page.route('**/api/summary?*', async route => {
    if (failure === 'offline') await route.abort('failed');
    else if (failure === 'server') await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL_ERROR"}}' });
    else if (failure === 'malformed') await route.fulfill({ status: 200, contentType: 'application/json', body: '{"summary":{}}' });
    else { const response = await route.fetch(); const body = await response.json(); body.summary.from = '2024-02-28'; await route.fulfill({ response, json: body }); }
  });
  await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('No pudimos consultar el resumen'); await expect(results(page)).toHaveCount(0);
  await expect(page.getByText('No hay ventas confirmadas ni gastos vigentes en este período.')).toHaveCount(0);
  await page.unroute('**/api/summary?*'); await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
  await values(page, '0', 'ARS 0,00', 'ARS 0,10', 'ARS -0,10');
});

test('editar fechas durante una lectura lenta descarta la respuesta anterior y exige consultar el nuevo período', async ({ page, credentials }) => {
  await login(page, credentials.password); await expense(page, '2024-02-29', '0.10'); await period(page, '2024-02-29');
  await values(page, '0', 'ARS 0,00', 'ARS 0,10', 'ARS -0,10');
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void; const intercepted = new Promise<void>(resolve => { started = resolve; });
  let finished!: () => void; const delivered = new Promise<void>(resolve => { finished = resolve; });
  await page.route('**/api/summary?*', async route => {
    const response = await route.fetch(); started(); await gate;
    try { await route.fulfill({ response }); } finally { finished(); }
  });
  try {
    await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click(); await intercepted;
    await expect(page.getByText('Consultando resumen…', { exact: true })).toBeVisible(); await expect(results(page)).toHaveCount(0);
    await page.getByLabel('Desde', { exact: true }).fill('1900-01-01'); await page.getByLabel('Hasta', { exact: true }).fill('1900-01-01');
    release(); await delivered; await expect(results(page)).toHaveCount(0);
    await expect(page.getByText('Consultá el período seleccionado para ver sus resultados.')).toBeVisible();
  } finally { release(); await page.unroute('**/api/summary?*'); }
  await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click(); await values(page, '0', 'ARS 0,00', 'ARS 0,00', 'ARS 0,00');
});

test('Cajero no tiene navegación de resumen y la API deniega la consulta directa', async ({ page, credentials }) => {
  await login(page, credentials.password, 'e2e.cajero'); await expect(page.getByRole('link', { name: 'Resumen', exact: true })).toHaveCount(0);
  await expect(results(page)).toHaveCount(0); expect((await page.request.get('/api/summary?from=2024-02-29&through=2024-02-29')).status()).toBe(403);
});

test('sesión vencida oculta el resumen al volver a consultar', async ({ page, credentials }) => {
  await login(page, credentials.password); authData('expire-idle'); await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
  await expect(page.getByText('Volvé a verificar tu acceso al resumen comercial.')).toBeVisible(); await expect(results(page)).toHaveCount(0);
  expect((await page.request.get('/api/summary?from=2024-02-29&through=2024-02-29')).status()).toBe(401);
});

test('T73 Resumen no ofrece bajo stock; Stock conserva la consulta actual independiente del período', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await period(page, '1900-01-01');
  await values(page, '0', 'ARS 0,00', 'ARS 0,00', 'ARS 0,00');
  await expect(page.getByRole('link', { name: 'Consultar bajo stock actual', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Bajo stock actual', exact: true })).toHaveCount(0);
  const review = (await post(page, `stock/products/${productId}/adjustments`, { count: 2, reason: 'Conteo actual de prueba' })).review;
  await post(page, `stock/adjustments/${review.id}/confirm`, { confirmed: true });
  const requests: string[] = []; page.on('request', request => { if (request.url().includes('/api/')) requests.push(`${request.method()} ${request.url()}`); });
  await page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Stock', exact: true }).click();
  await page.getByRole('link', { name: 'Bajo stock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Bajo stock actual', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '2 unidades', exact: true })).toBeVisible();
  expect(requests.some(request => {
    const url = new URL(request.slice(4));
    return request.startsWith('GET ') && url.pathname === '/api/products/low-stock' && url.searchParams.get('q') === '' &&
      url.searchParams.get('limit') === '25' && !url.searchParams.has('from') && !url.searchParams.has('through');
  })).toBe(true); expect(requests.every(url => url.startsWith('GET '))).toBe(true);
  await page.getByRole('link', { name: 'Resumen', exact: true }).click(); await expect(results(page)).toBeVisible();
  await period(page, '1900-01-01'); await values(page, '0', 'ARS 0,00', 'ARS 0,00', 'ARS 0,00');
});
