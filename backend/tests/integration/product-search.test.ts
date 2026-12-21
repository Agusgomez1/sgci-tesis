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

interface Page { products: { id: string; code: string; name: string; active: boolean }[]; query: string; next: string | null }
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const origin = 'http://localhost:5173';
test('T65 búsqueda completa, paginación, permisos y medición dirigida con HTTP/PostgreSQL', { timeout: 120000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? ''; assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config); const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE'); await applyMigrations(owner);
  await owner.query((await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', `"${appUser}"`));
  const password = 'Frase exclusiva del ensayo de búsqueda';
  await createInitialAdministrator(owner, 'admin.search', 'Administrador', password);
  await new CashierService(pool).create({ username: 'caja.search', displayName: 'Caja', password });
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const identities: Record<string, string>[] = [];
  for (const [username, channel] of [['admin.search','WEB'], ['caja.search','WEB'], ['admin.search','MOBILE'], ['caja.search','MOBILE']] as const) {
    const session = await auth.login(username, password, '192.0.2.1', channel);
    identities.push(channel === 'WEB' ? { Cookie: `sgci_session=${session.token}` } : { Authorization: `Bearer ${session.token}` });
  }
  const routes = createAuthRoutes(auth); routes.use(createProductRoutes(auth));
  const diagnostics: string[] = []; const server = createApp(routes, value => diagnostics.push(value)).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/products`;
  const call = (path: string, identity = identities[0]!) => fetch(base + path, { headers: identity });
  const search = async (q: string, after: string | null = null, identity = identities[0]!): Promise<Page> => {
    const response = await call(`/search?q=${encodeURIComponent(q)}${after ? `&after=${encodeURIComponent(after)}` : ''}`, identity);
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    const page = await response.json() as Page; assert.equal(page.query, q.trim()); assert.ok(page.products.length <= 100);
    assert.ok(page.products.every(p => p.active)); assert.deepEqual(page.products.map(p => p.id), page.products.map(p => p.id).sort()); return page;
  };
  const seed = (from: number, through: number) => owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
    SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid, 'COD-' || lpad(n::text,4,'0'), 'Producto ' || n, '', 1.25, 0, 3
    FROM generate_series($1::integer,$2::integer) n`, [from, through]);

  await t.test('vacío, autorización y validación estricta de parámetros/cursor', async () => {
    for (const identity of identities) assert.deepEqual(await search('', null, identity), { products: [], query: '', next: null });
    assert.equal((await call('/search?q=', {})).status, 401);
    for (const query of ['', '?q=a&q=b', '?q=x&limit=1000', '?q[]=x', '?q=%00', '?q=%0A', '?q=' + 'a'.repeat(121),
      '?q=x&after=abc', '?q=x&after=a&after=b', '?q=x&active=false']) assert.equal((await call('/search' + query)).status, 400);
  });
  for (const [count, clients] of [[1000, 2], [2000, 5]] as const) await t.test(`medición dirigida local: ${count} productos, ${clients} clientes`, async () => {
    await seed(count === 1000 ? 1 : 1001, count);
    assert.equal((await owner.query('SELECT count(*)::integer n FROM sgci.products')).rows[0].n, count);
    const first = await search(''); assert.ok(first.next); const queries: [string,string | null][] = [['',null],['Producto 999',null],['sin coincidencia',null],['',first.next]];
    for (const [q, after] of queries) await search(q, after);
    const samples: number[] = []; let maximumBytes = 0;
    await Promise.all(Array.from({ length: clients }, async (_value, client) => {
      for (let n = 0; n < 100; n++) {
        const [q, after] = queries[n % queries.length]!; const start = performance.now();
        const page = await search(q, after, identities[client % identities.length]!);
        samples.push(performance.now() - start); maximumBytes = Math.max(maximumBytes, Buffer.byteLength(JSON.stringify(page)));
      }
    }));
    samples.sort((a,b) => a-b);
    t.diagnostic(JSON.stringify({ products: count, clients, requests: samples.length, errors: 0, p50Ms: samples[Math.ceil(samples.length * .5)-1],
      p95Ms: samples[Math.ceil(samples.length * .95)-1], maxMs: samples.at(-1), maximumBytes, node: process.version,
      postgresql: (await owner.query('SHOW server_version')).rows[0].server_version }));
  });
  await seed(2001, 2001);
  await t.test('coincidencias posteriores a 100/1000/2000, código/nombre y catálogo completo', async () => {
    for (const identity of identities) for (const n of [101,1001,2001]) {
      assert.deepEqual((await search(` COD-${String(n).padStart(4,'0')} `, null, identity)).products.map(p => p.id), [id(n)]);
      assert.ok((await search(`pRoDuCtO ${n}`, null, identity)).products.some(p => p.id === id(n)));
    }
    await owner.query('UPDATE sgci.products SET active=false WHERE id=$1', [id(2001)]);
    for (const identity of identities) assert.equal((await search('COD-2001', null, identity)).products.length, 0);
    assert.equal((await (await call(`/${id(2001)}`)).json()).product.active, false);
    assert.equal((await call(`/${id(2001)}`, identities[1])).status, 404);
    await owner.query(`UPDATE sgci.products SET description='Selección especial', barcode='000Z' || right(id::text, 4)
      WHERE id <= $1 OR id = $2`, [id(111), id(2001)]);
    for (const identity of identities) {
      for (const q of ['selección', '000z']) {
        const page = await search(q, null, identity);
        assert.equal(page.products.length, 100);
        assert.ok(page.next);
        const rest = await search(q, page.next, identity);
        assert.deepEqual([...page.products, ...rest.products].map(p => p.id), Array.from({ length: 111 }, (_, n) => id(n + 1)));
        assert.equal(rest.next, null);
      }
    }
    const found: string[] = []; let after: string | null = null;
    do { const page = await search('', after); found.push(...page.products.map(p => p.id)); after = page.next; } while (after);
    assert.deepEqual(found, Array.from({length: 2000}, (_v,n) => id(n+1)));
    const first = await search('Producto'); assert.ok(first.next);
    assert.equal((await call(`/search?q=Otro&after=${first.next}`)).status, 400);
    assert.deepEqual((await search(' Producto ', first.next)).products.map(p => p.id), Array.from({length:100}, (_v,n) => id(n+101)));
  });
  await t.test('literales, repetidos, Unicode máximo paginado y ausencia de efectos comerciales', async () => {
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock) VALUES ($1,$2,'Acento á', '',1,0)`, [id(2002), 'LIT%_\\']);
    for (const q of ['%', '_', '\\', 'á']) assert.deepEqual((await search(q)).products.map(p => p.id), [id(2002)]);
    assert.equal((await search('Acento a')).products.length, 0); // No accent folding.
    const term = '😀'.repeat(120);
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock)
      SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid, 'UNICODE-' || n,$1,'',1,0 FROM generate_series(2100,2200) n`, [term]);
    const snapshot = async () => (await owner.query(`SELECT count(*)::text count,sum(stock)::text stock,
      md5(string_agg(row_to_json(p)::text, '' ORDER BY id)) digest FROM sgci.products p`)).rows;
    const before = await snapshot(); const first = await search(term); assert.equal(first.products.length,100); assert.ok(first.next);
    assert.ok(first.next.length > 512); assert.equal((await search(term, first.next)).products.length, 1);
    assert.deepEqual(await search('sin coincidencia'), { products: [], next: null, query: 'sin coincidencia' });
    assert.deepEqual(await snapshot(), before);
    for (const table of ['sales','payments','stock_movements']) assert.equal((await owner.query(`SELECT count(*)::integer n FROM sgci.${table}`)).rows[0].n, 0);
    assert.deepEqual(diagnostics, []);
    await owner.query('ALTER TABLE sgci.products RENAME TO products_search_unavailable');
    try { const response = await call('/search?q='); assert.equal(response.status,500); assert.equal((await response.json()).error.code, 'INTERNAL_ERROR'); }
    finally { await owner.query('ALTER TABLE sgci.products_search_unavailable RENAME TO products'); }
    assert.equal(diagnostics.length,1);
  });
});
