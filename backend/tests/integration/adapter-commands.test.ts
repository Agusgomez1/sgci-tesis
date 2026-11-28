import { PaymentPolling } from '../../src/payments/polling.ts';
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
import { paymentLabel, monitoringLabel } from '../../src/shared/payments.ts';
import { ExternalPaymentService } from '../../src/sales/external.ts';
import { openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { OrdersProvider } from '../../src/payments/orders-provider.ts';
import { PaymentCommands } from '../../src/payments/commands.ts';
import type { OrdersRequest, OrdersResponse } from '../../src/payments/orders-provider.ts';
import { grantLocalPayments } from '../fixtures/local-payments.ts';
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
  await t.test('Point debit cancellation ACK or lost response cannot replace a definitive GET or prove terminal availability', async () => {
    for(const mode of ['accepted','lost','unexpected-202']){
      await suspendPrior();const f=await fixture('POINT');await commands().execute(f.id,'CREATE',f.provider,principal);
      f.set(async()=>({authenticated:true,status:200,body:f.b}));await commands().execute(f.id,'QUERY',f.provider,principal);
      f.set(async()=>{if(mode==='lost')throw Error('lost');return{authenticated:true,status:mode==='unexpected-202'?202:200};});
      assert.equal((await commands().execute(f.id,'CANCEL',f.provider,principal)).status,mode==='accepted'?'ACCEPTED':'UNCERTAIN');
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
