import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { OrdersProvider } from '../../src/payments/orders-provider.ts';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createDatabasePool } from '../../src/db/pool.ts';
import { AuthService } from '../../src/auth/service.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import { createApp } from '../../src/app.ts';
import { createRoutes } from '../../src/http/routes.ts';
import { assistedSaleReader, assistedRoutes } from '../../src/fiscal/assisted.ts';
import { academicPayments, openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { setAcademicPayments } from '../../../tools/deploy/academic-payments.ts';
import { parseSaleSummary } from '../../../mobile/src/sales.ts';

export async function verifyElectronic(db,owner,endpoint,product,prior) {
  const origin='http://127.0.0.1:3515', base=origin+'/api';
  assert.equal(db.host,'127.0.0.1');
  assert.equal(db.port,55659);
  const previous=process.env.NODE_ENV;
  process.env.NODE_ENV='test';
  let server,pool,demo;
  async function start(mode='simulated'){
    pool=createDatabasePool({...db,user:'sgci_app'});
    const config=readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:origin});
    const auth=new AuthService(pool,config);
    await assert.rejects(openLocalPaymentScope(pool));
    await assert.rejects(academicPayments(auth,'b'.repeat(64),mode));
    demo=await academicPayments(auth,endpoint,mode);
    const routes=createRoutes(()=>pool.query('SELECT 1'));
    routes.use(createAuthRoutes(auth),assistedRoutes(auth),demo.router,createSaleRoutes(auth,assistedSaleReader(pool,mode)));
    server=createApp(routes,undefined,undefined,config).listen(3515,'127.0.0.1');
    await once(server,'listening');
  }
  async function stop(){
    if(server?.listening) await new Promise(resolve=>server.close(resolve));
    if(pool && !pool.ended) await pool.end();
  }
  async function request(headers,path,body,status=200){
    const res=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=res.status===204?null:await res.json();
    assert.ok([status].flat().includes(res.status),path+' '+res.status+' '+(data?.error?.code??''));
    return data;
  }
  async function login(username,channel='web'){
    const r=await fetch(base+'/auth/'+channel+'/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username,password:db.password})});
    assert.equal(r.status,200);
    return channel==='web'?{cookie:r.headers.getSetCookie()[0].split(';')[0]}:{Authorization:'Bearer '+(await r.json()).sessionToken};
  }
  const one=async(sql,args)=>(await owner.query(sql,args)).rows[0];
  const stock=async()=>(await one('SELECT stock FROM sgci.products WHERE id=$1',[product])).stock;
  const count=async()=>(await one("SELECT used FROM rehearsal.daily WHERE business_day=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date"))?.used??0;
  const create=async(actor,id=product)=>(await request(actor,'/sales',{id:randomUUID(),items:[{productId:id,quantity:1}]},201)).sale;
  const path=s=>'/sales/'+s.id;
  const pay=(s,instrument=null)=>({revisionId:s.revisionId,accepted:true,channel:instrument?'POINT':'QR',instrument});
  const begin=(actor,s,kind,status)=>request(actor,path(s)+'/demo/start',pay(s,kind),status);
  const identity=async()=> (await owner.query('SELECT id,external_id,external_reference,idempotency_key FROM sgci.external_orders ORDER BY id')).rows;
  try {
    for(const username of ['caja.uno','caja.dos']) await new CashierService(owner).create({username,displayName:'Caja sintética',password:db.password});
    await start();
    const admin=await login('admin.demo'),a=await login('caja.uno'),b=await login('caja.dos'),mobile=await login('admin.demo','mobile');
    const read=async s=>(await request(mobile,path(s))).sale;
    const initial=await stock();
    const [cash,qr,debit,credit]=await Promise.all([create(a),create(a),create(b),create(a)]);
    await begin(mobile,qr,null,403);
    await begin(b,qr,null,403);
    for(const action of ['approve','recover','dispatch','replay','resume']) await request(mobile,path(qr)+'/demo/'+action,{},403);
    // Hold the first CREATE after its durable claim, before the simulator returns the QR.
    // A second HTTP request reads the same pending sale while the lease is held.
    const entered=Promise.withResolvers(), release=Promise.withResolvers();
    const original=OrdersProvider.prototype.createChecked;
    const gate=mock.method(OrdersProvider.prototype,'createChecked',async function(...args){
      entered.resolve();
      await release.promise;
      return original.apply(this,args);
    },{times:1});
    const starting=begin(a,qr,null);
    const expectedQr='SGCI-ENSAYO-SIN-VALOR:'+qr.id;
    const snapshot=async()=>one(`SELECT p.id payment,o.id,o.external_reference,o.idempotency_key,
      o.external_id,a.qr_data,a.lease_token IS NOT NULL busy,c.result,t.total_attempts,t.state,
      (SELECT count(*)::int FROM rehearsal.orders) reservations,
      (SELECT count(*)::int FROM sgci.payments WHERE sale_id=p.sale_id) payments,
      (SELECT count(*)::int FROM sgci.external_command_attempts) commands,
      (SELECT count(*)::int FROM sgci.external_occupancy) occupied
      FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id
      JOIN sgci.external_adapter_state a ON a.order_id=o.id
      JOIN sgci.external_command_attempts c ON c.order_id=o.id AND c.kind='CREATE'
      JOIN sgci.external_poll_schedule t ON t.order_id=o.id WHERE p.sale_id=$1`,[qr.id]);
    let pending;
    try {
      await Promise.race([entered.promise,starting.then(()=>assert.fail('CREATE no atravesó la barrera'))]);
      const {sale}=await begin(a,qr,null);
      pending=await snapshot();
      assert.equal(sale.id,qr.id);
      assert.equal(sale.payment.id,pending.payment);
      assert.equal(sale.state,'PENDIENTE');
      assert.equal(sale.payment.state,'PENDIENTE');
      assert.equal(sale.payment.external.status,'UNCERTAIN');
      assert.equal(sale.payment.external.resourceOccupied,true);
      assert.equal(sale.paymentDemo.qrData,null);
      assert.deepEqual(pending,{...pending,busy:true,result:null,external_id:null,qr_data:null,
        commands:1,reservations:1,payments:1,occupied:1,total_attempts:0,state:'READY'});
      assert.equal(await count(),1);
      assert.equal(await stock(),initial);
    } finally {
      gate.mock.restore();
      release.resolve();
      await starting;
    }
    const {sale:started}=await starting;
    assert.equal(started.id,qr.id);
    assert.equal(started.payment.id,pending.payment);
    assert.equal(started.paymentDemo.qrData,expectedQr);
    const ready=await snapshot();
    assert.deepEqual(ready,{...pending,busy:false,result:'VERIFIED',external_id:'ORD'+pending.idempotency_key,
      qr_data:'000201SGCI-SIMULACION-LOCAL-'+pending.external_reference});
    assert.equal((await request(a,path(qr))).sale.paymentDemo.qrData,expectedQr);
    await begin(a,qr,null,409);
    assert.equal(await count(),1);
    assert.deepEqual(await snapshot(),ready);
    await begin(b,debit,'DEBITO');
    await begin(a,credit,'CREDITO',409);
    await begin(b,await create(b),null,409);
    assert.equal(await count(),2);
    assert.equal((await one('SELECT count(*)::int n FROM sgci.external_occupancy')).n,2);
    const ids=await identity();
    await stop();
    await setAcademicPayments(owner,endpoint,'recover');
    await start('recovery');
    const {sale:recovered}=await request(a,path(qr));
    assert.equal(recovered.paymentDemo.accepting,false);
    assert.equal(recovered.paymentDemo.qrData,expectedQr);
    assert.equal(recovered.payment.id,pending.payment);
    assert.deepEqual(await identity(),ids);
    console.log('QR concurrente: 200 pendiente sin QR, 200 con QR, GET y reinicio con la misma identidad, una reserva y un CREATE.');
    assert.equal((await read(qr)).payment.external.resourceOccupied,true);
    await begin(a,credit,'CREDITO',409);
    // Consume one real simulated query before suspension to catch a reset of the lifetime limit.
    await owner.query('UPDATE sgci.external_poll_schedule SET next_at=now() WHERE order_id=$1',[pending.id]);
    await demo.tick();
    assert.equal((await snapshot()).total_attempts,1);
    async function settle(actor,s){
      // Age only the disposable schedule. The real worker must suspend before approval.
      const suspended=s!==credit;
      if(suspended){
        await owner.query(`UPDATE sgci.external_poll_schedule t SET cycle_started_at=now()-interval '35 seconds',
          deadline=now()-interval '5 seconds',next_at=now()-interval '10 seconds'
          FROM sgci.external_orders o WHERE t.order_id=o.id AND o.external_reference=$1`,[s.id]);
        await demo.tick();
        assert.equal((await read(s)).payment.external.monitoring,'SUSPENDED');
      }
      const before=await stock();
      const approve=()=>request(actor,path(s)+'/demo/approve',{},[200,409]);
      const approvals=await Promise.all([approve(),approve()]);
      assert.equal(approvals.filter(r=>r.sale).length,1);
      if(suspended){
        if(s===qr){await stop();await start('recovery');}
        await demo.tick();
        const waiting=await read(s);
        assert.equal(waiting.payment.external.monitoring,'SUSPENDED');
        assert.equal(waiting.payment.external.resourceOccupied,true);
        assert.equal(waiting.state,'PENDIENTE');
        assert.equal(await stock(),before);
        // Only the fixture advances the cooldown. No manual recover/resume request.
        await owner.query(`UPDATE sgci.external_poll_schedule t SET cycle_started_at=cycle_started_at-interval '30 seconds',
          deadline=deadline-interval '30 seconds' FROM sgci.external_orders o
          WHERE t.order_id=o.id AND o.external_reference=$1`,[s.id]);
      }
      for(let attempt=0;attempt<40;attempt++){
        await demo.tick();
        if((await read(s)).state==='CONFIRMADA') return;
        await delay(250);
      }
      throw Error('No se consolidó '+s.id);
    }
    await settle(a,qr);
    assert.equal((await snapshot()).total_attempts,2);
    assert.equal((await snapshot()).payment,pending.payment);
    await settle(b,debit);
    assert.deepEqual(await identity(),ids);
    await stop();
    await setAcademicPayments(owner,endpoint,'enable');
    await start();
    await begin(a,credit,'CREDITO');
    await settle(a,credit);
    const receipt=(await request(a,path(cash)+'/cash-payment',{revisionId:cash.revisionId,accepted:true})).sale.payment;
    await request(a,path(cash)+'/cash-payment/receive',{paymentId:receipt.id,received:true});
    assert.equal(await stock(),initial-4);
    assert.equal(await count(),3);
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date());
    let number=50;
    for(const [s,method,instrument] of [[cash,'EFECTIVO',null],[qr,'MERCADO_PAGO',null],[debit,'POS','DEBITO'],[credit,'POS','CREDITO']]){
      const sale=await read(s);
      assert.equal(sale.state,'CONFIRMADA');
      assert.equal(sale.payment.state,'APROBADO');
      assert.equal(sale.payment.method,method);
      assert.equal(sale.payment.instrument,instrument);
      assert.equal(sale.paymentDemo,undefined);
      assert.equal(sale.payment.simulated,s===cash?undefined:true);
      assert.ok(parseSaleSummary(sale));
      assert.equal(sale.total,'121.00');
      const fiscal='/fiscal'+path(s);
      const party={name:'Comprador de ensayo',identity:'00000001',condition:'CF'};
      await request(admin,fiscal+'/recipient',party,204);
      const doc={kind:'FACTURA',class:'B',date,point:7,number:++number,cae:null,currency:'ARS',amount:sale.total,
        issuer:'00000000000',recipient:party.identity,revision:sale.revisionId,original:null,previous:null,reason:null,confirmed:true};
      const invoice=await request(admin,fiscal+'/documents',doc);
      await request(admin,path(s)+'/refund',{paymentId:sale.payment.id,amount:sale.total,refundedOn:date,reason:'Devolución total de ensayo',
        returned:true,receiptReference:null,missingReceiptReason:s===cash?null:'Operación sintética sin constancia monetaria real'});
      await request(admin,fiscal+'/documents',{...doc,kind:'NC',original:invoice.id});
      await request(admin,fiscal+'/annul',{confirmed:true},204);
      await request(admin,fiscal+'/annul',{confirmed:true},[204,409]);
      const after=await read(s);
      assert.equal(after.state,'ANULADA');
      assert.equal(after.assistedFiscal.registered,true);
      assert.equal(after.payment.id,sale.payment.id);
      assert.deepEqual((await owner.query('SELECT type,difference FROM sgci.stock_movements WHERE sale_id=$1 ORDER BY type',[s.id])).rows,
        [{type:'ANULACION',difference:1},{type:'VENTA',difference:-1}]);
      assert.equal((await one('SELECT count(*)::int n FROM sgci.assisted_documents WHERE sale_id=$1 AND training AND cae IS NULL',[s.id])).n,2);
    }
    assert.equal(await stock(),initial);
    assert.equal((await read(prior)).state,'CONFIRMADA');
    assert.equal((await read(prior)).payment.method,'EFECTIVO');
    console.log('Cuatro medios académicos · dos cajas, reinicio, recuperación, Mobile, factura, devolución, NC y restitución conformes.');
    const newProduct=async(price)=>(await one(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      VALUES(gen_random_uuid(),$1,'Límite de ensayo','',$2,0,1) RETURNING id`,['P'+price,price])).id;
    const over=await create(a,await newProduct('500000.01'));
    await begin(a,over,null,409);
    const raw=(sale,account='1001')=>pool.query("SELECT sgci.start_external_payment($1,$2,$3,'QR',$4,'1002','test','DEMO_CAJA',NULL)",
      [sale.responsible.id,sale.id,sale.revisionId,account]);
    await assert.rejects(raw(over),{code:'23514',constraint:'academic_payment'});
    assert.equal((await read(over)).payment,null);
    const exact=await create(a,await newProduct('500000.00'));
    await assert.rejects(raw(exact,'1234'),{code:'23514'});
    await begin(a,exact,'DEBITO');
    assert.equal(await count(),4);
    // Only the fixture owner can move both provider timestamps back. No timeout releases the resource.
    await owner.query(`UPDATE rehearsal.orders SET created_at=created_at-interval '16 minutes' WHERE reference=$1`,[exact.id]);
    await owner.query(`UPDATE sgci.external_adapter_state a SET remote_created_at=r.created_at
      FROM sgci.external_orders o JOIN rehearsal.orders r ON r.reference=o.external_reference
      WHERE a.order_id=o.id AND r.reference=$1`,[exact.id]);
    await request(a,path(exact)+'/demo/approve',{},409);
    assert.equal((await read(exact)).payment.external.resourceOccupied,true);
    for(let i=0;i<36 && (await read(exact)).payment.external.resourceOccupied;i++){await demo.tick();await delay(250);}
    const expired=(await read(exact)).payment;
    assert.equal(expired.external.status,'EXPIRED');
    assert.equal(expired.external.resourceOccupied,false);
    assert.equal((await one(`SELECT count(*)::int n FROM sgci.external_reconciliation WHERE state='READY'
       AND deadline=started_at+interval '24 hours' AND attempts=0`)).n,1);
    const low=await newProduct('3.15');
    const first=await create(a,low),second=await create(b,low);
    const race=await Promise.all([begin(a,first,null,[200,409]),begin(b,second,null,[200,409])]);
    assert.equal(race.filter(r=>r.sale).length,1);
    const [actor,sale]=race[0].sale?[a,first]:[b,second];
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1',[low]);
    await request(actor,path(sale)+'/demo/approve',{});
    for(let i=0;i<36 && (await read(sale)).payment.state==='PENDIENTE';i++){await demo.tick();await delay(250);}
    const blocked=await read(sale);
    assert.equal(blocked.payment.state,'APROBADO');
    assert.equal(blocked.state,'PENDIENTE');
    assert.equal(blocked.consolidation.requiresAdministrator,true);
    assert.equal((await one('SELECT stock FROM sgci.products WHERE id=$1',[low])).stock,0);
    assert.equal(await count(),5);
    await owner.query('UPDATE rehearsal.daily SET used=99');
    const qa=await create(a),pb=await create(b);
    const last=await Promise.all([begin(a,qa,null,[200,409]),begin(b,pb,'CREDITO',[200,409])]);
    assert.equal(last.filter(r=>r.sale).length,1);
    assert.equal(await count(),100);
    await stop();await start();
    const extra=await create(a);
    await begin(a,extra,null,409);
    await begin(a,extra,'DEBITO',409);
    const available=last[0].sale?'POINT':'QR';
    await assert.rejects(pool.query('SELECT sgci.start_external_payment($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [extra.responsible.id,extra.id,extra.revisionId,available,'1001','1002','test',
        available==='QR'?'DEMO_CAJA':'DEMO_TERMINAL',available==='QR'?null:'DEBITO']),{code:'P2102'});
    assert.equal((await read(extra)).payment,null);
    assert.equal(await count(),100);
    assert.equal((await identity()).length,6);
    // A recorded approval cannot override a protected suspension or the cumulative limit.
    const [lastActor,lastSale]=last[0].sale?[a,qa]:[b,pb];
    const lastOrder=(await one('SELECT id FROM sgci.external_orders WHERE external_reference=$1',[lastSale.id])).id;
    await request(lastActor,path(lastSale)+'/demo/approve',{});
    for(const [reason,attempts] of [['INVALID',1],['BUDGET',18]]){
      await owner.query(`UPDATE sgci.external_poll_schedule SET state='SUSPENDED',reason=$2,total_attempts=$3,
        cycle_started_at=now()-interval '65 seconds',deadline=now()-interval '35 seconds' WHERE order_id=$1`,[lastOrder,reason,attempts]);
      await demo.tick();
      assert.deepEqual(await one('SELECT reason,total_attempts FROM sgci.external_poll_schedule WHERE order_id=$1',[lastOrder]),
        {reason,total_attempts:attempts});
      assert.equal((await read(lastSale)).payment.state,'PENDIENTE');
      assert.equal((await read(lastSale)).payment.external.resourceOccupied,true);
    }
    console.log('Límites en ARS y por día, concurrencia, cambio de stock, expiración y apertura de conciliación conformes.');
  } finally {
    await stop();
    if(previous===undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV=previous;
  }
}
