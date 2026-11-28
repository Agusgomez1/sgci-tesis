import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';
import { displayPrice } from '../../src/api/products.ts';
const headers = { Origin: 'http://127.0.0.1:5179' };
const productId = '00000000-0000-0000-0000-000000000001';
async function login(page: Page,password: string,username='e2e.admin') {
  await page.goto('/#/ventas/historial'); await page.getByLabel('Usuario',{exact:true}).fill(username);
  await page.getByLabel('Contraseña',{exact:true}).fill(password); await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await expect(page.getByRole('button',{name:'Consultar ventas'})).toBeEnabled();
}
async function post(page:Page,path:string,data:unknown) {
  const result=await page.request.post('/api/'+path,{headers,data}); expect(result.ok(),await result.text()).toBe(true); return result.json();
}
async function get(page:Page,id:string) {return (await (await page.request.get('/api/sales/'+id)).json()).sale;}
async function confirm(page:Page,id?:string) {
  const prepared=id?await get(page,id):(await post(page,'sales',{id:randomUUID(),items:[{productId,quantity:1}]})).sale;
  const payment=(await post(page,`sales/${prepared.id}/cash-payment`,{revisionId:prepared.revisionId,accepted:true})).sale;
  const sale=(await post(page,`sales/${prepared.id}/cash-payment/receive`,{paymentId:payment.payment.id,received:true})).sale;
  expect(sale.state).toBe('CONFIRMADA'); return sale;
}
async function open(page:Page,id:string) {
  await page.goto('/#/ventas/'+id); await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Vista del ticket'})).toBeVisible();
}
test.beforeEach(async({backend})=>{void backend;});
for(const username of ['e2e.admin','e2e.cajero']) test(`T71 ticket propio, repetición y fallo de impresión sin efectos: ${username}`,async({page,credentials})=>{
  authData('products'); await login(page,credentials.password,username); const sale=await confirm(page);
  const before=await get(page,sale.id); const stockBefore=await (await page.request.get('/api/products/'+productId)).json(); let writes=0;
  page.on('request',r=>{if(r.method()==='POST') writes++;}); await open(page,sale.id);
  const ticket=page.getByRole('article',{name:'Ticket comercial no fiscal'});
  await expect(ticket.getByText('Comprobante no fiscal',{exact:true})).toBeVisible(); await expect(ticket.getByText('Total: ARS 1.234,50',{exact:true})).toBeVisible();
  await expect(ticket.getByText(/Obligación fiscal: PENDIENTE/)).toBeVisible(); await expect(ticket.locator('tbody tr')).toHaveCount(1);
  await page.evaluate(()=>{document.body.dataset.printCalls='0';window.print=()=>{document.body.dataset.printCalls=String(Number(document.body.dataset.printCalls)+1);window.dispatchEvent(new Event('afterprint'));};});
  await page.getByRole('button',{name:'Abrir impresión'}).click(); await page.getByRole('button',{name:'Abrir impresión'}).click();
  expect(await page.locator('body').getAttribute('data-print-calls')).toBe('2');
  await page.evaluate(()=>{window.print=()=>{throw new Error('Unavailable');};}); await page.getByRole('button',{name:'Abrir impresión'}).click();
  await expect(page.getByText(/^No se pudo abrir la impresión/)).toBeVisible(); await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toBeFocused();
  await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click(); await expect(ticket).toBeVisible(); await page.getByRole('button',{name:'Cerrar ticket'}).click();
  expect(await get(page,sale.id)).toEqual(before); expect(await (await page.request.get('/api/products/'+productId)).json()).toEqual(stockBefore); expect(writes).toBe(0);
  await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click(); await expect(ticket).toBeVisible();
  await page.goto('/#/ventas/historial'); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('body')).not.toHaveClass(/ticket-open/);
  await page.emulateMedia({media:'print'}); await expect(page.getByRole('heading',{name:'Ventas',exact:true})).toBeVisible();
});
test('T71 101 renglones históricos, centavos y PDF de 80 mm para venta ajena',async({page,browser,credentials},info)=>{
  authData('products');const large=JSON.parse(authData('sale-lines')) as {id:string};await login(page,credentials.password);
  const lastId='10000000-0000-0000-0000-000000000101'; const longName='Producto final con nombre histórico extenso y caracteres á & < > '.repeat(2).slice(0,120);
  await post(page,`products/${lastId}/details`,{code:'L-101',name:longName,description:'',price:'2.37',minimumStock:0});
  await post(page,`sales/${large.id}/review`,{expectedRevisionId:(await get(page,large.id)).revisionId}); const sale=await confirm(page,large.id);
  await post(page,`products/${lastId}/details`,{code:'CAMBIO',name:'Nombre posterior',description:'',price:'99.99',minimumStock:0});
  await post(page,`products/${lastId}/activation`,{active:false});
  const context=await browser.newContext({baseURL:'http://127.0.0.1:5179'});
  try {
    const other=await context.newPage();await login(other,credentials.password,'e2e.cajero');let queries=0;
    other.on('request',r=>{if(r.url().includes(`/api/sales/${sale.id}?after=`)) queries++;});await open(other,sale.id);
    const ticket=other.getByRole('article',{name:'Ticket comercial no fiscal'});await expect(ticket.locator('tbody tr')).toHaveCount(101);expect(queries).toBe(1);
    await expect(ticket.locator('tbody tr').last()).toContainText(longName);await expect(ticket.locator('tbody tr').last()).toContainText('ARS 2,37');
    await expect(ticket.getByText('Total: ARS 127,37',{exact:true})).toBeVisible();await expect(ticket.getByText('Nombre posterior',{exact:true})).toHaveCount(0);
    const first=await get(other,sale.id);const last=(await (await other.request.get(`/api/sales/${sale.id}?after=${first.next}&revisionId=${first.revisionId}`)).json()).sale;
    expect([...first.items,...last.items].length).toBe(101);expect(last.total).toBe('127.37');
    const rows=await ticket.locator('tbody tr').allTextContents();
    for (const [index,line] of [...first.items,...last.items].entries()) {
      expect(rows[index]).toContain(line.code+' · '+line.name); expect(rows[index]).toContain(line.quantity+' × '+displayPrice(line.unitPrice)); expect(rows[index]).toContain(displayPrice(line.subtotal));
    }
    await other.emulateMedia({media:'print'});await expect(other.getByRole('button',{name:'Abrir impresión'})).toBeHidden();
    expect(await other.locator('html').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
    expect(await ticket.locator('.ticket-total').evaluate(el=>getComputedStyle(el).color)).toBe('rgb(0, 0, 0)');
    expect(await ticket.evaluate(el=>el.scrollWidth<=Math.ceil(el.getBoundingClientRect().width))).toBe(true);
    await other.pdf({path:info.outputPath('ticket-80mm.pdf'),width:'80mm',height:'200mm',printBackground:true,displayHeaderFooter:false});
    await ticket.screenshot({path:info.outputPath('ticket-completo.png')});
    expect((await get(other,sale.id)).total).toBe(sale.total);
  } finally {await context.close();}
});
test('T71 fallo en segunda página no imprime parcial y permite reintentar',async({page,credentials})=>{
  authData('products');const large=JSON.parse(authData('sale-lines')) as {id:string};await login(page,credentials.password);await confirm(page,large.id);
  await page.goto('/#/ventas/'+large.id);
  for (const status of [503,409]) {
    await page.route(`**/api/sales/${large.id}?*`,route=>route.fulfill({status,contentType:'application/json',body:'{}'}));
    await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click();await expect(page.getByText(/^No pudimos preparar el ticket completo/)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByText('100 de 101 renglones consultados.')).toBeVisible();await page.unrouteAll();
  }
  await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click();await expect(page.getByRole('dialog').locator('tbody tr')).toHaveCount(101);
});
test('T71 estados no confirmados y sesión revocada no ofrecen un ticket confirmado',async({page,credentials})=>{
  authData('products');await login(page,credentials.password);const sale=(await post(page,'sales',{id:randomUUID(),items:[{productId,quantity:1}]})).sale;
  await page.goto('/#/ventas/'+sale.id);await expect(page.getByRole('heading',{name:'Detalle de venta'})).toBeVisible();await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toHaveCount(0);
  await post(page,`sales/${sale.id}/cancel`,{revisionId:sale.revisionId,paymentId:null,confirmed:true,noCashReceived:true});await page.reload();
  await expect(page.getByText(/^Venta cancelada/)).toBeVisible();await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toHaveCount(0);
  const confirmed=await confirm(page);await page.goto('/#/ventas/'+confirmed.id);await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toBeVisible();
  authData('expire-idle');await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toHaveCount(0);
});
test('T71 lectura demorada no abre el ticket en otra venta',async({page,credentials})=>{
  authData('products');await login(page,credentials.password);const sale=await confirm(page);await page.goto('/#/ventas/'+sale.id);
  await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toBeVisible();let release!:()=>void;let arrived=false;const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(`**/api/sales/${sale.id}`,async route=>{const response=await route.fetch();arrived=true;await gate;await route.fulfill({response}).catch(()=>{});});
  await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click();await expect.poll(()=>arrived).toBe(true);
  await page.getByRole('link',{name:'Historial de ventas',exact:true}).click();release();await page.unrouteAll({behavior:'wait'});
  await expect(page.getByRole('heading',{name:'Historial de ventas',exact:true})).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0);
});
