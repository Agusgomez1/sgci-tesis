import { openLocalPaymentScope } from '../../src/payments/local-scope.ts';
import { grantLocalPayments } from '../fixtures/local-payments.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { readAuthConfig } from '../../src/auth/config.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { CashService } from '../../src/sales/cash.ts';
import { ExternalPaymentService } from '../../src/sales/external.ts';
import { SaleService } from '../../src/sales/service.ts';

test('T85: persistencia externa, historia y efectivo protegidos en PostgreSQL', async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const owner = createDatabasePool(config);
  const appUser = process.env.SGCI_TEST_APP_USER!; assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  const app = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await app.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-core-migration-'));
  try {
    for (const name of (await readdir(new URL('../../migrations/', import.meta.url))).filter(n => n <= '0015_sale_validation.sql')) {
      await writeFile(join(dir, name), await readFile(new URL('../../migrations/' + name, import.meta.url)));
    }
    await applyMigrations(owner, pathToFileURL(dir + '/'));
  } finally { await rm(dir, { recursive: true }); }
  const password = 'Clave sintética exclusiva de pruebas del núcleo';
  await createInitialAdministrator(owner, 'admin.core', 'Administrador ficticio', password);
  const auth = new AuthService(owner, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: 'http://localhost:5173' }));
  const { principal } = await auth.login('admin.core', password, '192.0.2.1', 'WEB');
  const sales = new SaleService(owner);
  const prepare = async (actor = principal) => {
    const id = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Ficticio','',1.25,0,10)", [id]);
    return sales.create(actor, { id: randomUUID(), items: [{ productId: id, quantity: 2 }] });
  };
  const oldProduct = randomUUID(); const oldId = randomUUID();
  await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'LEGACY','Histórico','',1.25,0,10)",[oldProduct]);
  const revision = (await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) id',[principal.userId,oldId,JSON.stringify([{productId:oldProduct,quantity:2}])])).rows[0].id as string;
  const old: { id: string; revisionId: string } = { id:oldId, revisionId:revision };
  await owner.query('SELECT sgci.start_cash_payment($1,$2,$3)',[principal.userId,old.id,old.revisionId]);
  const oldPayment = (await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1',[old.id])).rows[0].id;
  await owner.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)',[principal.userId,old.id,oldPayment]);
  await owner.query('SELECT sgci.consolidate_cash_sale($1,$2)',[principal.userId,old.id]);
  const before = (await owner.query('SELECT to_jsonb(s) sale,to_jsonb(p) payment FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id WHERE s.id=$1', [old.id])).rows[0];
  await t.test('actualiza desde 0015 y conserva aprobación, venta y movimientos; reaplicación vacía', async () => {
    const migrations = await applyMigrations(owner); assert.ok(migrations.includes('0016_external_payments.sql'));
    assert.deepEqual(await applyMigrations(owner), []);
    const after = (await owner.query("SELECT to_jsonb(s) sale,to_jsonb(p)-'provider'-'channel'-'instrument' payment FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id WHERE s.id=$1", [old.id])).rows[0];
    assert.deepEqual(after, before);
  });
  await owner.query((await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', '"' + appUser + '"'));
  await grantLocalPayments(owner, appUser);
  await owner.query(`GRANT EXECUTE ON FUNCTION sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text) TO "${appUser}"`);
  const external = async (sale: typeof old, channel: string, instrument: string | null, resource = randomUUID(), actor = principal) =>
    (await app.query('SELECT sgci.start_external_payment($1,$2,$3,$4,$5,$6,$7,$8,$9) id',
      [actor.userId, sale.id, sale.revisionId, channel, '123', '456', 'test', resource, instrument])).rows[0].id as string;
  for (const [channel, instrument] of [['QR', null], ['POINT', 'DEBITO'], ['POINT', 'CREDITO']] as const) {
    await t.test(`${channel}/${instrument}: pago único, cuerpo durable y efectivo rechazado incluso repetido`, async () => {
      const sale = await prepare(); const resource = randomUUID();
      const ids = await Promise.all([external(sale, channel, instrument, resource), external(sale, channel, instrument, resource)]);
      assert.equal(ids[0], ids[1]);
      const order = (await owner.query('SELECT * FROM sgci.external_orders WHERE id=$1', [ids[0]])).rows[0];
      const body = JSON.parse(order.creation_body);
      assert.equal(body.total_amount, channel === 'QR' ? '2.50' : undefined); assert.equal(body.external_reference, sale.id);
      assert.equal(body.type, channel.toLowerCase()); assert.ok(order.idempotency_key);
      const payment = (await owner.query('SELECT * FROM sgci.payments WHERE sale_id=$1', [sale.id])).rows[0];
      const appCash = new CashService(app);
      await assert.rejects(appCash.start(principal, sale.id, { revisionId: sale.revisionId, accepted: true }), { code: 'PAYMENT_CONFLICT' });
      await assert.rejects(appCash.receive(principal, sale.id, { paymentId: payment.id, received: true }), { code: 'PAYMENT_CONFLICT' });
      await assert.rejects(external(sale, channel === 'QR' ? 'POINT' : 'QR', channel === 'QR' ? 'DEBITO' : null), { code: 'P2102' });
      assert.equal((await owner.query('SELECT state FROM sgci.payments WHERE id=$1', [payment.id])).rows[0].state, 'PENDIENTE');
      assert.equal((await owner.query('SELECT count(*) FROM sgci.stock_movements WHERE sale_id=$1', [sale.id])).rows[0].count, '0');
      await assert.rejects(owner.query("UPDATE sgci.external_orders SET creation_body='{}' WHERE id=$1", [ids[0]]), { code: 'P2102' });
      await assert.rejects(app.query("UPDATE sgci.payments SET state='APROBADO' WHERE id=$1", [payment.id]), { code: '42501' });
    });
  }
  await t.test('efectivo previo no puede convertirse en externo', async () => {
    await assert.rejects(external(old, 'QR', null), { code: 'P2102' });
  });
  await t.test('preparación exige Web, propietario, aceptación, revisión y configuración válida', async () => {
    const sale = await prepare(); const service = new ExternalPaymentService(app, await openLocalPaymentScope(app));
    const resource = { channel: 'POINT', accountId: '123', applicationId: '456', environment: 'test', resourceId: randomUUID() } as const;
    const input = { revisionId: sale.revisionId, accepted: true, instrument: 'DEBITO' };
    await assert.rejects(service.prepare({ ...principal, channel: 'MOBILE' }, sale.id, input, resource), { code: 'FORBIDDEN' });
    await assert.rejects(service.prepare(principal, sale.id, { ...input, accepted: false }, resource), { code: 'INVALID_INPUT' });
    await assert.rejects(service.prepare(principal, sale.id, { ...input, revisionId: randomUUID() }, resource), { code: 'SALE_CHANGED' });
    await assert.rejects(service.prepare(principal, sale.id, input, { ...resource, accountId: '' }), { code: 'INVALID_INPUT' });
    assert.equal((await owner.query('SELECT count(*) FROM sgci.payments WHERE sale_id=$1', [sale.id])).rows[0].count, '0');
    assert.ok(await service.prepare(principal, sale.id, input, resource));
  });
  for (const channel of ['QR','POINT']) await t.test(`T86 ${channel}: dos operadores, rollback del perdedor, reinicio y liberación correlacionada`, async () => {
    const otherId = randomUUID();
    await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash) SELECT $1,$2,'Segundo operador',password_hash FROM sgci.users WHERE id=$3", [otherId,'cash.' + channel.toLowerCase(),principal.userId]);
    const other = { ...principal, userId: otherId, role: 'CAJERO' as const };
    const candidates = [await prepare(),await prepare(other)]; const actors = [principal,other]; const resource = randomUUID();
    const instrument = channel === 'QR' ? null : 'DEBITO';
    const starts = await Promise.allSettled(candidates.map((sale,i) => external(sale,channel,instrument,resource,actors[i])));
    assert.equal(starts.filter(r => r.status === 'fulfilled').length, 1);
    const winner = starts.findIndex(r => r.status === 'fulfilled'); const loser = 1 - winner;
    const won = starts[winner]; assert.equal(won?.status, 'fulfilled');
    if (won?.status !== 'fulfilled') throw new Error('No winner');
    const orderId = won.value; const sale = candidates[winner]!; const actor = actors[winner]!;
    const lost = starts[loser]; assert.equal(lost?.status, 'rejected');
    if (lost?.status === 'rejected') assert.equal(lost.reason.code, 'P2102');
    assert.equal((await owner.query('SELECT fixed_at FROM sgci.sales WHERE id=$1', [candidates[loser]!.id])).rows[0].fixed_at, null);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.payments WHERE sale_id=$1', [candidates[loser]!.id])).rows[0].count, '0');
    const before = (await app.query('SELECT * FROM sgci.external_orders WHERE id=$1', [orderId])).rows[0];
    // A new pool models the durable boundary after process/session loss; no memory lock is involved.
    const restarted = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
    try {
      const claims = await Promise.all([app,restarted].map(db => db.query('SELECT sgci.claim_external_dispatch($1,$2) claim', [actor.userId,orderId])));
      assert.equal(claims.filter(r => r.rows[0].claim !== null).length, 1);
      await owner.query("UPDATE sgci.external_dispatch SET attempted_at=clock_timestamp()-interval '2 days' WHERE order_id=$1", [orderId]);
      assert.equal((await restarted.query('SELECT sgci.claim_external_dispatch($1,$2) claim', [actor.userId,orderId])).rows[0].claim, null);
      assert.deepEqual((await restarted.query('SELECT * FROM sgci.external_orders WHERE id=$1', [orderId])).rows[0], before);
      await assert.rejects(external(candidates[loser]!,channel,instrument,resource,actors[loser]), { code: 'P2102' });
      await assert.rejects(app.query('DELETE FROM sgci.external_occupancy WHERE order_id=$1', [orderId]), { code: '42501' });
      await assert.rejects(owner.query('SELECT sgci.release_external_resource($1,$2)', [orderId,randomUUID()]), { code: 'P2102' });
      // Owner-only synthetic evidence for the release boundary, not an official provider result.
      const evidence = randomUUID();
      await owner.query('UPDATE sgci.external_orders SET external_id=$2 WHERE id=$1', [orderId,'test_' + orderId]);
      await owner.query("INSERT INTO sgci.external_checks(id,order_id,external_id,fingerprint,outcome,resource_available) VALUES($1,$2,$3,$4,'APPROVED',true)", [evidence,orderId,'test_' + orderId,'a'.repeat(64)]);
      assert.equal((await owner.query('SELECT sgci.release_external_resource($1,$2) released', [orderId,evidence])).rows[0].released, true);
      const next = await external(candidates[loser]!,channel,instrument,resource,actors[loser]);
      assert.equal((await owner.query('SELECT sgci.release_external_resource($1,$2) released', [orderId,evidence])).rows[0].released, false);
      assert.equal((await app.query('SELECT order_id FROM sgci.external_occupancy WHERE resource_id=$1', [resource])).rows[0].order_id, next);
      assert.equal((await owner.query('SELECT state FROM sgci.sales WHERE id=$1', [sale.id])).rows[0].state, 'PENDIENTE');
    } finally { await restarted.end(); }
  });
});
