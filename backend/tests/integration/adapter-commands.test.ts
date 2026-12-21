import { PaymentPolling } from '../../src/payments/polling.ts';
import { qrOrdersTransport } from '../../src/payments/qr-sandbox.ts';
import { createQrSales } from '../../src/payments/qr-sales.ts';
import { createApp } from '../../src/app.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import { Router } from 'express';
import type { AddressInfo } from 'node:net';
import { finishQueryBudget } from '../../src/payments/query-budget.ts';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { SaleService } from '../../src/sales/service.ts';
import { SaleResolutionService } from '../../src/sales/resolution.ts';
import { CashService } from '../../src/sales/cash.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { paymentLabel, monitoringLabel } from '../../src/shared/payments.ts';
import { ExternalPaymentService } from '../../src/sales/external.ts';
import { openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { OrdersProvider } from '../../src/payments/orders-provider.ts';
import { PaymentCommands } from '../../src/payments/commands.ts';
import type { OrdersRequest, OrdersResponse } from '../../src/payments/orders-provider.ts';
import { grantLocalPayments, installQrTestGrant } from '../fixtures/local-payments.ts';
import { response } from '../fixtures/orders.ts';

test('local adapter commands: durable identity, recovery and cancellation using isolated PostgreSQL', async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const owner = createDatabasePool(config), role = process.env.SGCI_TEST_APP_USER!;
  const appConfig = { ...config, user: role, password: process.env.SGCI_TEST_APP_PASSWORD! };
  const app = createDatabasePool(appConfig);
  t.after(async () => { await app.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE'); await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', '"' + role + '"'));
  await grantLocalPayments(owner, role);
  await createInitialAdministrator(owner, 'local.adapters', 'Local ficticio', 'Contraseña sintética para pruebas aisladas');
  const auth = new AuthService(app, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: 'http://localhost:5173' }));
  const { principal } = await auth.login('local.adapters', 'Contraseña sintética para pruebas aisladas', '192.0.2.1', 'WEB');
  const scope = await openLocalPaymentScope(app), core = new ExternalPaymentService(app, scope), sales = new SaleService(app);
  let now = Date.now();
  const commands = () => { now += 1100; return new PaymentCommands(app, scope, () => now); };
  const fixture = async (channel: 'POINT' | 'QR' = 'QR', instrument: 'DEBITO' | 'CREDITO' = 'DEBITO') => {
    const product = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Ficticio','',100,0,2)", [product]);
    const sale = await sales.create(principal, { id: randomUUID(), items: [{ productId: product, quantity: 1 }] });
    const resource = { channel, environment: 'test' as const, accountId: '123', applicationId: '456', resourceId: randomUUID() };
    const id = await core.prepare(principal, sale.id, { revisionId: sale.revisionId, accepted: true, instrument: channel === 'QR' ? null : instrument }, resource);
    const calls: OrdersRequest[] = []; let reply: (q: OrdersRequest) => Promise<OrdersResponse>;
    const provider = new OrdersProvider(app, scope, resource, { send: async q => { calls.push(q); return reply(q); } }, () => now);
    const o = await core.operation(id, provider), b = response(o); b.id = 'ORD' + id; b.created_date = new Date(now).toISOString();
    reply = async q => ({ authenticated: true, status: q.method === 'GET' ? 200 : 201, body: b });
    return { id, sale, product, provider, b, calls, set: (r: typeof reply) => { reply = r; } };
  };
  await t.test('two cashiers share one campaign across restarts: exact sale totals, exclusive box, count and amount limits', async () => {
    const product = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'QR','',100,0,2)", [product]);
    const sale = await sales.create(principal, { id: randomUUID(), items: [{productId:product,quantity:1}] });
    const resource = { channel:'QR' as const, environment:'test' as const, accountId:'987', applicationId:'654', resourceId:'TESTBOX' };
    let posts = 0, gets = 0;
    let original: ReturnType<typeof response>;
    const sandbox = { resource, grant: { accountId:resource.accountId, applicationId:resource.applicationId, resourceId:resource.resourceId, campaignId:randomUUID(), maxOrders:2, maxTotalAmount:'300.00',
      authorizedFrom:new Date(now-1000).toISOString(),authorizedUntil:new Date(now+60000).toISOString() },
      transport: { send: async (q: OrdersRequest) => {
        if (q.method === 'GET') {
          gets++;
          assert.equal(q.path,'/v1/orders/'+original.id);
          original.status = original.status_detail = original.transactions.payments[0].status = 'processed';
          Object.assign(original.transactions.payments[0],{status_detail:'accredited',paid_amount:original.total_amount,payment_method:{type:'account_money',id:'account_money'}});
          return {authenticated:true,status:200,body:original};
        }
        posts++;
        const body = JSON.parse(q.body!);
        assert.equal(body.total_amount,body.transactions.payments[0].amount);
        original = {...body,id:'ORD'+body.external_reference,user_id:987,integration_data:{application_id:654},
          created_date:new Date(now).toISOString(),country_code:'ARG',currency:'ARS',status:'created',status_detail:'created',
          transactions:{payments:[{id:'PAY'+body.external_reference,amount:body.total_amount,status:'created',status_detail:'ready_to_process'}]},
          type_response:{qr_data:'000201SyntheticQrFromOriginalOrder'}};
        return {authenticated:true,status:201,body:original};
      }} };
    // The previous acceptance profile fixed one sale and created its order before campaign tables existed.
    const legacySale = await sales.create(principal,{id:randomUUID(),items:[{productId:product,quantity:1}]});
    const prepareLegacy = (s:typeof sale) => core.prepare(principal,s.id,{revisionId:s.revisionId,accepted:true,instrument:null},resource);
    const legacyId = await prepareLegacy(legacySale);
    const unchecked = new OrdersProvider(app,scope,resource,{send:async()=>{throw Error('synthetic response loss');}},()=>now);
    const legacy = await core.operation(legacyId,unchecked);
    const legacyBody = {...response(legacy),id:'ORDlegacy',user_id:987,integration_data:{application_id:654},created_date:new Date(now).toISOString()};
    const previous = new OrdersProvider(app,scope,resource,{send:async()=>({authenticated:true,status:201,body:legacyBody})},()=>now);
    await new PaymentCommands(app,scope,()=>now).execute(legacyId,'CREATE',previous,principal);
    now+=2100;
    await installQrTestGrant(owner,role,sandbox.grant);
    let legacyGets = 0;
    const guarded = qrOrdersTransport(app,sandbox.grant,async q=>{
      if (q.path !== '/v1/orders/ORDlegacy') return sandbox.transport.send(q);
      assert.equal(q.method,'GET');
      legacyGets++;
      return {authenticated:true,status:200,body:{...legacyBody,status:'processed',status_detail:'accredited',
        transactions:{payments:[{...legacyBody.transactions.payments[0],status:'processed',status_detail:'accredited',
          paid_amount:legacy.amount,payment_method:{type:'account_money',id:'account_money'}}]}}};
    });
    const qr = await createQrSales(auth,{...sandbox,transport:guarded},()=>now);
    const server = createApp(Router().use(qr.router,createSaleRoutes(auth))).listen(0,'127.0.0.1');
    await new Promise<void>(resolve => server.once('listening',resolve));
    try {
      const path = 'http://127.0.0.1:'+ (server.address() as AddressInfo).port+'/api/sales/'+sale.id+'/qr';
      const web = await auth.login('local.adapters','Contraseña sintética para pruebas aisladas','192.0.2.2','WEB');
      const mobile = await auth.login('local.adapters','Contraseña sintética para pruebas aisladas','192.0.2.3','MOBILE');
      const headers = {Cookie:'sgci_session='+web.token, Origin:auth.config.webOrigin, 'Content-Type':'application/json'};
      const oldPath = path.replace(sale.id,legacySale.id);
      const oldView = await (await fetch(oldPath,{headers})).json();
      assert.equal(oldView.qr.created,true);
      assert.equal(oldView.qr.recoveryOnly,true);
      assert.equal(oldView.qr.data,null);
      assert.equal(oldView.qr.canDispatch,false);
      for(const action of ['dispatch','cancel','replay']) {
        assert.equal((await fetch(oldPath+'/'+action,{method:'POST',headers,body:'{}'})).status,403);
      }
      // Even an unused new allowance cannot start a sale on the occupied box.
      const occupied = await fetch(path+'/start',{method:'POST',headers,body:JSON.stringify({revisionId:sale.revisionId,accepted:true})});
      assert.equal(occupied.status,409);
      assert.equal(posts,0);
      assert.equal((await qr.tick())[0]?.status,'VERIFIED');
      assert.equal((await sales.get(principal,legacySale.id)).state,'CONFIRMADA');
      assert.equal((await core.operation(legacyId,previous)).idempotencyKey,legacy.idempotencyKey);
      assert.equal((await fetch(oldPath+'/recover',{method:'POST',headers,body:'{}'})).status,200);
      assert.equal(legacyGets,1);
      assert.equal((await app.query('SELECT * FROM sgci.qr_campaign_orders')).rowCount,0);
      const start = () => fetch(path+'/start',{method:'POST',headers,body:JSON.stringify({revisionId:sale.revisionId,accepted:true})});
      assert.equal((await fetch(path,{headers:{Authorization:'Bearer '+mobile.token}})).status,404);
      await new CashierService(owner).create({username:'otro.operador',displayName:'Otro operador',password:'Contraseña sintética para otro cajero'});
      const other = await auth.login('otro.operador','Contraseña sintética para otro cajero','192.0.2.4','WEB');
      const denied = await fetch(path+'/start',{method:'POST',headers:{...headers,Cookie:'sgci_session='+other.token},
        body:JSON.stringify({revisionId:sale.revisionId,accepted:true})});
      assert.ok([403,404].includes(denied.status));
      assert.equal(posts,0);
      const productB = randomUUID();
      await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'B','',27.35,0,30)",[productB]);
      const makeSale = (quantity:number) => sales.create(other.principal,{id:randomUUID(),items:[{productId:productB,quantity}]});
      const second = await makeSale(3), costly = await makeSale(10);
      const otherStart = (s:typeof sale) => fetch(path.replace(sale.id,s.id)+'/start',{method:'POST',
        headers:{...headers,Cookie:'sgci_session='+other.token},body:JSON.stringify({revisionId:s.revisionId,accepted:true})});
      const competing = await Promise.all([start(), start()]);
      assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
      assert.equal((await otherStart(second)).status,409);
      await assert.rejects(createQrSales(auth,{...sandbox,grant:{...sandbox.grant,maxOrders:3}},()=>now));
      await assert.rejects(owner.query('INSERT INTO sgci.qr_campaigns(id,manifest) VALUES($1,$2)',[
        productB,{...sandbox.grant,campaignId:productB}]));
      await assert.rejects(owner.query("UPDATE sgci.qr_campaigns SET manifest=manifest||'{\"maxOrders\":8}' WHERE id=$1",[sandbox.grant.campaignId]),{code:'P2102'});
      const expired = {...sandbox.grant,campaignId:randomUUID(),authorizedFrom:new Date(now-180000).toISOString(),
        authorizedUntil:new Date(now-120000).toISOString()};
      await owner.query('INSERT INTO sgci.qr_campaigns(id,manifest) VALUES($1,$2)',[expired.campaignId,expired]);
      await assert.rejects(app.query('SELECT sgci.start_qr_campaign_payment($1,$2,$3,$4)',
        [other.principal.userId,second.id,second.revisionId,expired.campaignId]),{code:'P2102'});
      await assert.rejects(app.query('UPDATE sgci.qr_campaign_orders SET amount=0'));
      assert.equal((await start()).status,409);
      const lastSeen = async () => (await owner.query(
        "SELECT last_seen_at FROM sgci.sessions WHERE user_id=$1 AND channel='WEB' ORDER BY last_seen_at DESC LIMIT 1",[principal.userId])).rows[0];
      const before = await lastSeen();
      const result = await (await fetch(path,{headers})).json();
      assert.deepEqual(await lastSeen(),before);
      assert.equal((await fetch(path+'/cancel',{method:'POST',headers,body:'{}'})).status,403);
      assert.equal(result.qr.data,'000201SyntheticQrFromOriginalOrder');
      assert.equal(result.sale.payment.channel,'QR');
      assert.equal(result.qr.created,true);
      assert.equal(result.qr.canPresent,true);
      assert.equal(gets,0);
      now += 2100;
      const restarted = await createQrSales(auth,{...sandbox,transport:guarded},()=>now);
      assert.equal((await restarted.tick())[0]?.status,'VERIFIED');
      const paid = await (await fetch(path,{headers})).json();
      assert.equal(paid.sale.state,'CONFIRMADA');
      assert.equal(paid.qr.data,null);
      assert.equal(paid.qr.canPresent,false);
      const mobileView = await fetch(path.slice(0,-3),{headers:{Authorization:'Bearer '+mobile.token}});
      assert.equal(mobileView.status,200);
      const mobileSale = (await mobileView.json()).sale;
      assert.equal(mobileSale.payment.state,'APROBADO');
      assert.equal(mobileSale.state,'CONFIRMADA');
      assert.equal(JSON.stringify(mobileSale).includes('000201SyntheticQrFromOriginalOrder'),false);
      assert.equal((await fetch(path+'/recover',{method:'POST',headers,body:'{}'})).status,200);
      assert.equal(gets,1);
      assert.equal(posts,1);
      const presentation = await (await fetch(path.replace(sale.id,costly.id),{headers:{...headers,Cookie:'sgci_session='+other.token}})).json();
      assert.equal(presentation.qr.canStart,false);
      assert.equal((await otherStart(costly)).status,409);
      assert.equal((await otherStart(second)).status,200);
      now += 2100;
      assert.equal((await restarted.tick())[0]?.status,'VERIFIED');
      assert.equal((await sales.get(other.principal,second.id)).total,'82.05');
      assert.equal((await sales.get(other.principal,second.id)).state,'CONFIRMADA');
      assert.equal((await otherStart(await makeSale(1))).status,409);
      const used = await app.query('SELECT count(*)::int n,sum(amount)::text spent FROM sgci.qr_campaign_orders WHERE campaign_id=$1',[sandbox.grant.campaignId]);
      assert.deepEqual(used.rows[0],{n:2,spent:'182.05'});
      // A lost pre-campaign POST without a remote ID stays visible and holds the box.
      const lostSale = await sales.create(principal,{id:randomUUID(),items:[{productId:productB,quantity:1}]});
      const lostId = await prepareLegacy(lostSale);
      assert.equal((await new PaymentCommands(app,scope,()=>now).execute(lostId,'CREATE',unchecked,principal)).status,'UNCERTAIN');
      const lostPath = path.replace(sale.id,lostSale.id);
      const lostView = await (await fetch(lostPath,{headers})).json();
      assert.equal(lostView.qr.lastResult,'UNCERTAIN');
      assert.equal(lostView.qr.created,false);
      assert.equal(lostView.qr.recoveryOnly,true);
      assert.equal(lostView.qr.canDispatch,false);
      assert.equal(lostView.qr.canReplay,false);
      assert.equal((await fetch(lostPath+'/replay',{method:'POST',headers,body:'{}'})).status,403);
      assert.equal((await app.query('SELECT 1 FROM sgci.external_occupancy WHERE order_id=$1',[lostId])).rowCount,1);
      assert.equal((await app.query('SELECT 1 FROM sgci.stock_movements WHERE sale_id=$1',[lostSale.id])).rowCount,0);
      assert.equal(posts,2);
      assert.equal((await app.query('SELECT id FROM sgci.stock_movements WHERE sale_id=$1',[sale.id])).rowCount,1);
    } finally { await new Promise<void>(resolve => server.close(()=>resolve())); }
  });
  await t.test('lost response, explicit replay, new process objects and readonly lookup preserve identical bytes/key', async () => {
    const f = await fixture(); f.set(async () => { throw Error('synthetic lost response'); });
    assert.equal((await commands().execute(f.id, 'CREATE', f.provider, principal)).status, 'UNCERTAIN');
    const before = f.calls[0]!;
    assert.equal((await commands().execute(f.id, 'QUERY', f.provider, principal)).status, 'UNCERTAIN');
    assert.equal(f.calls.length, 1);
    now += 1000; f.set(async () => ({ authenticated: true, status: 201, body: f.b }));
    assert.equal((await commands().execute(f.id, 'REPLAY', f.provider, principal)).status, 'VERIFIED');
    assert.equal(f.calls[1]!.body, before.body); assert.equal(f.calls[1]!.key, before.key);
    await assert.rejects(commands().execute(f.id, 'REPLAY', f.provider, principal));
    await assert.rejects(commands().execute(f.id, 'CREATE', f.provider, principal));
    f.set(async () => ({ authenticated: true, status: 200, body: f.b }));
    assert.equal((await commands().execute(f.id, 'QUERY', f.provider, principal)).status, 'VERIFIED');
    assert.equal(f.calls.at(-1)!.method, 'GET'); assert.equal(f.calls.at(-1)!.body, undefined);
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.payments WHERE sale_id=$1', [f.sale.id])).rows[0].n, 1);
  });
  await t.test('concurrent create only sends once; lease expiry permits lookup, not a second create', async () => {
    const f = await fixture(); let release!: () => void;
    f.set(() => new Promise(resolve => { release = () => resolve({ authenticated: true, status: 201, body: f.b }); }));
    const first = commands().execute(f.id, 'CREATE', f.provider, principal);
    for (let i=0; !release && i<1000; i++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(release, 'Synthetic request must start');
    assert.equal((await commands().execute(f.id, 'CREATE', f.provider, principal)).status, 'BUSY');
    release(); await first; assert.equal(f.calls.length, 1);
    now += 6000; await assert.rejects(commands().execute(f.id, 'CREATE', f.provider, principal));
  });
  await t.test('Point GET absent detail is accepted, but null and changed transaction are invalid with no consolidation', async () => {
    const f = await fixture('POINT'); await commands().execute(f.id, 'CREATE', f.provider, principal);
    f.set(async () => ({ authenticated: true, status: 200, body: f.b }));
    assert.equal((await commands().execute(f.id, 'QUERY', f.provider, principal)).status, 'VERIFIED');
    f.b.transactions.payments[0].status_detail = null;
    assert.equal((await commands().execute(f.id, 'QUERY', f.provider, principal)).status, 'INVALID');
    delete f.b.transactions.payments[0].status_detail; f.b.transactions.payments[0].id = 'PAYother';
    assert.equal((await commands().execute(f.id, 'QUERY', f.provider, principal)).status, 'BUSY');
    assert.equal((await sales.get(principal, f.sale.id)).state, 'PENDIENTE');
    await assert.rejects(commands().execute(f.id, 'CANCEL', f.provider, principal));
  });
  await t.test('QR cancellation accepted or lost is not final; query confirms and only then releases', async () => {
    for (const lost of [false, true]) {
      const f = await fixture(); await commands().execute(f.id, 'CREATE', f.provider, principal);
      f.set(async () => ({ authenticated: true, status: 200, body: f.b }));
      await commands().execute(f.id, 'QUERY', f.provider, principal);
      f.set(async () => { if (lost) throw Error('lost'); return { authenticated: true, status: 202 }; });
      assert.equal((await commands().execute(f.id, 'CANCEL', f.provider, principal)).status, lost ? 'UNCERTAIN' : 'ACCEPTED');
      assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1', [f.id])).rows[0].n, 1);
      await assert.rejects(commands().execute(f.id, 'CANCEL', f.provider, principal));
      f.b.status = f.b.status_detail = f.b.transactions.payments[0].status = 'canceled'; f.b.transactions.payments[0].status_detail = 'canceled_by_api';
      f.set(async () => ({ authenticated: true, status: 200, body: f.b }));
      assert.equal((await commands().execute(f.id, 'QUERY', f.provider, principal)).status, 'VERIFIED');
      assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1', [f.id])).rows[0].n, 0);
      const sale = await sales.get(principal, f.sale.id); assert.equal(sale.state, 'PENDIENTE'); assert.equal(sale.payment!.state, 'CANCELADO');
    }
  });
  for (const scenario of [
    { name: 'locked payment wins', code: 'instore_order_locked_error', final: 'processed' },
    { name: 'other conflict, cancellation confirmed', code: 'another_conflict', final: 'canceled' },
    { name: 'unspecified conflict, expired', code: null, final: 'expired' },
    { name: 'unspecified conflict, changed transaction', code: null, final: 'invalid' },
  ]) {
    await t.test(`QR cancel HTTP 409: ${scenario.name}`, async () => {
      const f = await fixture();
      const recover = async () => {
        now += 2000;
        return new PaymentPolling(app, scope, () => now).recover(principal, f.id, f.provider);
      };
      const occupant = async () => (await app.query(
        'SELECT order_id FROM sgci.external_occupancy WHERE resource_id=$1', [f.provider.resource.resourceId])).rows;
      const adapterIdentity = async () => (await app.query(
        'SELECT remote_payment_id,cancel_key FROM sgci.external_adapter_state WHERE order_id=$1', [f.id])).rows[0];
      const successor = await sales.create(principal, { id: randomUUID(), items: [{ productId: f.product, quantity: 1 }] });
      const reserveSameRegister = () => core.prepare(principal, successor.id,
        { revisionId: successor.revisionId, accepted: true, instrument: null }, f.provider.resource);

      assert.equal((await commands().execute(f.id, 'CREATE', f.provider, principal)).status, 'VERIFIED');
      f.set(async () => ({ authenticated: true, status: 200, body: f.b }));
      assert.equal((await recover()).status, 'VERIFIED');
      const order = await core.operation(f.id, f.provider);
      const identity = await adapterIdentity();
      assert.equal(order.externalId, f.b.id);
      assert.equal(identity.remote_payment_id, f.b.transactions.payments[0].id);
      assert.equal(order.idempotencyKey, f.calls[0]!.key);
      let entered!: () => void, release!: () => void;
      const cancelStarted = new Promise<void>(resolve => { entered = resolve; });
      const cancelMayFinish = new Promise<void>(resolve => { release = resolve; });
      f.set(async () => {
        entered();
        await cancelMayFinish;
        return { authenticated: true, status: 409,
          body: scenario.code ? { errors: [{ code: scenario.code }] } : undefined };
      });
      const cancel = commands().execute(f.id, 'CANCEL', f.provider, principal);
      await Promise.race([cancelStarted, cancel.then(() => assert.fail('expected cancellation in flight'))]);
      try {
        assert.equal((await recover()).status, 'BUSY');
        await assert.rejects(reserveSameRegister(), { code: 'PAYMENT_CONFLICT' });
      } finally {
        release();
      }
      assert.equal((await cancel).status, 'UNCERTAIN');
      assert.equal(f.calls[2]!.key, identity.cancel_key);
      assert.equal(f.calls[2]!.path, `/v1/orders/${order.externalId}/cancel`);
      assert.deepEqual(await core.operation(f.id, f.provider), order);
      assert.deepEqual(await adapterIdentity(), identity);
      assert.deepEqual(await occupant(), [{ order_id: f.id }]);
      for (const kind of ['CANCEL', 'REPLAY', 'CREATE'] as const) {
        await assert.rejects(commands().execute(f.id, kind, f.provider, principal), { code: 'PAYMENT_CONFLICT' });
      }
      await assert.rejects(reserveSameRegister(), { code: 'PAYMENT_CONFLICT' });
      assert.equal(f.calls.length, 3);

      const payment = f.b.transactions.payments[0];
      if (scenario.final === 'invalid') {
        payment.id = 'PAYdifferent';
      } else {
        f.b.status = f.b.status_detail = payment.status = scenario.final;
        if (scenario.final === 'processed') {
          payment.status_detail = 'accredited';
          f.b.total_paid_amount = payment.paid_amount = '100.00';
          payment.payment_method = { type: 'account_money', id: 'account_money' };
        } else {
          payment.status_detail = scenario.final === 'canceled' ? 'canceled_by_api' : 'expired';
        }
      }
      f.set(async () => ({ authenticated: true, status: 200, body: f.b }));
      assert.equal((await recover()).status, scenario.final === 'invalid' ? 'INVALID' : 'VERIFIED');
      assert.deepEqual(f.calls.slice(3).map(q => [q.method, q.path]), [['GET', `/v1/orders/${order.externalId}`]]);
      assert.deepEqual(await adapterIdentity(), identity);

      if (['processed', 'canceled', 'expired'].includes(scenario.final)) {
        assert.deepEqual(await occupant(), []);
        const next = await reserveSameRegister();
        await recover();
        assert.deepEqual(await occupant(), [{ order_id: next }]);
      } else {
        assert.deepEqual(await occupant(), [{ order_id: f.id }]);
        await assert.rejects(reserveSameRegister(), { code: 'PAYMENT_CONFLICT' });
      }
      const sale = await sales.get(principal, f.sale.id);
      const paid = scenario.final === 'processed';
      assert.equal(sale.state, paid ? 'CONFIRMADA' : 'PENDIENTE');
      assert.equal(sale.payment!.state, paid ? 'APROBADO' : scenario.final === 'invalid' ? 'PENDIENTE' : 'CANCELADO');
      const { rows } = await app.query(`SELECT stock,(SELECT count(*)::int FROM sgci.stock_movements WHERE sale_id=$2) movements
        FROM sgci.products WHERE id=$1`, [f.product, f.sale.id]);
      assert.deepEqual(rows, [{ stock: paid ? 1 : 2, movements: paid ? 1 : 0 }]);
      assert.equal(f.calls.filter(q => q.method === 'POST').length, 2);
    });
  }
  await t.test('Mobile, other actor and late replay cannot send; HTTP429 is sanitized', async () => {
    const f = await fixture(); await assert.rejects(commands().execute(f.id, 'CREATE', f.provider, { ...principal, channel: 'MOBILE' }), { code: 'FORBIDDEN' });
    f.set(async () => { throw Error('lost'); }); await commands().execute(f.id, 'CREATE', f.provider, principal);
    now += 9001; await assert.rejects(commands().execute(f.id, 'REPLAY', f.provider, principal));
    const g = await fixture(); await commands().execute(g.id, 'CREATE', g.provider, principal);
    g.set(async () => ({ authenticated: true, status: 429, retryAfter: '10', body: { secret: 'must never persist' } }));
    assert.deepEqual(await commands().execute(g.id, 'QUERY', g.provider, principal), { status: 'RATE_LIMITED', retryAt: now + 10000 });
    const rows = (await app.query('SELECT * FROM sgci.external_command_attempts WHERE order_id=$1', [g.id])).rows;
    assert(!JSON.stringify(rows).includes('must never persist'));
  });
  const suspendPrior = async () => {
    const latest=(await owner.query('SELECT max(next_at) at FROM sgci.external_poll_accounts')).rows[0].at as Date | null;
    now=Math.max(now,latest?.getTime() ?? now)+60000;
    await owner.query("UPDATE sgci.external_poll_schedule SET state='SUSPENDED',reason='BUDGET'");
    await owner.query("UPDATE sgci.external_reconciliation SET state='SUSPENDED',reason='HORIZON'");
  };
  await t.test('polling resumes across pools and excludes concurrent workers with persisted intent', async () => {
    await suspendPrior(); const f = await fixture(); await commands().execute(f.id,'CREATE',f.provider,principal); now += 2001;
    let release!: () => void; f.set(() => new Promise(resolve => { release=()=>resolve({authenticated:true,status:200,body:f.b}); }));
    const first = new PaymentPolling(app,scope,()=>now).tick(async()=>f.provider);
    for(let i=0;!release && i<1000;i++) await new Promise(resolve=>setTimeout(resolve,1));
    assert.ok(release,'Synthetic poll must start');
    const second = await new PaymentPolling(app,scope,()=>now).tick(async()=>f.provider);
    assert.equal(second[0]!.status,'BUSY'); release(); assert.equal((await first)[0]!.status,'VERIFIED');
    assert.equal(f.calls.length,2);
    const restarted = createDatabasePool(appConfig);
    try {
      const restartedScope=await openLocalPaymentScope(restarted);
      const provider=new OrdersProvider(restarted,restartedScope,f.provider.resource,{send:async q=>{assert.equal(q.method,'GET');return{authenticated:true,status:200,body:f.b};}},()=>now);
      assert.deepEqual(await new PaymentPolling(restarted,restartedScope,()=>now).tick(async()=>provider),[]);
      now+=2001;assert.equal((await new PaymentPolling(restarted,restartedScope,()=>now).tick(async()=>provider))[0]!.status,'VERIFIED');
      const saved=(await app.query('SELECT attempts,total_attempts FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0];
      assert.deepEqual(saved,{attempts:2,total_attempts:2});
    }finally{await restarted.end();}
  });
  await t.test('shared query budget survives cycles, caps totals and never releases an uncertain resource', async () => {
    await suspendPrior();const f=await fixture();await commands().execute(f.id,'CREATE',f.provider,principal);
    f.set(async()=>({authenticated:true,status:200,body:f.b}));const polling=()=>new PaymentPolling(app,scope,()=>now);
    for(let cycle=0;cycle<3;cycle++){
      if(cycle){now+=60001;assert.equal((await polling().recover(principal,f.id,f.provider,true)).status,'VERIFIED');}
      for(let i=cycle?1:0;i<6;i++){now+=1100;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');}
      now+=1100;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');
      const s=(await app.query('SELECT * FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0];
      assert.equal(s.attempts,6);assert.equal(s.total_attempts,(cycle+1)*6);assert.equal(s.state,'SUSPENDED');
    }
    now+=60001;await assert.rejects(polling().recover(principal,f.id,f.provider,true),{code:'PAYMENT_CONFLICT'});
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1',[f.id])).rows[0].n,1);
    assert.equal(f.calls.filter(q=>q.method==='POST').length,1);
  });
  await t.test('429 defers the account across operations; malformed Retry-After suspends and does not reset budgets', async () => {
    await suspendPrior();const f=await fixture();await commands().execute(f.id,'CREATE',f.provider,principal);
    f.set(async()=>({authenticated:true,status:429,retryAfter:'20'}));now+=2000;
    assert.equal((await new PaymentPolling(app,scope,()=>now).recover(principal,f.id,f.provider)).status,'RATE_LIMITED');
    const g=await fixture();await commands().execute(g.id,'CREATE',g.provider,principal);
    assert.equal((await commands().execute(g.id,'QUERY',g.provider,principal)).status,'BUSY');
    now+=21000;g.set(async()=>({authenticated:true,status:429,retryAfter:'arbitrary-sensitive-text'}));
    assert.equal((await commands().execute(g.id,'QUERY',g.provider,principal)).status,'RATE_LIMITED');
    const s=(await app.query('SELECT state,reason,attempts FROM sgci.external_poll_schedule WHERE order_id=$1',[g.id])).rows[0];
    assert.deepEqual(s,{state:'SUSPENDED',reason:'RETRY_AFTER',attempts:1});
  });
  await t.test('deadline exhaustion and stale response do not consolidate or clear occupancy', async () => {
    await suspendPrior();now+=60000;const f=await fixture();await commands().execute(f.id,'CREATE',f.provider,principal);
    now+=29900;f.set(async()=>{now+=200;return{authenticated:true,status:200,body:f.b};});
    assert.equal((await new PaymentPolling(app,scope,()=>now).recover(principal,f.id,f.provider)).status,'UNCERTAIN');
    const s=(await app.query('SELECT state,reason FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0];
    assert.deepEqual(s,{state:'SUSPENDED',reason:'BUDGET'});
    assert.equal((await sales.get(principal,f.sale.id)).state,'PENDIENTE');
  });
  await t.test('real process interruption keeps sent intent; no new CREATE and bounded explicit recovery only', async () => {
    await suspendPrior();now=Date.now();const f=await fixture();
    const child=spawnSync(process.execPath,[fileURLToPath(new URL('../fixtures/adapter-crash.mjs',import.meta.url)),f.id,principal.userId],{env:process.env,encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(child.status,27);assert.equal(child.stdout,'');
    const attempt=(await owner.query("SELECT started_at,finished_at FROM sgci.external_command_attempts WHERE order_id=$1 AND kind='CREATE'",[f.id])).rows[0];
    assert.equal(attempt.finished_at,null);now=attempt.started_at.getTime()+5500;
    await assert.rejects(commands().execute(f.id,'CREATE',f.provider,principal));
    assert.equal((await commands().execute(f.id,'REPLAY',f.provider,principal)).status,'VERIFIED');
    assert.equal((await owner.query("SELECT count(*)::int n FROM sgci.external_command_attempts WHERE order_id=$1 AND kind='CREATE'",[f.id])).rows[0].n,1);
  });
  await t.test('adapter approval feeds sale, stock, readonly Web/Mobile and ticket once, for Point debit/credit and QR', async () => {
    const web=await import(new URL('../../../web/src/api/sales.ts',import.meta.url).href);
    const mobile=await import(new URL('../../../mobile/src/sales.ts',import.meta.url).href);
    for(const [channel,instrument] of [['POINT','DEBITO'],['POINT','CREDITO'],['QR','DEBITO']] as const){
      await suspendPrior();const f=await fixture(channel,instrument);await commands().execute(f.id,'CREATE',f.provider,principal);
      f.b.status=f.b.transactions.payments[0].status='processed';f.b.status_detail='processed';
      Object.assign(f.b.transactions.payments[0],{status_detail:'accredited',paid_amount:'100.00',
        payment_method:channel==='QR'?{type:'account_money',id:'account_money'}:instrument==='CREDITO'?{type:'credit_card',id:'visa',installments:1}:{type:'debit_card',id:'debvisa'}});
      now+=2001;assert.equal((await new PaymentPolling(app,scope,()=>now).tick(async()=>f.provider))[0]!.status,'VERIFIED');
      const sale=await sales.get(principal,f.sale.id);assert.equal(sale.state,'CONFIRMADA');assert.equal(sale.payment!.state,'APROBADO');
      assert.equal(sale.payment!.external!.monitoring,'FINISHED');assert.equal(sale.items.length,1);assert.equal(sale.total,'100.00');
      const serialized=JSON.parse(JSON.stringify(sale));assert.ok(web.parseSale(serialized));
      const mobileSale=await sales.get({...principal,channel:'MOBILE'},f.sale.id);
      assert.ok(mobile.parseSaleSummary(JSON.parse(JSON.stringify(mobileSale))));assert.ok(Object.values(mobileSale.actions).every(v=>v===false));
      assert.match(paymentLabel(sale.payment!),channel==='QR'?/QR/:instrument==='CREDITO'?/Crédito/:/Débito/);assert.match(monitoringLabel('FINISHED'),/por separado/);
      const calls=f.calls.length;now+=2000;
      await new PaymentPolling(app,scope,()=>now).recover(principal,f.id,f.provider);
      assert.equal(f.calls.length,calls);assert.equal((await app.query('SELECT count(*)::int n FROM sgci.stock_movements WHERE sale_id=$1',[sale.id])).rows[0].n,1);
      assert.equal((await app.query('SELECT stock FROM sgci.products WHERE id=$1',[f.product])).rows[0].stock,1);
      const text=JSON.stringify(serialized);for(const field of ['accountId','applicationId','creationBody','remote_payment_id','lease_token','cancel_key'])assert(!text.includes(field));
      await assert.rejects(new CashService(app).start(principal,sale.id,{revisionId:sale.revisionId,accepted:true}));
    }
  });
  await t.test('Point at_terminal persists across restart, cannot cancel or release and never approves', async () => {
    await suspendPrior(); const f = await fixture('POINT'); await commands().execute(f.id,'CREATE',f.provider,principal);
    f.b.status=f.b.status_detail=f.b.transactions.payments[0].status='at_terminal';
    f.set(async()=>({authenticated:true,status:200,body:f.b}));
    assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'VERIFIED');
    assert.equal((await owner.query('SELECT last_outcome FROM sgci.external_adapter_state WHERE order_id=$1',[f.id])).rows[0].last_outcome,'AT_TERMINAL');
    const restarted=createDatabasePool(appConfig);
    try { const s=await openLocalPaymentScope(restarted); const p=new OrdersProvider(restarted,s,f.provider.resource,{send:async()=>assert.fail('No cancellation at terminal')},()=>now);
      await assert.rejects(new PaymentCommands(restarted,s,()=>now).execute(f.id,'CANCEL',p,principal),{code:'PAYMENT_CONFLICT'});
    } finally { await restarted.end(); }
    const sale=await sales.get(principal,f.sale.id);assert.equal(sale.payment!.state,'PENDIENTE');assert.equal(sale.state,'PENDIENTE');
    assert.equal((await owner.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1',[f.id])).rows[0].n,1);
    assert.equal((await owner.query('SELECT count(*)::int n FROM sgci.stock_movements WHERE sale_id=$1',[f.sale.id])).rows[0].n,0);
    assert.equal((await owner.query('SELECT state FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0].state,'READY');
  });
  await t.test('Point debit cancellation HTTP 200 or 409 requires a definitive GET and cannot prove terminal availability', async () => {
    for(const mode of ['accepted','conflict']){
      await suspendPrior();const f=await fixture('POINT');await commands().execute(f.id,'CREATE',f.provider,principal);
      f.set(async()=>({authenticated:true,status:200,body:f.b}));await commands().execute(f.id,'QUERY',f.provider,principal);
      f.set(async()=>({authenticated:true,status:mode==='conflict'?409:200}));
      assert.equal((await commands().execute(f.id,'CANCEL',f.provider,principal)).status,mode==='accepted'?'ACCEPTED':'UNCERTAIN');
      assert.equal((await app.query("SELECT point_cancel_saw_202 FROM sgci.external_command_attempts WHERE order_id=$1 AND kind='CANCEL'",[f.id])).rows[0].point_cancel_saw_202,false);
      assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'PENDIENTE');
      await assert.rejects(commands().execute(f.id,'CANCEL',f.provider,principal));
      f.b.status=f.b.status_detail=f.b.transactions.payments[0].status='canceled';f.b.transactions.payments[0].status_detail='canceled_by_api';
      f.set(async()=>({authenticated:true,status:200,body:f.b}));
      assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'VERIFIED');
      assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'CANCELADO');
      assert.equal((await owner.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1',[f.id])).rows[0].n,1);
      assert.equal((await owner.query('SELECT reason FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0].reason,'RECONCILIATION');
      const cancel=f.calls.find(q=>q.path.endsWith('/cancel'))!;assert.equal(cancel.body,undefined);assert.ok(cancel.key);
    }
  });
  for (const mode of ['HTTP 202','response lost before deadline','HTTP 202 at deadline'])
    await t.test(`Point ${mode} survives restart: direct canceled cannot close the sale; a correlated payment can still win`, async () => {
    await suspendPrior();
    const f = await fixture('POINT');
    assert.equal((await commands().execute(f.id,'CREATE',f.provider,principal)).status,'VERIFIED');
    assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'VERIFIED');
    const cancel = commands();
    const deadline = now + 5000;
    f.set(async () => {
      if (mode === 'response lost before deadline') throw Error('connection reset');
      if (mode === 'HTTP 202 at deadline') now = deadline;
      return {authenticated:true,status:202};
    });
    assert.equal((await cancel.execute(f.id,'CANCEL',f.provider,principal,deadline)).status,'UNCERTAIN');
    if (mode === 'response lost before deadline') assert.ok(now < deadline);

    const restarted = createDatabasePool(appConfig);
    try {
      const freshScope = await openLocalPaymentScope(restarted);
      const attempts = await restarted.query(`SELECT result, point_cancel_saw_202 FROM sgci.external_command_attempts
        WHERE order_id=$1 AND kind='CANCEL'`, [f.id]);
      assert.deepEqual(attempts.rows,[{result:'UNCERTAIN',point_cancel_saw_202:mode === 'response lost before deadline' ? null : true}]);
      const reads: string[] = [];
      const provider = new OrdersProvider(restarted,freshScope,f.provider.resource,{send:async q => {
        assert.equal(q.method,'GET');
        reads.push(q.path);
        return {authenticated:true,status:200,body:f.b};
      }},()=>now);
      const polling = new PaymentPolling(restarted,freshScope,()=>now);
      const recover = () => { now += 2000; return polling.recover(principal,f.id,provider); };
      const payment = f.b.transactions.payments[0];
      f.b.status = f.b.status_detail = payment.status = 'canceled';
      payment.status_detail = 'canceled_by_api';
      assert.equal((await recover()).status,'UNCERTAIN');
      const pending = await sales.get(principal,f.sale.id);
      assert.equal(pending.state,'PENDIENTE');
      assert.equal(pending.payment!.state,'PENDIENTE');
      assert.equal(pending.payment!.external!.resourceOccupied,true);
      assert.equal((await restarted.query('SELECT 1 FROM sgci.external_reconciliation WHERE order_id=$1',[f.id])).rowCount,0);
      assert.equal((await restarted.query("SELECT 1 FROM sgci.external_checks WHERE order_id=$1 AND outcome IN ('CANCEL_REQUESTED','CANCELLED')",[f.id])).rowCount,0);
      assert.equal((await restarted.query('SELECT 1 FROM sgci.stock_movements WHERE sale_id=$1',[f.sale.id])).rowCount,0);
      assert.equal((await restarted.query('SELECT stock FROM sgci.products WHERE id=$1',[f.product])).rows[0].stock,2);
      await assert.rejects(new PaymentCommands(restarted,freshScope,()=>now).execute(f.id,'CANCEL',provider,principal),{code:'PAYMENT_CONFLICT'});

      f.b.status = f.b.status_detail = payment.status = 'processed';
      payment.status_detail = 'accredited';
      f.b.total_paid_amount = payment.paid_amount = '100.00';
      payment.payment_method = {type:'debit_card',id:'debvisa'};
      assert.equal((await recover()).status,'VERIFIED');
      const approved = await sales.get(principal,f.sale.id);
      assert.equal(approved.state,'CONFIRMADA');
      assert.equal(approved.payment!.state,'APROBADO');
      assert.equal((await recover()).status,'BUSY');
      assert.deepEqual(reads,['/v1/orders/'+f.b.id,'/v1/orders/'+f.b.id]);
      assert.equal((await restarted.query('SELECT 1 FROM sgci.stock_movements WHERE sale_id=$1',[f.sale.id])).rowCount,1);
      assert.equal((await restarted.query('SELECT stock FROM sgci.products WHERE id=$1',[f.product])).rows[0].stock,1);
    } finally { await restarted.end(); }
  });
  await t.test('Point unfinished or historical unclassified cancellation remains uncertain on direct canceled', async () => {
    for (const result of [null,'UNCERTAIN']) {
      await suspendPrior();
      const f = await fixture('POINT');
      await commands().execute(f.id,'CREATE',f.provider,principal);
      await commands().execute(f.id,'QUERY',f.provider,principal);
      await owner.query(`INSERT INTO sgci.external_command_attempts(id,order_id,kind,started_at,finished_at,result)
        VALUES($1,$2,'CANCEL',$3,$4,$5)`,[randomUUID(),f.id,new Date(now-500),result ? new Date(now) : null,result]);
      f.b.status = f.b.status_detail = f.b.transactions.payments[0].status = 'canceled';
      f.b.transactions.payments[0].status_detail = 'canceled_by_api';
      assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'UNCERTAIN');
      assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'PENDIENTE');
    }
  });
  await t.test('unaccredited Point credit cancellation remains blocked and at_terminal is not a created response', async () => {
    await suspendPrior();const f=await fixture('POINT','CREDITO');await commands().execute(f.id,'CREATE',f.provider,principal);
    f.set(async()=>({authenticated:true,status:200,body:f.b}));await commands().execute(f.id,'QUERY',f.provider,principal);
    const calls=f.calls.length;await assert.rejects(commands().execute(f.id,'CANCEL',f.provider,principal));assert.equal(f.calls.length,calls);
    const g=await fixture('POINT');g.b.status=g.b.status_detail=g.b.transactions.payments[0].status='at_terminal';
    assert.equal((await commands().execute(g.id,'CREATE',g.provider,principal)).status,'INVALID');
  });
  await t.test('Point credit with additional installments is invalid, blocks cancellation and leaves sale/stock unchanged', async () => {
    await suspendPrior();const f=await fixture('POINT','CREDITO');await commands().execute(f.id,'CREATE',f.provider,principal);
    f.b.status=f.b.transactions.payments[0].status='processed';f.b.status_detail='accredited';
    Object.assign(f.b.transactions.payments[0],{status_detail:'accredited',paid_amount:'100.00',payment_method:{type:'credit_card',id:'visa',installments:2}});
    f.set(async()=>({authenticated:true,status:200,body:f.b}));
    assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'INVALID');
    const calls=f.calls.length;await assert.rejects(commands().execute(f.id,'CANCEL',f.provider,principal));assert.equal(f.calls.length,calls);
    assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'PENDIENTE');
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[f.product])).rows[0].stock,2);
    assert.equal((await owner.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1',[f.id])).rows[0].n,1);
  });
  for(const channel of ['QR','POINT'] as const) await t.test(`${channel}: approval without stock persists and needs administrative resolution, not another external payment`, async () => {
    await suspendPrior();const f=await fixture(channel,'CREDITO');await commands().execute(f.id,'CREATE',f.provider,principal);
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1',[f.product]);
    f.b.status=f.b.transactions.payments[0].status='processed';f.b.status_detail='processed';
    Object.assign(f.b.transactions.payments[0],{status_detail:'accredited',paid_amount:'100.00',payment_method:channel==='QR'?{type:'account_money',id:'account_money'}:{type:'credit_card',id:'visa',installments:1}});
    now+=2001;await new PaymentPolling(app,scope,()=>now).tick(async()=>f.provider);
    const sale=await sales.get(principal,f.sale.id);assert.equal(sale.state,'PENDIENTE');assert.equal(sale.payment!.state,'APROBADO');
    assert.equal(sale.consolidation.reason,'INSUFFICIENT_STOCK');assert.equal(sale.payment!.external!.monitoring,'FINISHED');
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.stock_movements WHERE sale_id=$1',[sale.id])).rows[0].n,0);
    await owner.query('UPDATE sgci.products SET stock=1 WHERE id=$1',[f.product]);
    const calls=f.calls.length;f.set(async()=>{throw Error('provider unavailable');});
    await new PaymentPolling(app,scope,()=>now).recover(principal,f.id,f.provider);
    assert.equal((await sales.get(principal,sale.id)).state,'PENDIENTE');assert.equal(f.calls.length,calls);
    const resolution=new SaleResolutionService(app);
    await assert.rejects(resolution.confirm({...principal,role:'CAJERO'},sale.id,{paymentId:sale.payment!.id,confirmed:true}),{code:'FORBIDDEN'});
    await resolution.confirm(principal,sale.id,{paymentId:sale.payment!.id,confirmed:true});
    assert.equal((await sales.get(principal,sale.id)).state,'CONFIRMADA');assert.equal(f.calls.length,calls);
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.stock_movements WHERE sale_id=$1',[sale.id])).rows[0].n,1);
  });
  await t.test('invalid creation response blocks replay rather than treating it as lost response', async () => {
    await suspendPrior();const f=await fixture();f.b.currency='USD';
    assert.equal((await commands().execute(f.id,'CREATE',f.provider,principal)).status,'INVALID');
    await assert.rejects(commands().execute(f.id,'REPLAY',f.provider,principal),{code:'PAYMENT_CONFLICT'});
    assert.equal(f.calls.length,1);
  });
  for(const reason of ['INVALID','RECONCILIATION','RETRY_AFTER','NO_ID','APPROVED'] as const) {
    for(const exhausted of ['deadline','cycle','total'] as const) await t.test(`${reason} survives coincident ${exhausted} exhaustion and recovery after expiry`,async()=>{
      await suspendPrior();const f=await fixture();
      if(reason==='NO_ID')f.set(async()=>{throw Error('synthetic lost response');});
      await commands().execute(f.id,'CREATE',f.provider,principal);
      if(reason==='INVALID') f.b.currency='USD';
      if(reason==='RECONCILIATION')f.b.status=f.b.status_detail=f.b.transactions.payments[0].status=f.b.transactions.payments[0].status_detail='expired';
      if(reason==='APPROVED'){
        f.b.status=f.b.transactions.payments[0].status='processed';f.b.status_detail='processed';
        Object.assign(f.b.transactions.payments[0],{status_detail:'accredited',paid_amount:'100.00',payment_method:{type:'account_money',id:'account_money'}});
      }
      f.set(async()=>reason==='RETRY_AFTER'?{authenticated:true,status:429,retryAfter:'malformed'}:{authenticated:true,status:200,body:f.b});
      await owner.query('UPDATE sgci.external_poll_schedule SET attempts=$2,total_attempts=$3,deadline=$4 WHERE order_id=$1',
        [f.id,exhausted==='cycle'?5:0,exhausted==='total'?17:exhausted==='cycle'?5:0,new Date(now+(exhausted==='deadline'?100:30000))]);
      const polling=()=>new PaymentPolling(app,scope,()=>now);
      await polling().recover(principal,f.id,f.provider);
      const snapshot=async()=> (await owner.query('SELECT * FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0];
      const saved=await snapshot();assert.equal(saved.reason,reason);assert.equal(saved.state,reason==='APPROVED'?'FINISHED':'SUSPENDED');
      const calls=f.calls.length;now+=60001;
      assert.equal((await polling().recover(principal,f.id,f.provider)).status,reason==='RECONCILIATION'?'VERIFIED':'BUSY');
      assert.deepEqual(await snapshot(),saved);
      await assert.rejects(polling().recover(principal,f.id,f.provider,true),{code:'PAYMENT_CONFLICT'});
      assert.deepEqual(await snapshot(),saved);assert.deepEqual(await polling().tick(async()=>f.provider),[]);
      assert.equal(f.calls.length,calls+(reason==='RECONCILIATION'?1:0));
      // A repeated/stale completion must not overwrite a protected state either.
      const client=await owner.connect();
      try{await client.query('BEGIN');await finishQueryBudget(client,await core.operation(f.id,f.provider),{status:'UNCERTAIN'},now,false);await client.query('COMMIT');}
      catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
      assert.deepEqual(await snapshot(),saved);
    });
  }
  await t.test('OrdersProvider cannot bypass durable commands through historical core entry points',async()=>{
    await suspendPrior();const f=await fixture();
    const snapshot=async()=> (await owner.query(`SELECT to_jsonb(d) dispatch,to_jsonb(p) payment,
      (SELECT count(*) FROM sgci.external_command_attempts WHERE order_id=o.id) attempts,
      (SELECT count(*) FROM sgci.external_checks WHERE order_id=o.id) checks
      FROM sgci.external_orders o JOIN sgci.external_dispatch d ON d.order_id=o.id JOIN sgci.payments p ON p.id=o.payment_id WHERE o.id=$1`,[f.id])).rows;
    const before=await snapshot();
    await assert.rejects(core.dispatch(principal,f.id,f.provider),{code:'FORBIDDEN'});
    await assert.rejects(core.refresh(f.id,f.provider),{code:'FORBIDDEN'});
    await assert.rejects(core.recover(principal,f.id,f.provider),{code:'FORBIDDEN'});
    const o=await core.operation(f.id,f.provider);
    await assert.rejects(f.provider.create(o),{code:'FORBIDDEN'});
    await assert.rejects(f.provider.lookup(o),{code:'FORBIDDEN'});
    assert.deepEqual(await snapshot(),before);assert.equal(f.calls.length,0);
    // The only supported path still persists the claim and transaction identity.
    assert.equal((await commands().execute(f.id,'CREATE',f.provider,principal)).status,'VERIFIED');
    const after=await snapshot();assert.equal(after[0].attempts,'1');
    const dispatched=await core.operation(f.id,f.provider);
    const state=(await owner.query('SELECT * FROM sgci.external_adapter_state WHERE order_id=$1',[f.id])).rows[0];
    assert.ok(state.remote_payment_id);assert.equal(state.lease_token,null);
    const calls=f.calls.length;
    await assert.rejects(core.refresh(f.id,f.provider),{code:'FORBIDDEN'});
    await assert.rejects(core.recover(principal,f.id,f.provider),{code:'FORBIDDEN'});
    await assert.rejects(f.provider.lookup(dispatched),{code:'FORBIDDEN'});
    assert.equal(f.calls.length,calls);assert.deepEqual(await snapshot(),after);
    assert.deepEqual((await owner.query('SELECT * FROM sgci.external_adapter_state WHERE order_id=$1',[f.id])).rows[0],state);
    f.b.transactions.payments[0].id='PAYwrong';
    assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'INVALID');
    assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'PENDIENTE');
  });
  await t.test('authentication failure durably blocks the account before subsequent commands', async () => {
    await suspendPrior();now+=60000;const f=await fixture();f.set(async()=>({authenticated:false,status:401}));
    assert.equal((await commands().execute(f.id,'CREATE',f.provider,principal)).status,'INVALID');
    const g=await fixture();await assert.rejects(commands().execute(g.id,'CREATE',g.provider,principal),{code:'FORBIDDEN'});assert.equal(g.calls.length,0);
  });


});
