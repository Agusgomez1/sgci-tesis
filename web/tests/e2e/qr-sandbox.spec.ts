import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../../backend/src/app.ts';
import { AuthService } from '../../../backend/src/auth/service.ts';
import { readAuthConfig } from '../../../backend/src/auth/config.ts';
import { createDatabasePool } from '../../../backend/src/db/pool.ts';
import { readDatabaseConfig } from '../../../backend/src/db/config.ts';
import { createQrSales } from '../../../backend/src/payments/qr-sales.ts';
import { qrOrdersTransport } from '../../../backend/src/payments/qr-sandbox.ts';
import { grantLocalPayments, installQrTestGrant } from '../../../backend/tests/fixtures/local-payments.ts';
import { test, expect, authData } from './fixtures.ts';

// Only the provider transport is replaced. The browser, sessions, HTTP routes,
// database, occupancy, polling, stock and ticket are the actual application.
test('Web QR híbrido: una orden, QR tras recarga, aprobación por GET y ticket', { tag: '@ci' }, async ({page,backend,credentials}) => {
  void backend;
  authData('products');
  await page.goto('/#/ventas/historial');
  await page.getByLabel('Usuario',{exact:true}).fill('e2e.admin');
  await page.getByLabel('Contraseña',{exact:true}).fill(credentials.password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Ventas',exact:true})).toBeVisible();
  const id = crypto.randomUUID();
  const config = readDatabaseConfig(process.env);
  const owner = createDatabasePool({...config,user:process.env.SGCI_E2E_DB_USER!,password:process.env.SGCI_E2E_DB_PASSWORD!});
  const app = createDatabasePool(config);
  let posts = 0, gets = 0;
  let now = Date.now();
  try {
    await grantLocalPayments(owner, config.user);
    const product = crypto.randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'QR ficticio','',83.75,0,4)",[product]);
    const created = await page.request.post('/api/sales',{headers:{Origin:'http://127.0.0.1:5179'},data:{id,items:[{productId:product,quantity:2}]}});
    expect(created.status()).toBe(201);
    const auth = new AuthService(app,readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:'http://127.0.0.1:5179'}));
    const resource = {channel:'QR' as const,environment:'test' as const,accountId:'120',applicationId:'140',resourceId:'BOX'};
    const timestamp = new Date(now).toISOString();
    const order = {type:'qr',id:'ORDbrowser',user_id:120,integration_data:{application_id:140},external_reference:id,
      country_code:'ARG',currency:'ARS',created_date:timestamp,total_amount:'167.50',expiration_time:'PT15M',
      config:{qr:{mode:'hybrid',external_pos_id:'BOX'}}};
    const grant = {accountId:resource.accountId, applicationId:resource.applicationId, resourceId:resource.resourceId, campaignId:crypto.randomUUID(),maxOrders:2,maxTotalAmount:'500.00',authorizedFrom:timestamp,authorizedUntil:new Date(now+60000).toISOString()};
    await installQrTestGrant(owner,config.user,grant);
    const qr = await createQrSales(auth,{resource,grant,transport:qrOrdersTransport(app,grant,async q=>{
      if(q.method==='POST'){
        expect(q.path).toBe('/v1/orders');
        posts++;
        return {authenticated:true,status:201,body:{...order,status:'created',status_detail:'created',
          transactions:{payments:[{id:'PAYbrowser',amount:'167.50',status:'created',status_detail:'ready_to_process'}]},
          type_response:{qr_data:'000201SyntheticBrowserOrder'}}};
      }
      gets++;
      return {authenticated:true,status:200,body:{...order,status:'processed',status_detail:'accredited',
        transactions:{payments:[{id:'PAYbrowser',amount:'167.50',paid_amount:'167.50',status:'processed',status_detail:'accredited',
          payment_method:{id:'account_money',type:'account_money'}}]}}};
    })},()=>now);
    const listener=createApp(qr.router).listen(0,'127.0.0.1');
    await once(listener,'listening');
    try {
      const origin='http://127.0.0.1:'+(listener.address() as AddressInfo).port;
      await page.route(new RegExp('/api/sales/'+id+'/qr(?:/[^?]+)?$'),async route=>{
        const cookie=(await page.context().cookies()).map(c=>c.name+'='+c.value).join('; ');
        const result=await route.fetch({url:origin+new URL(route.request().url()).pathname,
          headers:{...route.request().headers(),Cookie:cookie,Origin:'http://127.0.0.1:5179'}});
        await route.fulfill({response:result});
      });
      await page.goto('/#/ventas/'+id);
      const start=page.getByRole('button',{name:'Iniciar cobro QR de prueba'});
      await expect(start).toBeVisible();
      await expect(start).toBeDisabled();
      await page.getByLabel(/^Acepto este detalle/).check();
      await start.click();
      await expect(page.locator('svg').filter({has:page.locator('title',{hasText:'QR dinámico'})})).toBeVisible();
      await page.reload();
      await expect(page.getByText(/El cartel fijo de la caja corresponde/)).toBeVisible();
      expect(posts).toBe(1);expect(gets).toBe(0);
      now+=2100;
      expect((await qr.tick())[0]?.status).toBe('VERIFIED');
      await expect(page.getByRole('button',{name:'Imprimir ticket',exact:true})).toBeVisible();
      expect(gets).toBe(1);expect(posts).toBe(1);
      expect((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[product])).rows[0].stock).toBe(2);
    } finally { await new Promise<void>(resolve=>listener.close(()=>resolve())); }
  } finally { await Promise.all([owner.end(),app.end()]); }
});
