import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { AuthService,createInitialAdministrator } from '../../src/auth/service.ts';
import { SaleService } from '../../src/sales/service.ts';
import { SaleResolutionService } from '../../src/sales/resolution.ts';
import { ExternalPaymentService } from '../../src/sales/external.ts';
import { openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { OrdersProvider } from '../../src/payments/orders-provider.ts';
import type { OrdersRequest,OrdersResponse } from '../../src/payments/orders-provider.ts';
import { PaymentCommands } from '../../src/payments/commands.ts';
import { PaymentPolling } from '../../src/payments/polling.ts';
import { reconciliationOffsets } from '../../src/payments/reconciliation.ts';
import { grantLocalPayments } from '../fixtures/local-payments.ts';
import { response } from '../fixtures/orders.ts';

test('durable reconciliation and immutable administrative resolution in isolated PostgreSQL',async t=>{
  assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
  const config=readDatabaseConfig(process.env);assert.match(config.database,/^sgci_[a-z0-9_]*test$/);
  const owner=createDatabasePool(config),role=process.env.SGCI_TEST_APP_USER!;
  const appConfig={...config,user:role,password:process.env.SGCI_TEST_APP_PASSWORD!},app=createDatabasePool(appConfig);
  t.after(async()=>{await app.end();await owner.end();});
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"','"'+role+'"'));
  await grantLocalPayments(owner,role);
  await createInitialAdministrator(owner,'reconciliation.local','Ficticio','Contraseña sintética aislada de conciliación');
  const auth=new AuthService(app,readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:'http://localhost:5173'}));
  const {principal}=await auth.login('reconciliation.local','Contraseña sintética aislada de conciliación','192.0.2.1','WEB');
  const scope=await openLocalPaymentScope(app),core=new ExternalPaymentService(app,scope),sales=new SaleService(app);
  let now=Date.now(),account=1000;
  const commands=()=>new PaymentCommands(app,scope,()=>now),polling=()=>new PaymentPolling(app,scope,()=>now);
  const fixture=async(channel:'QR'|'POINT'='QR',priorResource?:OrdersProvider['resource'],instrument:'DEBITO'|'CREDITO'='DEBITO')=>{
    const product=randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Ficticio','',100,0,2)",[product]);
    const sale=await sales.create(principal,{id:randomUUID(),items:[{productId:product,quantity:1}]});
    const resource=priorResource??{channel,environment:'test' as const,accountId:String(++account),applicationId:'456',resourceId:randomUUID()};
    const id=await core.prepare(principal,sale.id,{revisionId:sale.revisionId,accepted:true,instrument:channel==='QR'?null:instrument},resource);
    const calls:OrdersRequest[]=[];let reply:(q:OrdersRequest)=>Promise<OrdersResponse>;
    const provider=new OrdersProvider(app,scope,resource,{send:async q=>{calls.push(q);return reply(q);}},()=>now);
    const o=await core.operation(id,provider),b=response(o);b.id='ORD'+id;b.user_id=Number(resource.accountId);b.created_date=new Date(now).toISOString();
    reply=async q=>({authenticated:true,status:q.method==='GET'?200:201,body:b});
    assert.equal((await commands().execute(id,'CREATE',provider,principal)).status,'VERIFIED');
    return {id,sale,product,provider,b,calls,set:(r:typeof reply)=>{reply=r;}};
  };
  type Fixture=Awaited<ReturnType<typeof fixture>>;
  const track=async(f:Fixture)=>(await app.query('SELECT * FROM sgci.external_reconciliation WHERE order_id=$1',[f.id])).rows[0]!;
  const close=async(f:Fixture,outcome:'canceled'|'expired'='canceled')=>{
    f.b.status=f.b.status_detail=f.b.transactions.payments[0].status=outcome;
    f.b.transactions.payments[0].status_detail=outcome==='canceled'?'canceled_by_api':'expired';now+=1100;
    assert.equal((await commands().execute(f.id,'QUERY',f.provider,principal)).status,'VERIFIED');
    return (await track(f)).started_at.getTime() as number;
  };
  const approve=(f:Fixture)=>{
    const p=f.b.transactions.payments[0];f.b.status='processed';f.b.status_detail='processed';p.status='processed';p.status_detail='accredited';
    f.b.total_paid_amount=p.paid_amount='100.00';p.payment_method={type:'account_money',id:'account_money'};
  };
  const refund=(f:Fixture)=>{
    const p=f.b.transactions.payments[0];f.b.status=f.b.status_detail=p.status=p.status_detail='refunded';p.refunded_amount='100.00';
    f.b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:p.id,amount:'100.00',status:'processed'}];
  };
  const isolate=async()=>{
    await owner.query("UPDATE sgci.external_poll_schedule SET state='SUSPENDED',reason='BUDGET' WHERE state='READY'");
    await owner.query("UPDATE sgci.external_reconciliation SET state='SUSPENDED',reason='HORIZON' WHERE state='READY'");
  };
  await t.test('six exact slots, shared manual/automatic counter, restart and immutable horizon',async()=>{
    await isolate();const f=await fixture('POINT'),start=await close(f,'expired');
    for(let i=0;i<6;i++){
      now=start+reconciliationOffsets[i]!;
      if(i===2){
        const restarted=createDatabasePool(appConfig);
        try {const fresh=await openLocalPaymentScope(restarted);const provider=new OrdersProvider(restarted,fresh,f.provider.resource,{send:async()=>({authenticated:true,status:200,body:f.b})},()=>now);
          assert.equal((await new PaymentPolling(restarted,fresh,()=>now).recover(principal,f.id,provider)).status,'VERIFIED');
        }finally{await restarted.end();}
      }else if(i%2)assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');
      else assert.equal((await polling().tick(async()=>f.provider))[0]!.status,'VERIFIED');
      const r=await track(f);assert.equal(r.attempts,i+1);assert.equal(r.started_at.getTime(),start);assert.equal(r.deadline.getTime(),start+86400000);
      assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');
    }
    const r=await track(f);assert.equal(r.reason,'BUDGET');
    assert.equal((await app.query('SELECT total_attempts FROM sgci.external_poll_schedule WHERE order_id=$1',[f.id])).rows[0].total_attempts,1);
    now=start+86400001;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');
    await assert.rejects(polling().recover(principal,f.id,f.provider,true));
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_occupancy WHERE order_id=$1',[f.id])).rows[0].n,1);
    for(const sql of ["attempts=0","started_at=started_at+interval '1 second',deadline=deadline+interval '1 second'","next_at=started_at"]){
      await assert.rejects(owner.query('UPDATE sgci.external_reconciliation SET '+sql+' WHERE order_id=$1',[f.id]));
    }
    await assert.rejects(owner.query('DELETE FROM sgci.external_reconciliation WHERE order_id=$1',[f.id]));
  });
  await t.test('missed intervals never cause bursts; overdue horizon closes without a GET or resource release',async()=>{
    await isolate();const f=await fixture('POINT'),start=await close(f,'expired');now=start+7200000;
    assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');
    assert.equal((await track(f)).next_at.getTime(),start+21600000);
    now+=1100;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');
    const count=f.calls.length;now=start+86400000;
    assert.equal((await polling().tick(async()=>f.provider))[0]!.status,'BUSY');assert.equal(f.calls.length,count);
    assert.equal((await track(f)).reason,'HORIZON');assert.equal((await track(f)).attempts,1);
  });
  await t.test('18 active queries plus six reconciliation queries is the ordinary maximum of 24',async()=>{
    await isolate();const f=await fixture('POINT');
    for(let cycle=0;cycle<3;cycle++){
      if(cycle){now+=60001;assert.equal((await polling().recover(principal,f.id,f.provider,true)).status,'VERIFIED');}
      for(let i=cycle?1:0;i<6;i++){
        now+=1100;
        if(cycle===2 && i===5)f.b.status=f.b.status_detail=f.b.transactions.payments[0].status=f.b.transactions.payments[0].status_detail='expired';
        assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');
      }
    }
    const start=(await track(f)).started_at.getTime();
    for(const offset of reconciliationOffsets){now=start+offset;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');}
    now+=1100;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');
    const budgets=(await app.query('SELECT s.total_attempts,r.attempts FROM sgci.external_poll_schedule s JOIN sgci.external_reconciliation r USING(order_id) WHERE order_id=$1',[f.id])).rows[0];
    assert.deepEqual(budgets,{total_attempts:18,attempts:6});assert.equal(f.calls.filter(q=>q.method==='GET').length,24);
  });
  await t.test('reservation survives executor death before completion and skips the consumed slot',async()=>{
    await isolate();const f=await fixture(),start=await close(f);now=start+60000;
    // Emulate the durable state left after SIGKILL between reservation commit and response.
    const {reserveReconciliation}=await import('../../src/payments/reconciliation.ts');const c=await app.connect();
    try {await c.query('BEGIN');assert.equal(await reserveReconciliation(c,await core.operation(f.id,f.provider),now),'RECONCILIATION');
      await c.query('UPDATE sgci.external_adapter_state SET lease_token=$2,lease_until=$3 WHERE order_id=$1',[f.id,randomUUID(),new Date(now+5000)]);await c.query('COMMIT');
    }finally{c.release();}
    now+=6000;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');assert.equal((await track(f)).attempts,1);
    now=start+300000;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');assert.equal((await track(f)).attempts,2);
  });
  await t.test('concurrent queries reserve once; crashed lease consumes quota and does not allow a catch-up request',async()=>{
    await isolate();const f=await fixture(),start=await close(f);now=start+60000;
    let release!:()=>void;f.set(()=>new Promise(resolve=>{release=()=>resolve({authenticated:true,status:200,body:f.b});}));
    const first=polling().recover(principal,f.id,f.provider);
    for(let i=0;!release&&i<1000;i++)await new Promise(resolve=>setTimeout(resolve,1));assert.ok(release);
    assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');assert.equal((await track(f)).attempts,1);
    now+=6000;release();assert.equal((await first).status,'UNCERTAIN');
    f.set(async()=>({authenticated:true,status:200,body:f.b}));assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');
    now=start+300000;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');assert.equal((await track(f)).attempts,2);
  });
  await t.test('429 respects Retry-After across manual, automatic and extraordinary requests',async()=>{
    await isolate();const f=await fixture(),start=await close(f);now=start+60000;
    f.set(async()=>({authenticated:true,status:429,retryAfter:'86400'}));
    assert.equal((await polling().recover(principal,f.id,f.provider)).status,'RATE_LIMITED');
    const count=f.calls.length;now=start+86400001;
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'STATUS',requestId:randomUUID()})).status,'BUSY');
    assert.equal(f.calls.length,count);assert.equal((await track(f)).attempts,1);
  });
  for(const category of ['INVALID','RETRY_AFTER','AUTHENTICATION'] as const)await t.test(`${category} blocks ordinary and administrative queries after budget expiry`,async()=>{
    await isolate();const f=await fixture(),start=await close(f);now=start+60000;
    f.set(async()=>category==='INVALID'?{authenticated:true,status:200,body:{}}:category==='RETRY_AFTER'?{authenticated:true,status:429,retryAfter:'invalid'}:{authenticated:false,status:401});
    await polling().recover(principal,f.id,f.provider);const count=f.calls.length;now=start+86400001;
    const before=await track(f);
    if(category==='AUTHENTICATION')await assert.rejects(polling().administrativeQuery(principal,f.id,f.provider,{purpose:'STATUS',requestId:randomUUID()}));
    else assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'STATUS',requestId:randomUUID()})).status,'BUSY');
    assert.equal(f.calls.length,count);assert.deepEqual(await track(f),before);
  });
  await t.test('extraordinary query is administrative, explicit, durable, bounded to one GET and deduplicated',async()=>{
    await isolate();const f=await fixture(),start=await close(f);now=start+86400001;
    const request={purpose:'STATUS' as const,requestId:randomUUID()};
    for(const actor of [{...principal,role:'CAJERO' as const},{...principal,channel:'MOBILE' as const}])
      await assert.rejects(polling().administrativeQuery(actor,f.id,f.provider,request),{code:'FORBIDDEN'});
    const cashier=randomUUID();
    await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash,active) SELECT $1,$2,'Ficticio',password_hash,false FROM sgci.users WHERE id=$3",[cashier,'cashier.'+cashier,principal.userId]);
    await assert.rejects(polling().administrativeQuery({...principal,userId:cashier},f.id,f.provider,request),{code:'FORBIDDEN'});
    await owner.query('UPDATE sgci.users SET active=true WHERE id=$1',[cashier]);
    await assert.rejects(polling().administrativeQuery({...principal,userId:cashier},f.id,f.provider,request),{code:'FORBIDDEN'});
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,request)).status,'VERIFIED');now+=1100;
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,request)).status,'BUSY');
    const r=await track(f);assert.equal(r.attempts,0);assert.equal(r.extraordinary_attempts,1);assert.equal(r.started_at.getTime(),start);
    const a=(await app.query('SELECT actor_id,query_budget,query_purpose FROM sgci.external_command_attempts WHERE request_id=$1',[request.requestId])).rows[0];
    assert.deepEqual(a,{actor_id:principal.userId,query_budget:'EXTRAORDINARY',query_purpose:'STATUS'});
  });
  for (const [state, detail] of [['action_required','check_on_terminal'], ['failed','in_review']] as const) {
    await t.test(`Point ${detail} retains identity and terminal until an ordinary correlated approval`, async () => {
      await isolate();
      const f = await fixture('POINT', undefined, 'CREDITO');
      const order = await core.operation(f.id, f.provider);
      const recover = () => polling().recover(principal, f.id, f.provider);
      const next = () => fixture('POINT', f.provider.resource);
      f.b.status = f.b.status_detail = f.b.transactions.payments[0].status = state;
      f.b.transactions.payments[0].status_detail = detail;
      now += 2000;
      assert.equal((await recover()).status, 'VERIFIED');
      const review = await sales.get(principal, f.sale.id);
      assert.equal(review.payment!.state, 'PENDIENTE');
      assert.equal(review.payment!.external!.status, 'REVIEW');
      assert.equal(review.payment!.external!.requiresAdministrator, true);
      assert.equal(review.payment!.external!.resourceOccupied, true);
      await assert.rejects(next(), {code:'PAYMENT_CONFLICT'});
      assert.deepEqual(await core.operation(f.id, f.provider), order);
      assert.equal((await app.query('SELECT stock FROM sgci.products WHERE id=$1',[f.product])).rows[0].stock, 2);
      now += 60001;
      assert.equal((await recover()).status, 'BUSY');
      assert.equal((await polling().recover(principal, f.id, f.provider, true)).status, 'VERIFIED');
      approve(f);
      f.b.transactions.payments[0].payment_method = {type:'credit_card', id:'visa', installments:1};
      now += 2000;
      assert.equal((await recover()).status, 'VERIFIED');
      const paid = await sales.get(principal, f.sale.id);
      assert.equal(paid.state, 'CONFIRMADA');
      assert.equal(paid.payment!.external!.resourceOccupied, false);
      assert.equal((await recover()).status, 'BUSY');
      assert.equal((await app.query('SELECT difference FROM sgci.stock_movements WHERE sale_id=$1',[f.sale.id])).rows.length, 1);
      assert.equal((await app.query('SELECT stock FROM sgci.products WHERE id=$1',[f.product])).rows[0].stock, 1);
      await next();
      assert.deepEqual(f.calls.map(q => [q.method,q.path]), [
        ['POST','/v1/orders'], ...Array.from({length:3}, () => ['GET','/v1/orders/'+order.externalId]),
      ]);
    });
  }
  await t.test('Point review followed by stale created cannot authorize a synchronous debit cancellation', async () => {
    await isolate();
    const f = await fixture('POINT');
    const payment = f.b.transactions.payments[0];
    f.b.status = f.b.status_detail = payment.status = 'action_required';
    payment.status_detail = 'check_on_terminal';
    now += 2000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
    await assert.rejects(commands().execute(f.id, 'CANCEL', f.provider, principal), {code:'PAYMENT_CONFLICT'});
    f.b.status = f.b.status_detail = payment.status = payment.status_detail = 'created';
    now += 2000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'INVALID');
    await assert.rejects(commands().execute(f.id, 'CANCEL', f.provider, principal), {code:'PAYMENT_CONFLICT'});
    const sale = await sales.get(principal, f.sale.id);
    assert.equal(sale.payment!.external!.status, 'REVIEW');
    assert.equal(sale.payment!.external!.resourceOccupied, true);
    assert.equal(f.calls.filter(q => q.method === 'POST').length, 1);
  });
  for (const status of [202,409]) await t.test(`Point cancel ${status} cannot displace an in-flight payment`, async () => {
    await isolate();
    const f = await fixture('POINT');
    now += 2000;
    await polling().recover(principal, f.id, f.provider);
    f.set(async () => ({authenticated:true,status}));
    assert.equal((await commands().execute(f.id, 'CANCEL', f.provider, principal)).status, 'UNCERTAIN');
    await assert.rejects(commands().execute(f.id, 'CANCEL', f.provider, principal));
    f.b.status = f.b.status_detail = f.b.transactions.payments[0].status = 'at_terminal';
    f.b.transactions.payments[0].status_detail = 'cancellation_requested';
    f.set(async () => ({authenticated:true,status:200,body:f.b}));
    now += 2000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
    const pending = (await sales.get(principal, f.sale.id)).payment!;
    assert.equal(pending.state, 'PENDIENTE');
    assert.equal(pending.external!.status, 'CANCEL_REQUESTED');
    assert.equal(pending.external!.resourceOccupied, true);
    now += 2000;
    if (status === 409) {
      approve(f);
      f.b.transactions.payments[0].payment_method = {type:'debit_card',id:'debvisa'};
      assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
      assert.equal((await sales.get(principal,f.sale.id)).state,'CONFIRMADA');
      assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'BUSY');
    } else {
      f.b.status = f.b.status_detail = f.b.transactions.payments[0].status = 'canceled';
      f.b.transactions.payments[0].status_detail = 'canceled_by_api';
      assert.equal((await polling().recover(principal, f.id, f.provider)).status,'UNCERTAIN');
      assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'PENDIENTE');
    }
    assert.equal((await app.query('SELECT id FROM sgci.stock_movements WHERE sale_id=$1',[f.sale.id])).rowCount, status === 409 ? 1 : 0);
    assert.equal((await sales.get(principal,f.sale.id)).payment!.external!.resourceOccupied,true);
    assert.equal(f.calls.filter(q => q.method === 'POST').length, 2);
  });
  await t.test('Point credit expiry permits a successor, which survives duplicate evidence and a late approval', async () => {
    await isolate();
    const f = await fixture('POINT', undefined, 'CREDITO');
    const start = await close(f,'expired');
    assert.equal((await track(f)).deadline.getTime(), start + 86400000);
    const successor = await fixture('POINT', f.provider.resource);
    now = start + 60000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
    approve(f);
    f.b.transactions.payments[0].payment_method = {type:'credit_card', id:'visa', installments:1};
    now = start + 300000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
    assert.equal((await track(f)).reason, 'LATE_APPROVAL');
    assert.equal((await track(f)).started_at.getTime(),start);
    assert.equal((await sales.get(principal,f.sale.id)).payment!.state,'CANCELADO');
    const nextSale = await sales.get(principal,successor.sale.id);
    assert.equal(nextSale.payment!.state,'PENDIENTE');
    assert.equal(nextSale.payment!.external!.resourceOccupied,true);
    assert.equal((await app.query('SELECT id FROM sgci.stock_movements WHERE sale_id IN ($1,$2)',[f.sale.id,successor.sale.id])).rowCount,0);
  });
  await t.test('only a verified QR expiry releases the register; reconciliation protects its successor', async () => {
    await isolate();
    const f = await fixture('QR');
    const occupant = async () => (await app.query(
      'SELECT order_id FROM sgci.external_occupancy WHERE account_id=$1 AND resource_id=$2',
      [f.provider.resource.accountId, f.provider.resource.resourceId])).rows;
    now += 15 * 60000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'BUSY');
    assert.deepEqual(await occupant(), [{order_id: f.id}]);
    f.set(async () => { throw Error('synthetic timeout'); });
    assert.equal((await polling().recover(principal, f.id, f.provider, true)).status, 'UNCERTAIN');
    assert.deepEqual(await occupant(), [{order_id: f.id}]);
    f.set(async () => ({authenticated: true, status: 200, body: f.b}));
    const start = await close(f, 'expired');
    assert.deepEqual(await occupant(), []);
    assert.equal((await track(f)).deadline.getTime(), start + 24 * 3600000);
    const successor = await fixture('QR', f.provider.resource);
    now = start + 60000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
    assert.deepEqual(await occupant(), [{order_id: successor.id}]);
    approve(f);
    now = start + 300000;
    assert.equal((await polling().recover(principal, f.id, f.provider)).status, 'VERIFIED');
    assert.equal((await track(f)).reason, 'LATE_APPROVAL');
    assert.equal((await track(f)).started_at.getTime(), start);
    assert.equal((await sales.get(principal, f.sale.id)).payment!.state, 'CANCELADO');
    assert.equal((await sales.get(principal, successor.sale.id)).payment!.state, 'PENDIENTE');
    assert.deepEqual(await occupant(), [{order_id: successor.id}]);
    assert.equal((await app.query('SELECT id FROM sgci.stock_movements WHERE sale_id IN ($1,$2)', [f.sale.id, successor.sale.id])).rowCount, 0);
  });
  await t.test('late approval and verified total refund resolve only the incident; successor occupancy, original states and stock stay untouched',async()=>{
    await isolate();const f=await fixture(),start=await close(f);
    const original=await sales.get(principal,f.sale.id);
    await new SaleResolutionService(app).cancel(principal,f.sale.id,{revisionId:original.revisionId,paymentId:original.payment!.id,confirmed:true,noCashReceived:true});
    const successor=await fixture('QR',f.provider.resource);approve(f);now=start+60000;
    assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');
    assert.equal((await track(f)).reason,'LATE_APPROVAL');
    const snapshot=async()=>(await owner.query(`SELECT to_jsonb(s) sale,to_jsonb(p) payment,to_jsonb(i) incident,
      (SELECT count(*) FROM sgci.stock_movements WHERE sale_id=s.id) movements,
      (SELECT count(*) FROM sgci.external_occupancy WHERE order_id=$2) successor,
      (SELECT count(*) FROM sgci.refunds WHERE sale_id=s.id) ordinary_refunds
      FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id JOIN sgci.external_orders o ON o.payment_id=p.id
      JOIN sgci.external_incidents i ON i.order_id=o.id WHERE o.id=$1`,[f.id,successor.id])).rows;
    const before=await snapshot();assert.equal(before[0].sale.state,'CANCELADA');assert.equal(before[0].payment.state,'CANCELADO');
    assert.equal(before[0].movements,'0');assert.equal(before[0].successor,'1');assert.equal(before[0].ordinary_refunds,'0');
    await assert.rejects(polling().resolveLateApproval(principal,f.id,randomUUID()));
    now+=1100;assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'STATUS',requestId:randomUUID()})).status,'VERIFIED');
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_incidents WHERE order_id=$1',[f.id])).rows[0].n,1);
    refund(f);now+=1100;const intent={purpose:'REFUND' as const,requestId:randomUUID()};
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,intent)).status,'VERIFIED');
    const proof=(await app.query('SELECT id FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].id;
    await assert.rejects(polling().resolveLateApproval({...principal,role:'CAJERO'},f.id,proof),{code:'FORBIDDEN'});
    await assert.rejects(polling().resolveLateApproval({...principal,channel:'MOBILE'},f.id,proof),{code:'FORBIDDEN'});
    await assert.rejects(polling().resolveLateApproval(principal,successor.id,proof));
    await Promise.all([polling().resolveLateApproval(principal,f.id,proof),polling().resolveLateApproval(principal,f.id,proof)]);
    assert.equal((await track(f)).reason,'RESOLVED');assert.deepEqual(await snapshot(),before);
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_incident_resolutions WHERE order_id=$1',[f.id])).rows[0].n,1);
    for(const table of ['external_refund_evidence','external_incident_resolutions','external_incidents'])
      await assert.rejects(owner.query(`DELETE FROM sgci.${table} WHERE order_id=$1`,[f.id]));
    assert(f.calls.slice(1).every(q=>q.method==='GET')); // No refund instruction.
    await assert.rejects(new PaymentPolling(app).resolveLateApproval(principal,f.id,proof),{code:'FORBIDDEN'});
  });
  await t.test('incoherent processing, mismatched refund and protected later failure never close an incident',async()=>{
    for(const kind of ['processing','wrong-payment','later-invalid'] as const){
      await isolate();const f=await fixture(),start=await close(f);approve(f);now=start+60000;
      await polling().recover(principal,f.id,f.provider);refund(f);now+=1100;
      if(kind==='processing')f.b.transactions.refunds[0].status='processing';
      if(kind==='wrong-payment')f.b.transactions.refunds[0].transaction_id='PAYwrong';
      const result=await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'REFUND',requestId:randomUUID()});
      if(kind==='later-invalid'){
        assert.equal(result.status,'VERIFIED');const proof=(await app.query('SELECT id FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].id;
        now+=1100;f.b.currency='USD';assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'REFUND',requestId:randomUUID()})).status,'INVALID');
        await assert.rejects(polling().resolveLateApproval(principal,f.id,proof));
      }else{
        assert.equal(result.status,'INVALID');assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].n,0);
      }
      assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_incident_resolutions WHERE order_id=$1',[f.id])).rows[0].n,0);
    }
  });
  for(const purpose of ['REFUND','STATUS'] as const)await t.test(`${purpose}: QR processing persists pending across restart; later processed allows explicit resolution`,async()=>{
    await isolate();const f=await fixture(),start=await close(f);approve(f);now=start+60000;
    await polling().recover(principal,f.id,f.provider);
    const incident=(await app.query('SELECT * FROM sgci.external_incidents WHERE order_id=$1',[f.id])).rows[0];
    const original=await sales.get(principal,f.sale.id);
    f.b.status_detail='accredited';f.b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:f.b.transactions.payments[0].id,status:'processing',amount:'100.00'}];
    now+=1100;const intent={purpose,requestId:randomUUID()};
    assert.deepEqual(await polling().administrativeQuery(principal,f.id,f.provider,intent),{status:'VERIFIED',refundState:'PENDING'});
    assert.equal((await track(f)).reason,'LATE_APPROVAL');assert.equal((await track(f)).attempts,2);
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].n,0);
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_incident_resolutions WHERE order_id=$1',[f.id])).rows[0].n,0);
    await assert.rejects(polling().resolveLateApproval(principal,f.id,randomUUID()));
    const calls=f.calls.length;now+=1100;
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,intent)).status,'BUSY');
    assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');assert.equal(f.calls.length,calls);
    assert.deepEqual((await app.query('SELECT * FROM sgci.external_incidents WHERE order_id=$1',[f.id])).rows[0],incident);
    assert.deepEqual(await sales.get(principal,f.sale.id),original);
    const restarted=createDatabasePool(appConfig);
    try{
      const fresh=await openLocalPaymentScope(restarted);
      assert.equal((await restarted.query('SELECT last_outcome FROM sgci.external_adapter_state WHERE order_id=$1',[f.id])).rows[0].last_outcome,'REFUND_PENDING');
      refund(f);now+=1100;
      const provider=new OrdersProvider(restarted,fresh,f.provider.resource,{send:async q=>{assert.equal(q.method,'GET');return {authenticated:true,status:200,body:f.b};}},()=>now);
      const p=new PaymentPolling(restarted,fresh,()=>now);
      assert.deepEqual(await p.administrativeQuery(principal,f.id,provider,{purpose:'REFUND',requestId:randomUUID()}),{status:'VERIFIED',refundState:'PROCESSED'});
      assert.equal((await track(f)).attempts,3);assert.equal((await track(f)).started_at.getTime(),start);assert.equal((await track(f)).deadline.getTime(),start+86400000);
      const proof=(await restarted.query('SELECT id FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].id;
      await p.resolveLateApproval(principal,f.id,proof);assert.equal((await track(f)).reason,'RESOLVED');
      assert.deepEqual((await app.query('SELECT * FROM sgci.external_incidents WHERE order_id=$1',[f.id])).rows[0],incident);
      assert.deepEqual(await sales.get(principal,f.sale.id),original);
    }finally{await restarted.end();}
  });
  for(const channel of ['QR','POINT'] as const)await t.test(`${channel}: STATUS finds processed refund without blocking or manufacturing REFUND evidence`,async()=>{
    await isolate();const f=await fixture(channel,undefined,'CREDITO'),start=await close(f,'expired');approve(f);
    if(channel==='POINT')f.b.transactions.payments[0].payment_method={type:'credit_card',id:'visa',installments:1};
    now=start+60000;assert.equal((await polling().recover(principal,f.id,f.provider)).status,'VERIFIED');
    refund(f);now+=1100;
    assert.deepEqual(await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'STATUS',requestId:randomUUID()}),{status:'VERIFIED',refundState:'PROCESSED'});
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].n,0);
    assert.equal((await track(f)).reason,'LATE_APPROVAL');
    now+=1100;assert.deepEqual(await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'REFUND',requestId:randomUUID()}),{status:'VERIFIED',refundState:'PROCESSED'});
    const proof=(await app.query('SELECT id FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].id;
    await polling().resolveLateApproval(principal,f.id,proof);assert.equal((await track(f)).reason,'RESOLVED');
  });
  await t.test('pending refund does not reset six-query budget, deadline or protected invalid state',async()=>{
    await isolate();const f=await fixture(),start=await close(f);approve(f);now=start+60000;await polling().recover(principal,f.id,f.provider);
    f.b.status_detail='accredited';f.b.transactions.refunds=[{id:'REFUNDlocal',transaction_id:f.b.transactions.payments[0].id,status:'processing',amount:'100.00'}];
    for(let i=0;i<5;i++){
      now+=1100;assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'REFUND',requestId:randomUUID()})).refundState,'PENDING');
    }
    const count=f.calls.length;now=start+86400001;
    assert.equal((await polling().recover(principal,f.id,f.provider)).status,'BUSY');assert.equal(f.calls.length,count);
    assert.equal((await track(f)).attempts,6);assert.equal((await track(f)).deadline.getTime(),start+86400000);
    f.b.transactions.refunds[0].amount='99.00';
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'REFUND',requestId:randomUUID()})).status,'INVALID');
    assert.equal((await track(f)).reason,'INVALID');assert.equal((await track(f)).extraordinary_attempts,1);
    refund(f);now+=1100;assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'REFUND',requestId:randomUUID()})).status,'BUSY');
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_refund_evidence WHERE order_id=$1',[f.id])).rows[0].n,0);
  });
  await t.test('STATUS refund handling requires an incident and cannot regress a verified processed refund to pending',async()=>{
    await isolate();const f=await fixture(),start=await close(f);approve(f);refund(f);now=start+60000;
    assert.equal((await polling().administrativeQuery(principal,f.id,f.provider,{purpose:'STATUS',requestId:randomUUID()})).status,'INVALID');
    assert.equal((await app.query('SELECT count(*)::int n FROM sgci.external_incidents WHERE order_id=$1',[f.id])).rows[0].n,0);
    const g=await fixture(),otherStart=await close(g);approve(g);now=otherStart+60000;await polling().recover(principal,g.id,g.provider);
    refund(g);now+=1100;assert.equal((await polling().administrativeQuery(principal,g.id,g.provider,{purpose:'STATUS',requestId:randomUUID()})).refundState,'PROCESSED');
    approve(g);g.b.status_detail='accredited';delete g.b.transactions.payments[0].refunded_amount;g.b.transactions.refunds[0].status='processing';now+=1100;
    assert.equal((await polling().administrativeQuery(principal,g.id,g.provider,{purpose:'REFUND',requestId:randomUUID()})).status,'INVALID');
    assert.equal((await track(g)).reason,'INVALID');
  });
});
