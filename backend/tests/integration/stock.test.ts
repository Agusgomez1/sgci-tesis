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
import { createStockRoutes } from '../../src/stock/http.ts';

const password = 'Frase exclusiva del ensayo de stock 2026';
const origin = 'http://localhost:5173';
type Credentials = Record<string, string>;
interface Review {
  id: string; product: { id: string; code: string; name: string }; responsible: { id: string; username: string; displayName: string };
  count: number; previousStock: number; expectedStockVersion: string; difference: number; reason: string;
  reviewedAt: string; confirmedAt: string | null; result: string; movementId: string | null;
}
interface Movement {
  id: string; product: Review['product']; responsible: Review['responsible']; type: string;
  stock: number; previousStock: number; difference: number; stockVersion: string; reason: string; occurredAt: string;
}

test('ajustes e historia por HTTP con PostgreSQL y privilegios mínimos', { timeout: 180000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser, config.user);
  assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const existingProduct = randomUUID();
  let existingToken = '';
  await t.test('migración desde 0004 conserva saldos, productos y sesiones sin inventar movimientos anteriores', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sgci-t17-'));
    const names = ['0001_ars_amount.sql', '0002_authentication.sql', '0003_cashier_default.sql', '0004_products.sql'];
    try {
      for (const name of names) await writeFile(join(directory, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
      await applyMigrations(owner, pathToFileURL(directory + '/'));
    } finally {
      for (const name of names) await unlink(join(directory, name));
      await rmdir(directory);
    }
    await createInitialAdministrator(owner, 'admin.stock', 'Administrador de stock', password);
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'PREVIO','Previo','',15.25,2,7)", [existingProduct]);
    const auth = new AuthService(owner, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
    existingToken = (await auth.login('admin.stock', password, '192.0.2.1', 'WEB')).token;
    await assert.rejects(verifyMigrations(owner), /pendientes/);
    assert.deepEqual(await applyMigrations(owner), ['0005_stock_adjustments.sql', '0006_sale_preparation.sql', '0007_cash_sales.sql', '0008_sale_queries.sql', '0009_sale_resolution.sql', '0010_external_refunds.sql', '0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []);
    await verifyMigrations(owner);
    assert.equal((await auth.authenticate(existingToken, 'WEB')).username, 'admin.stock');
    assert.deepEqual((await owner.query('SELECT stock,stock_version,price FROM sgci.products WHERE id=$1', [existingProduct])).rows,
      [{ stock: 7, stock_version: '0', price: '15.25' }]);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.stock_movements')).rows[0].count, '0');
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.schema_migrations,sgci.products,sgci.stock_adjustments,sgci.stock_movements TO "${appUser}"`);
  await owner.query(`GRANT INSERT(id,username,display_name,password_hash), UPDATE(id,username,display_name,active,password_hash) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  await owner.query(`GRANT INSERT(id,code,name,description,price,minimum_stock), UPDATE(code,name,description,price,minimum_stock,active) ON sgci.products TO "${appUser}"`);
  await owner.query(`GRANT INSERT(id,product_id,responsible_id,product_code,product_name,username,display_name,previous_stock,expected_version,counted_stock,reason)
    ON sgci.stock_adjustments TO "${appUser}"`);
  await owner.query(`GRANT EXECUTE ON FUNCTION sgci.confirm_stock_adjustment(uuid,uuid) TO "${appUser}"`);
  await new CashierService(pool).create({ username: 'caja.stock', displayName: 'Caja', password });
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const credentials: Credentials[] = [{ Cookie: `sgci_session=${existingToken}` }];
  for (const [username, channel] of [['admin.stock', 'MOBILE'], ['caja.stock', 'WEB'], ['caja.stock', 'MOBILE']] as const) {
    const session = await auth.login(username, password, '192.0.2.2', channel);
    credentials.push(channel === 'WEB' ? { Cookie: `sgci_session=${session.token}` } : { Authorization: `Bearer ${session.token}` });
  }
  const routes = createAuthRoutes(auth);
  routes.use(createProductRoutes(auth));
  routes.use(createStockRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, body?: unknown, identity = credentials[0]!) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...identity },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const details = (code: string) => ({ code, name: 'Producto de conteo', description: '', price: '10.00', minimumStock: 2 });
  const create = async () => {
    const response = await call('/products', details(randomUUID()));
    assert.equal(response.status, 201);
    return (await response.json()).product.id as string;
  };
  const review = async (id: string, count: number, reason = 'Conteo físico verificado'): Promise<Review> => {
    const response = await call(`/stock/products/${id}/adjustments`, { count, reason });
    assert.equal(response.status, 201);
    return (await response.json()).review as Review;
  };
  const confirm = (id: string) => call(`/stock/adjustments/${id}/confirm`, { confirmed: true });
  const apply = async (product: string, count: number): Promise<Review> => {
    const response = await confirm((await review(product, count)).id);
    assert.equal(response.status, 200);
    return (await response.json()).review as Review;
  };
  const balance = async (id: string) => (await owner.query('SELECT stock,stock_version FROM sgci.products WHERE id=$1', [id])).rows[0];
  const total = async (id: string) => (await owner.query('SELECT count(*)::int AS n FROM sgci.stock_movements WHERE product_id=$1', [id])).rows[0].n as number;
  const history = (id: string, query = 'from=2020-01-01&through=2099-12-31', identity = credentials[0]!) => call(`/stock/products/${id}/movements?${query}`, undefined, identity);

  await t.test('solo Administrador Web, origen obligatorio, sin escritura ni historia mediante canal/rol falsificados', async () => {
    const id = await create();
    const ready = await review(id, 3);
    for (const identity of [...credentials.slice(1), {}]) {
      const expected = Object.keys(identity).length ? 403 : 401;
      assert.equal((await call(`/stock/products/${id}/adjustments`, { count: 3, reason: 'Conteo' }, identity)).status, expected);
      assert.equal((await call(`/stock/adjustments/${ready.id}/confirm`, { confirmed: true }, identity)).status, expected);
      assert.equal((await call(`/stock/adjustments/${ready.id}`, undefined, identity)).status, expected);
      assert.equal((await history(id, undefined, identity)).status, expected);
    }
    assert.equal((await call(`/stock/adjustments/${ready.id}/confirm`, { confirmed: true }, { ...credentials[0], Origin: 'https://otro.example' })).status, 403);
    assert.equal((await call(`/stock/adjustments/${ready.id}/confirm`, { confirmed: true }, { ...credentials[1], 'X-Channel': 'WEB', 'X-Role': 'ADMINISTRADOR' })).status, 403);
    assert.deepEqual(await balance(id), { stock: 0, stock_version: '0' });
    const expired = await auth.login('admin.stock', password, '192.0.2.3', 'WEB');
    await auth.authenticate(expired.token, 'WEB', true);
    assert.equal((await call(`/stock/adjustments/${ready.id}/confirm`, { confirmed: true }, { Cookie: `sgci_session=${expired.token}` })).status, 401);
    assert.equal(await total(id), 0);
  });
  await t.test('entradas y confirmación explícita: errores no modifican saldo ni crean revisión válida', async () => {
    const id = await create();
    const before = (await owner.query('SELECT count(*) FROM sgci.stock_adjustments')).rows[0].count;
    for (const body of [{ count: -1, reason: 'Conteo' }, { count: 1.5, reason: 'Conteo' }, { count: '1', reason: 'Conteo' },
      { count: 2147483648, reason: 'Conteo' }, { count: 1, reason: '' }, { count: 1, reason: 'a'.repeat(1001) },
      { count: 1, reason: 'x\0y' }, { count: 1, reason: 'Conteo', expectedStockVersion: '0' }, {}, [], null]) {
      assert.equal((await call(`/stock/products/${id}/adjustments`, body)).status, 400);
    }
    assert.equal((await owner.query('SELECT count(*) FROM sgci.stock_adjustments')).rows[0].count, before);
    assert.equal((await call('/stock/products/invalid/adjustments', { count: 1, reason: 'Conteo' })).status, 400);
    assert.equal((await call(`/stock/products/${randomUUID()}/adjustments`, { count: 1, reason: 'Conteo' })).status, 404);
    const ready = await review(id, 1);
    for (const body of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, count: 99 }, { confirmed: true, responsibleId: randomUUID() }]) {
      assert.equal((await call(`/stock/adjustments/${ready.id}/confirm`, body)).status, 400);
    }
    assert.equal((await call(`/stock/adjustments/${ready.id}/confirm?count=99`, { confirmed: true })).status, 400);
    assert.equal((await confirm(randomUUID())).status, 404);
    assert.equal((await fetch(`${base}/stock/adjustments/${ready.id}`, { method: 'DELETE', headers: { ...credentials[0], Origin: origin } })).status, 404);
    assert.deepEqual(await balance(id), { stock: 0, stock_version: '0' });
    assert.equal(await total(id), 0);
  });
  await t.test('revisión y desistimiento sin efecto; conteo igual confirma sin movimiento y su repetición no reajusta', async () => {
    const id = await create();
    const unused = await review(id, 5);
    assert.equal(unused.result, 'REVIEWED');
    assert.equal(unused.difference, 5);
    assert.equal(unused.confirmedAt, null);
    assert.equal(unused.movementId, null);
    assert.deepEqual((await (await call(`/stock/adjustments/${unused.id}`)).json()).review, unused);
    assert.deepEqual(await balance(id), { stock: 0, stock_version: '0' });
    assert.equal(await total(id), 0);
    assert.deepEqual(await (await history(id)).json(), { movements: [], next: null });
    const unchanged = await apply(id, 0);
    assert.equal(unchanged.result, 'UNCHANGED');
    assert.equal(unchanged.movementId, null);
    assert.ok(unchanged.confirmedAt);
    assert.equal(await total(id), 0);
    await apply(id, 2);
    assert.deepEqual((await (await confirm(unchanged.id)).json()).review, unchanged);
    assert.deepEqual(await balance(id), { stock: 2, stock_version: '1' });
    assert.equal(await total(id), 1);
  });
  await t.test('aumentar, reducir y llevar a cero conserva saldos, motivo y responsable; también permite producto inactivo', async () => {
    const id = await create();
    const a = await apply(id, 7);
    const b = await apply(id, 3);
    assert.equal((await call(`/products/${id}/activation`, { active: false })).status, 200);
    const c = await apply(id, 0);
    assert.equal((await (await call(`/products/${id}`)).json()).product.active, false);
    assert.equal((await call(`/products/${id}/details`, details('EDITADO-' + id))).status, 200);
    const records = (await (await history(id)).json()).movements as Movement[];
    assert.deepEqual(records.map(m => [m.id, m.type, m.previousStock, m.difference, m.stock, m.stockVersion]),
      [[c.id, 'AJUSTE', 3, -3, 0, '3'], [b.id, 'AJUSTE', 7, -4, 3, '2'], [a.id, 'AJUSTE', 0, 7, 7, '1']]);
    assert.ok(records.every(m => m.product.code === a.product.code && m.product.id === id && m.reason === a.reason));
    assert.ok(records.every(m => m.responsible.id === a.responsible.id && m.responsible.username === 'admin.stock'));
    assert.equal(records[2]!.occurredAt, a.confirmedAt);
    assert.deepEqual(await balance(id), { stock: 0, stock_version: '3' });
  });
  await t.test('límites de integer y versión independiente del catálogo, sin fracciones ni redondeo', async () => {
    const id = await create();
    const ready = await review(id, 2147483647);
    assert.equal((await call(`/products/${id}/details`, details('LIMITES-' + id))).status, 200);
    assert.equal((await call(`/products/${id}/activation`, { active: false })).status, 200);
    assert.deepEqual(await balance(id), { stock: 0, stock_version: '0' });
    assert.equal((await confirm(ready.id)).status, 200);
    assert.deepEqual(await balance(id), { stock: 2147483647, stock_version: '1' });
    const zero = await apply(id, 0);
    assert.equal(zero.difference, -2147483647);
    assert.equal(await total(id), 2);
  });
  await t.test('confirmaciones concurrentes de la misma revisión conservan un único resultado durable', async () => {
    const id = await create();
    const ready = await review(id, 8);
    const results = await Promise.all(Array.from({ length: 5 }, () => confirm(ready.id)));
    assert.ok(results.every(r => r.status === 200));
    const bodies = await Promise.all(results.map(r => r.json()));
    assert.ok(bodies.every(body => JSON.stringify(body) === JSON.stringify(bodies[0])));
    assert.equal(await total(id), 1);
    await apply(id, 4);
    // Retrying after losing the first response must not reapply 8 over a later balance of 4.
    assert.deepEqual(await (await confirm(ready.id)).json(), bodies[0]);
    assert.deepEqual(await balance(id), { stock: 4, stock_version: '2' });
    assert.equal(await total(id), 2);
  });
  await t.test('dos revisiones del mismo saldo no se pisan; la segunda exige una revisión nueva', async () => {
    const id = await create();
    const a = await review(id, 5), b = await review(id, 9);
    const results = await Promise.all([confirm(a.id), confirm(b.id)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal((await results.find(r => r.status === 409)!.json()).error.code, 'STOCK_CHANGED');
    assert.equal(await total(id), 1);
    assert.equal((await balance(id)).stock_version, '1');
    const stale = results[0]!.status === 409 ? a : b;
    assert.equal((await confirm(stale.id)).status, 409);
    assert.equal((await (await call(`/stock/adjustments/${stale.id}`)).json()).review.confirmedAt, null);
    const updated = await apply(id, 11);
    assert.equal(updated.result, 'ADJUSTED');
    assert.deepEqual(await balance(id), { stock: 11, stock_version: '2' });
  });
  await t.test('cambio de saldo y vuelta al mismo valor invalida revisiones antiguas, incluidas las sin diferencia', async () => {
    const id = await create();
    const pending = await review(id, 6), noDifference = await review(id, 0);
    await apply(id, 2);
    await apply(id, 0);
    for (const ready of [pending, noDifference]) assert.equal((await confirm(ready.id)).status, 409);
    assert.deepEqual(await balance(id), { stock: 0, stock_version: '2' });
    assert.equal(await total(id), 2);
  });
  await t.test('escritor de saldo concurrente: espera bloqueo real, compara versión confirmada y respeta rollback', async () => {
    const id = await create();
    for (const commit of [true, false]) {
      const ready = await review(id, 10);
      const client = await owner.connect();
      let pending: Promise<Response> | undefined;
      try {
        await client.query('BEGIN');
        await client.query('UPDATE sgci.products SET stock=stock+1 WHERE id=$1', [id]);
        pending = confirm(ready.id);
        let blocked = false;
        const deadline = Date.now() + 3000;
        while (!blocked && Date.now() < deadline) {
          const state = await owner.query(`SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
            WHERE a.datname=current_database() AND a.usename=$1 AND NOT l.granted) AS blocked`, [appUser]);
          blocked = state.rows[0].blocked as boolean;
          if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.ok(blocked, 'La confirmación espera la fila real de producto');
        await client.query(commit ? 'COMMIT' : 'ROLLBACK');
        assert.equal((await pending).status, commit ? 409 : 200);
      } finally {
        await client.query('ROLLBACK'); client.release();
        if (pending) await pending;
      }
    }
    assert.deepEqual(await balance(id), { stock: 10, stock_version: '2' });
    assert.equal(await total(id), 1); // The first writer was a controlled SQL fixture, not an implemented sale.
  });
  await t.test('fallo después de actualizar stock revierte saldo, versión, confirmación y movimiento; misma revisión recuperable', async () => {
    const id = await create();
    const ready = await review(id, 5);
    await owner.query(`CREATE FUNCTION sgci.t17_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fallo controlado'; END; $$;
      CREATE TRIGGER t17_fail AFTER INSERT ON sgci.stock_movements FOR EACH ROW EXECUTE FUNCTION sgci.t17_fail()`);
    try {
      const response = await confirm(ready.id);
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.equal(body.error.code, 'INTERNAL_ERROR');
      assert.doesNotMatch(JSON.stringify(body), /fallo controlado|INSERT|UPDATE|stock_movements|stack/);
      assert.deepEqual(await balance(id), { stock: 0, stock_version: '0' });
      assert.equal(await total(id), 0);
      assert.deepEqual((await (await call(`/stock/adjustments/${ready.id}`)).json()).review, ready);
    } finally { await owner.query('DROP TRIGGER t17_fail ON sgci.stock_movements; DROP FUNCTION sgci.t17_fail()'); }
    assert.equal((await confirm(ready.id)).status, 200);
    assert.equal(await total(id), 1);
    assert.deepEqual(await balance(id), { stock: 5, stock_version: '1' });
  });
  await t.test('permisos SQL y triggers impiden editar saldo directo, falsificar confirmación o destruir historia', async () => {
    const id = await create();
    const ready = await apply(id, 1);
    for (const statement of [
      'UPDATE sgci.products SET stock=0 WHERE id=$1', 'UPDATE sgci.products SET stock_version=0 WHERE id=$1',
      'UPDATE sgci.stock_adjustments SET confirmed_at=NULL WHERE id=$1', 'DELETE FROM sgci.stock_adjustments WHERE id=$1',
      'UPDATE sgci.stock_movements SET reason=reason WHERE id=$1', 'DELETE FROM sgci.stock_movements WHERE id=$1',
      'INSERT INTO sgci.stock_movements(id) VALUES($1)', 'INSERT INTO sgci.stock_adjustments(id,confirmed_at) VALUES($1,clock_timestamp())',
    ]) await assert.rejects(pool.query(statement, [ready.id]), { code: '42501' });
    await assert.rejects(pool.query('TRUNCATE sgci.stock_movements'), { code: '42501' });
    await assert.rejects(pool.query('ALTER TABLE sgci.stock_movements ADD COLUMN forbidden text'), { code: '42501' });
    await assert.rejects(owner.query('UPDATE sgci.stock_movements SET reason=$2 WHERE id=$1', [ready.id, 'Cambio']), { code: 'P0001' });
    await assert.rejects(owner.query('DELETE FROM sgci.stock_movements WHERE id=$1', [ready.id]), { code: 'P0001' });
    await assert.rejects(owner.query('UPDATE sgci.stock_adjustments SET counted_stock=2 WHERE id=$1', [ready.id]), { code: 'P0001' });
    await assert.rejects(owner.query('DELETE FROM sgci.stock_adjustments WHERE id=$1', [ready.id]), { code: 'P0001' });
    await assert.rejects(owner.query('DELETE FROM sgci.users WHERE id=$1', [ready.responsible.id]), { code: '23001' });
    const publicExecute = await owner.query(`SELECT EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) acl
      WHERE p.oid='sgci.confirm_stock_adjustment(uuid,uuid)'::regprocedure AND acl.grantee=0 AND acl.privilege_type='EXECUTE') AS allowed`);
    assert.equal(publicExecute.rows[0].allowed, false);
    const cashier = (await owner.query("SELECT id FROM sgci.users WHERE role='CAJERO'")).rows[0].id;
    await assert.rejects(pool.query('SELECT * FROM sgci.confirm_stock_adjustment($1,$2)', [ready.id, cashier]), { code: 'P1703' });
    const definition = (await owner.query("SELECT proconfig,prosecdef FROM pg_proc WHERE oid='sgci.confirm_stock_adjustment(uuid,uuid)'::regprocedure")).rows[0];
    assert.equal(definition.prosecdef, true);
    assert.ok(definition.proconfig.includes('search_path=pg_catalog, pg_temp'));
    assert.deepEqual(await balance(id), { stock: 1, stock_version: '1' });
  });
  await t.test('historial por producto/días inclusivos en Buenos Aires, inactivos y páginas de 100 sin omisiones', async () => {
    const id = await create();
    const actor = (await owner.query("SELECT id FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].id;
    // Immutable synthetic history fixtures: before/start/end/after the selected local day, not real operations.
    await owner.query(`INSERT INTO sgci.stock_adjustments(id,product_id,responsible_id,product_code,product_name,username,display_name,
      previous_stock,expected_version,counted_stock,reason,reviewed_at,confirmed_at)
      SELECT gen_random_uuid(),$1,$2,'FECHAS','Fechas','admin.stock','Administrador de stock',(n-1)%2,n-1,n%2,'Fixture de fechas',
        CASE WHEN n=1 THEN '2026-11-09T02:59:59.999Z'::timestamptz WHEN n=105 THEN '2026-11-10T03:00:00.000Z'::timestamptz
          WHEN n=104 THEN '2026-11-10T02:59:59.999Z'::timestamptz ELSE '2026-11-09T03:00:00.000Z'::timestamptz END,
        CASE WHEN n=1 THEN '2026-11-09T02:59:59.999Z'::timestamptz WHEN n=105 THEN '2026-11-10T03:00:00.000Z'::timestamptz
          WHEN n=104 THEN '2026-11-10T02:59:59.999Z'::timestamptz ELSE '2026-11-09T03:00:00.000Z'::timestamptz END
      FROM generate_series(1,105) n`, [id, actor]);
    await owner.query(`INSERT INTO sgci.stock_movements(id,product_id,responsible_id,type,product_code,product_name,username,display_name,
      difference,previous_stock,stock,stock_version,reason,occurred_at)
      SELECT id,product_id,responsible_id,'AJUSTE',product_code,product_name,username,display_name,counted_stock-previous_stock,
        previous_stock,counted_stock,expected_version+1,reason,confirmed_at FROM sgci.stock_adjustments WHERE product_id=$1`, [id]);
    assert.equal((await call(`/products/${id}/activation`, { active: false })).status, 200);
    const query = 'from=2026-11-09&through=2026-11-09';
    const first = await (await history(id, query)).json();
    assert.equal(first.movements.length, 100);
    assert.equal(first.movements[0].stockVersion, '104');
    assert.equal(first.next, '5');
    const second = await (await history(id, `${query}&after=${first.next}`)).json();
    assert.deepEqual(second.movements.map((m: Movement) => m.stockVersion), ['4', '3', '2']);
    assert.equal(second.next, null);
    assert.equal(new Set([...first.movements, ...second.movements].map((m: Movement) => m.id)).size, 103);
    const filteredFirst = await (await history(id, `${query}&q=FECHAS&limit=100`)).json();
    assert.equal(filteredFirst.total, '103'); assert.equal(filteredFirst.offset, '0');
    assert.deepEqual(filteredFirst.movements, first.movements);
    const filteredSecond = await (await history(id, `${query}&q=FECHAS&limit=100&after=${filteredFirst.next}`)).json();
    assert.equal(filteredSecond.total, '103'); assert.equal(filteredSecond.offset, '100');
    assert.deepEqual(filteredSecond.movements, second.movements); assert.equal(filteredSecond.next, null);
    const filteredEmpty = await (await history(id, 'from=2026-11-11&through=2026-11-11&q=FECHAS&limit=25')).json();
    assert.deepEqual(filteredEmpty, { movements: [], next: null, query: 'FECHAS', limit: 25, total: '0', offset: '0' });
    const noData = await history(id, 'from=2026-11-11&through=2026-11-11');
    assert.deepEqual(await noData.json(), { movements: [], next: null });
    assert.equal((await history(randomUUID())).status, 404);
    for (const query of ['', 'from=2026-11-09', 'from=2026-11-10&through=2026-11-09', 'from=2023-02-29&through=2023-03-01',
      'from=a&from=b&through=2026-11-09', 'from=2026-11-09&through=2026-11-09&after=9223372036854775808',
      'from=2026-11-09&through=2026-11-09&limit=1000']) assert.equal((await history(id, query)).status, 400);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM sgci.stock_movements WHERE product_id=$1', [id])).rows[0].n, 105);
  });
  await t.test('fallo de lectura no se presenta como historial vacío ni revela SQL', async () => {
    await owner.query('ALTER TABLE sgci.stock_movements RENAME TO t17_unavailable');
    try {
      const response = await history(existingProduct);
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.equal(body.error.code, 'INTERNAL_ERROR');
      assert.doesNotMatch(JSON.stringify(body), /stock_movements|SELECT|relation|stack/);
    } finally { await owner.query('ALTER TABLE sgci.t17_unavailable RENAME TO stock_movements'); }
    assert.equal(diagnostics.length, 2);
  });
});
