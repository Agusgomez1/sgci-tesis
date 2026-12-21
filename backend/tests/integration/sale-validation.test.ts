import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { hashPassword } from '../../src/auth/password.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import type { SaleService } from '../../src/sales/service.ts';
import { parseSaleValidation } from '../../src/shared/sale-validation.ts';
import { parseSales } from '../../../mobile/src/sales.ts';

type Sale = Awaited<ReturnType<SaleService['create']>>;
const origin = 'http://localhost:5173';
const password = 'Frase exclusiva de diagnóstico T75 2026';

test('T75: validaciones originales, historia de pago, permisos y actualización de esquema', { timeout: 180000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-t75-'));
  const names = (await readdir(new URL('../../migrations/', import.meta.url))).filter(n => /^\d{4}_.*\.sql$/.test(n) && n < '0015');
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(owner, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(owner, 'admin.motivos', 'Administrador', password);
  const authConfig = readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin });
  const oldAuth = new AuthService(owner, authConfig);
  const admin = await oldAuth.login('admin.motivos', password, '192.0.2.1', 'WEB');
  const actor = admin.principal.userId;
  const product = async (stock = 10, active = true, price = '2.50') => {
    const id = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,active) VALUES($1::uuid,$1::text,'Nombre privado','Descripción original',$2,0,$3,$4)", [id, price, stock, active]);
    return id;
  };
  const snapshots = async () => Promise.all(['products', 'sales', 'sale_revisions', 'sale_lines', 'payments', 'refunds', 'stock_movements']
    .map(table => owner.query(`SELECT to_jsonb(t) value FROM sgci.${table} t ORDER BY ${table === 'sale_lines' ? 'revision_id,product_id' : 'id'}`)
      .then(r => r.rows.map(row => table === 'payments' ? { value: { provider: null, channel: null, instrument: null, ...row.value } } : table === 'sales' ? { value: { consolidation_validation: null, ...row.value } } : row))));

  await t.test('0014→0015 conserva sesión y ocho estados comerciales sin fabricar evidencia pasada', async () => {
    for (const state of ['prepared', 'started', 'approved', 'confirmed', 'stock', 'inactive', 'cancelled', 'refunded']) {
      const p = await product(); const id = randomUUID();
      const revision = (await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) id', [actor, id, JSON.stringify([{ productId: p, quantity: 2 }])])).rows[0].id;
      if (state === 'prepared') continue;
      await owner.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor, id, revision]);
      const payment = (await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [id])).rows[0].id;
      if (state === 'started') continue;
      if (state === 'cancelled') { await owner.query('SELECT sgci.cancel_sale($1,$2,$3,$4,true)', [actor, id, revision, payment]); continue; }
      await owner.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor, id, payment]);
      if (state === 'approved') continue;
      if (state === 'stock' || state === 'refunded') await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [p]);
      if (state === 'inactive') await owner.query('UPDATE sgci.products SET active=false WHERE id=$1', [p]);
      await owner.query('SELECT sgci.consolidate_cash_sale($1,$2)', [actor, id]);
      if (state === 'refunded') await owner.query("SELECT sgci.record_refund($1,$2,$3,5.00,'2026-11-23','Devolución previa',true,NULL,NULL)", [actor, id, payment]);
    }
    const before = await snapshots();
    assert.deepEqual(await applyMigrations(owner), ['0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await snapshots(), before);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.sales WHERE consolidation_validation IS NOT NULL')).rows[0].count, '0');
    assert.equal((await oldAuth.authenticate(admin.token, 'WEB')).userId, actor);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner);
  });
  await owner.query((await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', `"${appUser}"`));
  await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,'caja.motivos','Caja',$2)", [randomUUID(), await hashPassword(password)]);
  const auth = new AuthService(pool, authConfig);
  const cashier = await auth.login('caja.motivos', password, '192.0.2.2', 'WEB');
  const mobile = await auth.login('caja.motivos', password, '192.0.2.3', 'MOBILE');
  const server = createApp(createSaleRoutes(auth), () => undefined).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sales`;
  const call = (path: string, body?: unknown, token = admin.token, isMobile = false) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: origin,
      ...(isMobile ? { Authorization: `Bearer ${token}` } : { Cookie: `sgci_session=${token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const saleResult = async (response: Response, status = 200): Promise<Sale> => { assert.equal(response.status, status); return (await response.json()).sale; };
  const create = async (items: Array<{ productId: string; quantity: number }>, token = admin.token, id: string = randomUUID()) => saleResult(await call('', { id, items }, token), 201);
  const start = async (sale: Sale, token = admin.token) => saleResult(await call(`/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }, token));
  const receive = async (sale: Sale, token = admin.token) => saleResult(await call(`/${sale.id}/cash-payment/receive`, { paymentId: sale.payment!.id, received: true }, token));
  const get = async (sale: Sale, token = admin.token) => saleResult(await call(`/${sale.id}`, undefined, token));
  const validationError = async (response: Response, code = 'SALE_UNAVAILABLE', status = 409) => {
    assert.equal(response.status, status); const data = await response.json(); assert.equal(data.error.code, code);
    const validation = parseSaleValidation(data.error.validation); assert.ok(validation); return validation;
  };

  await t.test('varios motivos originales, producto inexistente y permisos sin pérdida ni efectos', async () => {
    const a = await product(0); const b = await product(2); const inactive = await product(0, false); const absent = randomUUID(); const good = await product();
    const items = [a, b, inactive, absent, good].map(productId => ({ productId, quantity: 3 }));
    const before = await snapshots();
    for (const [token, reason] of [[admin.token, 'PRODUCT_INACTIVE'], [cashier.token, 'PRODUCT_UNAVAILABLE']]) {
      const id = randomUUID(); const validation = await validationError(await call('', { id, items }, token));
      assert.equal(validation.phase, 'PREPARE'); assert.equal(validation.revisionId, null); assert.equal(validation.issues.length, 4);
      assert.deepEqual(validation.issues.find(i => 'productId' in i && i.productId === a), { reason: 'INSUFFICIENT_STOCK', productId: a, requested: 3, available: 0 });
      assert.deepEqual(validation.issues.find(i => 'productId' in i && i.productId === b), { reason: 'INSUFFICIENT_STOCK', productId: b, requested: 3, available: 2 });
      assert.deepEqual(validation.issues.find(i => 'productId' in i && i.productId === inactive), { reason, productId: inactive });
      assert.doesNotMatch(JSON.stringify(validation), /Nombre privado|Descripción original|SQL|password/);
      assert.equal((await call(`/${id}`, undefined, token)).status, 404);
    }
    assert.deepEqual(await snapshots(), before);
  });
  await t.test('101 problemas permanecen identificados incluyendo la última fila', async () => {
    const ids: string[] = [];
    for (let n = 0; n < 101; n++) ids.push(await product(0));
    const v = await validationError(await call('', { id: randomUUID(), items: ids.map(productId => ({ productId, quantity: 1 })) }));
    assert.equal(v.issues.length, 101); assert.deepEqual(v.issues.map(i => 'productId' in i ? i.productId : '').sort(), ids.sort());
  });
  await t.test('cantidad inválida y acumulación excesiva se rechazan con referencia segura', async () => {
    const p = await product();
    for (const quantity of [0, -1, 0.5, 2147483648, 'texto']) {
      const v = await validationError(await call('', { id: randomUUID(), items: [{ productId: p, quantity }] }), 'INVALID_INPUT', 400);
      assert.deepEqual(v.issues, [{ reason: 'INVALID_QUANTITY', productId: p }]);
    }
    const v = await validationError(await call('', { id: randomUUID(), items: [{ productId: p, quantity: 2147483647 }, { productId: p, quantity: 1 }] }), 'INVALID_INPUT', 400);
    assert.deepEqual(v.issues, [{ reason: 'INVALID_QUANTITY', productId: p }]);
  });
  await t.test('precios exactos y cambios de catálogo se distinguen antes de iniciar; guardar toma precio vigente', async () => {
    const p = await product(10, true, '9007199254740993.01'); const q = await product();
    const sale = await create([{ productId: p, quantity: 1 }, { productId: q, quantity: 1 }]);
    await owner.query("UPDATE sgci.products SET price='9007199254740993.02' WHERE id=$1", [p]);
    await owner.query("UPDATE sgci.products SET name='Nombre cambiado' WHERE id=$1", [q]);
    const v = await validationError(await call(`/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }), 'SALE_CHANGED');
    assert.equal(v.phase, 'COLLECTION'); assert.equal(v.revisionId, sale.revisionId);
    assert.deepEqual(v.issues.find(i => i.reason === 'PRICE_CHANGED'), { reason: 'PRICE_CHANGED', productId: p, previous: '9007199254740993.01', current: '9007199254740993.02' });
    assert.deepEqual(v.issues.find(i => i.reason === 'CATALOG_CHANGED'), { reason: 'CATALOG_CHANGED', productId: q });
    const unchanged = await get(sale); assert.equal(unchanged.fixedAt, null); assert.equal(unchanged.payment, null);
    const reviewed = await saleResult(await call(`/${sale.id}/review`, { expectedRevisionId: sale.revisionId }));
    assert.equal(reviewed.items.find(i => i.productId === p)?.unitPrice, '9007199254740993.02');
    const stale = await validationError(await call(`/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }), 'SALE_CHANGED');
    assert.deepEqual(stale.issues, [{ reason: 'REVISION_CHANGED' }]);
  });
  await t.test('replay de creación e inicio conservan identidad aunque cambie el catálogo', async () => {
    const p = await product(); const items = [{ productId: p, quantity: 1 }]; const sale = await create(items);
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [p]);
    assert.deepEqual(await create(items, admin.token, sale.id), sale);
    await owner.query('UPDATE sgci.products SET stock=10 WHERE id=$1', [p]);
    const pending = await start(sale);
    await owner.query('UPDATE sgci.products SET stock=0,active=false,price=3 WHERE id=$1', [p]);
    assert.deepEqual(await start(sale), pending);
  });
  await t.test('stock y precio simultáneos conservan ambos motivos y la precedencia del código existente', async () => {
    const p = await product(); const sale = await create([{ productId: p, quantity: 2 }]);
    await owner.query('UPDATE sgci.products SET stock=1,price=3 WHERE id=$1', [p]);
    const v = await validationError(await call(`/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }));
    assert.deepEqual(v.issues, [
      { reason: 'INSUFFICIENT_STOCK', productId: p, requested: 2, available: 1 },
      { reason: 'PRICE_CHANGED', productId: p, previous: '2.50', current: '3.00' },
    ]);
  });
  await t.test('estado cancelado es un problema general verificado al revisar o iniciar cobro', async () => {
    const p = await product(); const sale = await create([{ productId: p, quantity: 2 }]);
    await saleResult(await call(`/${sale.id}/cancel`, { revisionId: sale.revisionId, paymentId: null, confirmed: true, noCashReceived: true }));
    for (const [path, body] of [
      ['review', { expectedRevisionId: sale.revisionId }], ['cash-payment', { revisionId: sale.revisionId, accepted: true }],
    ] as const) {
      const v = await validationError(await call(`/${sale.id}/${path}`, body), 'PAYMENT_CONFLICT');
      assert.deepEqual(v.issues, [{ reason: 'STATE_CHANGED' }]);
    }
    assert.equal((await get(sale)).payment, null);
    const stale = await validationError(await call(`/${sale.id}/review`, { expectedRevisionId: randomUUID() }), 'SALE_CHANGED');
    assert.deepEqual(stale.issues, [{ reason: 'REVISION_CHANGED' }]);
  });
  await t.test('pago APROBADO conserva todos los motivos originales, nuevas consultas no los reconstruyen y Admin resuelve', async () => {
    const a = await product(); const b = await product();
    const sale = await start(await create([{ productId: a, quantity: 3 }, { productId: b, quantity: 2 }], cashier.token), cashier.token);
    await owner.query('UPDATE sgci.products SET stock=1 WHERE id=$1', [a]);
    await owner.query('UPDATE sgci.products SET active=false WHERE id=$1', [b]);
    const blocked = await receive(sale, cashier.token);
    assert.equal(blocked.state, 'PENDIENTE'); assert.equal(blocked.payment?.state, 'APROBADO'); assert.equal(blocked.consolidation.reason, 'PRODUCT_INACTIVE');
    assert.equal(blocked.consolidation.validation?.issues.length, 2);
    assert.equal(blocked.consolidation.validation?.observedAt, blocked.consolidation.blockedAt);
    assert.deepEqual(blocked.consolidation.validation?.issues.find(i => 'productId' in i && i.productId === b), { reason: 'PRODUCT_UNAVAILABLE', productId: b });
    const stored = (await owner.query('SELECT consolidation_validation value FROM sgci.sales WHERE id=$1', [sale.id])).rows[0].value;
    const adminRead = await get(sale); assert.ok(adminRead.consolidation.validation?.issues.some(i => i.reason === 'PRODUCT_INACTIVE'));
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [a]);
    assert.deepEqual((await receive(sale, cashier.token)).consolidation, blocked.consolidation);
    const failed = await validationError(await call(`/${sale.id}/resolve`, { paymentId: sale.payment!.id, confirmed: true }));
    assert.ok(failed.issues.some(i => i.reason === 'INSUFFICIENT_STOCK' && i.available === 0));
    assert.deepEqual((await owner.query('SELECT consolidation_validation value FROM sgci.sales WHERE id=$1', [sale.id])).rows[0].value, stored);
    await assert.rejects(owner.query("UPDATE sgci.sales SET consolidation_validation='{}' WHERE id=$1", [sale.id]), { code: 'P2102' });
    const mobileResponse = await call(`/${sale.id}`, undefined, mobile.token, true);
    assert.equal(mobileResponse.status, 200); assert.equal(parseSales(await mobileResponse.json(), { kind: 'detail', id: sale.id, after: null, revisionId: null }).kind, 'sale');
    assert.equal((await call(`/${sale.id}/resolve`, { paymentId: sale.payment!.id, confirmed: true }, mobile.token, true)).status, 403);
    await owner.query('UPDATE sgci.products SET stock=10,active=true,price=99 WHERE id=ANY($1::uuid[])', [[a, b]]);
    const confirmed = await saleResult(await call(`/${sale.id}/resolve`, { paymentId: sale.payment!.id, confirmed: true }));
    assert.equal(confirmed.state, 'CONFIRMADA'); assert.equal(confirmed.total, sale.total); assert.equal(confirmed.payment?.id, sale.payment!.id);
    assert.equal(confirmed.consolidation.validation, undefined);
    assert.equal((await owner.query('SELECT consolidation_validation FROM sgci.sales WHERE id=$1', [sale.id])).rows[0].consolidation_validation, null);
  });
  await t.test('concurrencia bajo bloqueo captura el dato que rechazó la fijación, sin consultar después', async () => {
    const p = await product(); const sale = await create([{ productId: p, quantity: 2 }]);
    const writer = await owner.connect(); const reader = await pool.connect();
    let work: Promise<unknown> | undefined;
    try {
      const writerPid = (await writer.query('SELECT pg_backend_pid() id')).rows[0].id;
      const readerPid = (await reader.query('SELECT pg_backend_pid() id')).rows[0].id;
      await writer.query('BEGIN'); await writer.query('UPDATE sgci.products SET stock=1 WHERE id=$1', [p]);
      work = reader.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor, sale.id, sale.revisionId]).catch((error: unknown) => error);
      let waiting = false;
      for (let n = 0; n < 100; n++) { waiting = (await owner.query('SELECT $1::integer=ANY(pg_blocking_pids($2)) blocked', [writerPid, readerPid])).rows[0].blocked; if (waiting) break; await setTimeout(20); }
      assert.equal(waiting, true); await writer.query('COMMIT');
      const error = await work as { code: string; detail: string }; assert.equal(error.code, 'P2006');
      await owner.query('UPDATE sgci.products SET stock=9 WHERE id=$1', [p]);
      assert.deepEqual(parseSaleValidation(JSON.parse(error.detail))?.issues, [{ reason: 'INSUFFICIENT_STOCK', productId: p, requested: 2, available: 1 }]);
    } finally { await writer.query('ROLLBACK'); await Promise.allSettled([work]); writer.release(); reader.release(); }
  });
  await t.test('funciones privadas y nueva evidencia no amplían permisos SQL', async () => {
    await assert.rejects(pool.query("SELECT sgci.sale_validation('PREPARE',NULL,'[]')"), { code: '42501' });
    await assert.rejects(pool.query('SELECT sgci.sale_product_issues(NULL,NULL,false)'), { code: '42501' });
    await assert.rejects(pool.query('UPDATE sgci.sales SET consolidation_validation=NULL'), { code: '42501' });
  });
  await t.test('cierre de venta devuelta limpia evidencia activa conservando cobro, devolución e impedimento histórico', async () => {
    const p = await product(); const sale = await start(await create([{ productId: p, quantity: 2 }]));
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [p]);
    const blocked = await receive(sale); assert.ok(blocked.consolidation.validation);
    const refunded = await saleResult(await call(`/${sale.id}/refund`, { paymentId: sale.payment!.id, amount: sale.total,
      refundedOn: '2026-11-23', reason: 'Devolución total de prueba', returned: true, receiptReference: null, missingReceiptReason: null }));
    const body = { revisionId: sale.revisionId, paymentId: sale.payment!.id, refundId: refunded.refund!.id, confirmed: true };
    const closed = await saleResult(await call(`/${sale.id}/cancel-refunded`, body));
    assert.equal(closed.state, 'CANCELADA'); assert.equal(closed.payment?.state, 'APROBADO');
    assert.equal(closed.resolution?.previousBlocker, 'INSUFFICIENT_STOCK'); assert.equal(closed.consolidation.validation, undefined);
    assert.deepEqual(await saleResult(await call(`/${sale.id}/cancel-refunded`, body)), closed);
    assert.equal((await owner.query('SELECT consolidation_validation FROM sgci.sales WHERE id=$1', [sale.id])).rows[0].consolidation_validation, null);
  });
});
