import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { PoolClient } from 'pg';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { hashPassword } from '../../src/auth/password.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { businessDate } from '../../src/shared/dates.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import type { SaleService } from '../../src/sales/service.ts';

type Sale = Awaited<ReturnType<SaleService['get']>>;
const origin = 'http://localhost:5173';
const password = 'Frase exclusiva de pruebas de devoluciones';
const recordSql = 'SELECT sgci.record_refund($1,$2,$3,$4,$5,$6,true,$7,$8)';

test('devoluciones externas, integridad e intercalaciones reales en PostgreSQL', { timeout: 120000 }, async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const names = (await readdir(new URL('../../migrations/', import.meta.url))).filter(name => name.endsWith('.sql') && name < '0010');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-t25-'));
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(owner, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(owner, 'admin.refund', 'Administrador original', password);
  const adminId = (await owner.query("SELECT id FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].id as string;
  const hash = await hashPassword(password);
  const cashierId = randomUUID();
  await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,'caja.refund','Cajero original',$2)", [cashierId, hash]);
  const setup = async (state = 'paid', actor: string = cashierId, amount = '1234.56') => {
    const id = randomUUID(); const product = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Original','Historia',$2,0,3)", [product,amount]);
    const revision = (await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) revision', [actor,id,JSON.stringify([{ productId: product,quantity: 1 }])])).rows[0].revision as string;
    if (state !== 'prepared') await owner.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor,id,revision]);
    const payment = (await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [id])).rows[0]?.id as string | undefined;
    if (['paid','confirmed','blocked'].includes(state)) await owner.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor,id,payment]);
    if (state === 'blocked') await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [product]);
    if (['confirmed','blocked'].includes(state)) await owner.query('SELECT sgci.consolidate_cash_sale($1,$2)', [actor,id]);
    if (state === 'cancelled') await owner.query('SELECT sgci.cancel_sale($1,$2,$3,$4,true)', [actor,id,revision,payment]);
    return { id, product, payment, revision, actor, amount };
  };
  const snapshot = async (refunds = false) => {
    const rows: Record<string, unknown> = {};
    for (const table of ['sales','payments','sale_revisions','sale_lines','products','stock_movements', ...(refunds ? ['refunds'] : [])]) {
      rows[table] = (await owner.query(`SELECT to_jsonb(t) - 'resolution_refund_id' data FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows.map(row => table === 'products'
        ? { data: { barcode: null, barcode_version: 0, ...row.data } } : table === 'payments' ? { value: { provider: null, channel: null, instrument: null, ...row.value } } : table === 'sales' ? { data: { consolidation_validation: null, ...row.data } } : row);
    }
    return rows;
  };
  await t.test('actualiza desde 0009 con ventas/pagos/historia existentes sin fabricar regularizaciones', async () => {
    for (const state of ['prepared','started','confirmed','blocked','cancelled']) await setup(state);
    const before = await snapshot();
    assert.deepEqual(await applyMigrations(owner), ['0010_external_refunds.sql', '0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.refunds')).rows[0].count, '0');
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.schema_migrations,sgci.products,sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds,sgci.external_orders,sgci.external_dispatch,sgci.external_occupancy,sgci.external_incidents,sgci.external_poll_schedule TO "${appUser}"`);
  await owner.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  await owner.query(`GRANT EXECUTE ON FUNCTION sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text),
    sgci.cancel_refunded_sale(uuid,uuid,uuid,uuid,uuid,boolean),sgci.resolve_cash_sale(uuid,uuid,uuid),sgci.receive_cash_payment(uuid,uuid,uuid,boolean),sgci.consolidate_cash_sale(uuid,uuid),
    sgci.record_cash_consolidation_failure(uuid,uuid,uuid),sgci.cancel_sale(uuid,uuid,uuid,uuid,boolean) TO "${appUser}"`);
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const admin = await auth.login('admin.refund', password, '192.0.2.1', 'WEB');
  const cashier = await auth.login('caja.refund', password, '192.0.2.2', 'WEB');
  const mobileAdmin = await auth.login('admin.refund', password, '192.0.2.3', 'MOBILE');
  const mobileCashier = await auth.login('caja.refund', password, '192.0.2.4', 'MOBILE');
  const routes = createAuthRoutes(auth); routes.use(createSaleRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, body?: unknown, session = admin, requestOrigin: string | null = origin) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json',
      ...(requestOrigin === null ? {} : { Origin: requestOrigin }),
      ...(session.principal.channel === 'MOBILE' ? { Authorization: `Bearer ${session.token}` } : { Cookie: `sgci_session=${session.token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = async (response: Response): Promise<Sale> => {
    assert.equal(response.status, 200, await response.clone().text()); return (await response.json()).sale as Sale;
  };
  const error = async (response: Response, status: number, code: string) => {
    assert.equal(response.status, status, await response.clone().text()); assert.equal((await response.json()).error.code, code);
  };
  const body = (sale: Awaited<ReturnType<typeof setup>>) => ({ paymentId: sale.payment, amount: sale.amount,
    refundedOn: businessDate(new Date()), reason: 'Dinero devuelto por medio de origen', returned: true,
    receiptReference: null as string | null, missingReceiptReason: null as string | null });
  const args = (sale: Awaited<ReturnType<typeof setup>>) => {
    const data = body(sale); return [adminId,sale.id,data.paymentId,data.amount,data.refundedOn,data.reason,data.receiptReference,data.missingReceiptReason];
  };
  const get = async (id: string) => result(await call(`/sales/${id}`));
  const movements = async (id: string) => (await owner.query('SELECT count(*) FROM sgci.stock_movements WHERE sale_id=$1', [id])).rows[0].count;

  await t.test('registra total en pendiente ajena y propia: conserva pago, venta, stock, historia y declaración', async () => {
    for (const actor of [cashierId,adminId]) {
      const sale = await setup('paid', actor, '9007199254740993.99'); const before = await snapshot();
      const actual = await result(await call(`/sales/${sale.id}/refund`, body(sale)));
      assert.deepEqual(await snapshot(), before);
      assert.equal(actual.state, 'PENDIENTE'); assert.equal(actual.payment!.state, 'APROBADO');
      assert.equal(actual.actions.confirm, false); assert.equal(actual.actions.cancel, false);
      assert.equal(actual.refund!.amount, sale.amount); assert.equal(actual.refund!.paymentId, sale.payment);
      assert.equal(actual.refund!.refundedOn, body(sale).refundedOn); assert.equal(actual.refund!.method, 'EFECTIVO');
      assert.equal(actual.refund!.responsible.id, adminId); assert.equal(actual.refund!.returned, true);
      assert.ok(actual.refund!.registeredAt); assert.equal(actual.responsible.id, actor);
    }
  });
  await t.test('devolución de confirmada conserva confirmación, obligación fiscal y único movimiento', async () => {
    const sale = await setup('confirmed'); const before = await snapshot();
    const actual = await result(await call(`/sales/${sale.id}/refund`, { ...body(sale), refundedOn: '2024-02-29', receiptReference: 'Constancia interna 25' }));
    assert.equal(actual.state, 'CONFIRMADA'); assert.equal(actual.fiscalObligation, 'PENDIENTE'); assert.equal(actual.invoice, null);
    assert.equal(actual.refund!.receiptReference, 'Constancia interna 25');
    assert.equal(actual.refund!.refundedOn, '2024-02-29'); // External date is not the time SGCI recorded the declaration.
    assert.deepEqual(await snapshot(), before); assert.equal(await movements(sale.id), '1');
  });
  await t.test('impedimento y pago aprobados se preservan; devolución impide resolver aunque se reponga stock', async () => {
    const sale = await setup('blocked'); const prior = await get(sale.id);
    await result(await call(`/sales/${sale.id}/refund`, body(sale)));
    await owner.query('UPDATE sgci.products SET stock=10,active=true WHERE id=$1', [sale.product]);
    const before = await snapshot(true);
    await error(await call(`/sales/${sale.id}/resolve`, { paymentId: sale.payment, confirmed: true }), 409, 'SALE_REFUNDED');
    const received = await result(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: sale.payment, received: true }, cashier));
    assert.equal(received.state, 'PENDIENTE'); assert.deepEqual(received.consolidation, prior.consolidation);
    await error(await call(`/sales/${sale.id}/cancel`, { revisionId: sale.revision, paymentId: sale.payment, confirmed: true, noCashReceived: true }, cashier), 409, 'PAYMENT_CONFLICT');
    assert.deepEqual(await snapshot(true), before); assert.equal(await movements(sale.id), '0');
  });
  await t.test('rechaza intención, datos incompletos, fechas imposibles/futuras, parciales y referencias ajenas', async () => {
    const sale = await setup(); const before = await snapshot(true); const valid = body(sale);
    for (const input of [{ ...valid, returned: false }, { ...valid, returned: 'true' }, { ...valid, reason: '' },
      { ...valid, amount: '1.001' }, { ...valid, refundedOn: '2026-02-30' }, { ...valid, refundedOn: '9999-12-31' },
      { ...valid, responsibleId: adminId },
      { ...valid, missingReceiptReason: 'No hay comprobante en efectivo' }]) await error(await call(`/sales/${sale.id}/refund`, input), 400, 'INVALID_INPUT');
    for (const key of Object.keys(valid)) {
      const missing: Record<string, unknown> = { ...valid }; delete missing[key];
      await error(await call(`/sales/${sale.id}/refund`, missing), 400, 'INVALID_INPUT');
    }
    for (const amount of ['0.01','1234.57']) await error(await call(`/sales/${sale.id}/refund`, { ...valid, amount }), 409, 'PAYMENT_CONFLICT');
    await error(await call(`/sales/${sale.id}/refund`, { ...valid, paymentId: randomUUID() }), 409, 'SALE_CHANGED');
    assert.deepEqual(await snapshot(true), before);
    for (const state of ['prepared','started','cancelled']) {
      const unpaid = await setup(state);
      const response = await call(`/sales/${unpaid.id}/refund`, { ...body(unpaid), paymentId: unpaid.payment ?? randomUUID() });
      await error(response, 409, state === 'prepared' ? 'SALE_CHANGED' : 'PAYMENT_CONFLICT');
    }
  });
  await t.test('deniega Cajero, ambos Mobile, falta de sesión/origen y origen ajeno sin efectos', async () => {
    const sale = await setup(); const before = await snapshot(true);
    for (const session of [cashier,mobileAdmin,mobileCashier]) await error(await call(`/sales/${sale.id}/refund`, body(sale), session), 403, 'FORBIDDEN');
    for (const requestOrigin of [null,'https://otro.example']) await error(await call(`/sales/${sale.id}/refund`, body(sale), admin, requestOrigin), 403, 'FORBIDDEN');
    await error(await fetch(base + `/sales/${sale.id}/refund`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body(sale)) }), 401, 'UNAUTHENTICATED');
    assert.deepEqual(await snapshot(true), before);
  });
  await t.test('repetición y duplicados concurrentes conservan un registro; otros datos no lo sustituyen', async () => {
    const sale = await setup();
    const responses = await Promise.all([1,2,3].map(() => call(`/sales/${sale.id}/refund`, body(sale))));
    const actual = await Promise.all(responses.map(result));
    assert.deepEqual(actual[0]!.refund, actual[1]!.refund); assert.deepEqual(actual[0]!.refund, actual[2]!.refund);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.refunds WHERE sale_id=$1', [sale.id])).rows[0].count, '1');
    for (const change of [{ reason: 'Otro motivo' },{ amount: '1.00' },{ receiptReference: 'Otra constancia' }]) {
      await error(await call(`/sales/${sale.id}/refund`, { ...body(sale), ...change }), 409, 'REFUND_CONFLICT');
    }
    assert.deepEqual((await get(sale.id)).refund, actual[0]!.refund);
  });
  await t.test('historia de regularización inmutable y sin permisos directos de escritura para HTTP', async () => {
    const sale = await setup(); await result(await call(`/sales/${sale.id}/refund`, body(sale)));
    for (const sql of ['UPDATE sgci.refunds SET amount=1', 'DELETE FROM sgci.refunds', 'TRUNCATE sgci.refunds', 'INSERT INTO sgci.refunds(sale_id) VALUES(NULL)']) {
      await assert.rejects(pool.query(sql), { code: '42501' });
    }
    for (const sql of ['UPDATE sgci.refunds SET reason=reason WHERE sale_id=$1','DELETE FROM sgci.refunds WHERE sale_id=$1']) {
      await assert.rejects(owner.query(sql, [sale.id]), { code: 'P2201' });
    }
    await assert.rejects(pool.query('SELECT sgci.complete_cash_sale($1,$2,true)', [adminId,sale.id]), { code: '42501' });
    await assert.rejects(owner.query(recordSql, [cashierId,...args(sale).slice(1)]), { code: 'P2003' });
    await assert.rejects(owner.query("UPDATE sgci.sales SET state='CONFIRMADA',confirmed_at=clock_timestamp(),fiscal_obligation='PENDIENTE' WHERE id=$1", [sale.id]), { code: 'P2202' });
    await assert.rejects(owner.query("UPDATE sgci.payments SET state='RECHAZADO',received_at=NULL WHERE id=$1", [sale.payment]), { code: 'P2102' });
  });
  await t.test('fallo inducido en inserción revierte registro completo y permite reintento explícito', async () => {
    const sale = await setup(); const before = await snapshot(true);
    await owner.query("CREATE FUNCTION sgci.reject_refund_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled failure'; END $$");
    await owner.query('CREATE TRIGGER reject_refund_test AFTER INSERT ON sgci.refunds FOR EACH ROW EXECUTE FUNCTION sgci.reject_refund_test()');
    try { await error(await call(`/sales/${sale.id}/refund`, body(sale)), 500, 'INTERNAL_ERROR'); }
    finally { await owner.query('DROP TRIGGER reject_refund_test ON sgci.refunds'); await owner.query('DROP FUNCTION sgci.reject_refund_test()'); }
    assert.deepEqual(await snapshot(true), before); assert.equal(diagnostics.length, 1);
    await result(await call(`/sales/${sale.id}/refund`, body(sale)));
  });
  const waitBlocked = async (client: PoolClient) => {
    const pid = (await client.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    return async () => {
      for (let n = 0; n < 100; n++) {
        if ((await owner.query('SELECT cardinality(pg_blocking_pids($1)) n', [pid])).rows[0].n > 0) return;
        await setTimeout(20);
      }
      assert.fail('La escritura competidora no esperó el bloqueo real');
    };
  };
  for (const first of ['refund','confirmation']) for (const administrative of [false,true]) {
    await t.test(`carrera real: ${first} persiste primero; confirmación ${administrative ? 'administrativa' : 'normal'}`, async () => {
      const sale = await setup(); const a = await pool.connect(); const b = await pool.connect();
      const confirmSql = administrative ? 'SELECT sgci.resolve_cash_sale($1,$2,$3)' : 'SELECT sgci.consolidate_cash_sale($1,$2)';
      const confirmArgs = administrative ? [adminId,sale.id,sale.payment] : [cashierId,sale.id];
      try {
        const blocked = await waitBlocked(b); await a.query('BEGIN');
        await a.query(first === 'refund' ? recordSql : confirmSql, first === 'refund' ? args(sale) : confirmArgs);
        const pending = b.query(first === 'refund' ? confirmSql : recordSql, first === 'refund' ? confirmArgs : args(sale))
          .then(() => null, (error: { code: string }) => error.code);
        await blocked();
        const beforeCommit = await get(sale.id); assert.equal(beforeCommit.refund, null); assert.equal(beforeCommit.state, 'PENDIENTE');
        await a.query('COMMIT');
        assert.equal(await pending, first === 'refund' && administrative ? 'P2202' : null);
        const actual = await get(sale.id); assert.ok(actual.refund); assert.equal(actual.payment!.state, 'APROBADO');
        assert.equal(actual.state, first === 'refund' ? 'PENDIENTE' : 'CONFIRMADA');
        assert.equal(await movements(sale.id), first === 'refund' ? '0' : '1');
      } finally { await a.query('ROLLBACK'); a.release(); b.release(); }
    });
  }
  await t.test('snapshot REPEATABLE READ anterior a la devolución no permite confirmar después de ella', async () => {
    const sale = await setup(); const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query('SELECT id FROM sgci.sales WHERE id=$1', [sale.id]);
      await result(await call(`/sales/${sale.id}/refund`, body(sale)));
      await assert.rejects(client.query('SELECT sgci.resolve_cash_sale($1,$2,$3)', [adminId,sale.id,sale.payment]), { code: '40001' });
    } finally { await client.query('ROLLBACK'); client.release(); }
    assert.equal((await get(sale.id)).state, 'PENDIENTE'); assert.equal(await movements(sale.id), '0');
  });
  await t.test('evidencia MP/POS: restricciones sintéticas exigen constancia o justificación; no habilitan pagos externos', async () => {
    // LIKE copies the exact constraints, without foreign keys/triggers or any fabricated provider operation.
    const probe = await owner.connect();
    await probe.query('CREATE TEMP TABLE refund_evidence_probe (LIKE sgci.refunds INCLUDING CONSTRAINTS)');
    try {
      for (const method of ['MERCADO_PAGO','POS']) for (const [reference,missing,valid] of [
        ['ref-prueba',null,true], [null,'El proveedor no entregó constancia',true], [null,null,false], ['ref-prueba','Ausente',false], ['',null,false], [null,' ',false],
      ] as const) {
        const insert = () => probe.query(`INSERT INTO refund_evidence_probe(id,sale_id,payment_id,method,amount,currency,refunded_on,reason,
          responsible_id,username,display_name,registered_at,returned,receipt_reference,missing_receipt_reason)
          VALUES($1,$2,$3,$4,1,'ARS',CURRENT_DATE,'Prueba sintética',$5,'admin','Admin',clock_timestamp(),true,$6,$7)`,
        [randomUUID(),randomUUID(),randomUUID(),method,adminId,reference,missing]);
        if (valid) await insert(); else await assert.rejects(insert(), { code: '23514' });
      }
      assert.match((await probe.query("SELECT pg_get_constraintdef(oid) definition FROM pg_constraint WHERE conrelid='sgci.payments'::regclass AND conname='payments_origin'")).rows[0].definition, /MERCADO_PAGO/);
    } finally { await probe.query('DROP TABLE refund_evidence_probe'); probe.release(); }
  });
  await t.test('ambos roles/canales leen mismo registro histórico sin efectos ni privilegios de gestión', async () => {
    const sale = await setup(); const recorded = await result(await call(`/sales/${sale.id}/refund`, body(sale)));
    await owner.query("UPDATE sgci.users SET display_name='Nombre actualizado' WHERE id=$1", [cashierId]);
    await owner.query("UPDATE sgci.products SET name='Producto actualizado',price=50,active=false WHERE id=$1", [sale.product]);
    const before = await snapshot(true);
    await owner.query(`REVOKE EXECUTE ON FUNCTION sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text) FROM "${appUser}"`);
    try {
      for (const session of [admin,cashier,mobileAdmin,mobileCashier]) {
        const detail = await result(await call(`/sales/${sale.id}`, undefined, session));
        assert.deepEqual(detail.refund, recorded.refund); assert.equal(detail.responsible.displayName, 'Cajero original'); assert.equal(detail.items[0]!.name, 'Original'); assert.equal(detail.actions.confirm, false);
        const response = await call(`/sales?from=${body(sale).refundedOn}&through=${body(sale).refundedOn}`, undefined, session);
        assert.equal(response.status, 200); const list = (await response.json()).sales as Sale[];
        assert.deepEqual(list.find(row => row.id === sale.id)!.refund, recorded.refund);
      }
    } finally { await owner.query(`GRANT EXECUTE ON FUNCTION sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text) TO "${appUser}"`); }
    assert.deepEqual(await snapshot(true), before); assert.equal(diagnostics.length, 1);
  });
  const closeBody = (sale: Sale) => ({ revisionId: sale.revisionId, paymentId: sale.payment!.id, refundId: sale.refund!.id, confirmed: true });
  const closeSql = 'SELECT sgci.cancel_refunded_sale($1,$2,$3,$4,$5,true)';
  const closeArgs = (sale: Sale) => [adminId,sale.id,sale.revisionId,sale.payment!.id,sale.refund!.id];
  const refunded = async (state = 'blocked', actor: string = cashierId) => {
    const sale = await setup(state, actor); return result(await call(`/sales/${sale.id}/refund`, body(sale)));
  };
  await t.test('cierre separado de pendiente devuelta conserva pago, devolución, detalle, impedimento y stock', async () => {
    const before = await refunded(); assert.equal(before.state, 'PENDIENTE'); assert.equal(before.resolution, null);
    assert.equal(before.actions.recordRefund, false); assert.equal(before.actions.cancelRefunded, true);
    const history = await snapshot(true);
    const closed = await result(await call(`/sales/${before.id}/cancel-refunded`, closeBody(before)));
    assert.equal(closed.state, 'CANCELADA'); assert.equal(closed.confirmedAt, null); assert.equal(closed.fiscalObligation, null);
    assert.deepEqual(closed.payment, before.payment); assert.deepEqual(closed.refund, before.refund);
    assert.deepEqual(closed.items, before.items); assert.deepEqual(closed.responsible, before.responsible);
    assert.equal(closed.resolution!.refundId, before.refund!.id); assert.equal(closed.resolution!.noCashReceived, false);
    assert.equal(closed.resolution!.responsible.id, adminId); assert.equal(closed.resolution!.previousBlocker, before.consolidation.reason);
    assert.equal(closed.resolution!.previousBlockedAt, before.consolidation.blockedAt); assert.equal(closed.consolidation.requiresAdministrator, false);
    const after = await snapshot(true); delete history.sales; delete after.sales; assert.deepEqual(after, history);
    assert.equal(await movements(before.id), '0'); assert.equal(closed.actions.cancelRefunded, false);
    assert.deepEqual(await get(before.id), closed);
    for (const session of [cashier,mobileAdmin,mobileCashier]) {
      const read = await result(await call(`/sales/${before.id}`, undefined, session));
      assert.deepEqual(read.resolution, closed.resolution); assert.deepEqual(read.refund, closed.refund);
      assert.equal(read.actions.cancelRefunded, false); assert.equal(read.actions.recordRefund, false);
    }
  });
  await t.test('solo Administrador Web: Cajero, ambos Mobile y origen indebido no pueden cerrar', async () => {
    const sale = await refunded(); const before = await snapshot(true);
    for (const session of [cashier,mobileAdmin,mobileCashier]) await error(await call(`/sales/${sale.id}/cancel-refunded`, closeBody(sale), session), 403, 'FORBIDDEN');
    for (const wrongOrigin of [null,'http://not-allowed.invalid']) await error(await call(`/sales/${sale.id}/cancel-refunded`, closeBody(sale), admin, wrongOrigin), 403, 'FORBIDDEN');
    await assert.rejects(pool.query(closeSql, [cashierId,...closeArgs(sale).slice(1)]), { code: 'P2003' });
    await assert.rejects(pool.query(closeSql, [randomUUID(),...closeArgs(sale).slice(1)]), { code: 'P2003' });
    await assert.rejects(pool.query("UPDATE sgci.sales SET state='CANCELADA' WHERE id=$1", [sale.id]), { code: '42501' });
    assert.deepEqual(await snapshot(true), before);
  });
  await t.test('declaración, referencias completas y estado vigente son obligatorios; confirmada nunca se cancela', async () => {
    const sale = await refunded(); const before = await snapshot(true); const valid = closeBody(sale);
    for (const input of [{ ...valid, confirmed: false }, { ...valid, confirmed: 'true' }, { ...valid, refundId: null },
      { ...valid, noCashReceived: true }, { ...valid, amount: '1.00' }]) await error(await call(`/sales/${sale.id}/cancel-refunded`, input), 400, 'INVALID_INPUT');
    for (const key of ['revisionId','paymentId','refundId']) await error(await call(`/sales/${sale.id}/cancel-refunded`, { ...valid, [key]: randomUUID() }), 409, 'SALE_CHANGED');
    assert.deepEqual(await snapshot(true), before);
    const confirmed = await refunded('confirmed'); const confirmedBefore = await snapshot(true);
    await error(await call(`/sales/${confirmed.id}/cancel-refunded`, closeBody(confirmed)), 409, 'PAYMENT_CONFLICT');
    assert.deepEqual(await snapshot(true), confirmedBefore); assert.equal((await get(confirmed.id)).state, 'CONFIRMADA');
    for (const state of ['prepared','started','paid','cancelled']) {
      const other = await setup(state); const initial = await get(other.id);
      await error(await call(`/sales/${other.id}/cancel-refunded`, { revisionId: other.revision, paymentId: other.payment ?? randomUUID(), refundId: sale.refund!.id, confirmed: true }), 409, 'SALE_CHANGED');
      assert.deepEqual(await get(other.id), initial);
    }
  });
  await t.test('dos cierres concurrentes devuelven el mismo cierre; repetir recepción, cancelación ordinaria o confirmación no lo reescribe', async () => {
    const sale = await refunded('paid', adminId);
    const responses = await Promise.all([1,2].map(() => call(`/sales/${sale.id}/cancel-refunded`, closeBody(sale))));
    const [first,second] = await Promise.all(responses.map(result)); assert.deepEqual(first, second);
    const before = await snapshot(true);
    await error(await call(`/sales/${sale.id}/cancel`, { revisionId: sale.revisionId, paymentId: sale.payment!.id, confirmed: true, noCashReceived: true }), 409, 'PAYMENT_CONFLICT');
    await error(await call(`/sales/${sale.id}/resolve`, { paymentId: sale.payment!.id, confirmed: true }), 409, 'PAYMENT_CONFLICT');
    assert.deepEqual(await result(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: sale.payment!.id, received: true })), first);
    assert.deepEqual(await snapshot(true), before); assert.deepEqual(await get(sale.id), first);
  });
  await t.test('fallo durante cierre revierte solo el intento y conserva devolución previa para consultar y reintentar', async () => {
    const sale = await refunded(); const before = await snapshot(true);
    await owner.query("CREATE FUNCTION sgci.fail_closure_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.resolution_refund_id IS NOT NULL THEN RAISE EXCEPTION 'Fallo inducido'; END IF; RETURN NEW; END $$");
    await owner.query('CREATE TRIGGER fail_closure_test AFTER UPDATE ON sgci.sales FOR EACH ROW EXECUTE FUNCTION sgci.fail_closure_test()');
    try {
      assert.equal((await call(`/sales/${sale.id}/cancel-refunded`, closeBody(sale))).status, 500);
      assert.deepEqual(await snapshot(true), before); assert.deepEqual(await get(sale.id), sale);
    } finally { await owner.query('DROP TRIGGER fail_closure_test ON sgci.sales'); await owner.query('DROP FUNCTION sgci.fail_closure_test()'); }
    const closed = await result(await call(`/sales/${sale.id}/cancel-refunded`, closeBody(sale)));
    assert.equal(closed.state, 'CANCELADA'); assert.deepEqual(closed.refund, sale.refund); assert.equal(await movements(sale.id), '0');
  });
  await t.test('cierre espera devolución sin confirmar y otro cierre espera el mismo bloqueo sin doble efecto', async () => {
    const original = await setup('paid'); const a = await pool.connect(); const b = await pool.connect();
    try {
      const blocked = await waitBlocked(b); await a.query('BEGIN'); await a.query(recordSql, args(original));
      const refundId = (await a.query('SELECT id FROM sgci.refunds WHERE sale_id=$1', [original.id])).rows[0].id;
      const values = [adminId,original.id,original.revision,original.payment,refundId];
      const pending = b.query(closeSql, values); await blocked();
      assert.equal((await get(original.id)).refund, null); await a.query('COMMIT'); await pending;
      const closed = await get(original.id); assert.equal(closed.state, 'CANCELADA');
      await a.query('BEGIN'); await a.query(closeSql, values);
      const repeated = b.query(closeSql, values); await blocked(); await a.query('COMMIT'); await repeated;
      assert.deepEqual(await get(original.id), closed); assert.equal(await movements(original.id), '0');
    } finally { await a.query('ROLLBACK'); a.release(); b.release(); }
  });

});
