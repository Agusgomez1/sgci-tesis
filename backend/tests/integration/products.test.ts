import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { createProductRoutes } from '../../src/products/http.ts';

const password = 'Frase exclusiva para el ensayo de productos';
const origin = 'http://localhost:5173';
const input = { code: 'ART-001', name: 'Artículo de prueba', description: 'Descripción\nen dos líneas', price: '120.50', minimumStock: 0 };
interface Product { id: string; code: string; name: string; description: string; price: string; minimumStock: number; stock: number; active: boolean }
type Credentials = Record<string, string>;

test('catálogo por HTTP con PostgreSQL y rol SQL restringido', { timeout: 120000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const owner = createDatabasePool(config);
  t.after(() => owner.end());
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser, config.user);
  assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');

  await t.test('actualizar desde 0003 conserva usuarios y sesiones; migración repetida no cambia datos', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'sgci-t15-'));
    const migrations = ['0001_ars_amount.sql', '0002_authentication.sql', '0003_cashier_default.sql'];
    try {
      for (const name of migrations) await writeFile(join(fixture, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
      await applyMigrations(owner, pathToFileURL(fixture + '/'));
    } finally {
      for (const name of migrations) await unlink(join(fixture, name));
      await rmdir(fixture);
    }
    await createInitialAdministrator(owner, 'admin', 'Administrador', password);
    const previousAuth = new AuthService(owner, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
    const session = await previousAuth.login('admin', password, '192.0.2.1', 'WEB');
    await assert.rejects(verifyMigrations(owner), /pendientes/);
    assert.deepEqual(await applyMigrations(owner), ['0004_products.sql', '0005_stock_adjustments.sql', '0006_sale_preparation.sql', '0007_cash_sales.sql', '0008_sale_queries.sql', '0009_sale_resolution.sql', '0010_external_refunds.sql', '0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []);
    await verifyMigrations(owner);
    assert.equal((await previousAuth.authenticate(session.token, 'WEB')).userId, session.principal.userId);
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users, sgci.schema_migrations TO "${appUser}"`);
  await owner.query(`GRANT INSERT(id,username,display_name,password_hash), UPDATE(id,username,display_name,active,password_hash) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.products TO "${appUser}"`);
  await owner.query(`GRANT INSERT(id,code,name,description,price,minimum_stock), UPDATE(code,name,description,price,minimum_stock,active) ON sgci.products TO "${appUser}"`);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(() => pool.end());
  await new CashierService(pool).create({ username: 'caja', displayName: 'Caja', password });
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const credentials: Credentials[] = [];
  for (const [username, channel] of [['admin', 'WEB'], ['admin', 'MOBILE'], ['caja', 'WEB'], ['caja', 'MOBILE']] as const) {
    const session = await auth.login(username, password, '192.0.2.2', channel);
    credentials.push(channel === 'WEB' ? { Cookie: `sgci_session=${session.token}` } : { Authorization: `Bearer ${session.token}` });
  }
  const admin = credentials[0]!;
  const routes = createAuthRoutes(auth);
  routes.use(createProductRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/products`;
  const call = (path = '', body?: unknown, identity = admin) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...identity },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const get = async (id: string) => {
    const response = await call(`/${id}`);
    assert.equal(response.status, 200);
    return (await response.json()).product as Product;
  };
  let id = '';

  await t.test('vacío auténtico en ambos canales, 401 sin sesión y bajo stock solo administrativo', async () => {
    for (const identity of credentials) {
      const response = await call('', undefined, identity);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.deepEqual(await response.json(), { products: [], next: null });
    }
    for (const path of ['', '/low-stock', `/${randomUUID()}`]) assert.equal((await call(path, undefined, {})).status, 401);
    for (const [index, identity] of credentials.entries()) {
      assert.equal((await call('/low-stock', undefined, identity)).status, index < 2 ? 200 : 403);
    }
  });

  await t.test('alta con saldo cero, IVA incluido e importes exactos más allá del entero seguro', async () => {
    const response = await call('', { ...input, code: ' ART-001 ', price: '9007199254740993.99' });
    assert.equal(response.status, 201);
    const { product } = await response.json();
    assert.deepEqual(Object.keys(product).sort(), ['active', 'barcode', 'barcodeVersion', 'code', 'description', 'id', 'minimumStock', 'name', 'price', 'stock']);
    id = product.id;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(product, { ...input, barcode: null, barcodeVersion: '0', id, price: '9007199254740993.99', stock: 0, active: true });
    for (const identity of credentials) assert.equal((await call(`/${id}`, undefined, identity)).status, 200);
    const small = await call('', { ...input, code: 'CENTAVO', description: '', price: '0.01', minimumStock: 2147483647 });
    assert.equal(small.status, 201);
    assert.equal((await small.json()).product.price, '0.01');
  });

  await t.test('escrituras solo Administrador Web, sin confiar en rol/canal del cliente; origen obligatorio', async () => {
    const actions: Array<[string, unknown]> = [['', { ...input, code: 'PROHIBIDO' }],
      [`/${id}/details`, input], [`/${id}/activation`, { active: false }]];
    for (const [path, body] of actions) {
      assert.equal((await call(path, body, {})).status, 401);
      for (const identity of credentials.slice(1)) {
        assert.equal((await call(path, body, { ...identity, 'X-Role': 'ADMINISTRADOR', 'X-Channel': 'WEB' })).status, 403);
      }
      assert.equal((await call(path, body, { ...admin, Origin: 'https://otro.example' })).status, 403);
    }
    assert.equal((await get(id)).active, true);
    assert.equal((await owner.query("SELECT count(*) FROM sgci.products WHERE code='PROHIBIDO'")).rows[0].count, '0');
  });

  await t.test('límites y campos estrictos rechazan saldo directo y datos inválidos sin efectos parciales', async () => {
    const before = await get(id);
    const changes = [
      { code: '' }, { code: 'x'.repeat(65) }, { code: 'a\nb' }, { code: null }, { name: ' ' }, { name: 'x'.repeat(121) },
      { description: 'x'.repeat(2001) }, { description: null }, { description: 'a\0b' },
      ...['0', '-0.01', '1.001', '1.000', 'NaN', 'Infinity', '1e2', '01', '1,50', 1, null].map(price => ({ price })),
      ...[-1, 0.5, '0', null, 2147483648].map(minimumStock => ({ minimumStock })),
      { stock: 1 }, { id: randomUUID() }, { active: false }, { role: 'ADMINISTRADOR' }, { taxRate: 21 },
    ];
    for (const change of changes) {
      assert.equal((await call('', { ...input, code: 'INVALIDO', ...change })).status, 400, JSON.stringify(change));
      assert.equal((await call(`/${id}/details`, { ...input, ...change })).status, 400);
    }
    for (const body of [null, [], {}, { ...input, minimumStock: undefined }]) assert.equal((await call('', body)).status, 400);
    for (const body of [{ active: 'false' }, { active: false, stock: 0 }]) assert.equal((await call(`/${id}/activation`, body)).status, 400);
    assert.deepEqual(await get(id), before);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.products')).rows[0].count, '2');
    assert.equal((await fetch(base, { method: 'POST', headers: { ...admin, Origin: origin, 'Content-Type': 'text/plain' }, body: '{}' })).status, 400);
    assert.equal((await call('/invalido')).status, 400);
    assert.equal((await call(`/${randomUUID()}`)).status, 404);
    assert.equal((await call(`/${randomUUID()}/details`, input)).status, 404);
  });

  await t.test('código único incluso bajo concurrencia y colisiones de edición; errores sin SQL', async () => {
    const responses = await Promise.all([call('', { ...input, code: 'UNICO' }), call('', { ...input, code: ' UNICO ' })]);
    assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
    const duplicate = await responses.find(r => r.status === 409)!.json();
    assert.equal(duplicate.error.code, 'PRODUCT_CODE_TAKEN');
    assert.deepEqual(Object.keys(duplicate.error).sort(), ['code', 'message', 'requestId']);
    assert.equal((await call(`/${id}/details`, { ...input, code: 'UNICO' })).status, 409);
    assert.equal((await get(id)).code, 'ART-001');
    // Exact, case-sensitive comparison is part of the documented technical contract.
    assert.equal((await call('', { ...input, code: 'unico' })).status, 201);
  });

  await t.test('cambios de código/precio y desactivación conservan UUID, saldo positivo y referencias históricas', async () => {
    const original = await get(id);
    // A reference/snapshot fixture, not an implementation of sales or stock movements.
    await owner.query(`CREATE TABLE sgci.t15_history_probe (product_id uuid REFERENCES sgci.products(id) ON DELETE RESTRICT,
      code text, name text, price sgci.ars_amount)`);
    await owner.query('INSERT INTO sgci.t15_history_probe VALUES ($1,$2,$3,$4)', [id, original.code, original.name, original.price]);
    await owner.query('UPDATE sgci.products SET stock=7 WHERE id=$1', [id]);
    const updated = { ...input, code: 'EDITADO', name: 'Nombre nuevo', price: '15.2', minimumStock: 8 };
    assert.equal((await call(`/${id}/details`, updated)).status, 200);
    assert.deepEqual(await get(id), { ...updated, barcode: null, barcodeVersion: '0', id, stock: 7, active: true, price: '15.20' });
    assert.equal((await call(`/${id}/activation`, { active: false })).status, 200);
    for (const [index, identity] of credentials.entries()) {
      assert.equal((await call(`/${id}`, undefined, identity)).status, index < 2 ? 200 : 404);
      const list = await (await call('', undefined, identity)).json();
      assert.equal(list.products.some((p: Product) => p.id === id), index < 2);
    }
    assert.equal((await call('', { ...input, code: 'EDITADO' })).status, 409);
    const deactivateAgain = await call(`/${id}/activation`, { active: false });
    assert.equal(deactivateAgain.status, 200);
    assert.equal((await deactivateAgain.json()).product.stock, 7);
    assert.equal((await call(`/${id}/activation`, { active: true })).status, 200);
    assert.equal((await get(id)).stock, 7);
    assert.deepEqual((await owner.query('SELECT * FROM sgci.t15_history_probe')).rows, [
      { product_id: id, code: original.code, name: original.name, price: original.price },
    ]);
    assert.equal((await fetch(`${base}/${id}`, { method: 'DELETE', headers: { ...admin, Origin: origin } })).status, 404);
  });

  await t.test('bajo stock incluye igualdad y cero, excluye inactivos y refleja saldo actual sin efectos', async () => {
    const fixtures = [[0, 0, true], [5, 5, true], [4, 5, true], [6, 5, true], [0, 0, false], [5, 5, false]];
    for (const [index, [stock, minimum, active]] of fixtures.entries()) {
      await owner.query('INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,active) VALUES ($1,$2,$2,\'\',1,$3,$4,$5)',
        [randomUUID(), `UMBRAL-${index}`, minimum, stock, active]);
    }
    const snapshot = (await owner.query('SELECT * FROM sgci.products ORDER BY id')).rows;
    const expected = snapshot.filter(p => p.active && p.stock <= p.minimum_stock).map(p => p.id);
    for (const identity of credentials.slice(0, 2)) {
      const list = await (await call('/low-stock', undefined, identity)).json();
      assert.deepEqual(list.products.map((p: Product) => p.id), expected);
    }
    assert.deepEqual((await owner.query('SELECT * FROM sgci.products ORDER BY id')).rows, snapshot);
    await owner.query('UPDATE sgci.products SET stock=9 WHERE id=$1', [id]);
    const list = await (await call('/low-stock')).json();
    assert.ok(!list.products.some((p: Product) => p.id === id));
    for (const identity of credentials.slice(2)) assert.equal((await call('/low-stock', undefined, identity)).status, 403);
  });

  await t.test('restricciones SQL: importes, mínimos y saldo válidos; aplicación sin permiso para saldo, identidad o borrado', async () => {
    for (const statement of [
      'UPDATE sgci.products SET stock=0 WHERE id=$1', 'UPDATE sgci.products SET id=id WHERE id=$1', 'DELETE FROM sgci.products WHERE id=$1',
      "INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'SALDO','Saldo','',1,0,1)",
    ]) await assert.rejects(pool.query(statement, [id]), { code: '42501' });
    await assert.rejects(pool.query('ALTER TABLE sgci.products ADD COLUMN forbidden text'), { code: '42501' });
    for (const price of ['0', '-1', '0.001', 'NaN', 'Infinity']) {
      await assert.rejects(owner.query('UPDATE sgci.products SET price=$2 WHERE id=$1', [id, price]), { code: '23514' });
    }
    for (const assignment of ['minimum_stock=-1', 'stock=-1']) {
      await assert.rejects(owner.query(`UPDATE sgci.products SET ${assignment} WHERE id=$1`, [id]), { code: '23514' });
    }
    await assert.rejects(owner.query('UPDATE sgci.products SET id=$2 WHERE id=$1', [id, randomUUID()]), { code: 'P0001' });
    await assert.rejects(owner.query('DELETE FROM sgci.products WHERE id=$1', [id]), { code: 'P0001' });
  });

  await t.test('edición concurrente del catálogo no sobrescribe un cambio de saldo ni de actividad', async () => {
    // Owner fixture simulates a concurrent balance writer; no adjustment API is implemented here.
    const client = await owner.connect();
    let pending: Promise<Response> | undefined;
    try {
      await client.query('BEGIN');
      await client.query('UPDATE sgci.products SET stock=11 WHERE id=$1', [id]);
      pending = call(`/${id}/details`, { ...input, code: 'EDITADO', name: 'Concurrente' });
      let blocked = false;
      const deadline = Date.now() + 3000;
      while (!blocked && Date.now() < deadline) {
        const state = await owner.query(`SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
          WHERE a.datname=current_database() AND a.usename=$1 AND NOT l.granted) AS blocked`, [appUser]);
        blocked = state.rows[0].blocked as boolean;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(blocked, 'La edición debe esperar el bloqueo de la fila');
      await client.query('COMMIT');
      assert.equal((await pending).status, 200);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      if (pending) await pending;
    }
    const responses = await Promise.all([call(`/${id}/details`, { ...input, code: 'EDITADO', name: 'Final' }), call(`/${id}/activation`, { active: false })]);
    assert.ok(responses.every(r => r.status === 200));
    assert.deepEqual(await get(id), { ...input, barcode: null, barcodeVersion: '0', id, code: 'EDITADO', name: 'Final', stock: 11, active: false });
  });

  await t.test('paginación acotada sin omisiones por rol y bajo stock; códigos editables no cambian el orden', async () => {
    await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,active)
      SELECT gen_random_uuid(), 'PAG-' || n, 'Mismo nombre', '', 1, 0, n % 4 <> 0 FROM generate_series(1,205) n`);
    const collect = async (identity: Credentials, path: string, rename = false) => {
      const ids: string[] = [];
      let after: string | null = null;
      do {
        const response = await call(path + (after ? `?after=${after}` : ''), undefined, identity);
        assert.equal(response.status, 200);
        const page = await response.json() as { products: Product[]; next: string | null };
        assert.ok(page.products.length <= 100);
        if (rename && ids.length === 0) {
          assert.ok(page.next);
          assert.equal((await call(`/${page.products[0]!.id}/details`, { ...input, code: 'RENOMBRADO', name: 'Otro orden aparente' })).status, 200);
        }
        ids.push(...page.products.map(p => p.id));
        assert.equal(new Set(ids).size, ids.length);
        assert.notEqual(page.next, after ?? 'first-page');
        after = page.next;
      } while (after);
      return ids;
    };
    const all = (await owner.query('SELECT id, active, stock, minimum_stock FROM sgci.products ORDER BY id')).rows;
    for (const [index, identity] of credentials.entries()) {
      assert.deepEqual(await collect(identity, '', index === 0), all.filter(p => index < 2 || p.active).map(p => p.id));
      if (index < 2) {
        const expected = (await owner.query('SELECT id FROM sgci.products WHERE active AND stock <= minimum_stock ORDER BY id')).rows;
        assert.deepEqual(await collect(identity, '/low-stock'), expected.map(p => p.id));
      }
    }
    for (const query of ['?after=no-uuid', '?after=a&after=b', '?limit=1000', '?active=false', '?role=ADMINISTRADOR']) {
      assert.equal((await call(query)).status, 400);
    }
    assert.deepEqual(diagnostics, []);
    await owner.query(`ALTER TABLE sgci.products RENAME TO products_unavailable`);
    try {
      const response = await call();
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.equal(body.error.code, 'INTERNAL_ERROR');
      assert.equal(diagnostics.length, 1);
      assert.deepEqual(Object.keys(body), ['error']);
    } finally { await owner.query('ALTER TABLE sgci.products_unavailable RENAME TO products'); }
  });
});
