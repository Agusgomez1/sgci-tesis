import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Pool } from 'pg';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { ExpenseService } from '../../src/expenses/service.ts';
import { createExpenseRoutes } from '../../src/expenses/http.ts';
import { SummaryService } from '../../src/summary/service.ts';
import { descriptiveText } from '../../src/shared/table-query.ts';
import { parseAdministration } from '../../../mobile/src/administration.ts';

type Expense=Awaited<ReturnType<ExpenseService['get']>>;
interface Page {expenses:Expense[];next:string|null;query:string;limit:number;total:string;offset:string}
const id=(n:number)=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const origin='http://localhost:5173';const range={from:'2024-01-01',through:'2024-12-31'};
test('T81 gastos: filtros históricos, páginas, contratos Mobile y medición', {timeout:180000},async t=>{
  const config=readDatabaseConfig(process.env);assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
  assert.match(config.database,/^sgci_[a-z0-9_]*test$/);const appUser=process.env.SGCI_TEST_APP_USER??'';assert.match(appUser,/^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser,config.user);assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner=createDatabasePool(config);const pool=createDatabasePool({...config,user:appUser,password:process.env.SGCI_TEST_APP_PASSWORD!});
  t.after(async()=>{await pool.end();await owner.end();});await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"',`"${appUser}"`));
  const password='Frase exclusiva de tablas de gastos';await createInitialAdministrator(owner,'admin.tables','Ángela Ñandú',password);
  await new CashierService(pool).create({username:'caja.tables',displayName:'Caja',password});
  const auth=new AuthService(pool,readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:origin}));
  const admin=await auth.login('admin.tables',password,'192.0.2.1','WEB');
  const identities:Record<string,string>[]=[{Cookie:`sgci_session=${admin.token}`}];
  for(const [username,channel] of [['admin.tables','MOBILE'],['caja.tables','WEB'],['caja.tables','MOBILE']] as const) {
    const s=await auth.login(username,password,'192.0.2.1',channel);
    identities.push(channel==='WEB'?{Cookie:`sgci_session=${s.token}`}:{Authorization:`Bearer ${s.token}`});
  }
  const routes=createAuthRoutes(auth);routes.use(createExpenseRoutes(auth));const diagnostics:string[]=[];
  const server=createApp(routes,value=>diagnostics.push(value)).listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/expenses`;
  const call=(query:string,identity=identities[0]!)=>fetch(base+'?'+query,{headers:identity});
  const page=async(q:string,limit=25,after:string|null=null,state:''|'VIGENTE'|'BAJA'='',who=0,period=range):Promise<Page>=>{
    const response=await call(new URLSearchParams({...period,q,limit:String(limit),...(state?{state}:{}),...(after?{after}:{})}).toString(),identities[who]);
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');const result=await response.json() as Page;
    assert.equal(result.query,q.trim());assert.equal(result.limit,limit);assert.ok(result.expenses.length<=limit);
    assert.ok(result.expenses.every((e,n)=>e.spentOn>=period.from&&e.spentOn<=period.through&&(!state||e.state===state)&&
      (!n||e.spentOn<result.expenses[n-1]!.spentOn||(e.spentOn===result.expenses[n-1]!.spentOn&&e.id<result.expenses[n-1]!.id))));return result;
  };
  const expenses=new ExpenseService(pool);const summary=new SummaryService(pool);
  const create=(n:number,concept:string,spentOn='2024-02-29',amount='1.25')=>expenses.create(admin.principal,{id:id(n),concept,spentOn,amount});
  const snapshot=async()=>Promise.all(['expenses','products','stock_movements','sales','payments','refunds'].map(async table=>
    (await owner.query(`SELECT count(*)::text count,md5(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text)) digest FROM sgci.${table} t`)).rows));
  await t.test('vacío, permisos y parámetros estrictos',async()=>{
    assert.deepEqual(await page(''),{expenses:[],next:null,query:'',limit:25,total:'0',offset:'0'});
    const params=new URLSearchParams({...range,q:'',limit:'25'}).toString();assert.equal((await call(params,{})).status,401);
    for(const who of [2,3])assert.equal((await call(params,identities[who])).status,403);
    assert.equal((await fetch(base,{method:'POST',headers:{...identities[1], 'Content-Type':'application/json'},body:'{}'})).status,403);
    for(const suffix of ['q=a&q=b','q[]=x','q=%00','q=%0A','q='+'x'.repeat(121),'limit=0','limit=101','limit=25&limit=50','limit[]=25','q=x&foo=x',
      'q=x&after=bad','q=x&after=a&after=b','q=x&after='+'a'.repeat(2049),'q=x&state=ACTIVO','q=x&state=BAJA&state=VIGENTE'])
      assert.equal((await call(new URLSearchParams(range)+'&'+suffix)).status,400,suffix);
  });
  const seeded:Expense[]=[];
  for(let n=1;n<=250;n++) {
    let row=await create(n,`${n%2?'Café':'Cafe\u0301'} insumo ${n}`,n%2?'2024-02-01':'2024-02-29',n===250?'9007199254740993.99':'1.25');
    if(n<=125)row=await expenses.void(admin.principal,row.id,{confirmed:true});seeded.push(row);
  }
  for(let n=301;n<=501;n++)await create(n,`Otros insumos ${n}`,'2024-03-01');
  await t.test('más de100 por estado y detrás de201, fechas, tildes y los cuatro tamaños',async()=>{
    const before=await snapshot();const totals=await summary.get(admin.principal,range);
    for(const who of [0,1])for(const state of ['','VIGENTE','BAJA'] as const)for(const limit of [10,25,50,100]) {
      const expected=seeded.filter(e=>!state||e.state===state).sort((a,b)=>b.spentOn.localeCompare(a.spentOn)||b.id.localeCompare(a.id)).map(e=>e.id);
      const found:string[]=[];let after:string|null=null;
      do {const result=await page(' CAFE ',limit,after,state,who);assert.equal(result.total,String(expected.length));assert.equal(result.offset,String(found.length));
        found.push(...result.expenses.map(e=>e.id));after=result.next;}while(after);
      assert.deepEqual(found,expected);
    }
    const feb=await page('cafe',100,null,'',0,{from:'2024-02-29',through:'2024-02-29'});assert.equal(feb.total,'125');
    assert.equal(feb.expenses.find(e=>e.id===id(250))!.amount,'9007199254740993.99');
    assert.equal((await page('ANGELA NANDU')).total,'451');assert.equal((await page('ADMIN.TAB')).total,'451');
    for(const term of ['9007199254740993.99','2024-02-29','no coincide'])assert.equal((await page(term)).total,'0');
    assert.deepEqual(await summary.get(admin.principal,range),totals);assert.deepEqual(await snapshot(),before);
  });
  await t.test('cursor vinculado y baja concurrente sin duplicar ni reducir total por cursor',async()=>{
    const first=await page('cafe',100,null,'VIGENTE');assert.ok(first.next);assert.equal(first.total,'125');
    for(const patch of [{q:'otro'},{state:'BAJA'},{limit:'25'},{from:'2024-02-01'}])
      assert.equal((await call(new URLSearchParams({...range,q:'cafe',state:'VIGENTE',limit:'100',after:first.next!,...patch}).toString())).status,400);
    await expenses.void(admin.principal,first.expenses[0]!.id,{confirmed:true});
    const second=await page('cafe',100,first.next,'VIGENTE');assert.equal(second.total,'124');assert.equal(second.offset,'99');
    assert.equal(second.expenses.length,25);assert.equal(second.next,null);
    assert.equal(new Set([...first.expenses,...second.expenses].map(e=>e.id)).size,125);
  });
  await t.test('literales, Unicode máximo y fechas DATE límite sin redondeos',async()=>{
    await create(600,"Literal % _ \\ ' OR true --");for(const term of ['%','_','\\',"' OR true --"])assert.deepEqual((await page(term)).expenses.map(e=>e.id),[id(600)]);
    const term='😀'.repeat(120);for(let n=601;n<=611;n++)await create(n,term);
    const first=await page(term,10);assert.equal(first.total,'11');assert.ok(first.next!.length>512);
    const second=await page(term,10,first.next);assert.equal(second.expenses.length,1);assert.equal(second.offset,'10');
    for(const [n,spentOn] of [[612,'0001-01-01'],[613,'9999-12-31']] as const){await create(n,'Fecha extrema',spentOn);
      assert.equal((await page('extrema',25,null,'',0,{from:spentOn,through:spentOn})).expenses[0]!.spentOn,spentOn);}
  });
  await t.test('contratos heredados Web/Mobile, detalle y lecturas sin efectos comerciales',async()=>{
    const before=await snapshot();const totals=await summary.get(admin.principal,range);
    for(const who of [0,1])for(const state of ['','VIGENTE','BAJA'] as const){let after:string|null=null;const found:string[]=[];
      do{const response=await call(new URLSearchParams({...range,...(state?{state}:{}),...(after?{after}:{})}).toString(),identities[who]);assert.equal(response.status,200);
        const value=await response.json();assert.deepEqual(Object.keys(value).sort(),['expenses','next']);
        const parsed=parseAdministration(value,{kind:'expenses',filter:{...range,state},after});assert.equal(parsed.kind,'expenses');
        if(parsed.kind!=='expenses')throw new Error('Contrato Mobile inválido');found.push(...parsed.expenses.map(e=>e.id));after=parsed.next;
      }while(after);assert.ok(found.length>100);assert.equal(new Set(found).size,found.length);
      const response=await fetch(base+'/'+found[0],{headers:identities[who]!});assert.equal(response.status,200);
      assert.equal(parseAdministration(await response.json(),{kind:'expense',id:found[0]!}).kind,'expense');
    }
    assert.deepEqual(await summary.get(admin.principal,range),totals);assert.deepEqual(await snapshot(),before);assert.deepEqual(diagnostics,[]);
  });
  await t.test('historia sintética de lectura: distinguir responsable original de baja sin alterar Admin/triggers',async()=>{
    // The single Administrator is immutable: different historical identities
    // cannot be generated by an authorized rename. This is explicitly a query
    // fixture, not evidence of a supported write or migration of the real table.
    const before=await snapshot();const client=await owner.connect();
    try {
      await client.query('BEGIN');await client.query('CREATE TEMP TABLE expense_search_fixture (LIKE sgci.expenses INCLUDING ALL) ON COMMIT DROP');
      await client.query(`INSERT INTO expense_search_fixture(id,spent_on,concept,amount,currency,responsible_id,username,display_name,registered_at,
        voided_at,voided_by,voided_username,voided_display_name)
        SELECT id,spent_on,concept,amount,currency,responsible_id,'historia.original','José Pérez',registered_at,
          voided_at,voided_by,'baja.exclusiva','Autor de baja' FROM sgci.expenses WHERE id=$1`,[id(1)]);
      const fixturePool={query:(sql:string,values?:unknown[])=>client.query(sql.replaceAll('sgci.expenses','pg_temp.expense_search_fixture'),values)} as unknown as Pool;
      const reader=new ExpenseService(fixturePool);
      for(const term of ['jose perez','HISTORIA.ORI']) {const result=await reader.list(admin.principal,{...range,q:term,limit:'25'}) as Page;
        assert.equal(result.total,'1');assert.equal(result.expenses[0]!.responsible.displayName,'José Pérez');assert.equal(result.expenses[0]!.void!.responsible.displayName,'Autor de baja');}
      for(const term of ['baja.exclusiva','Autor de baja','Ángela Ñandú','admin.tables']) {
        const result=await reader.list(admin.principal,{...range,q:term,limit:'25'}) as Page;assert.equal(result.total,'0');
      }
    }finally{await client.query('ROLLBACK');client.release();}
    assert.deepEqual(await snapshot(),before);
  });
  for(const [count,clients] of [[1000,2],[2000,5]] as const)await t.test(`medición local ${count} gastos / ${clients} clientes`,async()=>{
    const current=Number((await owner.query('SELECT count(*)::text n FROM sgci.expenses')).rows[0].n);
    for(let n=current;n<count;n++)await create(10000+n,`Medición de gastos ${n}`);
    const first=await page('',100);const queries:[string,string|null][]=[['',null],['medicion de gastos 999',null],['sin coincidencia',null],['',first.next]];
    for(const [q,after] of queries)await page(q,100,after);const samples:number[]=[];let maximumBytes=0;
    await Promise.all(Array.from({length:clients},async(_v,client)=>{for(let n=0;n<60;n++){const [q,after]=queries[n%queries.length]!;const start=performance.now();
      const result=await page(q,100,after,'',client%2);samples.push(performance.now()-start);maximumBytes=Math.max(maximumBytes,Buffer.byteLength(JSON.stringify(result)));}}));
    samples.sort((a,b)=>a-b);t.diagnostic(JSON.stringify({expenses:count,clients,requests:samples.length,errors:0,p50Ms:samples[Math.ceil(samples.length*.5)-1],
      p95Ms:samples[Math.ceil(samples.length*.95)-1],maxMs:samples.at(-1),maximumBytes,node:process.version,postgresql:(await owner.query('SHOW server_version')).rows[0].server_version}));
    const plan=await owner.query(`EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) WITH filtered AS MATERIALIZED (
      SELECT id FROM sgci.expenses WHERE spent_on BETWEEN $1::date AND $2::date AND
        (strpos(${descriptiveText('concept')},${descriptiveText('$3::text')})>0 OR strpos(${descriptiveText('username')},${descriptiveText('$3::text')})>0
        OR strpos(${descriptiveText('display_name')},${descriptiveText('$3::text')})>0)) SELECT count(*) FROM filtered`,[range.from,range.through,'medicion']);
    t.diagnostic(JSON.stringify({measurement:'plan del filtro/conteo por período, sin transporte HTTP',expenses:count,plan:plan.rows[0]['QUERY PLAN']}));
  });
  await t.test('fallo técnico extendido no simula un listado vacío',async()=>{
    await owner.query('ALTER TABLE sgci.expenses RENAME TO t81_unavailable');
    try{const response=await call(new URLSearchParams({...range,q:'',limit:'25'}).toString());assert.equal(response.status,500);
      const body=await response.json();assert.equal(body.error.code,'INTERNAL_ERROR');assert.doesNotMatch(JSON.stringify(body),/SELECT|relation|stack|sgci/);
    }finally{await owner.query('ALTER TABLE sgci.t81_unavailable RENAME TO expenses');}assert.equal(diagnostics.length,1);
  });
});
