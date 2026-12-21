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
import { CashService } from '../../src/sales/cash.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import type { SaleService } from '../../src/sales/service.ts';
import { createStockRoutes } from '../../src/stock/http.ts';
import { StockService } from '../../src/stock/service.ts';

type Sale = Awaited<ReturnType<SaleService['create']>>;
const password = 'Frase exclusiva de pruebas de efectivo 2026';
const origin = 'http://localhost:5173';

test('efectivo, evidencia durable y confirmación comercial con PostgreSQL y HTTP reales', { timeout: 180000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const authConfig = readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin });
  const oldAuth = new AuthService(owner, authConfig); let token = '';
  await t.test('actualiza desde 0006 conservando sesión, preparación, detalle y ajuste; no inventa pagos', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sgci-t21-'));
    const names = ['0001_ars_amount.sql', '0002_authentication.sql', '0003_cashier_default.sql', '0004_products.sql', '0005_stock_adjustments.sql', '0006_sale_preparation.sql'];
    try {
      for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
      await applyMigrations(owner, pathToFileURL(dir + '/'));
    } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
    await createInitialAdministrator(owner, 'admin.cash', 'Administrador efectivo', password);
    const login = await oldAuth.login('admin.cash', password, '192.0.2.1', 'WEB'); token = login.token;
    const p = randomUUID(); const s = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'PREVIO','Previo','',1.25,0,7)", [p]);
    const stock = new StockService(owner);
    const review = await stock.review(login.principal, p, { count: 8, reason: 'Conteo previo' });
    await stock.confirm(login.principal, review.id, { confirmed: true });
    await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3)', [login.principal.userId, s, JSON.stringify([{ productId: p, quantity: 2 }])]);
    const before = (await owner.query('SELECT * FROM sgci.sale_lines')).rows;
    assert.deepEqual(await applyMigrations(owner), ['0007_cash_sales.sql', '0008_sale_queries.sql', '0009_sale_resolution.sql', '0010_external_refunds.sql', '0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner);
    assert.deepEqual((await owner.query('SELECT * FROM sgci.sale_lines')).rows, before);
    assert.equal((await oldAuth.authenticate(token, 'WEB')).userId, login.principal.userId);
    assert.equal((await owner.query('SELECT stock FROM sgci.products WHERE id=$1', [p])).rows[0].stock, 8);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.payments')).rows[0].count, '0');
    assert.deepEqual((await owner.query('SELECT id,adjustment_id,sale_id FROM sgci.stock_movements')).rows,
      [{ id: review.id, adjustment_id: review.id, sale_id: null }]);
    const pending = (await owner.query('SELECT state,confirmed_at,fiscal_obligation,fixed_at FROM sgci.sales WHERE id=$1', [s])).rows[0];
    assert.deepEqual(pending, { state: 'PENDIENTE', confirmed_at: null, fiscal_obligation: null, fixed_at: null });
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.schema_migrations,sgci.products,sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds,sgci.external_orders,sgci.external_dispatch,sgci.external_occupancy,sgci.external_incidents,sgci.external_poll_schedule,sgci.stock_movements,sgci.stock_adjustments TO "${appUser}"`);
  await owner.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  await owner.query(`GRANT EXECUTE ON FUNCTION sgci.prepare_sale(uuid,uuid,uuid,jsonb),sgci.fix_sale_for_collection(uuid,uuid,uuid),
    sgci.start_cash_payment(uuid,uuid,uuid),sgci.receive_cash_payment(uuid,uuid,uuid,boolean),
    sgci.consolidate_cash_sale(uuid,uuid),sgci.record_cash_consolidation_failure(uuid,uuid,uuid),
    sgci.cancel_sale(uuid,uuid,uuid,uuid,boolean),sgci.resolve_cash_sale(uuid,uuid,uuid) TO "${appUser}"`);
  const hash = await hashPassword(password);
  for (const name of ['caja.cash', 'otra.cash', 'baja.cash']) await owner.query('INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,$2,$2,$3)', [randomUUID(), name, hash]);
  const auth = new AuthService(pool, authConfig);
  const admin = await auth.authenticate(token, 'WEB');
  const cash = await auth.login('caja.cash', password, '192.0.2.2', 'WEB');
  const other = await auth.login('otra.cash', password, '192.0.2.3', 'WEB');
  const disabled = await auth.login('baja.cash', password, '192.0.2.4', 'WEB');
  const mobiles = await Promise.all(['admin.cash', 'caja.cash'].map(name => auth.login(name, password, '192.0.2.5', 'MOBILE')));
  const routes = createAuthRoutes(auth); routes.use(createSaleRoutes(auth)); routes.use(createStockRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, body?: unknown, session = token, mobile = false) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: origin,
      ...(mobile ? { Authorization: `Bearer ${session}` } : { Cookie: `sgci_session=${session}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = async (response: Response, status = 200): Promise<Sale> => {
    assert.equal(response.status, status, await response.clone().text()); return (await response.json()).sale as Sale;
  };
  const error = async (response: Response, code: string, status = 409) => {
    assert.equal(response.status, status); assert.equal((await response.json()).error.code, code);
  };
  const product = async (stock = 10, price = '0.10') => {
    const id = randomUUID(); await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Original','Descripción',$2,0,$3)", [id, price, stock]); return id;
  };
  const create = async (items: Array<{ productId: string; quantity: number }>, session = token) =>
    result(await call('/sales', { id: randomUUID(), items }, session), 201);
  const start = async (sale: Sale, session = token) => result(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }, session));
  const receive = async (sale: Sale, session = token) => result(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: sale.payment!.id, received: true }, session));
  const get = async (sale: Sale, session = token) => result(await call(`/sales/${sale.id}`, undefined, session));
  const draft = async (stock = 10, session = token) => {
    const p = await product(stock); return { p, sale: await create([{ productId: p, quantity: 1 }], session) };
  };
  const balance = async (p: string) => (await owner.query('SELECT stock,stock_version FROM sgci.products WHERE id=$1', [p])).rows[0];
  const moves = async (sale: Sale) => (await owner.query('SELECT * FROM sgci.stock_movements WHERE sale_id=$1 ORDER BY product_id', [sale.id])).rows;

  await t.test('IT-EFE-01 inicia sin cobrar ni reservar; declaración explícita confirma total, stock, movimiento y obligación fiscal', async () => {
    const p = await product(); const sale = await create([{ productId: p, quantity: 1 }, { productId: p, quantity: 2 }]);
    const pending = await start(sale); assert.equal(pending.payment!.state, 'PENDIENTE'); assert.equal(pending.payment!.amount, '0.30');
    assert.equal(pending.payment!.receivedAt, null); assert.equal(pending.state, 'PENDIENTE'); assert.ok(pending.fixedAt);
    assert.equal(pending.fiscalObligation, null); assert.equal((await balance(p)).stock, 10); assert.deepEqual(await moves(sale), []);
    const confirmed = await receive(pending);
    assert.equal(confirmed.state, 'CONFIRMADA'); assert.equal(confirmed.payment!.state, 'APROBADO'); assert.ok(confirmed.payment!.receivedAt);
    assert.ok(confirmed.confirmedAt); assert.equal(confirmed.fiscalObligation, 'PENDIENTE'); assert.equal(confirmed.consolidation.requiresAdministrator, false);
    assert.deepEqual(await balance(p), { stock: 7, stock_version: '1' });
    const movements = await moves(sale);
    assert.equal(movements.length, 1);
    const [movement] = movements;
    assert.equal(movement.type, 'VENTA'); assert.equal(movement.difference, -3);
    assert.equal(movement.previous_stock, 10); assert.equal(movement.stock, 7); assert.equal(movement.adjustment_id, null);
    assert.equal(movement.occurred_at.toISOString(), confirmed.confirmedAt);
  });
  await t.test('aceptación desactualizada, actividad o stock inválidos no inician pago ni fijan detalle', async () => {
    for (const [assignment, code] of [['price=0.20', 'SALE_CHANGED'], ['active=false', 'SALE_UNAVAILABLE'], ['stock=0', 'SALE_UNAVAILABLE']]) {
      const { p, sale } = await draft(); await owner.query(`UPDATE sgci.products SET ${assignment} WHERE id=$1`, [p]);
      await error(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }), code!);
      const current = await get(sale); assert.equal(current.payment, null); assert.equal(current.fixedAt, null);
    }
  });
  await t.test('falla de persistencia del pago revierte también la fijación, sin dejar un inicio parcial', async () => {
    const { sale } = await draft();
    await owner.query("CREATE FUNCTION sgci.reject_payment_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='P2102', MESSAGE='Fallo inducido'; END $$");
    await owner.query('CREATE TRIGGER reject_payment_test BEFORE INSERT ON sgci.payments FOR EACH ROW EXECUTE FUNCTION sgci.reject_payment_test()');
    try {
      await error(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }), 'PAYMENT_CONFLICT');
      const current = await get(sale); assert.equal(current.fixedAt, null); assert.equal(current.payment, null);
    } finally { await owner.query('DROP TRIGGER reject_payment_test ON sgci.payments'); await owner.query('DROP FUNCTION sgci.reject_payment_test()'); }
    assert.ok((await start(sale)).payment);
  });
  await t.test('sin recepción literal y referencia válida no aprueba ni permite consolidar', async () => {
    const { sale } = await draft(); const pending = await start(sale);
    for (const body of [{ paymentId: pending.payment!.id }, { paymentId: pending.payment!.id, received: false },
      { paymentId: pending.payment!.id, received: true, amount: '0.01' }]) await error(await call(`/sales/${sale.id}/cash-payment/receive`, body), 'INVALID_INPUT', 400);
    await error(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: randomUUID(), received: true }), 'NOT_FOUND', 404);
    await assert.rejects(pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,false)', [admin.userId, sale.id, pending.payment!.id]), { code: 'P2001' });
    await assert.rejects(pool.query('SELECT sgci.consolidate_cash_sale($1,$2)', [admin.userId, sale.id]), { code: 'P2101' });
    assert.equal((await get(sale)).payment!.state, 'PENDIENTE'); assert.deepEqual(await moves(sale), []);
  });
  await t.test('inicios y declaraciones simultáneos o repetidos conservan un único pago y efecto', async () => {
    const { p, sale } = await draft(); const starts = await Promise.all([start(sale), start(sale)]); assert.deepEqual(starts[0], starts[1]);
    const pair = await Promise.all([receive(starts[0]!), receive(starts[1]!)]); assert.deepEqual(pair[0], pair[1]);
    assert.deepEqual(await receive(starts[0]!), pair[0]); assert.deepEqual(await start(sale), pair[0]);
    assert.equal((await balance(p)).stock, 9); assert.equal((await moves(sale)).length, 1);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.payments WHERE sale_id=$1', [sale.id])).rows[0].count, '1');
  });
  await t.test('dos cobros de la última unidad conservan ambos pagos: solo una venta confirma; el otro queda administrativo', async () => {
    const p = await product(1); const prepared = await Promise.all([create([{ productId: p, quantity: 1 }]), create([{ productId: p, quantity: 1 }])]);
    const starts = await Promise.all(prepared.map(s => start(s)));
    const results = await Promise.all(starts.map(s => receive(s)));
    assert.deepEqual(results.map(s => s.state).sort(), ['CONFIRMADA', 'PENDIENTE']);
    assert.ok(results.every(s => s.payment!.state === 'APROBADO')); assert.equal((await balance(p)).stock, 0);
    const blocked = results.find(s => s.state === 'PENDIENTE')!;
    assert.equal(blocked.consolidation.reason, 'INSUFFICIENT_STOCK'); assert.equal(blocked.consolidation.requiresAdministrator, true);
    assert.equal(blocked.fiscalObligation, null); assert.deepEqual(await moves(blocked), []);
    const stock = new StockService(owner); const review = await stock.review(admin, p, { count: 1, reason: 'Conteo posterior de prueba' });
    await stock.confirm(admin, review.id, { confirmed: true });
    assert.deepEqual(await receive(blocked), blocked); assert.deepEqual(await get(blocked), blocked);
    assert.equal((await balance(p)).stock, 1); // Even an Administrator's normal receipt cannot resolve this exception.
  });
  await t.test('producto desactivado después del inicio conserva efectivo aprobado y motivo sin movimientos', async () => {
    const { p, sale } = await draft(10, cash.token); const pending = await start(sale, cash.token);
    await owner.query('UPDATE sgci.products SET active=false WHERE id=$1', [p]);
    const blocked = await receive(pending, cash.token); assert.equal(blocked.state, 'PENDIENTE'); assert.equal(blocked.payment!.state, 'APROBADO');
    assert.equal(blocked.consolidation.reason, 'PRODUCT_INACTIVE'); assert.deepEqual(await moves(sale), []);
    await owner.query('UPDATE sgci.products SET active=true WHERE id=$1', [p]); assert.deepEqual(await receive(pending, cash.token), blocked);
  });
  await t.test('catálogo y cuenta posteriores no cambian importe, identidad ni detalle asociados al efectivo', async () => {
    const { p, sale } = await draft(10, cash.token); const pending = await start(sale, cash.token);
    await owner.query("UPDATE sgci.products SET price=9.99,name='Posterior',code='CAMBIO-CASH' WHERE id=$1", [p]);
    await owner.query("UPDATE sgci.users SET display_name='Nombre posterior' WHERE id=$1", [cash.principal.userId]);
    const confirmed = await receive(pending, cash.token); assert.equal(confirmed.state, 'CONFIRMADA'); assert.equal(confirmed.payment!.amount, '0.10');
    assert.equal(confirmed.items[0]!.name, 'Original'); assert.equal(confirmed.payment!.responsible.displayName, pending.payment!.responsible.displayName);
    assert.equal((await moves(sale))[0].product_name, 'Original'); assert.equal(confirmed.responsible.displayName, sale.responsible.displayName);
  });
  await t.test('fallo en el segundo movimiento revierte todos los efectos comerciales y conserva el pago aprobado', async () => {
    const a = await product(); const b = await product(); const sale = await create([{ productId: a, quantity: 2 }, { productId: b, quantity: 3 }]);
    const pending = await start(sale); const second = [a, b].sort()[1]!;
    await owner.query(`CREATE FUNCTION sgci.reject_movement_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.product_id='${second}'::uuid THEN RAISE EXCEPTION 'Fallo de escritura inducido'; END IF; RETURN NEW; END $$`);
    await owner.query('CREATE TRIGGER reject_movement_test BEFORE INSERT ON sgci.stock_movements FOR EACH ROW EXECUTE FUNCTION sgci.reject_movement_test()');
    let blocked: Sale;
    try { blocked = await receive(pending); }
    finally { await owner.query('DROP TRIGGER reject_movement_test ON sgci.stock_movements'); await owner.query('DROP FUNCTION sgci.reject_movement_test()'); }
    assert.equal(blocked.state, 'PENDIENTE'); assert.equal(blocked.payment!.state, 'APROBADO'); assert.equal(blocked.consolidation.reason, 'CONSOLIDATION_FAILED');
    assert.deepEqual(blocked.consolidation.validation?.issues, [{ reason: 'CONSOLIDATION_FAILED' }]);
    assert.equal(blocked.consolidation.validation?.observedAt, blocked.consolidation.blockedAt);
    assert.equal(blocked.confirmedAt, null); assert.equal(blocked.fiscalObligation, null); assert.deepEqual(await moves(sale), []);
    assert.deepEqual(await balance(a), { stock: 10, stock_version: '0' }); assert.deepEqual(await balance(b), { stock: 10, stock_version: '0' });
    assert.deepEqual(await receive(pending), blocked);
  });
  await t.test('cancelación de sentencia después del cobro registra impedimento en otra transacción sin perder la recepción', async () => {
    const { sale } = await draft(); const pending = await start(sale);
    await owner.query("CREATE FUNCTION sgci.cancel_movement_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='57014', MESSAGE='Cancelación inducida'; END $$");
    await owner.query('CREATE TRIGGER cancel_movement_test BEFORE INSERT ON sgci.stock_movements FOR EACH ROW EXECUTE FUNCTION sgci.cancel_movement_test()');
    try {
      const blocked = await receive(pending); assert.equal(blocked.payment!.state, 'APROBADO'); assert.equal(blocked.consolidation.reason, 'CONSOLIDATION_FAILED');
      assert.deepEqual(await moves(sale), []);
    } finally { await owner.query('DROP TRIGGER cancel_movement_test ON sgci.stock_movements'); await owner.query('DROP FUNCTION sgci.cancel_movement_test()'); }
  });
  await t.test('interrupción entre recepción persistida y consolidación: leer no escribe; reiterar completa el flujo normal una vez', async () => {
    const { p, sale } = await draft(); const pending = await start(sale);
    // Stimulates a process interruption after the first COMMIT, without claiming a real machine crash.
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [admin.userId, sale.id, pending.payment!.id]);
    const observed = await get(sale); assert.equal(observed.payment!.state, 'APROBADO'); assert.equal(observed.state, 'PENDIENTE');
    assert.equal(observed.consolidation.requiresAdministrator, false); assert.deepEqual(await moves(sale), []);
    const fresh = new CashService(pool);
    const confirmed = await fresh.receive(admin, sale.id, { paymentId: pending.payment!.id, received: true });
    assert.equal(confirmed.state, 'CONFIRMADA'); assert.equal((await balance(p)).stock, 9); assert.equal((await moves(sale)).length, 1);
  });
  await t.test('IT-EFE-12 stock modificado concurrentemente se revalida tras bloqueo real; efectivo no se pierde', async () => {
    const { p, sale } = await draft(); const pending = await start(sale);
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [admin.userId, sale.id, pending.payment!.id]);
    const writer = await owner.connect(); const reader = await pool.connect(); let work: Promise<unknown> | undefined;
    try {
      const writerPid = (await writer.query('SELECT pg_backend_pid() id')).rows[0].id;
      const readerPid = (await reader.query('SELECT pg_backend_pid() id')).rows[0].id;
      await writer.query('BEGIN'); await writer.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [p]);
      work = reader.query('SELECT sgci.consolidate_cash_sale($1,$2)', [admin.userId, sale.id]);
      let waiting = false;
      for (let n = 0; n < 100; n++) {
        waiting = (await owner.query('SELECT $1::integer=ANY(pg_blocking_pids($2)) blocked', [writerPid, readerPid])).rows[0].blocked as boolean;
        if (waiting) break; await setTimeout(20);
      }
      assert.equal(waiting, true); await writer.query('COMMIT'); await work;
      const blocked = await get(sale);
      assert.equal((await balance(p)).stock, 0);
      assert.equal(blocked.state, 'PENDIENTE');
      assert.equal(blocked.payment!.id, pending.payment!.id);
      assert.equal(blocked.payment!.state, 'APROBADO');
      assert.equal(blocked.consolidation.reason, 'INSUFFICIENT_STOCK'); assert.deepEqual(await moves(sale), []);
    } finally { await writer.query('ROLLBACK'); await Promise.allSettled([work]); writer.release(); reader.release(); }
  });
  await t.test('venta cambia la versión del saldo e invalida un conteo anterior; historial expone el origen VENTA', async () => {
    const { p, sale } = await draft(); const stock = new StockService(owner);
    const review = await stock.review(admin, p, { count: 12, reason: 'Revisión antes de vender' });
    await receive(await start(sale)); await assert.rejects(stock.confirm(admin, review.id, { confirmed: true }), { code: 'STOCK_CHANGED' });
    const day = (await owner.query("SELECT (occurred_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date::text AS business_day FROM sgci.stock_movements WHERE sale_id=$1", [sale.id])).rows[0].business_day;
    const h = await call(`/stock/products/${p}/movements?from=${day}&through=${day}`); assert.equal(h.status, 200);
    const rows = (await h.json()).movements; assert.equal(rows.length, 1); assert.equal(rows[0].type, 'VENTA'); assert.equal(rows[0].saleId, sale.id);
  });
  await t.test('IT-EFE-13 otro Cajero consulta la venta pero no puede recibir su efectivo', async () => {
    const { p, sale } = await draft(10, cash.token);
    const pending = await start(sale, cash.token);
    const detail = await get(sale, other.token);
    assert.equal(detail.id, sale.id);
    assert.equal(detail.responsible.id, cash.principal.userId);
    assert.deepEqual(detail.items, pending.items);
    assert.deepEqual(detail.payment, pending.payment);
    assert.equal(detail.payment!.state, 'PENDIENTE');
    const before = await balance(p);
    assert.deepEqual(await moves(sale), []);

    await error(await call(`/sales/${sale.id}/cash-payment/receive`,
      { paymentId: detail.payment!.id, received: true }, other.token), 'NOT_FOUND', 404);

    assert.deepEqual(await get(sale, cash.token), pending);
    assert.deepEqual(await balance(p), before);
    assert.deepEqual(await moves(sale), []);
  });
  await t.test('ambos roles cobran lo propio; ajenos, Mobile, falta de sesión/origen y campos falsificados son rechazados', async () => {
    const { sale } = await draft(10, cash.token); const pending = await start(sale, cash.token);
    for (const session of [token, other.token]) {
      await error(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }, session), 'NOT_FOUND', 404);
      await error(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: pending.payment!.id, received: true }, session), 'NOT_FOUND', 404);
    }
    for (const mobile of mobiles) for (const [path, body] of [['', { revisionId: sale.revisionId, accepted: true }], ['/receive', { paymentId: pending.payment!.id, received: true }]] as const) {
      await error(await call(`/sales/${sale.id}/cash-payment${path}`, body, mobile.token, true), 'FORBIDDEN', 403);
    }
    await error(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: pending.payment!.id, received: true, responsibleId: admin.userId }, cash.token), 'INVALID_INPUT', 400);
    await error(await fetch(`${base}/sales/${sale.id}/cash-payment`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: '{}' }), 'UNAUTHENTICATED', 401);
    await error(await fetch(`${base}/sales/${sale.id}/cash-payment`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `sgci_session=${cash.token}` }, body: '{}' }), 'FORBIDDEN', 403);
    assert.equal((await receive(pending, cash.token)).state, 'CONFIRMADA');
  });
  await t.test('cuenta desactivada no inicia nuevas acciones; un hecho ya aceptado puede consolidarse sin otra declaración', async () => {
    const { sale } = await draft(10, disabled.token); const pending = await start(sale, disabled.token);
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [disabled.principal.userId, sale.id, pending.payment!.id]);
    await owner.query('UPDATE sgci.users SET active=false WHERE id=$1', [disabled.principal.userId]);
    await error(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: pending.payment!.id, received: true }, disabled.token), 'UNAUTHENTICATED', 401);
    await assert.rejects(pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [disabled.principal.userId, sale.id, pending.payment!.id]), { code: 'P2003' });
    await pool.query('SELECT sgci.consolidate_cash_sale($1,$2)', [disabled.principal.userId, sale.id]);
    assert.equal((await owner.query('SELECT state FROM sgci.sales WHERE id=$1', [sale.id])).rows[0].state, 'CONFIRMADA');
  });
  await t.test('importe cobrado conserva exactitud más allá de Number seguro y la historia no puede reescribirse', async () => {
    const p = await product(2, '9007199254740993.01'); const sale = await create([{ productId: p, quantity: 2 }]);
    const confirmed = await receive(await start(sale)); assert.equal(confirmed.payment!.amount, '18014398509481986.02');
    for (const sql of ['UPDATE sgci.payments SET amount=1', 'DELETE FROM sgci.payments', 'INSERT INTO sgci.payments(sale_id) VALUES(NULL)',
      'UPDATE sgci.sales SET state=\'PENDIENTE\'', 'TRUNCATE sgci.payments']) await assert.rejects(pool.query(sql), { code: '42501' });
    await assert.rejects(owner.query('UPDATE sgci.payments SET amount=1 WHERE sale_id=$1', [sale.id]), { code: 'P2102' });
    await assert.rejects(owner.query('DELETE FROM sgci.payments WHERE sale_id=$1', [sale.id]), { code: 'P2102' });
    await assert.rejects(owner.query("UPDATE sgci.sales SET state='PENDIENTE',confirmed_at=NULL,fiscal_obligation=NULL WHERE id=$1", [sale.id]), { code: 'P2102' });
    await assert.rejects(owner.query('DELETE FROM sgci.stock_movements WHERE sale_id=$1', [sale.id]), { code: 'P0001' });
  });
  const cancellation = (s: Sale) => ({ revisionId: s.revisionId, paymentId: s.payment?.id ?? null, confirmed: true, noCashReceived: true });
  const cancel = (s: Sale, session = token) => call(`/sales/${s.id}/cancel`, cancellation(s), session);
  const resolve = (s: Sale, session = token) => call(`/sales/${s.id}/resolve`, { paymentId: s.payment?.id, confirmed: true }, session);
  const blockedSale = async (session = token) => {
    const { p, sale } = await draft(1, session); const pending = await start(sale, session);
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [p]);
    return { p, sale: await receive(pending, session) };
  };
  await t.test('cierre propio sin cobro: confirmación explícita, repetición, historia y venta nueva', async () => {
    const { p, sale } = await draft(10, cash.token);
    for (const body of [{ ...cancellation(sale), confirmed: false }, { ...cancellation(sale), noCashReceived: false },
      { ...cancellation(sale), actorId: admin.userId }]) await error(await call(`/sales/${sale.id}/cancel`, body, cash.token), 'INVALID_INPUT', 400);
    assert.equal((await get(sale, cash.token)).state, 'PENDIENTE');
    const closed = await result(await cancel(sale, cash.token)); assert.equal(closed.state, 'CANCELADA');
    assert.equal(closed.resolution?.responsible.id, cash.principal.userId); assert.equal(closed.resolution?.noCashReceived, true);
    assert.equal(closed.payment, null); assert.equal(closed.confirmedAt, null); assert.equal(closed.fiscalObligation, null);
    assert.deepEqual(await result(await cancel(sale, cash.token)), closed); assert.deepEqual(closed.items, sale.items);
    assert.equal((await balance(p)).stock, 10); assert.deepEqual(await moves(sale), []);
    await error(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }, cash.token), 'PAYMENT_CONFLICT');
    await error(await call(`/sales/${sale.id}/preparation`, { expectedRevisionId: sale.revisionId, items: [{ productId: p, quantity: 2 }] }, cash.token), 'PAYMENT_CONFLICT');
    assert.notEqual((await create([{ productId: p, quantity: 1 }], cash.token)).id, sale.id);
    await assert.rejects(owner.query('UPDATE sgci.sales SET resolved_username=$2 WHERE id=$1', [sale.id, 'Alterado']), { code: 'P2102' });
  });
  await t.test('efectivo pendiente: declaración de no recepción cancela el mismo pago sin borrar ni restituir', async () => {
    const { p, sale } = await draft(); const pending = await start(sale);
    await error(await cancel(sale), 'SALE_CHANGED'); // Payment started after the review: stale close cannot silently apply.
    const closed = await result(await cancel(pending)); assert.equal(closed.payment!.state, 'CANCELADO');
    assert.equal(closed.payment!.id, pending.payment!.id); assert.equal(closed.payment!.receivedAt, null);
    assert.equal(closed.fixedAt, pending.fixedAt); assert.deepEqual(closed.items, pending.items);
    await error(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: pending.payment!.id, received: true }), 'PAYMENT_CONFLICT');
    assert.deepEqual(await result(await cancel(pending)), closed); assert.equal((await balance(p)).stock, 10); assert.deepEqual(await moves(sale), []);
  });
  await t.test('rechazo y cancelación definitivos acreditados permiten cierre; no habilitan reemplazo', async () => {
    // Controlled stored outcomes; no external provider is being exercised or claimed.
    for (const state of ['RECHAZADO', 'CANCELADO']) {
      const { sale } = await draft(); const pending = await start(sale);
      await owner.query('UPDATE sgci.payments SET state=$2 WHERE sale_id=$1', [sale.id, state]);
      const closed = await result(await cancel(pending)); assert.equal(closed.state, 'CANCELADA'); assert.equal(closed.payment!.state, state);
      await error(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }), 'PAYMENT_CONFLICT');
    }
  });
  await t.test('revisión cambiada y ausencia de certeza impiden cancelar sin efectos', async () => {
    const { p, sale } = await draft();
    await result(await call(`/sales/${sale.id}/preparation`, { expectedRevisionId: sale.revisionId, items: [{ productId: p, quantity: 2 }] }));
    await error(await cancel(sale), 'SALE_CHANGED');
    const pending = await start(await get(sale));
    for (const noCashReceived of [false, null, 'true']) await error(await call(`/sales/${sale.id}/cancel`, { ...cancellation(pending), noCashReceived }), 'INVALID_INPUT', 400);
    assert.equal((await get(sale)).state, 'PENDIENTE'); assert.deepEqual(await moves(sale), []);
  });
  await t.test('pago aprobado y venta confirmada no admiten cancelación ordinaria', async () => {
    const { sale } = await blockedSale(); await error(await cancel(sale), 'PAYMENT_CONFLICT');
    const pending = await start((await draft()).sale);
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [admin.userId, pending.id, pending.payment!.id]);
    await error(await cancel(pending), 'PAYMENT_CONFLICT'); // Also covers the durable receipt before consolidation.
    const confirmed = await receive(pending); await error(await cancel(confirmed), 'PAYMENT_CONFLICT');
  });
  await t.test('solo Administrador confirma excepción; revalida stock/actividad y conserva detalle y originador', async () => {
    const { p, sale } = await blockedSale(cash.token);
    await error(await resolve(sale, cash.token), 'FORBIDDEN', 403); await error(await resolve(sale), 'SALE_UNAVAILABLE');
    assert.deepEqual((await get(sale)).consolidation, sale.consolidation); assert.deepEqual(await moves(sale), []);
    await owner.query("UPDATE sgci.products SET stock=2,active=false,price=999,name='Posterior' WHERE id=$1", [p]);
    await error(await resolve(sale), 'SALE_UNAVAILABLE'); assert.equal((await get(sale)).resolution, null);
    await owner.query('UPDATE sgci.products SET active=true WHERE id=$1', [p]);
    const confirmed = await result(await resolve(sale)); assert.equal(confirmed.state, 'CONFIRMADA');
    assert.deepEqual(confirmed.responsible, sale.responsible); assert.deepEqual(confirmed.items, sale.items); assert.deepEqual(confirmed.payment, sale.payment);
    assert.equal(confirmed.resolution?.responsible.id, admin.userId); assert.equal(confirmed.resolution?.previousBlocker, 'INSUFFICIENT_STOCK');
    assert.equal(confirmed.resolution?.previousBlockedAt?.toISOString?.() ?? confirmed.resolution?.previousBlockedAt, sale.consolidation.blockedAt);
    assert.equal((await moves(sale))[0].responsible_id, admin.userId); assert.equal((await moves(sale))[0].username, admin.username);
    assert.equal((await balance(p)).stock, 1);
    assert.deepEqual(await result(await resolve(sale)), confirmed); assert.equal((await moves(sale)).length, 1);
  });
  await t.test('cajero desactivado: Administrador cancela sin cobro o efectivo no recibido, sin reasignar la operación', async () => {
    const id = randomUUID(); const username = `caja.${id.slice(0, 8)}`;
    await owner.query('INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,$2,$2,$3)', [id, username, hash]);
    const user = await auth.login(username, password, '192.0.2.30', 'WEB');
    const a = (await draft(10, user.token)).sale; const b = await start((await draft(10, user.token)).sale, user.token);
    const c = await blockedSale(user.token);
    await error(await cancel(a), 'FORBIDDEN', 403);
    await owner.query('UPDATE sgci.users SET active=false WHERE id=$1', [id]);
    await error(await cancel(a, user.token), 'UNAUTHENTICATED', 401);
    for (const s of [a, b]) {
      assert.equal((await get(s)).actions.cancel, true);
      const closed = await result(await cancel(s)); assert.equal(closed.responsible.id, id); assert.equal(closed.resolution?.responsible.id, admin.userId);
    }
    await error(await cancel(c.sale), 'PAYMENT_CONFLICT');
    await owner.query('UPDATE sgci.products SET stock=1 WHERE id=$1', [c.p]);
    assert.equal((await result(await resolve(c.sale))).responsible.id, id);
  });
  await t.test('autorización por cuenta/canal, origen, confirmación e identidad persistida', async () => {
    const { sale } = await draft(10, cash.token); const pending = await start(sale, cash.token);
    for (const session of [token, other.token]) await error(await cancel(pending, session), 'FORBIDDEN', 403);
    for (const mobile of mobiles) for (const action of ['cancel', 'resolve']) {
      await error(await call(`/sales/${sale.id}/${action}`, action === 'cancel' ? cancellation(pending) : { paymentId: pending.payment!.id, confirmed: true }, mobile.token, true), 'FORBIDDEN', 403);
    }
    await error(await call(`/sales/${sale.id}/resolve`, { paymentId: pending.payment!.id, confirmed: false }), 'INVALID_INPUT', 400);
    await error(await resolve(pending), 'CASH_NOT_RECEIVED');
    for (const headers of [{ Origin: origin }, { Cookie: `sgci_session=${token}` }]) {
      const response = await fetch(`${base}/sales/${sale.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(cancellation(pending)) });
      assert.ok([401,403].includes(response.status));
    }
    await assert.rejects(pool.query('SELECT sgci.complete_cash_sale($1,$2,true)', [admin.userId, sale.id]), { code: '42501' });
    await assert.rejects(pool.query('SELECT sgci.resolve_cash_sale($1,$2,$3)', [cash.principal.userId, sale.id, pending.payment!.id]), { code: 'P2003' });
    assert.equal((await get(sale, cash.token)).state, 'PENDIENTE');
  });
  await t.test('cancelación concurrente con recepción: un solo resultado compatible y sin stock indebido', async () => {
    for (let n = 0; n < 6; n++) {
      const { p, sale } = await draft(); const pending = await start(sale);
      const responses = await Promise.all([cancel(pending), call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: pending.payment!.id, received: true })]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200,409]);
      const final = await get(sale); const closed = final.state === 'CANCELADA';
      assert.ok(closed || final.state === 'CONFIRMADA'); assert.equal(final.payment!.state, closed ? 'CANCELADO' : 'APROBADO');
      assert.equal((await balance(p)).stock, closed ? 10 : 9); assert.equal((await moves(sale)).length, closed ? 0 : 1);
    }
  });
  await t.test('confirmaciones administrativas concurrentes y recuperación normal no duplican efectos', async () => {
    const { p, sale } = await blockedSale(); await owner.query('UPDATE sgci.products SET stock=1 WHERE id=$1', [p]);
    const responses = await Promise.all([resolve(sale), resolve(sale), call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: sale.payment!.id, received: true })]);
    assert.ok(responses.every(r => r.status === 200));
    const final = await get(sale); assert.equal(final.state, 'CONFIRMADA'); assert.equal((await moves(sale)).length, 1); assert.equal((await balance(p)).stock, 0);
    assert.deepEqual(await result(await resolve(sale)), final);
  });
  await t.test('fallo durante resolución revierte stock y cierre completos conservando aprobación e impedimento', async () => {
    const { p, sale } = await blockedSale(); await owner.query('UPDATE sgci.products SET stock=1 WHERE id=$1', [p]);
    await owner.query("CREATE FUNCTION sgci.fail_resolution_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Fallo inducido'; END $$");
    await owner.query('CREATE TRIGGER fail_resolution_test BEFORE INSERT ON sgci.stock_movements FOR EACH ROW EXECUTE FUNCTION sgci.fail_resolution_test()');
    try { await error(await resolve(sale), 'SALE_UNAVAILABLE'); }
    finally { await owner.query('DROP TRIGGER fail_resolution_test ON sgci.stock_movements'); await owner.query('DROP FUNCTION sgci.fail_resolution_test()'); }
    assert.deepEqual(await get(sale), sale); assert.equal((await balance(p)).stock, 1); assert.deepEqual(await moves(sale), []);
    assert.equal((await result(await resolve(sale))).state, 'CONFIRMADA');
  });
  assert.deepEqual(diagnostics, []);
});
