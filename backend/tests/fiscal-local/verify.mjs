import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createDatabasePool} from '../../src/db/pool.ts';
import {parseSales} from '../../../mobile/src/sales.ts';
import {readFile} from 'node:fs/promises';
import {createApp} from '../../src/app.ts';
import {createRoutes} from '../../src/http/routes.ts';
import {createSaleRoutes} from '../../src/sales/http.ts';
import {createAuthRoutes} from '../../src/auth/http.ts';
import {AuthService} from '../../src/auth/service.ts';
import {readAuthConfig} from '../../src/auth/config.ts';
import {fiscalRoutes} from '../../src/fiscal/local.ts';
import pg from 'pg';
import {join} from 'node:path';
import {operate} from '../../operations/backup.mjs';
import {StockService} from '../../src/stock/service.ts';
import { FiscalLocal,localFiscalTransport } from '../../src/fiscal/local.ts';

export async function verify(config,{ownerPass,password},directory) {
  const owner=new pg.Pool({...config,user:'sgci_fiscal_owner',password:ownerPass});
  const runtime=createDatabasePool({...config,user:'sgci_fiscal_runtime',password});
  try {
    const users=(await owner.query('SELECT id,role FROM sgci.users')).rows;
    const admin=users.find(u=>u.role==='ADMINISTRADOR').id, cashier=users.find(u=>u.role==='CAJERO').id;
    const products=(await owner.query('SELECT id,code FROM sgci.products ORDER BY code')).rows;
    const sale=randomUUID();
    const revision=(await runtime.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) AS id',
      [cashier,sale,JSON.stringify(products.map(p=>({productId:p.id,quantity:1})))])).rows[0].id;
    const breakdown=(await owner.query('SELECT sgci.fiscal_amounts($1) a',[revision])).rows[0].a;
    assert.deepEqual([breakdown.gross,breakdown.base,breakdown.vat],['121.03','100.02','21.01']);
    const pennyId=(await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES(gen_random_uuid(),'F-CENT2','Otra unidad','',0.03,0,9) RETURNING id")).rows[0].id;
    const basket=[products[1].id,pennyId].sort();
    const tiny=(await runtime.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) rev',[cashier,randomUUID(),JSON.stringify(basket.map(productId=>({productId,quantity:1})))])).rows[0].rev;
    const cents=(await owner.query('SELECT sgci.fiscal_amounts($1) a',[tiny])).rows[0].a;
    assert.deepEqual([cents.gross,cents.base,cents.vat],['0.06','0.05','0.01']);
    assert.deepEqual(cents.lines.map(l=>[l.product,l.base]),[[basket[0],'0.03'],[basket[1],'0.02']]);
    assert.equal(breakdown.lines.find(l=>l.code==='F-121').base,'100.00');
    await assert.rejects(runtime.query('DELETE FROM sgci.fiscal_sources'),{code:'42501'});
    await assert.rejects(runtime.query("SELECT sgci.set_fiscal_issuer($1,'Otro','ENS-OTRO')",[cashier]),{code:'P2003'});
    console.log('IVA incluido, renglones históricos y permisos conformes');
    await runtime.query('SELECT sgci.start_cash_payment($1,$2,$3)',[cashier,sale,revision]);
    const payment=(await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1',[sale])).rows[0].id;
    await runtime.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)',[cashier,sale,payment]);
    await runtime.query('SELECT sgci.consolidate_cash_sale($1,$2)',[cashier,sale]);
    const boss={userId:admin,channel:'WEB',role:'ADMINISTRADOR'}, clerk={userId:cashier,channel:'WEB',role:'CAJERO'};
    Object.assign(process.env,{PGHOST:config.host,PGPORT:String(config.port),PGDATABASE:config.database,
      PGUSER:'sgci_fiscal_owner',PGPASSWORD:ownerPass,SGCI_PG_BIN:process.env.SGCI_PG_BIN??'C:/Program Files/PostgreSQL/18/bin'});
    const vault=join(directory,'backups');
    const backup=await operate('prechange',vault);
    const api=new FiscalLocal(runtime);
    const recipient={name:'Comprador sintético',condition:'RI',identity:'ENS-RECHAZO'};
    await assert.rejects(api.command({...clerk,channel:'MOBILE'},sale,'invoice',{recipient}));
    await assert.rejects(api.command({...clerk,userId:randomUUID()},sale,'invoice',{recipient}));
    const rejected=await api.command(clerk,sale,'invoice',{recipient});
    assert.equal(rejected.documents[0].state,'RECHAZADO');
    recipient.identity='ENS-NCRECHAZO'; recipient.condition='CF';
    const transport=localFiscalTransport(runtime);
    let submissions=0;
    const lost=new FiscalLocal(runtime,{...transport,async submit(id){submissions++;await transport.submit(id);throw Error('respuesta perdida');}});
    const correction={previousId:rejected.documents[0].id,kind:'FACTURA',recipient};
    await Promise.allSettled([lost.command(boss,sale,'correct',correction),lost.command(boss,sale,'correct',correction)]);
    const pending=await api.history(sale);
    assert.equal(submissions,1); assert.equal(pending.documents.length,2);
    const invoice=pending.documents[1]; assert.equal(invoice.state,'PENDIENTE');
    await new FiscalLocal(runtime,{...transport,consult:()=>transport.consult(rejected.documents[0].id)})
      .command(boss,sale,'recover',{documentId:invoice.id});
    assert.equal((await api.history(sale)).documents[1].state,'PENDIENTE');
    let elapsed=0;
    const delayed=new FiscalLocal(runtime,{...transport,consult:id=>elapsed>=15000?transport.consult(id):Promise.resolve(null)});
    const stillPending=await delayed.command(boss,sale,'recover',{documentId:invoice.id});
    assert.equal(stillPending.documents[1].state,'PENDIENTE');
    elapsed=15000; // Test clock controls availability of this same provider response.
    const recovered=await delayed.command(boss,sale,'recover',{documentId:invoice.id});
    assert.equal(recovered.documents[1].state,'AUTORIZADO'); assert.equal(recovered.documents[1].class,'B');
    await api.command(boss,sale,'issuer',{name:'Otro emisor de ensayo',identity:'ENS-OTRO'});
    assert.equal((await api.history(sale)).documents[1].snapshot.issuer.identity,'ENS-EMISOR');
    console.log('Duplicados, rechazo, corrección, incertidumbre, correlación y recuperación conformes');
    const annul=()=>api.command(boss,sale,'annul',{confirmed:true});
    await assert.rejects(annul(),{code:'P2102'});
    await lost.command(boss,sale,'credit',{});
    let history=await api.history(sale);
    assert.equal(history.documents[2].state,'PENDIENTE');assert.equal(history.documents[1].state,'AUTORIZADO');
    await api.command(boss,sale,'recover',{documentId:history.documents[2].id});
    assert.equal((await api.history(sale)).documents[2].state,'RECHAZADO');
    await assert.rejects(annul(),{code:'P2102'});
    history=await api.command(boss,sale,'correct',{previousId:history.documents[2].id,kind:'NC'});
    assert.equal(history.documents[3].state,'AUTORIZADO');
    assert.deepEqual(history.documents[3].snapshot,invoice.snapshot);
    await assert.rejects(annul(),{code:'P2102'});
    await runtime.query("SELECT sgci.record_refund($1,$2,$3,121.03,(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,'Ensayo',true,NULL,NULL)",[admin,sale,payment]);
    await owner.query("UPDATE sgci.products SET active=false,name='Nombre posterior' WHERE id=$1",[products[0].id]);
    const state=async()=> (await owner.query(`SELECT state,(SELECT count(*)::int FROM sgci.stock_movements WHERE type='ANULACION') AS count,
      (SELECT count(*)::int FROM sgci.fiscal_annulments) AS closures FROM sgci.sales WHERE id=$1`,[sale])).rows[0];
    await owner.query("CREATE FUNCTION sgci.fail_closure_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rollback';END $$; CREATE TRIGGER fail_closure AFTER UPDATE ON sgci.sales FOR EACH ROW EXECUTE FUNCTION sgci.fail_closure_test()");
    await assert.rejects(annul(),{code:'P0001'});
    assert.deepEqual(await state(),{state:'CONFIRMADA',count:0,closures:0});
    await owner.query('DROP TRIGGER fail_closure ON sgci.sales');
    const stock=new StockService(runtime);
    const review=await stock.review(boss,products[1].id,{count:35,reason:'Conteo sintético'});
    const [first,second,adjustment]=await Promise.allSettled([annul(),annul(),stock.confirm(boss,review.id,{confirmed:true})]);
    assert.equal(first.status,'fulfilled'); assert.equal(second.status,'fulfilled');
    const balance=(await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[products[1].id])).rows[0].stock;
    if(adjustment.status==='fulfilled') assert.equal(balance,36);
    else {assert.equal(adjustment.reason.code,'STOCK_CHANGED');assert.equal(balance,50);}

    assert.deepEqual(await state(),{state:'ANULADA',count:2,closures:1});
    const facts=await owner.query("SELECT type,sum(difference)::int q FROM sgci.stock_movements WHERE sale_id=$1 GROUP BY type ORDER BY type",[sale]);
    assert.deepEqual(facts.rows,[{type:'ANULACION',q:2},{type:'VENTA',q:-2}]);
    assert.equal((await owner.query('SELECT active FROM sgci.products WHERE id=$1',[products[0].id])).rows[0].active,false);
    assert.equal((await api.lines(sale,invoice.id)).lines.find(l=>l.product===products[0].id).name,'Cuaderno de ensayo');
    const auth=new AuthService(runtime,readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:'http://localhost:5173'}));
    const routes=createRoutes();
    const androidRequests=[];
    let watchAndroid=false;
    routes.use((req,_res,next)=>{if(watchAndroid)androidRequests.push({method:req.method,path:req.path});next();});
    routes.use(createAuthRoutes(auth),fiscalRoutes(auth,api),createSaleRoutes(auth,api));
    let webHeaders;
    const server=createApp(routes).listen(0,'127.0.0.1');await once(server,'listening');
    try {
      const base='http://127.0.0.1:'+server.address().port+'/api';
      const keys=Object.fromEntries((await readFile(join(directory,'accesos.txt'),'utf8')).trim().split('\n').map(l=>l.split(' ')));
      for (const [channel,username] of [['web','fiscal.admin'],['mobile','fiscal.admin'],['mobile','fiscal.caja']]){
        const login=await fetch(base+'/auth/'+channel+'/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://localhost:5173'},
          body:JSON.stringify({username,password:keys[username]})});
        assert.equal(login.status,200);
        const headers=channel==='web'?{cookie:login.headers.getSetCookie()[0].split(';')[0]}:{authorization:'Bearer '+(await login.json()).sessionToken};
        if(channel==='web') webHeaders=headers;
        const result=await fetch(base+'/sales/'+sale,{headers});assert.equal(result.status,200);
        const dto=(await result.json()).sale;
        assert.equal(dto.state,'ANULADA');assert.equal(dto.payment.state,'APROBADO');assert.equal(dto.fiscalSimulation.latest.length,2);
        assert.ok(!('documents' in dto.fiscalSimulation));
        const docs=await (await fetch(base+'/sales/'+sale+'/fiscal/documents',{headers})).json();
        assert.equal(docs.documents.length,4);assert.equal(docs.next,null);
        assert.ok(!('lines' in docs.documents[0].snapshot.amounts));
        const lineUrl=base+'/sales/'+sale+'/fiscal/documents/'+invoice.id+'/lines';
        assert.equal((await (await fetch(lineUrl,{headers})).json()).lines.length,2);
        assert.equal((await fetch(lineUrl+'?after=-1',{headers})).status,400);
        assert.equal((await fetch(lineUrl.replace(sale,randomUUID()),{headers})).status,404);
        assert.equal(dto.fiscalSimulation.closure.refundId,dto.refund.id);
        if(channel==='mobile'){
          const parsed=parseSales({sale:dto},{kind:'detail',id:sale,after:null,revisionId:null});
          assert.equal(parsed.kind,'sale'); assert.equal(parsed.sale.fiscalSimulation.latest.length,2);
          const attempt=await fetch(base+'/sales/'+sale+'/fiscal/annul',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{"confirmed":true}'});
          assert.equal(attempt.status,403);
        }
      }
      if(process.env.SGCI_FISCAL_ANDROID_PYTHON){
        const {spawn}=await import('node:child_process');
        watchAndroid=true;
        const proc=spawn(process.env.SGCI_FISCAL_ANDROID_PYTHON,
          ['-B','mobile/tests/fiscal_android.py',join(directory,'accesos.txt'),sale,String(server.address().port)],
          {stdio:'inherit',windowsHide:true});
        const [exit]=await once(proc,'exit');
        assert.equal(exit,0);
        const business=androidRequests.filter(r=>!r.path.startsWith('/auth/'));
        assert.ok(business.every(r=>r.method==='GET'));
        assert.ok(business.filter(r=>r.path==='/sales/'+sale+'/fiscal/documents').length>=2);
        console.log('Tráfico Android de ambos roles: únicamente GET de negocio');
      }
    } finally {server.closeAllConnections();await new Promise(done=>server.close(done));}
    // Exercise a real sale larger than a page and a long chain of immutable rejected attempts.
    const largeSale=randomUUID();
    const many=(await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      SELECT gen_random_uuid(),'PAG-'||n,'Producto '||n,'',1.21,0,2 FROM generate_series(1,103) n RETURNING id`)).rows;
    const bigRevision=(await runtime.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) id',
      [cashier,largeSale,JSON.stringify(many.map(p=>({productId:p.id,quantity:1})))])).rows[0].id;
    await runtime.query('SELECT sgci.start_cash_payment($1,$2,$3)',[cashier,largeSale,bigRevision]);
    const bigPayment=(await runtime.query('SELECT id FROM sgci.payments WHERE sale_id=$1',[largeSale])).rows[0].id;
    await runtime.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)',[cashier,largeSale,bigPayment]);
    await runtime.query('SELECT sgci.consolidate_cash_sale($1,$2)',[cashier,largeSale]);
    const badRecipient={...recipient,identity:'ENS-RECHAZO'};
    let previous=null;
    const ids=[];
    for(let index=0;index<102;index++){
      const reserved=await runtime.query("SELECT * FROM sgci.reserve_fiscal_document($1,$2,'FACTURA',$3,$4)",
        [admin,largeSale,JSON.stringify(badRecipient),previous]);
      assert.equal(reserved.rows[0].dispatch,true);
      previous=reserved.rows[0].document_id;
      ids.push(previous);
      if(index<101) await api.observe(previous,true);
    }
    // The last reservation committed. The process stops before calling submit.
    let sent=0,consulted=0;
    const restarted=new FiscalLocal(runtime,{
      async submit(){sent++;throw Error('Reenvío inesperado');},
      async consult(id){assert.equal(id,previous);consulted++;return transport.consult(id);}
    });
    await restarted.command(boss,largeSale,'invoice',{recipient});
    await restarted.command(boss,largeSale,'recover',{documentId:previous});
    await assert.rejects(restarted.command(boss,largeSale,'correct',{previousId:previous,kind:'FACTURA',recipient}),{code:'P2102'});
    assert.equal(sent,0);assert.equal(consulted,1);
    const firstPage=await restarted.history(largeSale);
    const lastPage=await restarted.history(largeSale,firstPage.next);
    assert.equal(firstPage.documents.length,100);assert.equal(lastPage.documents.length,2);assert.equal(lastPage.next,null);
    assert.deepEqual([...firstPage.documents,...lastPage.documents].map(d=>d.id),ids);
    assert.equal(lastPage.documents.at(-1).state,'PENDIENTE');
    assert.equal(await transport.consult(previous),undefined);
    const firstLines=await restarted.lines(largeSale,previous);
    const lastLines=await restarted.lines(largeSale,previous,Number(firstLines.next));
    assert.equal(firstLines.lines.length,100);assert.equal(lastLines.lines.length,3);assert.equal(lastLines.next,null);
    assert.deepEqual([...firstLines.lines,...lastLines.lines].map(l=>l.product),many.map(p=>p.id).sort());
    console.log('102 gestiones y 103 renglones íntegros; reserva previa al envío pendiente tras reinicio y consulta');
    const plain=createRoutes();plain.use(createSaleRoutes(auth));
    const ordinary=createApp(plain).listen(0,'127.0.0.1');await once(ordinary,'listening');
    try {
      const r=await fetch('http://127.0.0.1:'+ordinary.address().port+'/api/sales/'+sale+'/fiscal/invoice',{method:'POST',headers:{...webHeaders,'Content-Type':'application/json',Origin:'http://localhost:5173'},body:'{}'});
      assert.equal(r.status,404);
    } finally {ordinary.closeAllConnections();await new Promise(done=>ordinary.close(done));}
    const restore=await operate('restore',vault,backup.name);
    const restored=new pg.Pool({...config,database:restore.target,user:'sgci_fiscal_owner',password:ownerPass});
    try{
      assert.equal((await restored.query("SELECT current_setting('sgci.restore_quarantine') held")).rows[0].held,'on');
      assert.equal((await restored.query("SELECT count(*)::int n FROM sgci.fiscal_documents")).rows[0].n,0);
      await assert.rejects(restored.query('SELECT sgci.fiscal_guard()'),{code:'P2003'});
    }finally{await restored.end();}
    console.log('Restauración del snapshot anterior a facturar: cuarentena preservada');
    if(process.env.SGCI_FISCAL_BROWSER){
      const {fiscalBrowser}=await import('../../../web/tests/fiscal-browser.mjs');
      await fiscalBrowser(directory,products[1].id);
    }
    console.log('NC total, factura original, devolución, rollback, cierre concurrente y producto inactivo conformes');
  } finally {await Promise.all([owner.end(),runtime.end()]);}
}
