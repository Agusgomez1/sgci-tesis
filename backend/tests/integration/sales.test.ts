import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { hashPassword } from '../../src/auth/password.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { withTransaction } from '../../src/db/transaction.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import { fixSaleForCollection } from '../../src/sales/service.ts';
import type { SaleService } from '../../src/sales/service.ts';
import { StockService } from '../../src/stock/service.ts';

type Sale = Awaited<ReturnType<SaleService['create']>>;
const password = 'Frase exclusiva del ensayo de preparación 2026';
const origin = 'http://localhost:5173';

test('preparación y aceptación de ventas con PostgreSQL, HTTP y rol restringido', { timeout: 180000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user);
  assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const authConfig = readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin });
  const oldAuth = new AuthService(owner, authConfig);
  let oldToken = '';
  await t.test('migración desde 0005 conserva catálogo, saldo, movimiento y sesión; no inventa ventas', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sgci-t20-'));
    const names = ['0001_ars_amount.sql', '0002_authentication.sql', '0003_cashier_default.sql', '0004_products.sql', '0005_stock_adjustments.sql'];
    try {
      for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
      await applyMigrations(owner, pathToFileURL(dir + '/'));
    } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
    await createInitialAdministrator(owner, 'admin.sales', 'Administrador de ventas', password);
    const login = await oldAuth.login('admin.sales', password, '192.0.2.1', 'WEB'); oldToken = login.token;
    const id = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'PREVIO','Previo','',1.25,0,7)", [id]);
    const stock = new StockService(owner);
    await stock.confirm(login.principal, (await stock.review(login.principal, id, { count: 8, reason: 'Conteo previo' })).id, { confirmed: true });
    assert.deepEqual(await applyMigrations(owner), ['0006_sale_preparation.sql', '0007_cash_sales.sql', '0008_sale_queries.sql', '0009_sale_resolution.sql', '0010_external_refunds.sql', '0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner);
    assert.equal((await oldAuth.authenticate(oldToken, 'WEB')).username, 'admin.sales');
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1', [id])).rows[0].stock, 8);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.stock_movements')).rows[0].count, '1');
    assert.equal((await owner.query('SELECT count(*) FROM sgci.sales')).rows[0].count, '0');
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.schema_migrations,sgci.products,sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds,sgci.external_orders,sgci.external_dispatch,sgci.external_occupancy,sgci.external_incidents,sgci.external_poll_schedule TO "${appUser}"`);
  await owner.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  await owner.query(`GRANT EXECUTE ON FUNCTION sgci.prepare_sale(uuid,uuid,uuid,jsonb),sgci.fix_sale_for_collection(uuid,uuid,uuid) TO "${appUser}"`);
  const hash = await hashPassword(password);
  for (const username of ['caja.sales', 'otra.sales']) {
    await owner.query('INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,$2,$2,$3)', [randomUUID(), username, hash]);
  }
  const auth = new AuthService(pool, authConfig);
  const admin = await auth.authenticate(oldToken, 'WEB');
  const cash = await auth.login('caja.sales', password, '192.0.2.2', 'WEB');
  const other = await auth.login('otra.sales', password, '192.0.2.3', 'WEB');
  const mobiles = await Promise.all(['admin.sales', 'caja.sales'].map(name => auth.login(name, password, '192.0.2.4', 'MOBILE')));
  const routes = createAuthRoutes(auth); routes.use(createSaleRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, body?: unknown, token = oldToken, mobile = false) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: origin,
      ...(mobile ? { Authorization: `Bearer ${token}` } : { Cookie: `sgci_session=${token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const error = async (response: Response, code: string, status = 409) => {
    assert.equal(response.status, status); assert.equal((await response.json()).error.code, code);
  };
  const product = async (price = '0.10', stock = 10, active = true) => {
    const id = randomUUID();
    await owner.query('INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,active) VALUES($1::uuid,$1::text,\'Producto original\',\'Descripción original\',$2,0,$3,$4)', [id, price, stock, active]);
    return id;
  };
  const create = async (items: Array<{ productId: string; quantity: number }>, token = oldToken, id = randomUUID()): Promise<Sale> => {
    const response = await call('/sales', { id, items }, token); assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).sale as Sale;
  };
  const draft = async () => { const p = await product(); return { p, sale: await create([{ productId: p, quantity: 2 }]) }; };
  const get = async (id: string) => { const r = await call(`/sales/${id}`); assert.equal(r.status, 200); return (await r.json()).sale as Sale; };
  const fix = (s: Sale, principal = admin) => withTransaction(pool, client => fixSaleForCollection(client, principal, s.id, { revisionId: s.revisionId, accepted: true }));
  const baseline = async () => (await owner.query('SELECT id,stock,stock_version FROM sgci.products ORDER BY id')).rows;
  const waitForLock = async (blockedPid: number, blockerPid: number) => {
    for (let n = 0; n < 100; n++) {
      const r = await owner.query('SELECT $1::integer = ANY(pg_blocking_pids($2)) AS blocked', [blockerPid, blockedPid]);
      if (r.rows[0].blocked) return;
      await setTimeout(20);
    }
    assert.fail('La operación no esperó el bloqueo previsto');
  };

  await t.test('acumula repetidos, calcula centavos exactos y conserva pendiente sin reservas ni movimientos', async () => {
    const a = await product(); const b = await product('0.20'); const before = await baseline();
    const sale = await create([{ productId: a, quantity: 1 }, { productId: b, quantity: 1 }, { productId: a, quantity: 2 }]);
    assert.equal(sale.total, '0.50'); assert.equal(sale.items.find(i => i.productId === a)!.subtotal, '0.30');
    assert.equal(sale.items.length, 2); assert.equal(sale.state, 'PENDIENTE'); assert.equal(sale.fixedAt, null);
    assert.equal(sale.currency, 'ARS'); assert.equal(sale.responsible.id, admin.userId);
    assert.deepEqual(await baseline(), before);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.stock_movements')).rows[0].count, '1');
    assert.deepEqual(await get(sale.id), sale);
  });
  await t.test('IT-VEN-01: acumula A×1, A×2, B×1 y prepara sin efectos de stock', async () => {
    const a = await product('0.10');
    const b = await product('0.20');
    const id = randomUUID();
    const stockBefore = await baseline();
    const movementsBefore = await owner.query('SELECT count(*) AS count FROM sgci.stock_movements');

    const sale = await create([
      { productId: a, quantity: 1 },
      { productId: a, quantity: 2 },
      { productId: b, quantity: 1 },
    ], oldToken, id);

    assert.equal(sale.id, id);
    assert.equal(sale.total, '0.50');
    assert.equal(sale.currency, 'ARS');
    assert.equal(sale.state, 'PENDIENTE');
    assert.equal(sale.payment, null);
    assert.equal(sale.fixedAt, null);
    assert.equal(sale.items.length, 2);
    assert.equal(sale.itemCount, 2);
    assert.equal(sale.next, null);
    assert.deepEqual(
      new Map(sale.items.map(({ productId, quantity, subtotal }) => [productId, { quantity, subtotal }])),
      new Map([[a, { quantity: 3, subtotal: '0.30' }], [b, { quantity: 1, subtotal: '0.20' }]]),
    );
    assert.deepEqual(await get(id), sale);
    assert.deepEqual(await baseline(), stockBefore);
    assert.deepEqual((await owner.query('SELECT count(*) AS count FROM sgci.stock_movements')).rows, movementsBefore.rows);
    assert.equal((await owner.query('SELECT count(*) AS count FROM sgci.stock_movements WHERE sale_id=$1', [id])).rows[0].count, '0');
  });
  await t.test('rechaza entradas, referencias inexistentes, inactividad y falta de stock acumulado sin persistencia parcial', async () => {
    const p = await product(); const inactive = await product('1.00', 10, false);
    const before = (await owner.query('SELECT count(*) FROM sgci.sales')).rows[0].count;
    for (const items of [[], [{ productId: p, quantity: -1 }], [{ productId: p, quantity: 0.5 }], [{ productId: p, quantity: '2' }],
      [{ productId: p, quantity: 1, unitPrice: '0.01' }], [{ productId: p, quantity: 2147483647 }, { productId: p, quantity: 1 }]]) {
      await error(await call('/sales', { id: randomUUID(), items }), 'INVALID_INPUT', 400);
    }
    for (const items of [[{ productId: inactive, quantity: 1 }], [{ productId: randomUUID(), quantity: 1 }],
      [{ productId: p, quantity: 6 }, { productId: p, quantity: 5 }]]) await error(await call('/sales', { id: randomUUID(), items }), 'SALE_UNAVAILABLE');
    await error(await call('/sales', { id: randomUUID(), items: [{ productId: p, quantity: 1 }], responsibleId: admin.userId }), 'INVALID_INPUT', 400);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.sales')).rows[0].count, before);
  });
  await t.test('dos creaciones simultáneas con la misma referencia producen una venta; otro detalle no la sobrescribe', async () => {
    const p = await product(); const id = randomUUID(); const items = [{ productId: p, quantity: 1 }];
    const pair = await Promise.all([create(items, oldToken, id), create(items, oldToken, id)]);
    assert.deepEqual(pair[0], pair[1]);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.sale_revisions WHERE sale_id=$1', [id])).rows[0].count, '1');
    await error(await call('/sales', { id, items: [{ productId: p, quantity: 2 }] }), 'SALE_CHANGED');
  });
  await t.test('corrección explícita preserva versión anterior y rechaza ediciones concurrentes desactualizadas', async () => {
    const { p, sale } = await draft();
    const results = await Promise.all([3, 4].map(quantity => call(`/sales/${sale.id}/preparation`, {
      expectedRevisionId: sale.revisionId, items: [{ productId: p, quantity }],
    })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const current = await get(sale.id); assert.notEqual(current.revisionId, sale.revisionId);
    assert.equal((await owner.query('SELECT quantity FROM sgci.sale_lines WHERE revision_id=$1', [sale.revisionId])).rows[0].quantity, 2);
    await assert.rejects(fix(sale), { code: 'SALE_CHANGED' });
  });
  await t.test('precio cambiado exige revisión y aceptación nuevas; aceptar otra vez un importe antiguo nunca lo autoriza', async () => {
    const { p, sale } = await draft();
    await owner.query('UPDATE sgci.products SET price=0.20 WHERE id=$1', [p]);
    await assert.rejects(fix(sale), { code: 'SALE_CHANGED' });
    const response = await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId }); assert.equal(response.status, 200);
    const reviewed = (await response.json()).sale as Sale; assert.equal(reviewed.total, '0.40'); assert.equal(reviewed.fixedAt, null);
    await assert.rejects(fix(sale), { code: 'SALE_CHANGED' });
    const fixed = await fix(reviewed); assert.ok(fixed.fixedAt); assert.equal(fixed.total, '0.40');
  });
  await t.test('una revisión nueva tampoco autoriza un precio que cambia después; desistir no fija importes', async () => {
    const { p, sale } = await draft();
    const response = await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId });
    const reviewed = (await response.json()).sale as Sale;
    await owner.query('UPDATE sgci.products SET price=0.30 WHERE id=$1', [p]);
    await assert.rejects(fix(reviewed), { code: 'SALE_CHANGED' });
    assert.equal((await get(sale.id)).fixedAt, null);
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1', [p])).rows[0].stock, 10);
  });
  await t.test('actividad y stock se revalidan inmediatamente antes de fijar, sin descontar ni reservar', async () => {
    for (const assignment of ['active=false', 'stock=1']) {
      const { p, sale } = await draft(); await owner.query(`UPDATE sgci.products SET ${assignment} WHERE id=$1`, [p]);
      await assert.rejects(fix(sale), { code: 'SALE_UNAVAILABLE' }); assert.equal((await get(sale.id)).fixedAt, null);
    }
  });
  await t.test('rollback del inicio futuro conserva preparación y permite aceptar la misma revisión luego', async () => {
    const { sale } = await draft();
    await assert.rejects(withTransaction(pool, async client => {
      await fixSaleForCollection(client, admin, sale.id, { revisionId: sale.revisionId, accepted: true });
      throw new Error('Interrupción antes de persistir pago');
    }), /Interrupción/);
    assert.equal((await get(sale.id)).fixedAt, null); assert.ok((await fix(sale)).fixedAt);
  });
  await t.test('detalle fijado e inicio repetido conservan identidad e importes aunque cambien catálogo y cuenta', async () => {
    const p = await product(); const sale = await create([{ productId: p, quantity: 2 }], cash.token);
    const fixed = await fix(sale, cash.principal);
    await owner.query("UPDATE sgci.products SET price=2.50,name='Modificado',code='NUEVO',active=false,stock=0 WHERE id=$1", [p]);
    await owner.query("UPDATE sgci.users SET display_name='Nombre posterior' WHERE id=$1", [cash.principal.userId]);
    const repeat = await fix(sale, cash.principal); assert.deepEqual(repeat, fixed);
    assert.equal(repeat.items[0]!.name, 'Producto original'); assert.equal(repeat.total, '0.20');
    assert.equal(repeat.responsible.displayName, sale.responsible.displayName);
    await error(await call(`/sales/${sale.id}/preparation`, { expectedRevisionId: sale.revisionId, items: [{ productId: p, quantity: 1 }] }, cash.token), 'SALE_FIXED');
    await error(await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId }, cash.token), 'SALE_FIXED');
    assert.equal(repeat.state, 'PENDIENTE');
  });
  await t.test('ambos roles Web preparan lo propio; terceros, Mobile y solicitudes sin sesión/origen no gestionan ventas', async () => {
    const p = await product(); const sale = await create([{ productId: p, quantity: 1 }], cash.token);
    await assert.rejects(fix(sale), { code: 'NOT_FOUND' });
    await assert.rejects(fix(sale, other.principal), { code: 'NOT_FOUND' });
    for (const token of [oldToken, other.token]) {
      assert.equal((await call(`/sales/${sale.id}`, undefined, token)).status, 200);
      await error(await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId }, token), 'NOT_FOUND', 404);
    }
    assert.ok((await fix(sale, cash.principal)).fixedAt);
    for (const mobile of mobiles) {
      await error(await call('/sales', { id: randomUUID(), items: [{ productId: p, quantity: 1 }] }, mobile.token, true), 'FORBIDDEN', 403);
      assert.equal((await call(`/sales/${sale.id}`, undefined, mobile.token, true)).status, 200);
      await error(await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId }, mobile.token, true), 'FORBIDDEN', 403);
      await assert.rejects(fix(sale, mobile.principal), { code: 'FORBIDDEN' });
    }
    await error(await fetch(`${base}/sales/${sale.id}`), 'UNAUTHENTICATED', 401);
    await error(await fetch(`${base}/sales`, { method: 'POST', headers: { Cookie: `sgci_session=${oldToken}`, 'Content-Type': 'application/json' }, body: '{}' }), 'FORBIDDEN', 403);
    await error(await call(`/sales/${sale.id}/collect`, { accepted: true }), 'NOT_FOUND', 404);
  });
  await t.test('más de 100 productos se aceptan sin un límite comercial inferido; respuestas paginadas y revisión coherente', async () => {
    const ids = (await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) SELECT gen_random_uuid(),'P20-'||n,'Producto','',0.10,0,1 FROM generate_series(1,101) n RETURNING id")).rows.map(r => r.id as string);
    const sale = await create(ids.map(productId => ({ productId, quantity: 1 })));
    assert.equal(sale.items.length, 100); assert.equal(sale.itemCount, 101); assert.equal(sale.total, '10.10'); assert.ok(sale.next);
    const response = await call(`/sales/${sale.id}?after=${sale.next}&revisionId=${sale.revisionId.toUpperCase()}`); assert.equal(response.status, 200);
    const last = (await response.json()).sale as Sale; assert.equal(last.items.length, 1); assert.equal(last.next, null);
    assert.equal(new Set([...sale.items, ...last.items].map(i => i.productId)).size, 101);
    await error(await call(`/sales/${sale.id}?after=${sale.next}`), 'INVALID_INPUT', 400);
    await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId });
    await error(await call(`/sales/${sale.id}?after=${sale.next}&revisionId=${sale.revisionId}`), 'SALE_CHANGED');
  });
  await t.test('multiplicación ARS exacta supera Number seguro sin redondear ni desbordar cantidad', async () => {
    const p = await product('9007199254740993.01', 2147483647);
    const sale = await create([{ productId: p, quantity: 2147483647 }]);
    assert.equal(sale.total, '19342813104826869709516307.47');
    assert.equal((await fix(sale)).total, sale.total);
  });
  await t.test('precio o actividad modificados en otra transacción se observan después del bloqueo', async () => {
    for (const assignment of ['price=0.25', 'active=false']) {
      const { p, sale } = await draft(); const locker = await owner.connect(); const client = await pool.connect();
      let pending: Promise<void> | undefined;
      try {
        const blockerPid = (await locker.query('SELECT pg_backend_pid() pid')).rows[0].pid as number;
        const blockedPid = (await client.query('SELECT pg_backend_pid() pid')).rows[0].pid as number;
        await locker.query('BEGIN'); await locker.query(`UPDATE sgci.products SET ${assignment} WHERE id=$1`, [p]);
        await client.query('BEGIN');
        pending = assert.rejects(fixSaleForCollection(client, admin, sale.id, { revisionId: sale.revisionId, accepted: true }),
          { code: assignment.startsWith('price') ? 'SALE_CHANGED' : 'SALE_UNAVAILABLE' });
        await waitForLock(blockedPid, blockerPid); await locker.query('COMMIT'); await pending;
        await client.query('ROLLBACK');
        assert.equal((await get(sale.id)).fixedAt, null);
      } finally { await locker.query('ROLLBACK'); await Promise.allSettled([pending]); await client.query('ROLLBACK'); locker.release(); client.release(); }
    }
  });
  await t.test('una aceptación válida mantiene bloqueado el producto hasta commit; el cambio posterior no altera historia', async () => {
    const { p, sale } = await draft(); const client = await pool.connect(); const writer = await owner.connect();
    let changed: Promise<unknown> | undefined;
    try {
      const blockerPid = (await client.query('SELECT pg_backend_pid() pid')).rows[0].pid as number;
      const blockedPid = (await writer.query('SELECT pg_backend_pid() pid')).rows[0].pid as number;
      await client.query('BEGIN'); await fixSaleForCollection(client, admin, sale.id, { revisionId: sale.revisionId, accepted: true });
      changed = writer.query('UPDATE sgci.products SET price=0.99 WHERE id=$1', [p]);
      await waitForLock(blockedPid, blockerPid); await client.query('COMMIT'); await changed;
      assert.equal((await get(sale.id)).total, '0.20');
    } finally { await client.query('ROLLBACK'); await Promise.allSettled([changed]); client.release(); writer.release(); }
  });
  await t.test('fijaciones simultáneas son idempotentes y no reservan stock para otras ventas', async () => {
    const { p, sale } = await draft();
    const results = await Promise.all([fix(sale), fix(sale)]); assert.deepEqual(results[0], results[1]);
    const another = await create([{ productId: p, quantity: 10 }]); assert.ok((await fix(another)).fixedAt);
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1', [p])).rows[0].stock, 10);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.stock_movements')).rows[0].count, '1');
  });
  await t.test('privilegios impiden escritura directa y los triggers preservan historia incluso con propietario', async () => {
    const { sale } = await draft(); await fix(sale);
    for (const sql of ['UPDATE sgci.sales SET fixed_at=NULL', 'DELETE FROM sgci.sales', 'UPDATE sgci.sale_revisions SET total=1',
      'DELETE FROM sgci.sale_lines', 'INSERT INTO sgci.sale_lines SELECT * FROM sgci.sale_lines', 'UPDATE sgci.products SET stock=0', 'TRUNCATE sgci.sales CASCADE']) {
      await assert.rejects(pool.query(sql), { code: '42501' });
    }
    await assert.rejects(owner.query('UPDATE sgci.sale_lines SET quantity=quantity WHERE revision_id=$1', [sale.revisionId]), { code: 'P2005' });
    await assert.rejects(owner.query('UPDATE sgci.sale_revisions SET total=total WHERE id=$1', [sale.revisionId]), { code: 'P2005' });
    await assert.rejects(owner.query('UPDATE sgci.sales SET fixed_at=NULL WHERE id=$1', [sale.id]), { code: 'P2005' });
    await assert.rejects(owner.query('DELETE FROM sgci.sales WHERE id=$1', [sale.id]), { code: 'P2005' });
  });
  assert.deepEqual(diagnostics, []);
});
