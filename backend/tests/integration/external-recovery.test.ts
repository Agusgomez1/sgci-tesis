import { openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { grantLocalPayments } from '../fixtures/local-payments.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { CashService } from '../../src/sales/cash.ts';
import { ExternalPaymentService } from '../../src/sales/external.ts';
import type { ExternalResource } from '../../src/sales/external.ts';
import type { ExternalOperation, ExternalOutcome, ExternalProvider, ProviderObservation } from '../../src/sales/provider.ts';
import { SaleResolutionService } from '../../src/sales/resolution.ts';
import { SaleService } from '../../src/sales/service.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import { RefundService } from '../../src/sales/refund.ts';

test('T87: núcleo con dobles locales, sin acreditación oficial', async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const owner = createDatabasePool(config); const appUser = process.env.SGCI_TEST_APP_USER!;
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  const appConfig = { ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! };
  const app = createDatabasePool(appConfig);
  t.after(async () => { await app.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE'); await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', '"' + appUser + '"'));
  await t.test('commercial SQL role has no external execution grants; local scope cannot bypass SQL', async () => {
    const rows = await app.query("SELECT has_function_privilege(current_user,'sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text)','EXECUTE') allowed");
    assert.equal(rows.rows[0].allowed, false);
    await assert.rejects(app.query('SELECT sgci.record_external_check(NULL,NULL)'), { code: '42501' });
  });
  await grantLocalPayments(owner, appUser);
  const password = 'Frase sintética exclusiva para recuperación';
  await createInitialAdministrator(owner, 'admin.recovery', 'Administrador ficticio', password);
  const auth = new AuthService(app, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: 'http://localhost:5173' }));
  const login = await auth.login('admin.recovery', password, '192.0.2.1', 'WEB'); const { principal } = login;
  const cashierId = randomUUID();
  await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash) SELECT $1,'cash.recovery','Cajero ficticio',password_hash FROM sgci.users WHERE id=$2", [cashierId,principal.userId]);
  const cashier = { ...principal, userId: cashierId, role: 'CAJERO' as const };
  const sales = new SaleService(app); const core = new ExternalPaymentService(app, await openLocalPaymentScope(app));
  const resolution = new SaleResolutionService(app); const cash = new CashService(app);
  const fixture = async (channel: 'QR' | 'POINT' = 'POINT', actor = principal, product?: string, resource?: ExternalResource, instrument = 'DEBITO') => {
    const productId = product ?? randomUUID();
    if (!product) await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Producto ficticio','',1.25,0,2)", [productId]);
    const sale = await sales.create(actor, { id: randomUUID(), items: [{ productId, quantity: 2 }] });
    const selected = resource ?? { channel, accountId: '123', applicationId: '456', environment: 'test', resourceId: randomUUID() } as const;
    const id = await core.prepare(actor, sale.id, { revisionId: sale.revisionId, accepted: true, instrument: channel === 'QR' ? null : instrument }, selected);
    return { id, sale, productId, resource: selected, actor };
  };
  const observation = (order: Readonly<ExternalOperation>, outcome: ExternalOutcome = 'APPROVED', available = true): ProviderObservation => ({
    authentication: 'AUTHENTICATED_QUERY', provider: order.provider, channel: order.channel, accountId: order.accountId,
    applicationId: order.applicationId, environment: order.environment, resourceId: order.resourceId,
    instrument: order.instrument, externalId: order.externalId ?? 'test_' + order.id, reference: order.reference,
    amount: order.amount, currency: order.currency, outcome, resourceAvailable: available,
  });
  const double = (f: Awaited<ReturnType<typeof fixture>>, outcome: ExternalOutcome = 'APPROVED', available = true): ExternalProvider => ({
    resource: f.resource, create: async order => ({ externalId: 'test_' + order.id }),
    lookup: async order => observation(order,outcome,available),
  });
  const state = async (id: string) => (await owner.query(`SELECT s.state sale,p.state payment,s.consolidation_blocker blocker,
    (SELECT count(*)::int FROM sgci.stock_movements WHERE sale_id=s.id) movements,
    (SELECT count(*)::int FROM sgci.external_occupancy WHERE order_id=o.id) occupied,
    (SELECT count(*)::int FROM sgci.external_checks WHERE order_id=o.id) checks,
    (SELECT count(*)::int FROM sgci.external_incidents WHERE order_id=o.id) incidents
    FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id JOIN sgci.sales s ON s.id=p.sale_id WHERE o.id=$1`, [id])).rows[0];

  await t.test('envío durable fuera de locks, respuesta perdida, reinicio y consulta sin identidad no crean otra operación', async () => {
    const f = await fixture(); const provider = double(f); let calls = 0;
    const before = (await app.query('SELECT * FROM sgci.external_orders WHERE id=$1', [f.id])).rows[0];
    provider.create = async order => {
      calls++; assert.equal(order.creationBody,before.creation_body); assert.equal(order.idempotencyKey,before.idempotency_key);
      assert.ok((await app.query('SELECT attempted_at FROM sgci.external_dispatch WHERE order_id=$1', [f.id])).rows[0].attempted_at);
      const probe = await owner.connect();
      try {
        await probe.query('BEGIN'); await probe.query("SET LOCAL lock_timeout='200ms'");
        await probe.query('SELECT id FROM sgci.sales WHERE id=$1 FOR UPDATE', [f.sale.id]);
        await probe.query('SELECT id FROM sgci.products WHERE id=$1 FOR UPDATE', [f.productId]);
      } finally { await probe.query('ROLLBACK'); probe.release(); }
      throw new Error('Synthetic lost response');
    };
    provider.lookup = async () => null;
    assert.equal((await core.dispatch(f.actor,f.id,provider)).status,'UNCERTAIN');
    const restartedPool = createDatabasePool(appConfig);
    try {
      const restarted = new ExternalPaymentService(restartedPool, await openLocalPaymentScope(restartedPool));
      assert.equal((await restarted.dispatch(f.actor,f.id,provider)).status,'UNCERTAIN');
      assert.equal((await restarted.recover(f.actor,f.id,provider)).status,'UNCERTAIN');
    } finally { await restartedPool.end(); }
    assert.equal(calls,1); assert.deepEqual((await app.query('SELECT * FROM sgci.external_orders WHERE id=$1',[f.id])).rows[0],before);
    assert.deepEqual(await state(f.id), { sale:'PENDIENTE',payment:'PENDIENTE',blocker:null,movements:0,occupied:1,checks:0,incidents:0 });
    const sale = await sales.get(principal,f.sale.id);
    await assert.rejects(resolution.cancel(principal,sale.id,{ revisionId:sale.revisionId,paymentId:sale.payment!.id,confirmed:true,noCashReceived:true }),{ code:'PAYMENT_CONFLICT' });
  });

  for (const channel of ['QR','POINT'] as const) await t.test(`${channel}: creación no aprueba, aprobación duplicada confirma una vez y desorden no retrocede`, async () => {
    const f = await fixture(channel); const provider = double(f,'PENDING',false);
    assert.equal((await core.dispatch(f.actor,f.id,provider)).status,'VERIFIED');
    assert.equal((await state(f.id)).payment,'PENDIENTE');
    provider.lookup = async order => observation(order);
    const results = await Promise.all(Array.from({ length:6 },() => core.refresh(f.id,provider)));
    assert.equal(new Set(results.map(r => 'receipt' in r ? r.receipt : null)).size,1);
    assert.deepEqual(await state(f.id),{ sale:'CONFIRMADA',payment:'APROBADO',blocker:null,movements:1,occupied:0,checks:2,incidents:0 });
    const sale = await sales.get(principal,f.sale.id); assert.equal(sale.fiscalObligation,'PENDIENTE');
    await assert.rejects(cash.start(principal,sale.id,{ revisionId:sale.revisionId,accepted:true }),{ code:'PAYMENT_CONFLICT' });
    await assert.rejects(cash.receive(principal,sale.id,{ paymentId:sale.payment!.id,received:true }),{ code:'PAYMENT_CONFLICT' });
    for (const outcome of ['PENDING','REJECTED','CANCEL_REQUESTED','REVIEW'] as const) {
      await core.refresh(f.id,double(f,outcome,false));
      assert.equal((await state(f.id)).payment,'APROBADO'); assert.equal((await state(f.id)).movements,1);
    }
    assert.equal((await app.query('SELECT last_outcome FROM sgci.external_dispatch WHERE order_id=$1',[f.id])).rows[0].last_outcome,'APPROVED');
  });

  await t.test('autenticidad y correlación: datos ajenos, neto, moneda, referencia, identidad y campos sensibles se rechazan sin persistencia', async () => {
    const f = await fixture(); const provider = double(f);
    const variants: Record<string,unknown>[] = [
      {authentication:'UNVERIFIED'}, {accountId:'999'}, {applicationId:'999'}, {environment:'production'}, {resourceId:'other'},
      {provider:'POSNET'}, {channel:'QR'}, {reference:randomUUID()}, {amount:'2.49'}, {amount:'2.500'}, {currency:'USD'},
      {instrument:'CREDITO'}, {externalId:''}, {outcome:'CANCEL_REQUESTED',resourceAvailable:true}, {unexpected:'must-not-persist'},
    ];
    for (const variant of variants) {
      provider.lookup = async order => ({ ...observation(order),...variant }) as ProviderObservation;
      await assert.rejects(core.refresh(f.id,provider),{ code:'PAYMENT_CONFLICT' });
      assert.equal((await state(f.id)).checks,0); assert.equal((await state(f.id)).occupied,1);
    }
    await assert.rejects(core.dispatch(principal,f.id,{ ...double(f),resource:{ ...f.resource,accountId:'999' } }),{ code:'PAYMENT_CONFLICT' });
    assert.equal((await app.query('SELECT external_id FROM sgci.external_orders WHERE id=$1',[f.id])).rows[0].external_id,null);
    await core.refresh(f.id,double(f,'PENDING',false));
    provider.lookup = async order => ({ ...observation(order),externalId:'different' });
    await assert.rejects(core.refresh(f.id,provider),{ code:'PAYMENT_CONFLICT' });
  });

  await t.test('aprobación persiste antes de consolidar; reinicio y proveedor caído permiten completar el hecho recibido', async () => {
    const f = await fixture(); const provider = double(f); let value: ProviderObservation | undefined;
    provider.lookup = async order => { value=observation(order); return value; };
    // Force a failure exactly after receipt commit, without changing business data or credentials.
    await owner.query(`REVOKE EXECUTE ON FUNCTION sgci.consolidate_external_sale(uuid) FROM "${appUser}"`);
    try { await assert.rejects(core.refresh(f.id,provider),{ code:'42501' }); }
    finally { await owner.query(`GRANT EXECUTE ON FUNCTION sgci.consolidate_external_sale(uuid) TO "${appUser}"`); }
    assert.ok(value); assert.equal((await state(f.id)).payment,'APROBADO'); assert.equal((await state(f.id)).sale,'PENDIENTE');
    provider.lookup = async () => { throw new Error('Synthetic network unavailable'); };
    await new ExternalPaymentService(app, await openLocalPaymentScope(app)).recover(principal,f.id,provider);
    assert.equal((await state(f.id)).sale,'CONFIRMADA'); assert.equal((await state(f.id)).movements,1);
  });

  await t.test('dos aprobaciones compiten por último stock; impedimento queda reservado a Administrador y terminal se libera aparte', async () => {
    const first = await fixture('POINT',cashier); const second = await fixture('QR',cashier,first.productId);
    await Promise.all([core.refresh(first.id,double(first)),core.refresh(second.id,double(second))]);
    const states = await Promise.all([state(first.id),state(second.id)]);
    assert.equal(states.filter(s => s.sale==='CONFIRMADA').length,1);
    assert.equal(states.filter(s => s.blocker==='INSUFFICIENT_STOCK').length,1);
    assert.ok(states.every(s => s.payment==='APROBADO' && s.occupied===0));
    const blocked = states[0].blocker ? first : second;
    await owner.query('UPDATE sgci.products SET stock=2 WHERE id=$1',[blocked.productId]);
    await core.recover(cashier,blocked.id,double(blocked));
    assert.equal((await state(blocked.id)).sale,'PENDIENTE');
    const sale = await sales.get(principal,blocked.sale.id);
    await assert.rejects(resolution.confirm(cashier,sale.id,{paymentId:sale.payment!.id,confirmed:true}),{code:'FORBIDDEN'});
    await resolution.confirm(principal,sale.id,{paymentId:sale.payment!.id,confirmed:true});
    assert.equal((await state(blocked.id)).sale,'CONFIRMADA'); assert.equal((await state(blocked.id)).movements,1);
  });

  await t.test('cancelación solicitada/revisión siguen inciertas; negativo definitivo exige cierre explícito; aprobación tardía conserva incidencia', async () => {
    const f = await fixture();
    for (const outcome of ['CANCEL_REQUESTED','REVIEW'] as const) {
      await core.refresh(f.id,double(f,outcome,false));
      assert.equal((await state(f.id)).payment,'PENDIENTE'); assert.equal((await state(f.id)).occupied,1);
    }
    await core.refresh(f.id,double(f,'CANCELLED',true));
    assert.equal((await state(f.id)).sale,'PENDIENTE');
    const sale = await sales.get(principal,f.sale.id);
    await resolution.cancel(principal,sale.id,{revisionId:sale.revisionId,paymentId:sale.payment!.id,confirmed:true,noCashReceived:true});
    const next = await fixture('POINT',principal,undefined,f.resource);
    await core.refresh(f.id,double(f));
    assert.equal((await state(f.id)).incidents,1); assert.equal((await state(f.id)).sale,'CANCELADA');
    assert.equal((await state(f.id)).movements,0); assert.equal((await state(next.id)).occupied,1);
    assert.equal((await app.query('SELECT count(*) FROM sgci.refunds WHERE sale_id=$1',[f.sale.id])).rows[0].count,'0');
    await assert.rejects(resolution.confirm(principal,sale.id,{paymentId:sale.payment!.id,confirmed:true}),{code:'PAYMENT_CONFLICT'});
    await assert.rejects(core.prepare(principal,sale.id,{revisionId:sale.revisionId,accepted:true,instrument:null},{...f.resource,channel:'QR'}),{code:'PAYMENT_CONFLICT'});
  });

  await t.test('Mobile y otro cajero no recuperan; desactivación no habilita nuevas acciones pero no pierde hechos aceptados', async () => {
    const f = await fixture('QR',cashier); const provider = double(f);
    await assert.rejects(core.recover({...principal,channel:'MOBILE'},f.id,provider),{code:'FORBIDDEN'});
    await assert.rejects(core.recover({...cashier,userId:randomUUID()},f.id,provider),{code:'FORBIDDEN'});
    await owner.query('UPDATE sgci.users SET active=false WHERE id=$1',[cashierId]);
    try {
      await assert.rejects(core.dispatch(cashier,f.id,provider),{code:'FORBIDDEN'});
      await assert.rejects(core.recover(cashier,f.id,provider),{code:'FORBIDDEN'});
      await core.refresh(f.id,provider);
      assert.equal((await state(f.id)).sale,'CONFIRMADA');
    } finally { await owner.query('UPDATE sgci.users SET active=true WHERE id=$1',[cashierId]); }
  });
  await t.test('fallo transaccional de movimiento conserva aprobación y revierte stock; repetición no elude excepción', async () => {
    const f = await fixture();
    await owner.query(`CREATE FUNCTION sgci.synthetic_movement_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic movement failure'; END; $$;
      CREATE TRIGGER synthetic_failure BEFORE INSERT ON sgci.stock_movements FOR EACH ROW EXECUTE FUNCTION sgci.synthetic_movement_failure()`);
    try { await core.refresh(f.id,double(f)); }
    finally { await owner.query('DROP TRIGGER synthetic_failure ON sgci.stock_movements; DROP FUNCTION sgci.synthetic_movement_failure()'); }
    assert.equal((await state(f.id)).blocker,'CONSOLIDATION_FAILED'); assert.equal((await state(f.id)).payment,'APROBADO');
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[f.productId])).rows[0].stock,2);
    await core.refresh(f.id,double(f)); assert.equal((await state(f.id)).movements,0);
    const sale = await sales.get(principal,f.sale.id);
    await resolution.confirm(principal,sale.id,{paymentId:sale.payment!.id,confirmed:true});
    assert.equal((await state(f.id)).movements,1);
  });
  await t.test('identidad externa única, cierre negativo no habilita envío atrasado y contradicción previa al cierre exige revisión', async () => {
    const f = await fixture(); await core.refresh(f.id,double(f,'REJECTED',false));
    await assert.rejects(core.dispatch(principal,f.id,double(f)),{code:'PAYMENT_CONFLICT'});
    await core.refresh(f.id,double(f));
    const sale = await sales.get(principal,f.sale.id);
    await assert.rejects(resolution.cancel(principal,sale.id,{revisionId:sale.revisionId,paymentId:sale.payment!.id,confirmed:true,noCashReceived:true}),{code:'PAYMENT_CONFLICT'});
    assert.equal((await state(f.id)).incidents,1); assert.equal((await state(f.id)).movements,0);
    const other = await fixture(); const duplicate = double(other);
    duplicate.lookup = async order => ({...observation(order),externalId:'test_'+f.id});
    await assert.rejects(core.refresh(other.id,duplicate),{code:'23505'});
    assert.equal((await state(other.id)).checks,0); assert.equal((await state(other.id)).payment,'PENDIENTE');
  });
  await t.test('correlación conserva importes ARS mayores que el entero seguro sin redondear ni imponer un techo al dominio local', async () => {
    const product = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Importe exacto','',9007199254740993.17,0,2)",[product]);
    const f = await fixture('QR',principal,product);
    await core.refresh(f.id,double(f));
    const sale = await sales.get(principal,f.sale.id);
    assert.equal(sale.payment!.amount,'18014398509481986.34'); assert.equal(sale.state,'CONFIRMADA');
  });
  await t.test('salida abrupta de proceso tras intento y tras aprobación: recuperación durable sin nuevo envío ni pérdida de aprobación', async () => {
    for (const stage of ['claim','approval']) {
      const f=await fixture();
      const child=spawnSync(process.execPath,[fileURLToPath(new URL('../fixtures/external-crash.mjs',import.meta.url)),stage,f.id,principal.userId],{
        env:{...process.env,PGUSER:appUser,PGPASSWORD:process.env.SGCI_TEST_APP_PASSWORD!},windowsHide:true,encoding:'utf8',timeout:10000,
      });
      assert.equal(child.status,27,'El proceso debe finalizar después del commit previsto'); assert.equal(child.stdout,'');
      const provider=double(f); let creates=0;
      provider.create=async () => {creates++;throw new Error('Unexpected creation');};
      provider.lookup=async () => null;
      if(stage === 'claim') {
        assert.equal((await core.dispatch(principal,f.id,provider)).status,'UNCERTAIN');
        assert.equal((await state(f.id)).occupied,1);assert.equal((await state(f.id)).payment,'PENDIENTE');
      } else {
        assert.equal((await state(f.id)).payment,'APROBADO');assert.equal((await state(f.id)).sale,'PENDIENTE');
        await core.recover(principal,f.id,provider);
        assert.equal((await state(f.id)).sale,'CONFIRMADA');assert.equal((await state(f.id)).movements,1);
      }
      assert.equal(creates,0);
    }
  });
  await t.test('T88: HTTP y parsers Web/Mobile leen cada medio persistido sin efectos, ni opciones de cobro externo', async () => {
    const web = await import(new URL('../../../web/src/api/sales.ts',import.meta.url).href);
    const mobile = await import(new URL('../../../mobile/src/sales.ts',import.meta.url).href);
    const readers = [login,await auth.login('cash.recovery',password,'192.0.2.2','WEB'),
      await auth.login('admin.recovery',password,'192.0.2.3','MOBILE'),await auth.login('cash.recovery',password,'192.0.2.4','MOBILE')];
    const routes = createAuthRoutes(auth); routes.use(createSaleRoutes(auth));
    const server = createApp(routes).listen(0,'127.0.0.1'); await once(server,'listening');
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      const call = (path: string, session = login, body?: unknown) => fetch(base+path,{method:body === undefined ? 'GET' : 'POST',
        headers:{'Content-Type':'application/json',Origin:'http://localhost:5173',...(session.principal.channel === 'MOBILE' ?
          {Authorization:`Bearer ${session.token}`} : {Cookie:`sgci_session=${session.token}`})},...(body === undefined ? {} : {body:JSON.stringify(body)})});
      const snapshot = async () => {
        const values: unknown[]=[];
        for (const table of ['sales','sale_revisions','sale_lines','payments','products','stock_movements','refunds','external_orders','external_dispatch','external_checks','external_incidents','external_occupancy']) {
          values.push((await owner.query(`SELECT to_jsonb(t) FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows);
        }
        return values;
      };
      for (const [channel,instrument] of [['QR',null],['POINT','DEBITO'],['POINT','CREDITO']] as const) {
        const f = await fixture(channel,principal,undefined,undefined,instrument ?? 'DEBITO');
        await core.refresh(f.id,double(f)); const original = await sales.get(principal,f.sale.id);
        assert.equal(original.payment!.method,channel === 'QR' ? 'MERCADO_PAGO' : 'POS');
        assert.equal(original.payment!.instrument,instrument); assert.ok(original.payment!.external?.lastCheckedAt);
        const before = await snapshot();
        for (const reader of readers) {
          const response = await call('/sales/'+f.sale.id,reader); assert.equal(response.status,200);
          const data = await response.json(); const parsed = reader.principal.channel === 'WEB' ? web.parseSale(data.sale) : mobile.parseSaleSummary(data.sale);
          assert.ok(parsed); assert.equal(parsed.payment.channel,channel); assert.equal(parsed.payment.provider,'MERCADO_PAGO');
          if (reader.principal.channel === 'MOBILE') assert.ok(Object.values(data.sale.actions).every(v => v === false));
          const encoded = JSON.stringify(data); for (const forbidden of ['accountId','applicationId','resourceId','idempotencyKey','creationBody','fingerprint']) assert.equal(encoded.includes(forbidden),false);
          const day = mobile.registrationDay(new Date(original.createdAt));
          const list = await call(`/sales?from=${day}&through=${day}&limit=100`,reader); assert.equal(list.status,200);
          const listing = await list.json();
          assert.ok(reader.principal.channel === 'WEB' ? web.parseSalePage(listing) : mobile.parseSales(listing,{kind:'list',filter:{from:day,through:day,state:''},after:null}).kind === 'page');
        }
        assert.deepEqual(await snapshot(),before);
        assert.equal((await call(`/sales/${f.sale.id}/cash-payment`,login,{revisionId:f.sale.revisionId,accepted:true})).status,409);
        assert.equal((await call(`/sales/${f.sale.id}/cash-payment/receive`,login,{paymentId:original.payment!.id,received:true})).status,409);
        assert.equal((await call(`/sales/${f.sale.id}/external-payment`,login,{})).status,404);
        assert.equal((await call(`/sales/${f.sale.id}/resolve`,readers[2],{paymentId:original.payment!.id,confirmed:true})).status,403);
        const refunds = new RefundService(app); const body = {paymentId:original.payment!.id,amount:original.total,refundedOn:mobile.registrationDay(),
          reason:'Devolución ficticia ya realizada',returned:true,receiptReference:null,missingReceiptReason:null};
        await assert.rejects(refunds.record(principal,f.sale.id,body),{code:'INVALID_INPUT'});
        const recorded = await refunds.record(principal,f.sale.id,{...body,missingReceiptReason:'Constancia sintética no disponible'});
        assert.equal(recorded.refund!.method,original.payment!.method);
        const serialized = JSON.parse(JSON.stringify(recorded)); assert.ok(web.parseSale(serialized));
        serialized.actions = {cancel:false,confirm:false,recordRefund:false,cancelRefunded:false}; assert.ok(mobile.parseSaleSummary(serialized));
      }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
