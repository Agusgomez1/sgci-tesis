import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { createProductRoutes } from '../../src/products/http.ts';
import type { ProductService } from '../../src/products/service.ts';

type Product = Awaited<ReturnType<ProductService['create']>>;
type Credentials = Record<string, string>;
const origin = 'http://localhost:5173';
const password = 'Frase exclusiva del ensayo de barras';
const input = { code: 'BARRAS', name: 'Producto', description: '', price: '2.50', minimumStock: 0 };

test('códigos de barras con HTTP real, PostgreSQL y permisos mínimos', { timeout: 120000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const names = (await readdir(new URL('../../migrations/', import.meta.url))).filter(n => n.endsWith('.sql') && n < '0014');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-barcodes-'));
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(owner, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(owner, 'admin.barras', 'Administrador', password);
  const authConfig = readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin });
  const oldAuth = new AuthService(owner, authConfig);
  const oldSession = await oldAuth.login('admin.barras', password, '192.0.2.1', 'WEB');
  const actor = oldSession.principal.userId;
  const legacy = randomUUID(); const saleId = randomUUID();
  await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'ANTERIOR','Anterior','',2.50,0,10)", [legacy]);
  const revision = (await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) revision',
    [actor,saleId,JSON.stringify([{ productId: legacy, quantity: 2 }])])).rows[0].revision;
  await owner.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor,saleId,revision]);
  const payment = (await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [saleId])).rows[0].id;
  await owner.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor,saleId,payment]);
  await owner.query('SELECT sgci.consolidate_cash_sale($1,$2)', [actor,saleId]);
  const commercial = async () => Promise.all(['sales','sale_revisions','sale_lines','payments','stock_movements','refunds']
    .map(table => owner.query(`SELECT to_jsonb(t) value FROM sgci.${table} t ORDER BY to_jsonb(t)::text`).then(r => r.rows.map(row => table === 'payments' ? { value: { provider: null, channel: null, instrument: null, ...row.value } } : table === 'sales' ? { value: { consolidation_validation: null, ...row.value } } : row))));
  const history = await commercial();

  await t.test('migración desde 0013 conserva catálogo, sesión, venta, pago y movimientos; repetir no altera datos', async () => {
    const before = (await owner.query('SELECT * FROM sgci.products WHERE id=$1', [legacy])).rows[0];
    assert.deepEqual(await applyMigrations(owner), ['0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner);
    assert.deepEqual((await owner.query('SELECT * FROM sgci.products WHERE id=$1', [legacy])).rows[0],
      { ...before, barcode: null, barcode_version: '0' });
    assert.deepEqual(await commercial(), history);
    assert.equal((await oldAuth.authenticate(oldSession.token, 'WEB')).userId, actor);
  });

  const permissions = (await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', `"${appUser}"`);
  await owner.query(permissions);
  await new CashierService(pool).create({ username: 'caja.barras', displayName: 'Caja', password });
  const auth = new AuthService(pool, authConfig);
  const credentials: Credentials[] = [{ Cookie: `sgci_session=${oldSession.token}` }];
  for (const [username, channel] of [['caja.barras','WEB'], ['admin.barras','MOBILE'], ['caja.barras','MOBILE']] as const) {
    const session = await auth.login(username, password, '192.0.2.2', channel);
    credentials.push(channel === 'WEB' ? { Cookie: `sgci_session=${session.token}` } : { Authorization: `Bearer ${session.token}` });
  }
  const admin = credentials[0]!;
  const routes = createAuthRoutes(auth); routes.use(createProductRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/products`;
  const call = (path = '', body?: unknown, identity = admin) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...identity },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = async (response: Response, status = 200): Promise<Product> => {
    assert.equal(response.status, status, await response.clone().text()); return (await response.json()).product as Product;
  };
  const error = async (response: Response, status: number, code: string) => {
    assert.equal(response.status, status, await response.clone().text()); const body = await response.json();
    assert.equal(body.error.code, code); assert.deepEqual(Object.keys(body.error).sort(), ['code','message','requestId']);
    assert.equal(body.product, undefined);
  };
  const create = (barcode?: string | null) => call('', { ...input, code: randomUUID(), ...(barcode === undefined ? {} : { barcode }) }).then(r => result(r, 201));
  const get = (id: string) => call(`/${id}`).then(r => result(r));
  const edit = (product: Product, barcode: string | null) => call(`/${product.id}/details`,
    { ...input, code: product.code, barcode, expectedBarcodeVersion: product.barcodeVersion });
  const lookup = (barcode: string, identity = admin) => call(`/by-barcode?barcode=${encodeURIComponent(barcode)}`, undefined, identity);

  await t.test('ausencia, null y omisión mantienen clientes existentes; retiro explícito libera el valor', async () => {
    const absent = await create(); const nil = await create(null);
    for (const p of [absent,nil]) { assert.equal(p.barcode,null); assert.equal(p.barcodeVersion,'0'); }
    const p = await result(await edit(absent, '000001'));
    assert.equal(p.barcode,'000001'); assert.equal(p.barcodeVersion,'1');
    const legacyEdit = await result(await call(`/${p.id}/details`, { ...input, code: p.code, name: 'Otro nombre' }));
    assert.equal(legacyEdit.barcode,'000001'); assert.equal(legacyEdit.barcodeVersion,'1');
    const same = await result(await edit(legacyEdit, '000001')); assert.equal(same.barcodeVersion,'1');
    const removed = await result(await edit(same, null)); assert.equal(removed.barcode,null); assert.equal(removed.barcodeVersion,'2');
    const reused = await create('000001'); assert.notEqual(reused.id, p.id);
    assert.equal((await result(await lookup('000001'))).id, reused.id);
    await error(await edit(p, 'NO-REVISADO'), 409, 'PRODUCT_BARCODE_CHANGED');
    assert.deepEqual(await get(p.id), removed);
  });

  await t.test('límites ASCII, ceros y caso exactos; no fallback al código interno', async () => {
    for (const code of ['Z', 'x'.repeat(64), '00123', '123', 'ABC', 'abc', 'A._-9']) {
      const p = await create(code); assert.equal(p.barcode,code);
      assert.equal((await result(await lookup(code))).id, p.id);
    }
    await error(await lookup('ANTERIOR'), 404, 'PRODUCT_BARCODE_UNAVAILABLE');
    const p = await create('FORMATO');
    const invalid = ['', 'x'.repeat(65), ' A', 'A ', 'A B', 'é', 'Ａ', 'A\n', 'A\r', 'A\t', 'A\0', 123, {}, []];
    for (const barcode of invalid) {
      await error(await call('', { ...input, code: randomUUID(), barcode }), 400, 'INVALID_INPUT');
      await error(await call(`/${p.id}/details`, { ...input, code: p.code, barcode, expectedBarcodeVersion: p.barcodeVersion }), 400, 'INVALID_INPUT');
      if (typeof barcode === 'string') await error(await lookup(barcode), 400, 'INVALID_INPUT');
    }
    for (const fields of [{ barcode: 'nuevo' }, { expectedBarcodeVersion: '0' }, { barcode: 'nuevo', expectedBarcodeVersion: 0 },
      { barcode: null, expectedBarcodeVersion: '01' }, { barcode: 'nuevo', expectedBarcodeVersion: '1\n' }, { barcodeVersion: '0' }]) {
      await error(await call(`/${p.id}/details`, { ...input, code: p.code, ...fields }), 400, 'INVALID_INPUT');
    }
    await error(await call('', { ...input, expectedBarcodeVersion: '0' }), 400, 'INVALID_INPUT');
    for (const suffix of ['', '?barcode=A&barcode=B', '?barcode=A&after=1', '?barcode[]=A']) {
      await error(await call('/by-barcode' + suffix), 400, 'INVALID_INPUT');
    }
    assert.deepEqual(await get(p.id), p);
  });

  await t.test('duplicados activos/inactivos y asignaciones concurrentes se rechazan sin escritura parcial', async () => {
    const p = await create('OCUPADO'); const q = await create();
    for (const active of [true,false]) {
      await result(await call(`/${p.id}/activation`, { active }));
      await error(await call('', { ...input, code: randomUUID(), barcode:'OCUPADO' }), 409, 'PRODUCT_BARCODE_TAKEN');
      await error(await edit(q, 'OCUPADO'), 409, 'PRODUCT_BARCODE_TAKEN');
      assert.deepEqual(await get(q.id),q);
    }
    await error(await lookup('OCUPADO', admin), 404, 'PRODUCT_BARCODE_INACTIVE');
    for (const code of ['OCUPADO', 'INEXISTENTE']) await error(await lookup(code, credentials[1]!), 404, 'PRODUCT_BARCODE_UNAVAILABLE');
    const a = await create(); const b = await create();
    const responses = await Promise.all([edit(a,'CARRERA'), edit(b,'CARRERA')]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200,409]);
    await error(responses.find(r => r.status === 409)!, 409, 'PRODUCT_BARCODE_TAKEN');
    const simultaneous = await Promise.all([call('', { ...input, code: randomUUID(), barcode:'ALTA-PARALELA' }), call('', { ...input, code: randomUUID(), barcode:'ALTA-PARALELA' })]);
    assert.deepEqual(simultaneous.map(r => r.status).sort(), [201,409]);
    const removed = await result(await edit(await get(p.id),null)); assert.equal(removed.active,false);
    await create('OCUPADO');
  });

  await t.test('dos ediciones de la misma revisión y A→B→A conservan cambios no revisados', async () => {
    const p = await create('ORIGINAL');
    const responses = await Promise.all([edit(p,'VERSION-A'), edit(p,'VERSION-B')]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200,409]);
    const changed = await get(p.id); assert.equal(changed.barcodeVersion,'1');
    const returned = await result(await edit(changed,'ORIGINAL')); assert.equal(returned.barcodeVersion,'2');
    await error(await edit(p,null), 409, 'PRODUCT_BARCODE_CHANGED');
    assert.deepEqual(await get(p.id),returned);
    await error(await call(`/${randomUUID()}/details`, { ...input, barcode:null, expectedBarcodeVersion:'0' }), 404, 'NOT_FOUND');
  });

  await t.test('edición bloqueada revalida versión después del commit y revierte todos los campos', async () => {
    const p = await create('ANTES-BLOQUEO'); const client = await owner.connect(); let pending: Promise<Response> | undefined;
    try {
      await client.query('BEGIN');
      await client.query("UPDATE sgci.products SET barcode='CAMBIO-CONCURRENTE' WHERE id=$1", [p.id]);
      pending = call(`/${p.id}/details`, { ...input, code:p.code, name:'No guardar', price:'99.99', barcode:'OBSOLETO', expectedBarcodeVersion:p.barcodeVersion });
      const deadline = Date.now()+3000; let blocked = false;
      while (!blocked && Date.now()<deadline) {
        blocked = (await owner.query(`SELECT EXISTS(SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
          WHERE a.datname=current_database() AND a.usename=$1 AND NOT l.granted) blocked`, [appUser])).rows[0].blocked as boolean;
        if (!blocked) await setTimeout(10);
      }
      assert.ok(blocked, 'La solicitud HTTP espera un bloqueo PostgreSQL real');
      await client.query('COMMIT');
      await error(await pending,409,'PRODUCT_BARCODE_CHANGED');
    } finally { await client.query('ROLLBACK'); client.release(); if (pending) await pending; }
    assert.deepEqual(await get(p.id), { ...p,barcode:'CAMBIO-CONCURRENTE',barcodeVersion:'1' });
  });

  await t.test('solo Administrador Web mantiene; ambos roles Web consultan; Mobile conserva catálogo de solo lectura', async () => {
    const p = await create('PERMISOS');
    await error(await lookup('PERMISOS', {}),401,'UNAUTHENTICATED');
    for (const identity of credentials.slice(0,2)) assert.equal((await result(await lookup('PERMISOS',identity))).id,p.id);
    for (const identity of credentials.slice(2)) await error(await lookup('PERMISOS',identity),403,'FORBIDDEN');
    for (const identity of credentials) {
      const read = await result(await call(`/${p.id}`,undefined,identity)); assert.equal(read.barcode,'PERMISOS');
      const page = await call('',undefined,identity); assert.equal(page.status,200);
    }
    for (const [path,body] of [['',{ ...input,code:randomUUID(),barcode:'PROHIBIDO' }],
      [`/${p.id}/details`,{ ...input,code:p.code,barcode:null,expectedBarcodeVersion:p.barcodeVersion }]] as const) {
      await error(await call(path,body,{}),401,'UNAUTHENTICATED');
      for (const identity of credentials.slice(1)) await error(await call(path,body,{ ...identity,'X-Role':'ADMINISTRADOR','X-Channel':'WEB' }),403,'FORBIDDEN');
      await error(await call(path,body,{ ...admin,Origin:'https://otro.example' }),403,'FORBIDDEN');
    }
    const session = await auth.login('caja.barras',password,'192.0.2.3','WEB');
    await auth.authenticate(session.token,'WEB',true);
    await error(await lookup('PERMISOS',{ Cookie:`sgci_session=${session.token}` }),401,'UNAUTHENTICATED');
    assert.deepEqual(await get(p.id),p);
  });

  await t.test('restricciones SQL y privilegios protegen formato, unicidad, versión, stock e identidad', async () => {
    const p = await create('SQL');
    for (const invalid of ['', 'x'.repeat(65), ' A', 'A ', 'A B', 'ñ', 'A\n', 'A\t']) {
      await assert.rejects(pool.query('UPDATE sgci.products SET barcode=$2 WHERE id=$1',[p.id,invalid]), { code:'23514' });
    }
    await assert.rejects(pool.query("UPDATE sgci.products SET barcode='PERMISOS' WHERE id=$1",[p.id]), { code:'23505' });
    for (const assignment of ["barcode_version=1", 'stock=99', 'stock_version=99', 'id=id']) {
      await assert.rejects(pool.query(`UPDATE sgci.products SET ${assignment} WHERE id=$1`,[p.id]), { code:'42501' });
    }
    await assert.rejects(pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,barcode_version) VALUES($1,'VERSION','Version','',1,0,42)",[randomUUID()]), { code:'42501' });
    await assert.rejects(pool.query('DELETE FROM sgci.products WHERE id=$1',[p.id]), { code:'42501' });
    await assert.rejects(pool.query('ALTER TABLE sgci.products DROP CONSTRAINT products_barcode_key'), { code:'42501' });
    assert.deepEqual(await get(p.id),p);
  });

  await t.test('consulta fuera de 100 productos sin permisos de escritura ni efectos; historia conserva UUID tras reutilización', async () => {
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock)
      SELECT gen_random_uuid(), 'PAG-BARRA-'||n,'Paginado','',1,0 FROM generate_series(1,205) n`);
    const last = (await owner.query('SELECT id FROM sgci.products WHERE active ORDER BY id DESC LIMIT 1')).rows[0].id as string;
    const p = await result(await edit(await get(last),'ULTIMA-PAGINA'));
    const first = await (await call()).json(); assert.equal(first.products.length,100);
    assert.ok(!first.products.some((row: Product) => row.id===p.id));
    const previous = await get(legacy);
    const assigned = await result(await edit(previous,'HISTORICO'));
    await result(await edit(assigned,null)); const reused = await create('HISTORICO');
    assert.notEqual(reused.id, legacy);
    const stocks = (await owner.query('SELECT id,stock,stock_version FROM sgci.products ORDER BY id')).rows;
    await owner.query(`REVOKE INSERT(id,code,name,description,price,minimum_stock,barcode), UPDATE(code,name,description,price,minimum_stock,active,barcode) ON sgci.products FROM "${appUser}"`);
    try {
      for (const identity of credentials.slice(0,2)) {
        const response = await lookup('ULTIMA-PAGINA',identity);
        assert.equal(response.headers.get('Cache-Control'),'no-store'); assert.equal((await result(response)).id,p.id);
        assert.equal((await result(await lookup('HISTORICO',identity))).id,reused.id);
      }
      assert.deepEqual(await commercial(),history);
      assert.deepEqual((await owner.query('SELECT id,stock,stock_version FROM sgci.products ORDER BY id')).rows,stocks);
      assert.equal((await owner.query('SELECT product_id FROM sgci.sale_lines WHERE revision_id=$1',[revision])).rows[0].product_id,legacy);
    } finally { await owner.query(permissions); }
    assert.deepEqual(diagnostics,[]);
    await owner.query(`REVOKE SELECT ON sgci.products FROM "${appUser}"`);
    try { await error(await lookup('ULTIMA-PAGINA'),500,'INTERNAL_ERROR'); assert.equal(diagnostics.length,1); }
    finally { await owner.query(permissions); }
  });
});
