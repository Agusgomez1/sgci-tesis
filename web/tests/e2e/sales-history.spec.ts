import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';
const productId = '00000000-0000-0000-0000-000000000001';
const headers = { Origin: 'http://127.0.0.1:5179' };
async function login(page: Page, password: string, username = 'e2e.admin') {
  await page.goto('/#/ventas/historial');
  await submitLogin(page, username, password);
  await expect(page.getByRole('button', { name: 'Consultar ventas', exact: true })).toBeEnabled();
}
async function create(page: Page) {
  const response = await page.request.post('/api/sales', { headers, data: { id: randomUUID(), items: [{ productId, quantity: 1 }] } });
  expect(response.status()).toBe(201); return (await response.json()).sale;
}
const count = (page: Page, text: string) => expect(page.getByText(`Mostrando ${text}`, { exact: true })).toBeVisible();
test.beforeEach(async ({ backend }) => { void backend; });
for (const username of ['e2e.admin','e2e.cajero']) test(`T69 tamaños, últimas páginas y filtros por teclado: ${username}`, async ({ page, credentials }) => {
  authData('products'); authData('sales-pages'); await login(page, credentials.password, username);
  await count(page,'1–100 de 101');
  const routes = () => page.locator('tbody a').evaluateAll(links => links.map(link => link.getAttribute('href') ?? ''));
  await expect(page.locator('tbody a').first()).toHaveText('Ver venta');
  for (const size of [10,25,50,100]) {
    const sizeInput = page.getByLabel('Registros por página'); await sizeInput.focus();
    await page.keyboard.press('Home'); for (let i=0;i<[10,25,50,100].indexOf(size);i++) await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await count(page,`1–${size} de 101`); expect(await page.locator('tbody tr').count()).toBe(size);
    const ids = await routes();
    for (let start=size+1;start<=101;start+=size) {
      await page.getByRole('button',{name:'Siguiente página',exact:true}).press('Enter');
      await count(page,`${start}–${Math.min(start+size-1,101)} de 101`); ids.push(...await routes());
    }
    expect(ids).toHaveLength(101);
    expect(ids.every(href => /^#\/ventas\/[0-9a-f-]{36}$/i.test(href))).toBe(true);
    expect(new Set(ids).size).toBe(101); await expect(page.getByRole('button',{name:'Siguiente página',exact:true})).toBeDisabled();
  }
  await page.getByLabel('Estado',{exact:true}).selectOption('CONFIRMADA'); await page.getByRole('button',{name:'Consultar ventas'}).press('Enter');
  await count(page,'0–0 de 0'); await expect(page.getByRole('button',{name:'Primera página',exact:true})).toBeDisabled();
});
test('T69 bordes de cantidad se reflejan en el contador de cada tamaño', async ({ page, credentials }) => {
  authData('products'); await login(page, credentials.password); await count(page,'0–0 de 0'); let created = 0;
  for (const n of [10,11,25,50,100,101]) {
    while (created<n) { await create(page); created++; }
    for (const limit of [10,25,50,100]) {
      await page.getByLabel('Registros por página').selectOption(String(limit));
      await page.getByRole('button',{name:'Consultar ventas'}).click(); await count(page,`1–${Math.min(n,limit)} de ${n}`);
      await expect(page.locator('tbody tr')).toHaveCount(Math.min(n,limit));
    }
  }
});
test('T69 resumen histórico, estados separados, error y alta concurrente', async ({ page, credentials }, info) => {
  authData('products'); authData('sales-pages'); const large = JSON.parse(authData('sale-lines')) as { id: string };
  await login(page, credentials.password);
  const longName = 'Nombre histórico largo con acentos y espacios '.repeat(2).trim();
  const details = await page.request.post(`/api/products/${productId}/details`, { headers, data: { code:'ACT-01',name:longName,description:'',price:'1.25',minimumStock:0 } }); expect(details.ok()).toBe(true);
  const sale = await create(page);
  const start = await page.request.post(`/api/sales/${sale.id}/cash-payment`, { headers,data:{revisionId:sale.revisionId,accepted:true} }); expect(start.ok()).toBe(true);
  authData('cash-approved-only'); await page.getByRole('button',{name:'Consultar ventas'}).click();
  const row = page.getByRole('row').filter({has:page.getByRole('link',{name:`Ver venta ${sale.id}`})});
  await expect(row.locator('.sale-state-pendiente')).toHaveText('PENDIENTE'); await expect(row.locator('.payment-state-aprobado')).toHaveText('APROBADO');
  await expect(row.getByText('Venta aún pendiente')).toBeVisible(); await expect(row.locator('li')).toHaveText([`1 × ${longName}`]);
  const largeRow = page.getByRole('row').filter({has:page.getByRole('link',{name:`Ver venta ${large.id}`})});
  await expect(largeRow.locator('li')).toHaveCount(3); await expect(largeRow.getByText('y 98 renglones más')).toBeVisible();
  const renamed = await page.request.post(`/api/products/${productId}/details`, {headers,data:{code:'ACT-01',name:'Nombre nuevo',description:'',price:'1.25',minimumStock:0}}); expect(renamed.ok()).toBe(true);
  await page.getByRole('button',{name:'Consultar ventas'}).click(); await expect(row.locator('li')).toHaveText([`1 × ${longName}`]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('historial-estados-resumen.png'),fullPage:true});
  await page.getByLabel('Registros por página').selectOption('10'); await count(page,'1–10 de 103');
  await create(page); await page.getByRole('button',{name:'Siguiente página',exact:true}).click(); await count(page,'12–21 de 104');
  await page.route('**/api/sales?*',route=>route.abort('failed')); await page.getByRole('button',{name:'Consultar ventas'}).click();
  await expect(page.getByText(/^No pudimos consultar/)).toBeVisible(); await expect(page.getByText(/^Mostrando/)).toHaveCount(0);
  await page.unrouteAll(); await page.getByRole('button',{name:'Consultar ventas'}).click(); await count(page,'1–10 de 104');
  await largeRow.getByRole('link').click(); await expect(page.getByText('100 de 101 renglones consultados.')).toBeVisible();
});
