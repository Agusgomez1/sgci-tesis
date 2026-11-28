import assert from 'node:assert/strict';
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
import { createProductRoutes } from '../../src/products/http.ts';
import { parseProducts } from '../../../mobile/src/products.ts';
import { descriptiveText } from '../../src/shared/table-query.ts';

interface Page { products: { id: string; code: string; name: string; active: boolean }[]; next: string | null;
  query: string; total: string; offset: string; limit: number }
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const origin = 'http://localhost:5173';
test('T77 tablas de productos y bajo stock: filtros, total, contratos y rendimiento', { timeout: 120000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? ''; assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config); const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE'); await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', `"${appUser}"`));
  const password = 'Frase exclusiva del ensayo de tablas';
  await createInitialAdministrator(owner, 'admin.tables', 'Administrador', password);
  await new CashierService(pool).create({ username: 'caja.tables', displayName: 'Caja', password });
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const identities: Record<string, string>[] = [];
  for (const [username, channel] of [['admin.tables','WEB'], ['caja.tables','WEB'], ['admin.tables','MOBILE'], ['caja.tables','MOBILE']] as const) {
    const session = await auth.login(username, password, '192.0.2.1', channel);
    identities.push(channel === 'WEB' ? { Cookie: `sgci_session=${session.token}` } : { Authorization: `Bearer ${session.token}` });
  }
  const routes = createAuthRoutes(auth); routes.use(createProductRoutes(auth));
  const diagnostics: string[] = []; const server = createApp(routes, value => diagnostics.push(value)).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/products`;
  const call = (path: string, identity = identities[0]!) => fetch(base + path, { headers: identity });
  const page = async (q: string, limit = 25, after: string | null = null, who = 0, low = false): Promise<Page> => {
    const response = await call(`${low ? '/low-stock' : ''}?q=${encodeURIComponent(q)}&limit=${limit}${after ? `&after=${after}` : ''}`, identities[who]);
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    const value = await response.json() as Page; assert.equal(value.query, q.trim()); assert.equal(value.limit, limit);
    assert.ok(value.products.length <= limit); assert.match(value.total, /^\d+$/); assert.match(value.offset, /^\d+$/);
    assert.deepEqual(value.products.map(p => p.id), value.products.map(p => p.id).sort());
    for (const row of value.products) assert.deepEqual(Object.keys(row).sort(),
      ['id','code','name','description','price','minimumStock','stock','active','barcode','barcodeVersion'].sort());
    return value;
  };
  await t.test('vacío y parámetros inválidos, permisos antes de consultar', async () => {
    assert.deepEqual(await page(''), { products: [], next: null, total: '0', offset: '0', query: '', limit: 25 });
    assert.equal((await call('?q=x', {})).status, 401);
    for (const q of ['?q=a&q=b', '?q[]=x', '?q=%00', '?q=%0A', '?q=%7F', '?q='+'a'.repeat(121),
      '?limit=0','?limit=101','?limit=025','?limit=25&limit=50','?limit[]=25','?limit=25&foo=x', '?q=x&after=abc', '?after=abc',
      '?q=x&after=a&after=b', '?q=x&after=' + 'a'.repeat(2049)]) assert.equal((await call(q)).status, 400, q);
    for (const who of [1,3]) assert.equal((await call('/low-stock?q=', identities[who])).status, 403);
  });
  await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
    SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,'FIRST-'||n,'Producto '||n,'Sin selección',1.25,0,3
    FROM generate_series(1,201) n`);
  await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,active)
    SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,'LATE-'||n,'Artículo '||n,
      CASE WHEN n%2=0 THEN 'Café de especialidad' ELSE $1 END,1.25,2,CASE WHEN n<=1107 THEN 2 ELSE 3 END,n<=1120
    FROM generate_series(1001,1125) n`, ['Cafe\u0301 de especialidad']);
  await t.test('todas las coincidencias por descripción, normalización, permisos y tamaños', async () => {
    for (const [who, low, total] of [[0,false,125], [1,false,120], [2,false,125], [3,false,120], [0,true,107], [2,true,107]] as const) {
      for (const limit of [10,25,50,100]) {
        const found: string[] = []; let after: string | null = null;
        do {
          const value = await page(' CAFE ', limit, after, who, low);
          assert.equal(value.total, String(total)); assert.equal(value.offset, String(found.length));
          found.push(...value.products.map(p => p.id)); after = value.next;
        } while (after);
        assert.deepEqual(found, Array.from({ length: total }, (_v,n) => id(n+1001)));
      }
    }
    const first = await page('café'); assert.ok(first.next);
    for (const suffix of [`q=otro&limit=25`, `q=caf%C3%A9&limit=50`]) assert.equal((await call(`?${suffix}&after=${first.next}`)).status,400);
    assert.equal((await call(`/low-stock?q=caf%C3%A9&limit=25&after=${first.next}`)).status,400);
    assert.equal((await call(`?q=caf%C3%A9&limit=25&after=${first.next}`,identities[1])).status,400);
    await owner.query('UPDATE sgci.products SET name=$2,code=$3 WHERE id=$1',[id(1026),'Renombrado','RENAMED']);
    assert.equal((await page('café',25,first.next)).products[0]!.id,id(1026));
  });
  await t.test('nombre, códigos parciales y literales sin alterar lector exacto ni identidad', async () => {
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,barcode) VALUES
      ($1,'000AbC','Ñandú Ütil','',1,0,'000AbC'),($2,'000abc','Otro','',1,0,'000abc'),
      ($3,'LIT%_\\','Literal','SQL: '' OR true --',1,0,null),($4,'LITxxx','Control','',1,0,null)`,[id(1201),id(1202),id(1203),id(1204)]);
    assert.deepEqual((await page('nandu util')).products.map(p=>p.id),[id(1201)]);
    assert.deepEqual((await page('000ABC')).products.map(p=>p.id),[id(1201),id(1202)]);
    for (const [term, expected] of [['000AbC',id(1201)],['000abc',id(1202)]] as const)
      assert.equal((await (await call(`/by-barcode?barcode=${term}`)).json()).product.id,expected);
    assert.equal((await call('/by-barcode?barcode=000ABC')).status,404);
    await owner.query('UPDATE sgci.products SET barcode=$2 WHERE id=$1',[id(1204),'001ZX']);
    assert.deepEqual((await page('001zx')).products.map(p=>p.id),[id(1204)]);
    for (const q of ['%', '_', '\\', "' OR true --"]) assert.deepEqual((await page(q)).products.map(p=>p.id),[id(1203)]);
    assert.equal((await page('nunca coincide')).total,'0');
    // Both scope and page metadata remain available for an exhausted cursor.
    const first = await page('LATE-',100); assert.ok(first.next);
    await owner.query('UPDATE sgci.products SET active=false WHERE id > $1 AND id <= $2',[id(1101),id(1125)]);
    const cashierFirst = await page('cafe',100,null,1); assert.ok(cashierFirst.next);
    await owner.query('UPDATE sgci.products SET active=false WHERE id=$1',[id(1101)]);
    const empty = await page('cafe',100,cashierFirst.next,1); assert.equal(empty.products.length,0);
    assert.equal(empty.total,'100'); assert.equal(empty.offset,'100'); assert.equal(empty.next,null);
    await owner.query('UPDATE sgci.products SET active=true WHERE id BETWEEN $1 AND $2',[id(1001),id(1120)]);
  });
  await t.test('Unicode máximo, sin efectos de consultas, contratos heredados Web/Mobile', async () => {
    const term = '😀'.repeat(120);
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock)
      SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,'EMOJI-'||n,$1,'',1,0 FROM generate_series(1300,1400) n`,[term]);
    const snapshot = async () => (await owner.query(`SELECT count(*)::text count,sum(stock)::text stock,
      md5(string_agg(row_to_json(p)::text,'' ORDER BY id)) digest FROM sgci.products p`)).rows;
    const before=await snapshot(); const first=await page(term,100); assert.equal(first.total,'101'); assert.ok(first.next!.length>512);
    assert.equal((await page(term,100,first.next)).products.length,1);
    for (const who of [0,1,2,3]) for (const low of who%2 ? [false] : [false,true]) {
      let after: string | null = null; let count=0;
      do {
        const response=await call(`${low?'/low-stock':''}${after?`?after=${after}`:''}`,identities[who]); assert.equal(response.status,200);
        const value=await response.json(); assert.deepEqual(Object.keys(value).sort(),['next','products']);
        const parsed=parseProducts(value,{kind:low?'low':'catalog',after},who%2?'CAJERO':'ADMINISTRADOR'); assert.equal(parsed.kind,'page');
        if(parsed.kind!=='page') throw new Error('Contrato Mobile inválido'); count+=parsed.products.length; after=parsed.next;
      }while(after);
      assert.ok(count>100);
    }
    assert.deepEqual(await snapshot(),before); assert.deepEqual(diagnostics,[]);
    for(const table of ['sales','payments','stock_movements']) assert.equal((await owner.query(`SELECT count(*)::integer n FROM sgci.${table}`)).rows[0].n,0);
  });
  for (const [count,clients] of [[1000,2],[2000,5]] as const) await t.test(`medición dirigida: ${count} productos, ${clients} clientes`, async () => {
    const existing=Number((await owner.query('SELECT count(*)::text n FROM sgci.products')).rows[0].n);
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,'PERF-'||n,'Medición '||n,'',1.25,0,3
      FROM generate_series($1::integer,$2::integer) n`,[count===1000?3000:4000,(count===1000?3000:4000)+count-existing-1]);
    const first=await page('',100); const queries: [string,string|null][]=[['',null],['Medicion 3001',null],['no existe coincidencia',null],['',first.next]];
    for(const [q,after] of queries) await page(q,100,after);
    const samples:number[]=[]; let maximumBytes=0;
    await Promise.all(Array.from({length:clients},async()=>{for(let n=0;n<60;n++){
      const [q,after]=queries[n%queries.length]!; const start=performance.now(); const value=await page(q,100,after);
      samples.push(performance.now()-start); maximumBytes=Math.max(maximumBytes,Buffer.byteLength(JSON.stringify(value)));
    }}));
    samples.sort((a,b)=>a-b); t.diagnostic(JSON.stringify({products:count,clients,requests:samples.length,errors:0,
      p50Ms:samples[Math.ceil(samples.length*.5)-1],p95Ms:samples[Math.ceil(samples.length*.95)-1],maxMs:samples.at(-1),maximumBytes,
      node:process.version,postgresql:(await owner.query('SHOW server_version')).rows[0].server_version}));
    const plan=await owner.query(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) WITH filtered AS MATERIALIZED (
      SELECT id FROM sgci.products WHERE active AND (strpos(${descriptiveText('name')},${descriptiveText('$1::text')})>0
        OR strpos(${descriptiveText('description')},${descriptiveText('$1::text')})>0
        OR strpos(lower(code),lower($1))>0 OR strpos(lower(barcode),lower($1))>0))
      SELECT count(*) FROM filtered`,['medicion']);
    t.diagnostic(JSON.stringify({measurement:'plan del filtro y conteo (sin transporte HTTP)',products:count,plan:plan.rows[0]['QUERY PLAN']}));
  });
});
