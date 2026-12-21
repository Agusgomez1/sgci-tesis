import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
import {addProduct} from './e2e/sale-helpers.ts';

export async function fiscalBrowser(directory,product){
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const server=spawn(process.execPath,['--env-file='+join(directory,'backend.env'),'src/server.ts','--fiscal-local'],
    {cwd:join(root,'backend'),env:{...process.env,PGPORT:'55655',PGUSER:'sgci_fiscal_runtime',PGPASSWORD:undefined},
      stdio:['ignore','pipe','pipe'],windowsHide:true});
  const exited=once(server,'exit');
  let browser;
  try{
    await Promise.race([once(server.stdout,'data'),exited.then(()=>{throw Error('Backend fiscal no disponible');})]);
    browser=await chromium.launch({channel:process.env.SGCI_FISCAL_BROWSER,headless:true});
    const context=await browser.newContext({baseURL:'http://127.0.0.1:3497'}),page=await context.newPage();
    page.setDefaultTimeout(10000);
    const credentials=Object.fromEntries((await readFile(join(directory,'accesos.txt'),'utf8')).trim().split('\n').map(l=>l.split(' ')));
    await saleCycles(page,credentials,product,['EFECTIVO']);
  } finally{
    await browser?.close();if(server.exitCode===null && server.signalCode===null){server.kill();await exited;}
  }
}

export async function unifiedBrowser(origin,credentials,product){
  const browser=await chromium.launch({channel:process.env.SGCI_DEMO_BROWSER,headless:true});
  try{
    const page=await (await browser.newContext({baseURL:origin})).newPage();
    page.setDefaultTimeout(15000);
    await saleCycles(page,credentials,product,['EFECTIVO','QR','DEBITO','CREDITO']);
  }finally{await browser.close();}
}
async function saleCycles(page,credentials,product,media){
    await page.goto('/#/ventas/historial');await page.getByLabel('Usuario',{exact:true}).fill('fiscal.admin');
    await page.getByLabel('Contraseña',{exact:true}).fill(credentials['fiscal.admin']);
    await page.getByRole('button',{name:'Ingresar',exact:true}).click();
    for(const medium of media){
    await page.goto('/#/ventas/historial');
    await page.getByRole('button',{name:'Nueva venta',exact:true}).click();
    await addProduct(page,product,'1');
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    await click('Guardar y revisar');await page.getByLabel(/^Acepto este detalle/).check();
    if (media.length > 1) {
      const labels = { EFECTIVO: 'Efectivo', QR: 'Mercado Pago QR simulado', DEBITO: 'Point débito simulado', CREDITO: 'Point crédito simulado · 1 cuota' };
      await page.getByRole('radio', { name: labels[medium], exact: true }).check();
      await click('Iniciar cobro');
    } else await click('Iniciar cobro en efectivo');
    if(medium==='EFECTIVO'){
      await page.getByLabel(/^Declaro que recibí/).check();
      await click('Confirmar recepción del efectivo');
    } else await click('Aprobar pago de demostración');
    await expect(page.locator('.sale-confirmed')).toHaveText('Venta confirmada');
    await expect(page.locator('.ticket-preview')).toContainText('Comprobante no fiscal');
    if(media.length>1){await click('Imprimir ticket');await expect(page.locator('.sale-ticket-sheet')).toContainText('Datos y pago sintéticos');await click('Cerrar ticket');}
    await page.getByLabel('Condición de ensayo').selectOption('RI');
    await click('Solicitar factura simulada');
    await expect(page.getByText(/^Factura A · Ensayo .*AUTORIZADO$/)).toBeVisible();
    await page.getByText(/^Factura A · Ensayo .*AUTORIZADO$/).click();
    await expect(page.getByText(/1 × [^()]+ \(F-(?:CENT|121)\)/)).toBeVisible();
    const id=page.url().split('/').at(-1);
    const day=(await (await page.request.get('/api/sales/'+id)).json()).sale.confirmedAt;
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date(day));
    const summary=async()=> (await (await page.request.get('/api/summary?from='+date+'&through='+date)).json()).summary;
    const before=await summary();
    await click('Registrar devolución');await page.getByLabel('Fecha de devolución',{exact:true}).fill(date);
    await page.getByLabel('Motivo de devolución',{exact:true}).fill('Regularización total sintética por el medio original');
    if(medium!=='EFECTIVO') await page.getByLabel('Justificación si no hay constancia').fill('Ensayo sin constancia monetaria real');
    await page.getByLabel(/^Declaro que el total de/).check();await click('Registrar devolución realizada');
    await click('Solicitar NC total simulada');
    await expect(page.getByText(/^Nota de crédito A · Ensayo .*AUTORIZADO$/)).toBeVisible();
    assert.deepEqual(await summary(),before);
    await page.getByLabel(/^Confirmo el cierre y la restitución/).check();await click('Anular venta de ensayo');
    await expect(page.getByText(/^Venta anulada y stock restituido/)).toBeVisible();
    await page.reload();await expect(page.getByText(/^Venta anulada y stock restituido/)).toBeVisible();
    assert.equal(BigInt((await summary()).salesCount),BigInt(before.salesCount)-1n);
    await page.goto('/#/stock/'+product);
    for(const type of ['VENTA','ANULACION']){
      const row=page.getByRole('row').filter({has:page.getByText(type,{exact:true})}).filter({hasText:id});
      await expect(row).toHaveCount(1);
      await expect(row.locator('td').nth(3)).toHaveText(type==='VENTA'?'-1':'+1');
      await expect(row).toContainText('fiscal.admin');
    }
    console.log('Stock Web: VENTA -1 y ANULACION +1 con el mismo origen y responsable');
    console.log('Web verificada:',medium,'factura A, devolución registrada, NC A, cierre, resumen e historia tras recarga');
    }
}
