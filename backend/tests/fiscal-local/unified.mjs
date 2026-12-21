import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {parseArs} from '../../src/shared/money.ts';

export async function verify(config,{ownerPass,password},directory){
  const owner=new pg.Pool({...config,user:'sgci_demo_owner',password:ownerPass});
  const runtime=new pg.Pool({...config,user:'sgci_demo_runtime',password});
  const origin='http://127.0.0.1:3498',base=origin+'/api';
  const keys=Object.fromEntries((await readFile(join(directory,'accesos.txt'),'utf8')).trim().split('\n').map(l=>l.split(' ')));
  let server,exited;
  async function start(){
    server=spawn(process.execPath,['--env-file='+join(directory,'backend.env'),'src/server.ts','--demo-unificada'],
      {cwd:'backend',env:Object.fromEntries(Object.entries(process.env).filter(([k])=>['path','temp','tmp','systemroot','windir'].includes(k.toLowerCase()))),stdio:['ignore','pipe','inherit'],windowsHide:true});
    exited=once(server,'exit');
    await Promise.race([once(server.stdout,'data'),exited.then(()=>{throw Error('Arranque demo');})]);
    assert.equal((await (await fetch(base+'/demo/environment')).json()).environment,'DEMOSTRACION_SINTETICA');
  }
  async function stop(){if(server && server.exitCode===null && server.signalCode===null){server.kill();await exited;}}
  async function request(headers,path,body,status){
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status??200,path+' '+r.status+' '+(data.error?.code??''));
    return data;
  }
  async function login(name,channel='web'){
    const r=await fetch(base+'/auth/'+channel+'/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username:name,password:keys[name]})});
    assert.equal(r.status,200);
    return channel==='web'?{cookie:r.headers.getSetCookie()[0].split(';')[0]}:{Authorization:'Bearer '+(await r.json()).sessionToken};
  }
  try{
    await start();
    const admin=await login('fiscal.admin'),clerk=await login('fiscal.caja'),mobile=await login('fiscal.caja','mobile');
    const product=(await owner.query("SELECT id,stock FROM sgci.products WHERE code='F-121'")).rows[0];
    const create=async actor=>(await request(actor,'/sales',{id:randomUUID(),items:[{productId:product.id,quantity:1}]},201)).sale;
    const [cash,qr,debit,credit]=await Promise.all([create(admin),create(clerk),create(admin),create(clerk)]);
    const path=s=>'/sales/'+s.id;
    const pay=(s,instrument)=>({revisionId:s.revisionId,accepted:true,channel:instrument?'POINT':'QR',instrument});
    const actor=qr.responsible.id;
    await assert.rejects(runtime.query("SELECT sgci.start_external_payment($1,$2,$3,'QR','1001','1002','production','DEMO_CAJA',NULL)",
      [actor,qr.id,qr.revisionId]),{code:'23514'});
    await request(mobile,path(qr)+'/demo/start',pay(qr,null),403);
    // Forward exactly one CREATE and drop its whole HTTP reply before any bytes reach the caller.
    let forwarded=0,upstreamStatus;
    const drop=createServer(async(_req,res)=>{
      forwarded++;
      try{
        const upstream=await fetch(base+path(qr)+'/demo/start',{method:'POST',headers:{...clerk,Origin:origin,'Content-Type':'application/json'},
          body:JSON.stringify(pay(qr,null))});
        upstreamStatus=upstream.status;
        await upstream.arrayBuffer();
      }finally{res.destroy();}
    }).listen(0,'127.0.0.1');
    await once(drop,'listening');
    try{await assert.rejects(fetch('http://127.0.0.1:'+drop.address().port,{method:'POST'}),TypeError);}
    finally{await new Promise(resolve=>drop.close(resolve));}
    assert.equal(forwarded,1);assert.equal(upstreamStatus,200);
    await request(admin,path(debit)+'/demo/start',pay(debit,'DEBITO'));
    await Promise.all([request(clerk,path(credit)+'/demo/start',pay(credit,'CREDITO'),409),request(admin,path(cash)+'/demo/start',pay(cash,null),409)]);
    assert.equal((await owner.query('SELECT count(*)::int n FROM sgci.external_occupancy')).rows[0].n,2);
    const reservation=(await owner.query('SELECT id,external_id,external_reference,idempotency_key FROM sgci.external_orders ORDER BY id')).rows;
    await stop();await start();
    const same=(await request(clerk,path(qr))).sale;
    assert.equal(same.payment.state,'PENDIENTE');
    assert.equal(same.payment.external.resourceOccupied,true);
    await request(clerk,path(qr)+'/demo/approve',{});
    await request(clerk,path(qr)+'/demo/recover',{});
    assert.deepEqual((await owner.query('SELECT id,external_id,external_reference,idempotency_key FROM sgci.external_orders ORDER BY id')).rows,reservation);
    await request(admin,path(debit)+'/demo/approve',{});
    const cashPayment=(await request(admin,path(cash)+'/cash-payment',{revisionId:cash.revisionId,accepted:true})).sale.payment;
    await request(admin,path(cash)+'/cash-payment/receive',{paymentId:cashPayment.id,received:true});
    const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date());
    const summary=async()=>(await request(admin,'/summary?from='+date+'&through='+date)).summary;
    async function confirmed(s){
      for(let i=0;i<60;i++){
        const read=(await request(mobile,path(s))).sale;
        if(read.state==='CONFIRMADA'){assert.equal(read.payment.state,'APROBADO');return read;}
        await delay(300);
      }
      throw Error('Venta sin confirmación: '+s.id);
    }
    await Promise.all([confirmed(qr),confirmed(debit)]);
    await request(clerk,path(credit)+'/demo/start',pay(credit,'CREDITO'));
    await request(clerk,path(credit)+'/demo/approve',{});
    await confirmed(credit);
    assert.equal(BigInt((await summary()).salesCount),4n);
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[product.id])).rows[0].stock,product.stock-4);
    assert.equal((await owner.query('SELECT count(*)::int n FROM sgci.external_occupancy')).rows[0].n,0);
    for(const [sale,condition,method,instrument] of [[cash,'RI','EFECTIVO',null],[qr,'CF','MERCADO_PAGO',null],[debit,'CF','POS','DEBITO'],[credit,'RI','POS','CREDITO']]){
      const s=await confirmed(sale);
      assert.equal(s.payment.method,method);assert.equal(s.payment.instrument??null,instrument);
      const prefix=path(sale),before=await summary();
      await request(admin,prefix+'/fiscal/invoice',{recipient:{name:'Comprador sintético',condition,identity:'ENS-DEMO'}});
      await request(admin,prefix+'/refund',{paymentId:s.payment.id,amount:s.total,refundedOn:date,reason:'Ensayo de devolución total',returned:true,
        receiptReference:null,missingReceiptReason:method==='EFECTIVO'?null:'Operación sintética sin constancia monetaria real'});
      await request(admin,prefix+'/fiscal/credit',{});
      await request(mobile,prefix+'/fiscal/annul',{confirmed:true},403);
      await request(admin,prefix+'/fiscal/annul',{confirmed:true});
      await request(admin,prefix+'/fiscal/annul',{confirmed:true});
      const h=(await request(mobile,prefix)).sale;
      const {documents}=await request(mobile,prefix+'/fiscal/documents');
      assert.equal(documents.length,2);assert.equal(documents[1].originalId,documents[0].id);
      assert.ok(documents.every(d=>d.state==='AUTORIZADO' && d.class===(condition==='RI'?'A':'B')));
      assert.equal(h.state,'ANULADA');assert.equal(h.payment.id,s.payment.id);assert.equal(h.payment.state,'APROBADO');
      assert.equal(h.refund.id,h.fiscalSimulation.closure.refundId);assert.equal(h.fiscalSimulation.demo.environment,'DEMOSTRACION_SINTETICA');
      const after=await summary();
      assert.equal(BigInt(after.salesCount),BigInt(before.salesCount)-1n);
      assert.equal(parseArs(after.salesTotal),parseArs(before.salesTotal)-parseArs(s.total));
      assert.equal(parseArs(after.difference),parseArs(before.difference)-parseArs(s.total));
      assert.equal(after.expensesTotal,before.expensesTotal);
      assert.deepEqual((await owner.query('SELECT type,difference FROM sgci.stock_movements WHERE sale_id=$1 ORDER BY type',[s.id])).rows,
        [{type:'ANULACION',difference:1},{type:'VENTA',difference:-1}]);
    }
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[product.id])).rows[0].stock,product.stock);
    await assert.rejects(runtime.query('UPDATE sgci.fiscal_sources SET provenance=provenance'),{code:'42501'});
    assert.equal((await fetch(base+path(qr)+'/qr',{headers:admin})).status,404);
    console.log('Cuatro ciclos completos. Exclusión QR/Point, respuesta descartada, reinicio, Mobile, stock e historia conformes.');
    if(process.env.SGCI_DEMO_BROWSER) {
      const {unifiedBrowser}=await import('../../../web/tests/fiscal-browser.mjs');
      await unifiedBrowser(origin,keys,product.id);
    }
    if(process.env.SGCI_FISCAL_ANDROID_PYTHON){
      const p=spawn(process.env.SGCI_FISCAL_ANDROID_PYTHON,['-B','mobile/tests/fiscal_android.py',join(directory,'accesos.txt'),qr.id,'3498'],{stdio:'inherit',windowsHide:true});
      assert.equal((await once(p,'exit'))[0],0);
    }
  }finally{await stop();await runtime.end();await owner.end();}
}
