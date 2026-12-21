import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { ProductService } from '../../src/products/service.ts';
import { createStockRoutes } from '../../src/stock/http.ts';
import { StockService } from '../../src/stock/service.ts';
import { SaleService } from '../../src/sales/service.ts';
import { CashService } from '../../src/sales/cash.ts';
import { businessDate } from '../../src/shared/dates.ts';
import { descriptiveText } from '../../src/shared/table-query.ts';

interface Movement { id: string; type: 'AJUSTE'|'VENTA'; stockVersion: string; product: {id:string;code:string;name:string};
  responsible: {id:string;username:string;displayName:string}; reason:string; occurredAt:string }
interface Page { movements:Movement[]; next:string|null; total:string; offset:string; query:string; limit:number }
const origin='http://localhost:5173';
test('T79 búsqueda y páginas de movimientos preservan historia, permisos y contratos', {timeout:180000},async t=>{
  const config=readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');assert.match(config.database,/^sgci_[a-z0-9_]*test$/);
  const appUser=process.env.SGCI_TEST_APP_USER??'';assert.match(appUser,/^sgci_[a-z0-9_]+$/);assert.notEqual(appUser,config.user);assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner=createDatabasePool(config);const pool=createDatabasePool({...config,user:appUser,password:process.env.SGCI_TEST_APP_PASSWORD!});
  t.after(async()=>{await pool.end();await owner.end();});
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"',`"${appUser}"`));
  const password='Frase exclusiva de movimientos históricos';
  await createInitialAdministrator(owner,'admin.history','Administración histórica',password);
  const cashiers=new CashierService(pool);await cashiers.create({username:'caja.original',displayName:'José Ñandú',password});
  const auth=new AuthService(pool,readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:origin}));
  const admin=await auth.login('admin.history',password,'192.0.2.1','WEB');
  const cashier=await auth.login('caja.original',password,'192.0.2.1','WEB');
  const mobile=await auth.login('admin.history',password,'192.0.2.1','MOBILE');
  const mobileCashier=await auth.login('caja.original',password,'192.0.2.1','MOBILE');
  const identities:Record<string,string>[]=[{Cookie:`sgci_session=${admin.token}`},{Cookie:`sgci_session=${cashier.token}`},
    {Authorization:`Bearer ${mobile.token}`},{Authorization:`Bearer ${mobileCashier.token}`}];
  const routes=createAuthRoutes(auth);routes.use(createStockRoutes(auth));const diagnostics:string[]=[];
  const server=createApp(routes,value=>diagnostics.push(value)).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/stock/products`;
  const products=new ProductService(pool);const stock=new StockService(pool);const sales=new SaleService(pool);const cash=new CashService(pool);
  const details={code:'HIST',name:'Producto histórico',description:'',price:'1.25',minimumStock:0};
  const product=await products.create(admin.principal,details);const other=await products.create(admin.principal,{...details,code:'OTHER'});
  const adjust=async(count:number,reason:string,productId=product.id)=>{
    const review=await stock.review(admin.principal,productId,{count,reason});const result=await stock.confirm(admin.principal,review.id,{confirmed:true});
    assert.equal(result.result,'ADJUSTED');return result;
  };
  await adjust(500,'Saldo inicial exclusivo');
  for(let n=0;n<125;n++) {
    const sale=await sales.create(cashier.principal,{id:randomUUID(),items:[{productId:product.id,quantity:1}]});
    const started=await cash.start(cashier.principal,sale.id,{revisionId:sale.revisionId,accepted:true});
    const paid=await cash.receive(cashier.principal,sale.id,{paymentId:started.payment!.id,received:true});assert.equal(paid.state,'CONFIRMADA');
  }
  for(let n=0;n<125;n++) await adjust(n%2?375:376,`${n%2?'Cafe\u0301':'Café'} contado ${n+1}`);
  await adjust(10,'Café de otro producto',other.id);
  const period=async()=>{const r=(await owner.query('SELECT min(occurred_at) first,max(occurred_at) last FROM sgci.stock_movements')).rows[0];return{from:businessDate(r.first),through:businessDate(r.last)};};
  let range=await period();
  const call=(query:string,productId=product.id,identity=identities[0]!)=>fetch(`${base}/${productId}/movements?${query}`,{headers:identity});
  const page=async(q:string,limit=25,after:string|null=null,productId=product.id):Promise<Page>=>{
    const response=await call(new URLSearchParams({...range,q,limit:String(limit),...(after?{after}:{})}).toString(),productId);
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');const value=await response.json() as Page;
    assert.equal(value.query,q.trim());assert.equal(value.limit,limit);assert.ok(value.movements.length<=limit);
    assert.ok(value.movements.every((m,n)=>m.product.id===productId&&(!n||BigInt(m.stockVersion)<BigInt(value.movements[n-1]!.stockVersion))));return value;
  };
  const snapshot=async()=>Promise.all(['products','stock_adjustments','stock_movements','sales','sale_revisions','sale_lines','payments','refunds'].map(async table=>{
    const r=await owner.query(`SELECT count(*)::text count,md5(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text)) digest FROM sgci.${table} t`);return r.rows;
  }));
  await t.test('motivo, tipo y responsable histórico en todos los tamaños después de100',async()=>{
    const before=await snapshot();
    for(const [term,total,type] of [['CAFE',125,'AJUSTE'],['ven',125,'VENTA'],['jose nandu',125,'VENTA'],['caja.orig',125,'VENTA'],['administracion',126,'AJUSTE']] as const) {
      for(const limit of [10,25,50,100]) {
        let after:string|null=null;const found:string[]=[];
        do{const result=await page(term,limit,after);assert.equal(result.total,String(total));assert.equal(result.offset,String(found.length));
          assert.ok(result.movements.every(m=>m.type===type));found.push(...result.movements.map(m=>m.id));after=result.next;}while(after);
        assert.equal(found.length,total);assert.equal(new Set(found).size,total);
      }
    }
    assert.equal((await page('cafe',25,null,other.id)).total,'1');assert.equal((await page('no coincide')).total,'0');
    assert.deepEqual(await snapshot(),before);
  });
  await t.test('renombrar responsable y catálogo o desactivar no reescribe atribuciones',async()=>{
    const before=await page('jose',100);await cashiers.edit(cashier.principal.userId,{username:'caja.nueva',displayName:'Responsable nuevo'});
    await products.edit(admin.principal,product.id,{...details,code:'CAMBIADO',name:'Nombre nuevo'});await products.setActive(admin.principal,product.id,{active:false});
    assert.deepEqual((await page('JOSE',100)).movements,before.movements);assert.equal((await page('caja.original')).total,'125');
    assert.equal((await page('caja.nueva')).total,'0');assert.equal((await page('Responsable nuevo')).total,'0');
    assert.ok((await page('venta')).movements.every(m=>m.product.code==='HIST'&&m.product.name==='Producto histórico'));
  });
  await t.test('B1 historial global: orden compuesto, filtros históricos, permisos y lectura sin efectos', async () => {
    const before = await snapshot();
    const globalPage = (filters: Record<string,string>, headers=identities[0]!) =>
      fetch(base.replace(/products$/, 'movements?') + new URLSearchParams({...range, limit:'25', ...filters}), {headers});
    const expected = (await owner.query('SELECT id FROM sgci.stock_movements ORDER BY occurred_at DESC,id DESC')).rows.map(row=>row.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let first = '';
    do {
      const response = await globalPage(cursor ? {after:cursor} : {});
      assert.equal(response.status,200);
      const result = await response.json() as Page;
      assert.equal(result.total,String(expected.length));
      assert.equal(result.offset,String(seen.length));
      seen.push(...result.movements.map(m=>m.id));
      cursor=result.next;
      first ||= cursor ?? '';
    } while(cursor);
    assert.ok(seen.length>100);
    assert.deepEqual(seen,expected);
    assert.ok(first);
    const [version, scope, [at, movementId]] = JSON.parse(Buffer.from(first, 'base64url').toString('utf8'));
    for (const position of [[at], [movementId, at], [at, 'invalid'], ['2000-01-01T12:00:00.000Z', movementId], [at, movementId, '1']]) {
      const after = Buffer.from(JSON.stringify([version, scope, position])).toString('base64url');
      assert.equal((await globalPage({after})).status, 400);
    }
    for (const patch of [{q:'otra'}, {limit:'50'}, {from:'2000-01-01'}, {through:'9999-12-31'}]) {
      assert.equal((await globalPage({after:first, ...patch})).status, 400);
    }
    const individual = await page('', 25);
    assert.ok(individual.next);
    for (const after of [first.slice(0, -1), first + '=', '123', individual.next]) {
      assert.equal((await globalPage({after})).status, 400);
    }
    assert.equal((await call(new URLSearchParams({...range, q:'', limit:'25', after:first}).toString())).status, 400);
    const filters={productId:product.id, type:'VENTA', q:'historico', responsible:'jose nandu'};
    const filtered=await (await globalPage(filters)).json() as Page;
    assert.equal(filtered.total,'125');
    assert.ok(filtered.movements.every(m=>m.type==='VENTA'&&m.product.code==='HIST'&&m.responsible.username==='caja.original'));
    for(const query of [{...filters,responsible:'caja.nueva'}, {...filters,productId:other.id}, {q:'CAMBIADO'},
      {from:'2000-01-01',through:'2000-01-01'}, {q:'%'}]) assert.equal(((await (await globalPage(query)).json()) as Page).total,'0');
    assert.equal(((await (await globalPage({q:'other',type:'AJUSTE'})).json()) as Page).total,'1');
    assert.equal((await globalPage({},{})).status,401);
    for(const who of identities.slice(1)) assert.equal((await globalPage({},who)).status,403);
    for(const invalid of [{after:first, type:'VENTA'},{after:first,responsible:'otro'},{after:first,productId:other.id},
      {after:'x'},{from:'bad'}, {type:'BAJA'},{productId:'1'},{limit:'101'}]) assert.equal((await globalPage(invalid)).status,400);
    assert.deepEqual(await snapshot(),before);
  });
  await t.test('autorización y parámetros/cursor válidos solo en su contexto',async()=>{
    const params=new URLSearchParams({...range,q:'cafe',limit:'25'}).toString();const first=await page('cafe');assert.ok(first.next);
    assert.equal((await call(params,product.id,{})).status,401);
    for(const who of [1,2,3])assert.equal((await call(params,product.id,identities[who])).status,403);
    for(const patch of [{q:'otro'},{limit:'50'},{from:'2000-01-01'}])assert.equal((await call(new URLSearchParams({...range,q:'cafe',limit:'25',after:first.next!,...patch}).toString())).status,400);
    assert.equal((await call(params+`&after=${first.next}`,other.id)).status,400);
    assert.equal((await call(params,randomUUID())).status,404);
    for(const suffix of ['q=a&q=b','q[]=x','q=%00','q=%0A','q='+'a'.repeat(121),'limit=0','limit=101','limit=25&limit=50','limit[]=25','q=x&state=A','q=x&after=123',
      'q=x&after=a&after=b','q=x&after='+'a'.repeat(2049)])assert.equal((await call(new URLSearchParams(range)+'&'+suffix)).status,400,suffix);
  });
  await t.test('literales y contratos sin parámetros nuevos conservan todas las filas',async()=>{
    await adjust(377,"Literal % _ \\ ' OR true --");range=await period();const before=await snapshot();
    for(const term of ['%','_','\\',"' OR true --"]) {const value=await page(term);assert.equal(value.total,'1');assert.equal(value.movements[0]!.reason,"Literal % _ \\ ' OR true --");}
    const found:Movement[]=[];let after:string|null=null;
    do{const response=await call(new URLSearchParams({...range,...(after?{after}:{})}).toString());assert.equal(response.status,200);
      const result=await response.json() as {movements:Movement[];next:string|null};assert.deepEqual(Object.keys(result).sort(),['movements','next']);
      assert.ok(result.movements.length<=100);if(result.next) {assert.match(result.next,/^[1-9]\d*$/);assert.equal(result.next,result.movements.at(-1)!.stockVersion);}
      found.push(...result.movements);after=result.next;}while(after);
    assert.equal(found.length,252);assert.equal(new Set(found.map(m=>m.id)).size,252);
    assert.deepEqual(await snapshot(),before);assert.deepEqual(diagnostics,[]);
  });
  await t.test('movimiento concurrente legítimo cambia total y posición sin duplicar página',async()=>{
    // Include tomorrow explicitly so crossing midnight does not change the filter
    // between the two real writes/reads. Exact day boundaries are tested separately.
    range={...range,through:businessDate(new Date(Date.now()+86400000))};
    const first=await page('cafe',100);assert.equal(first.total,'125');assert.ok(first.next);
    await adjust(378,'Café posterior');
    const second=await page('cafe',100,first.next);assert.equal(second.total,'126');assert.equal(second.offset,'101');
    assert.equal(second.movements.length,25);assert.equal(second.next,null);
    assert.equal(new Set([...first.movements,...second.movements].map(m=>m.id)).size,125);
  });
  for(const [count,clients] of [[1000,2],[2000,5]] as const) await t.test(`medición local ${count} movimientos / ${clients} clientes`,async()=>{
    const existing=Number((await owner.query('SELECT count(*)::text n FROM sgci.stock_movements WHERE product_id=$1',[product.id])).rows[0].n);
    let balance=Number((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[product.id])).rows[0].stock);
    for(let n=existing;n<count;n++){balance+=n%2?1:-1;await adjust(balance,`Medición de tabla ${n}`);}range=await period();
    const first=await page('',100);const queries:[string,string|null][]=[['',null],['medicion de tabla 999',null],['sin coincidencia',null],['',first.next]];
    for(const [q,after] of queries)await page(q,100,after);const samples:number[]=[];let maximumBytes=0;
    await Promise.all(Array.from({length:clients},async()=>{for(let n=0;n<60;n++){const [q,after]=queries[n%queries.length]!;const start=performance.now();
      const result=await page(q,100,after);samples.push(performance.now()-start);maximumBytes=Math.max(maximumBytes,Buffer.byteLength(JSON.stringify(result)));}}));
    samples.sort((a,b)=>a-b);t.diagnostic(JSON.stringify({movements:count,clients,requests:samples.length,errors:0,p50Ms:samples[Math.ceil(samples.length*.5)-1],
      p95Ms:samples[Math.ceil(samples.length*.95)-1],maxMs:samples.at(-1),maximumBytes,node:process.version,postgresql:(await owner.query('SHOW server_version')).rows[0].server_version}));
    const plan=await owner.query(`EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) WITH filtered AS MATERIALIZED (
      SELECT stock_version FROM sgci.stock_movements WHERE product_id=$1 AND (strpos(${descriptiveText('reason')},${descriptiveText('$2::text')})>0
        OR strpos(${descriptiveText('type')},${descriptiveText('$2::text')})>0 OR strpos(${descriptiveText('username')},${descriptiveText('$2::text')})>0
        OR strpos(${descriptiveText('display_name')},${descriptiveText('$2::text')})>0)) SELECT count(*) FROM filtered`,[product.id,'medicion']);
    t.diagnostic(JSON.stringify({measurement:'plan del filtro/conteo, sin período ni transporte HTTP',movements:count,plan:plan.rows[0]['QUERY PLAN']}));
  });
  await t.test('término máximo Unicode paginado y fallo técnico no convertido en vacío',async()=>{
    const term='😀'.repeat(120);let balance=Number((await owner.query('SELECT stock FROM sgci.products WHERE id=$1',[product.id])).rows[0].stock);
    for(let n=0;n<11;n++){balance+=n%2?-1:1;await adjust(balance,term);}range=await period();
    const first=await page(term,10);assert.equal(first.total,'11');assert.ok(first.next!.length>512);
    const second=await page(term,10,first.next);assert.equal(second.movements.length,1);assert.equal(second.offset,'10');assert.equal(second.next,null);
    await owner.query('ALTER TABLE sgci.stock_movements RENAME TO t79_unavailable');
    try {
      const response=await call(new URLSearchParams({...range,q:'',limit:'25'}).toString());assert.equal(response.status,500);
      const body=await response.json();assert.equal(body.error.code,'INTERNAL_ERROR');assert.doesNotMatch(JSON.stringify(body),/stock_movements|SELECT|relation|stack/);
    } finally {await owner.query('ALTER TABLE sgci.t79_unavailable RENAME TO stock_movements');}
    assert.equal(diagnostics.length,1);
  });
});
