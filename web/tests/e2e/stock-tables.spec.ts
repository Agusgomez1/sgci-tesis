import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';
import { todayInBuenosAires } from '../../src/api/stock.ts';
const id='00000000-0000-0000-0000-000000000001';const other='00000000-0000-0000-0000-000000000002';
const region=(page:Page)=>page.getByRole('region',{name:'Historial de movimientos',exact:true});
const query=(page:Page)=>region(page).getByLabel('Buscar en esta tabla',{exact:true});
const size=(page:Page)=>region(page).getByLabel('Registros por página',{exact:true});
async function open(page:Page,password:string) {
  await page.goto(`/#/stock/${id}`);
  await submitLogin(page, 'e2e.admin', password);
  await expect(page.getByText('Mostrando 1–25 de 251 resultados',{exact:true})).toBeVisible();
}
test.beforeEach(async({backend})=>{void backend;authData('products');authData('stock-tables');});
test('T80 texto histórico, tamaños y regreso desde ajuste conservan consulta y página',async({page,credentials},info)=>{
  await open(page,credentials.password);await expect(size(page)).toHaveValue('25');
  await query(page).fill('CAFE');await expect(page.getByText('Mostrando 1–25 de 125 resultados',{exact:true})).toBeVisible();
  for(const limit of [10,25,50,100]) {
    await size(page).selectOption(String(limit));await expect(region(page).locator('tbody tr')).toHaveCount(limit);
    await expect(region(page).getByRole('button',{name:'Primera página',exact:true})).toBeDisabled();
    await region(page).getByRole('button',{name:'Siguiente página',exact:true}).click();
    await expect(page.getByText(`Mostrando ${limit+1}–${Math.min(2*limit,125)} de 125 resultados`,{exact:true})).toBeVisible();
  }
  await expect(region(page).locator('tbody tr')).toHaveCount(25);
  await expect(region(page).getByRole('button',{name:'Siguiente página',exact:true})).toBeDisabled();
  await region(page).getByRole('link',{name:'Ver ajuste de origen',exact:true}).first().click();
  await expect(page.getByText(/Ajuste confirmado/)).toBeVisible();await expect(page.getByText('Administrador de prueba (e2e.admin)',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Volver al producto',exact:true}).click();
  await expect(query(page)).toHaveValue('CAFE');await expect(size(page)).toHaveValue('100');
  await expect(page.getByText('Mostrando 101–125 de 125 resultados',{exact:true})).toBeVisible();
  await expect(region(page).getByRole('cell',{name:/Café contado 025/})).toBeVisible();
  await page.screenshot({path:info.outputPath('historial-filtrado.png'),fullPage:true});
});
test('T80 fechas visibles, tipo y responsable se combinan; borrar conserva período y tamaño',async({page,credentials})=>{
  await open(page,credentials.password);
  for(const [term,total] of [['jose nandu',125],['e2e.cajero',125],['e2e.admin',126],['VENTA',125],['Responsable actual',0],['e2e.nueva',0],['1.25',0]] as const) {
    await query(page).fill(term);await expect(page.getByText(`Mostrando ${total?'1–25':'0–0'} de ${total} resultados`,{exact:true})).toBeVisible();
  }
  await query(page).fill('ajus');await size(page).selectOption('10');
  await expect(page.getByText('Mostrando 1–10 de 126 resultados',{exact:true})).toBeVisible();
  await region(page).getByRole('button',{name:'Siguiente página',exact:true}).click();
  await expect(page.getByText('Mostrando 11–20 de 126 resultados',{exact:true})).toBeVisible();
  await region(page).getByLabel('Desde',{exact:true}).fill('1999-01-01');await region(page).getByLabel('Hasta',{exact:true}).fill('1999-12-31');
  await expect(page.getByText('Mostrando 0–0 de 0 resultados',{exact:true})).toBeVisible();
  await region(page).getByRole('button',{name:'Borrar búsqueda',exact:true}).click();
  await expect(size(page)).toHaveValue('10');await expect(region(page).getByLabel('Hasta',{exact:true})).toHaveValue('1999-12-31');
  await region(page).getByLabel('Hasta',{exact:true}).fill(todayInBuenosAires());
  await expect(page.getByText('Mostrando 1–10 de 251 resultados',{exact:true})).toBeVisible();
  await region(page).getByLabel('Desde',{exact:true}).fill('');await expect(region(page).getByRole('alert')).toContainText('Ingresá fechas válidas');
  await expect(region(page).getByRole('table')).toHaveCount(0);await expect(region(page).getByText(/^Mostrando /)).toHaveCount(0);
});
test('T80 respuestas demoradas, fallo y producto distinto no mezclan movimientos',async({page,credentials})=>{
  await open(page,credentials.password);let release!:()=>void;let arrived=false;const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(`**/api/stock/products/${id}/movements?*`,async route=>{
    if(new URL(route.request().url()).searchParams.get('q')!=='cafe')return route.continue();
    const response=await route.fetch();arrived=true;await gate;await route.fulfill({response}).catch(()=>{});
  });
  await query(page).fill('cafe');await expect.poll(()=>arrived).toBe(true);await expect(region(page).getByRole('table')).toHaveCount(0);
  await query(page).fill('venta');await expect(page.getByText('Mostrando 1–25 de 125 resultados',{exact:true})).toBeVisible();
  release();await page.unrouteAll({behavior:'wait'});await expect(region(page).getByRole('link',{name:'Ver ajuste de origen',exact:true})).toHaveCount(0);
  await page.route(`**/api/stock/products/${id}/movements?*`,route=>route.abort('failed'));await query(page).fill('ajuste');
  await expect(region(page).getByRole('alert')).toContainText('No pudimos consultar');await expect(region(page).getByRole('table')).toHaveCount(0);
  await page.unrouteAll();await region(page).getByRole('button',{name:'Consultar movimientos',exact:true}).click();
  await expect(page.getByText('Mostrando 1–25 de 126 resultados',{exact:true})).toBeVisible();
  await size(page).selectOption('50');await expect(region(page).locator('tbody tr')).toHaveCount(50);
  await page.evaluate(otherId=>{location.hash=`#/stock/${otherId}`;},other);
  await expect(query(page)).toHaveValue('');await expect(size(page)).toHaveValue('25');
  await expect(page.getByText('Mostrando 1–1 de 1 resultados',{exact:true})).toBeVisible();await expect(region(page).getByRole('cell',{name:/Otro producto/})).toBeVisible();
  await page.evaluate(productId=>{location.hash=`#/stock/${productId}`;},id);
  await expect(query(page)).toHaveValue('ajuste');await expect(size(page)).toHaveValue('50');
  await expect(page.getByText('Mostrando 1–50 de 126 resultados',{exact:true})).toBeVisible();
});
test('T80 respuesta de otro producto se descarta; tabla angosta se desplaza por teclado',async({page,credentials},info)=>{
  await open(page,credentials.password);let release!:()=>void;let arrived=false;const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(`**/api/stock/products/${id}/movements?*`,async route=>{const response=await route.fetch();arrived=true;await gate;await route.fulfill({response}).catch(()=>{});});
  await query(page).fill('cafe');await expect.poll(()=>arrived).toBe(true);
  await page.evaluate(otherId=>{location.hash=`#/stock/${otherId}`;},other);
  await expect(page.getByText('Mostrando 1–1 de 1 resultados',{exact:true})).toBeVisible();
  release();await page.unrouteAll({behavior:'wait'});await expect(region(page).locator('tbody tr')).toHaveCount(1);
  await page.setViewportSize({width:390,height:844});const scroll=region(page).getByRole('region',{name:'Filas de movimientos',exact:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await scroll.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);await scroll.focus();await page.keyboard.press('ArrowRight');
  await expect.poll(()=>scroll.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
  await page.screenshot({path:info.outputPath('historial-angosto.png'),fullPage:true});
});

test('B1 recorrido global, producto inactivo, filtros y acceso desde el ajuste', {tag:'@ci'}, async ({page,credentials},info)=>{
  await open(page,credentials.password);
  await page.getByRole('link',{name:'Ver este producto en el historial global'}).click();
  await expect(page.getByText(/Producto seleccionado: ACT-01/)).toBeVisible();
  await expect(page.getByText('Mostrando 1–25 de 251 resultados')).toBeVisible();
  await page.getByRole('link',{name:'Quitar filtro de producto'}).click();
  await expect(page.getByText('Mostrando 1–25 de 252 resultados')).toBeVisible();
  await expect(region(page).getByText('INA-01').first()).toBeVisible();
  await region(page).getByRole('button',{name:'Siguiente página'}).click();
  await expect(page.getByText('Mostrando 26–50 de 252 resultados')).toBeVisible();
  await query(page).fill('activo');
  await region(page).getByLabel('Tipo de movimiento').selectOption('VENTA');
  await region(page).getByLabel('Responsable',{exact:true}).fill('jose nandu');
  await expect(page.getByText('Mostrando 1–25 de 125 resultados')).toBeVisible();
  await expect(region(page).getByText('VENTA',{exact:true})).toHaveCount(25);
  await page.screenshot({path:info.outputPath('movimientos-globales.png'),fullPage:true});
  await query(page).fill('INA-01');
  await expect(page.getByText('No hay movimientos para estos filtros.')).toBeVisible();
});

test('B1 páginas globales de una venta con 101 productos simultáneos sin pérdidas ni duplicados', { tag: '@ci' }, async ({ page, credentials }) => {
  await open(page, credentials.password);
  const { id: saleId } = JSON.parse(authData('sale-lines')) as { id: string };
  const url = `/api/sales/${saleId}`;
  const headers = { Origin: 'http://127.0.0.1:5179' };
  const { sale } = await (await page.request.get(url)).json();
  const start = await page.request.post(url + '/cash-payment', { headers, data: { revisionId: sale.revisionId, accepted: true } });
  expect(start.ok()).toBe(true);
  const paymentId = (await start.json()).sale.payment.id;
  const receipt = await page.request.post(url + '/cash-payment/receive', { headers, data: { paymentId, received: true } });
  expect((await receipt.json()).sale.state).toBe('CONFIRMADA');

  await page.getByRole('link', { name: 'Historial de movimientos', exact: true }).click();
  // Both histories expose the same search field during hash navigation.
  await expect(region(page).getByText('Mostrando 1–25 de 353 resultados', { exact: true })).toBeVisible();
  await query(page).fill('L-');
  const next = region(page).getByRole('button', { name: 'Siguiente página' });
  const codes: string[] = [];
  for (const start of [1, 26, 51, 76, 101]) {
    if (start > 1) await next.click();
    const end = Math.min(start + 24, 101);
    await expect(region(page).getByText(`Mostrando ${start}–${end} de 101 resultados`, { exact: true })).toBeVisible();
    await expect(query(page)).toHaveValue('L-');
    const links = region(page).getByRole('link', { name: /^Filtrar por L-/ });
    await expect(links).toHaveCount(end - start + 1);
    codes.push(...await links.allTextContents());
  }
  await expect(next).toBeDisabled();
  expect(codes.sort()).toEqual(Array.from({ length: 101 }, (_, i) => 'L-' + String(i + 1).padStart(3, '0')));
});
