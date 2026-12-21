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
import { hashPassword } from '../../src/auth/password.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { businessDayBounds } from '../../src/db/dates.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { withTransaction } from '../../src/db/transaction.ts';
import { createProductRoutes } from '../../src/products/http.ts';
import { businessDate, BUSINESS_TIME_ZONE } from '../../src/shared/dates.ts';
import { formatArs, parseArs } from '../../src/shared/money.ts';
import { createSummaryRoutes } from '../../src/summary/http.ts';
import type { SummaryService } from '../../src/summary/service.ts';

type Summary = Awaited<ReturnType<SummaryService['get']>>;
const password = 'Frase exclusiva de pruebas del resumen';
const origin = 'http://localhost:5173';

test('resumen comercial con HTTP, datos y concurrencia PostgreSQL reales', { timeout: 120000 }, async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const names = (await readdir(new URL('../../migrations/', import.meta.url))).filter(name => name.endsWith('.sql') && name < '0013');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-summary-'));
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(owner, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(owner, 'admin.summary', 'Administrador resumen', password);
  const actor = (await owner.query('SELECT id FROM sgci.users')).rows[0].id as string;
  const cashier = randomUUID();
  await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,'caja.summary','Caja original',$2)", [cashier, await hashPassword(password)]);
  const today = businessDate(new Date());
  const expense = async (date: string, amount: string) => {
    const id = randomUUID(); await owner.query('SELECT sgci.record_expense($1,$2,$3,$4,$5)', [actor,id,date,'Gasto de prueba',amount]); return id;
  };
  const product = async (price: string) => {
    const id = randomUUID();
    await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Original','', $2,0,10)", [id,price]); return id;
  };
  const sale = async (mode: 'prepared' | 'collecting' | 'paid' | 'confirmed' | 'blocked' | 'cancelled', amounts = ['0.10'], user = actor) => {
    const id = randomUUID(); const products = await Promise.all(amounts.map(product));
    const revision = (await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) revision', [user,id,JSON.stringify(products.map(productId => ({ productId, quantity: 1 })))])).rows[0].revision;
    if (mode === 'cancelled') await owner.query('SELECT sgci.cancel_sale($1,$2,$3,NULL,true)', [user,id,revision]);
    let payment: string | undefined;
    if (!['prepared','cancelled'].includes(mode)) {
      await owner.query('SELECT sgci.start_cash_payment($1,$2,$3)', [user,id,revision]);
      payment = (await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [id])).rows[0].id as string;
      if (mode !== 'collecting') await owner.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [user,id,payment]);
      if (mode === 'blocked') await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [products[0]]);
      if (['confirmed','blocked'].includes(mode)) await owner.query('SELECT sgci.consolidate_cash_sale($1,$2)', [user,id]);
    }
    return { id, products, payment, revision };
  };
  // Calendar fixtures are synthetic: insert dated confirmed snapshots, without
  // altering real sale history or claiming historical payment/provider executions.
  const dated = async (instant: string, amount: string) => {
    const id = randomUUID(); const revision = randomUUID(); const p = await product(amount);
    await withTransaction(owner, async client => {
      await client.query(`INSERT INTO sgci.sales(id,responsible_id,username,display_name,state,created_at,current_revision_id,fixed_at,confirmed_at,fiscal_obligation)
        SELECT $1,id,username,display_name,'CONFIRMADA','0001-01-01T00:00:00Z',$2,$3,$3,'PENDIENTE' FROM sgci.users WHERE id=$4`, [id,revision,instant,actor]);
      await client.query('INSERT INTO sgci.sale_revisions(id,sale_id,total,reviewed_at) VALUES($1,$2,$3,$4)', [revision,id,amount,instant]);
      await client.query(`INSERT INTO sgci.sale_lines(revision_id,product_id,product_code,product_name,product_description,quantity,unit_price,subtotal)
        SELECT $1,id,code,name,description,1,price,price FROM sgci.products WHERE id=$2`, [revision,p]);
    });
    return id;
  };
  await sale('confirmed',['2.50']); await expense(today,'1.00');
  const snapshot = async () => Promise.all(['users','products','sales','sale_revisions','sale_lines','payments','refunds','stock_movements','expenses']
    .map(table => owner.query(`SELECT to_jsonb(t) value FROM sgci.${table} t ORDER BY to_jsonb(t)::text`).then(r => r.rows.map(row => table === 'products'
      ? { value: { barcode: null, barcode_version: 0, ...row.value } } : table === 'payments' ? { value: { provider: null, channel: null, instrument: null, ...row.value } } : table === 'sales' ? { value: { consolidation_validation: null, ...row.value } } : table === 'expenses' ? { value: { observations: null, ...row.value } } : row))));
  await t.test('migración de índice desde 0012 conserva datos y es repetible', async () => {
    const before = await snapshot();
    assert.deepEqual(await applyMigrations(owner), ['0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner); assert.deepEqual(await snapshot(), before);
    const index = (await owner.query("SELECT indexdef FROM pg_indexes WHERE schemaname='sgci' AND indexname='sales_confirmed_period'")).rows[0].indexdef as string;
    assert.match(index, /confirmed_at/); assert.match(index, /CONFIRMADA/);
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.products,sgci.sales,sgci.sale_revisions,sgci.expenses TO "${appUser}"`);
  await owner.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  // No commercial write functions, payment/refund reads or table write privileges.
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const admin = await auth.login('admin.summary', password, '192.0.2.1', 'WEB');
  const cash = await auth.login('caja.summary', password, '192.0.2.2', 'WEB');
  const mobile = await auth.login('admin.summary', password, '192.0.2.3', 'MOBILE');
  const mobileCash = await auth.login('caja.summary', password, '192.0.2.4', 'MOBILE');
  const routes = createAuthRoutes(auth); routes.use(createSummaryRoutes(auth)); routes.use(createProductRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, session = admin) => fetch(base + path, { headers: session.principal.channel === 'MOBILE'
    ? { Authorization: `Bearer ${session.token}` } : { Cookie: `sgci_session=${session.token}` } });
  const read = async (from = today, through = from, session = admin): Promise<Summary> => {
    const response = await call(`/summary?from=${from}&through=${through}`, session);
    assert.equal(response.status, 200, await response.clone().text()); return (await response.json()).summary as Summary;
  };
  const error = async (response: Response, status: number, code: string) => {
    assert.equal(response.status, status, await response.clone().text()); const data = await response.json(); assert.equal(data.error.code, code); return data;
  };
  const expected = (from: string, through: string, count: string, sales: string, expenses: string): Summary => ({
    from, through, timeZone: BUSINESS_TIME_ZONE, currency: 'ARS', salesCount: count, salesTotal: sales,
    expensesTotal: expenses, difference: formatArs(parseArs(sales) - parseArs(expenses)),
  });

  await t.test('ambos canales administrativos consultan ceros; Cajero, sesión ausente y cerrada se rechazan', async () => {
    const zero = expected('1900-01-01','1900-01-01','0','0.00','0.00');
    assert.deepEqual(await read(zero.from), zero); assert.deepEqual(await read(zero.from,zero.through,mobile), zero);
    const path = '/summary?from=1900-01-01&through=1900-01-01';
    for (const reader of [cash,mobileCash]) await error(await call(path,reader), 403, 'FORBIDDEN');
    await error(await fetch(base + path), 401, 'UNAUTHENTICATED');
    const closed = await auth.login('admin.summary',password,'192.0.2.5','WEB');
    await auth.authenticate(closed.token,'WEB',true);
    await error(await call(path,closed), 401, 'UNAUTHENTICATED');
  });
  await t.test('períodos inválidos o invertidos y filtros no admitidos no se interpretan como ceros', async () => {
    for (const query of ['', 'from=2024-01-01', 'from=2024-03-01&through=2024-02-29', 'from=2023-02-29&through=2024-02-29',
      'from=0000-01-01&through=2024-01-01', 'from=2024-02-29T00:00:00Z&through=2024-02-29',
      'from=2024-01-01&through=2024-01-01&from=2024-01-02', 'from=2024-01-01&through=2024-01-01&state=PENDIENTE',
      'from=2024-01-01&through=2024-01-01&timeZone=UTC', 'from=2024-01-01&through=2024-01-01&limit=1000']) {
      await error(await call('/summary?' + query), 400, 'INVALID_INPUT');
    }
    for (const date of ['0001-01-01','9999-12-31']) assert.deepEqual(await read(date), expected(date,date,'0','0.00','0.00'));
  });
  await t.test('solo confirmadas, una vez por venta con varios renglones, y gastos vigentes con diferencia exacta', async () => {
    for (const mode of ['prepared','collecting','paid','blocked','cancelled'] as const) await sale(mode);
    const confirmed = await sale('confirmed',['0.10','0.20'],cashier);
    const refunded = await sale('confirmed',['0.20']);
    await expense(today,'0.20'); const original = await expense(today,'0.10');
    assert.deepEqual(await read(), expected(today,today,'3','3.00','1.30'));
    await owner.query('SELECT sgci.void_expense($1,$2,true)', [actor,original]);
    assert.deepEqual(await read(), expected(today,today,'3','3.00','1.20'));
    await expense(today,'0.15'); assert.deepEqual(await read(), expected(today,today,'3','3.00','1.35'));
    await owner.query("SELECT sgci.record_refund($1,$2,$3,0.20,$4,'Devolución declarada de prueba',true,NULL,NULL)", [actor,refunded.id,refunded.payment,today]);
    assert.deepEqual(await read(), expected(today,today,'3','3.00','1.35'));
    assert.equal((await owner.query('SELECT state FROM sgci.sales WHERE id=$1', [refunded.id])).rows[0].state,'CONFIRMADA');
    await owner.query("UPDATE sgci.products SET price=99,name='Posterior',active=false WHERE id=ANY($1::uuid[])", [confirmed.products]);
    await owner.query("UPDATE sgci.users SET display_name='Caja posterior',active=false WHERE id=$1", [cashier]);
    assert.deepEqual(await read(today,today,mobile), expected(today,today,'3','3.00','1.35'));
  });
  await t.test('fecha de confirmación en Buenos Aires: inicio incluido, fin exclusivo y registro independiente', async () => {
    const instants = ['2024-02-29T02:59:59.999Z','2024-02-29T03:00:00.000Z','2024-03-01T02:59:59.999Z','2024-03-01T03:00:00.000Z'];
    for (const [index,instant] of instants.entries()) await dated(instant, index === 2 ? '0.20' : '0.10');
    await expense('2024-02-28','9.00'); await expense('2024-02-29','0.30'); await expense('2024-03-01','9.00');
    assert.deepEqual(await read('2024-02-29'), expected('2024-02-29','2024-02-29','2','0.30','0.30'));
    assert.deepEqual(await read('2024-02-28','2024-03-01'), expected('2024-02-28','2024-03-01','4','0.50','18.30'));
    const bounds = await businessDayBounds(owner,'2008-10-19','2008-10-19');
    assert.equal(bounds.endExclusive.getTime()-bounds.start.getTime(),23*60*60*1000);
    for (const instant of [new Date(bounds.start.getTime()-1),bounds.start,new Date(bounds.endExclusive.getTime()-1),bounds.endExclusive]) await dated(instant.toISOString(),'0.01');
    assert.deepEqual(await read('2008-10-19'), expected('2008-10-19','2008-10-19','2','0.02','0.00'));
  });
  await t.test('suma todo el período sin límite de página ni producto cartesiano, incluso fuera del entero seguro', async () => {
    for (let index=0;index<101;index++) { await dated('2010-01-01T12:00:00.000Z','0.01'); await expense('2010-01-01','0.01'); }
    assert.deepEqual(await read('2010-01-01'), expected('2010-01-01','2010-01-01','101','1.01','1.01'));
    await dated('2011-01-01T12:00:00.000Z','9007199254740993.01'); await dated('2011-01-01T13:00:00.000Z','0.29');
    await expense('2011-01-01','9007199254740993.31');
    assert.deepEqual(await read('2011-01-01'), expected('2011-01-01','2011-01-01','2','9007199254740993.30','9007199254740993.31'));
    await expense('2012-01-01','0.10'); assert.deepEqual(await read('2012-01-01'), expected('2012-01-01','2012-01-01','0','0.00','0.10'));
  });
  await t.test('bajo stock sigue siendo actual y separado del período del resumen', async () => {
    const p = await product('1.00');
    await owner.query('UPDATE sgci.products SET stock=0 WHERE id=$1',[p]);
    const before = await read('1900-01-01');
    const low = async () => { const response = await call('/products/low-stock',mobile); assert.equal(response.status,200); return (await response.json()).products as Array<{ id: string }>; };
    assert.ok((await low()).some(row=>row.id===p));
    await owner.query('UPDATE sgci.products SET stock=1 WHERE id=$1',[p]);
    assert.ok(!(await low()).some(row=>row.id===p)); assert.deepEqual(await read('1900-01-01'),before);
  });
  await t.test('lectura consistente mientras otra transacción confirma venta y da de baja gasto', async () => {
    const pending = await sale('paid',['7.25']); const original = await expense(today,'3.75');
    const before = await read(); const gate = await owner.connect(); let pendingRead: Promise<Summary> | undefined;
    // Test-only RLS barrier pauses evaluation inside the real query after its MVCC
    // snapshot exists. No production SQL, history triggers or constraints are replaced.
    await owner.query(`CREATE FUNCTION sgci.summary_test_gate() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
      BEGIN PERFORM pg_advisory_xact_lock(300030); RETURN true; END; $$`);
    await owner.query('ALTER TABLE sgci.expenses ENABLE ROW LEVEL SECURITY');
    await owner.query(`CREATE POLICY summary_test_gate ON sgci.expenses FOR SELECT TO "${appUser}" USING (sgci.summary_test_gate())`);
    try {
      await gate.query('SELECT pg_advisory_lock(300030)'); pendingRead=read(); void pendingRead.catch(()=>{});
      let blocked=false;
      for(let attempt=0;attempt<100;attempt++) {
        blocked=(await owner.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=300030 AND NOT granted) blocked")).rows[0].blocked as boolean;
        if(blocked) break; await setTimeout(10);
      }
      assert.ok(blocked,'La consulta debe estar detenida dentro de PostgreSQL');
      await withTransaction(owner,async client=>{
        await client.query('SELECT sgci.consolidate_cash_sale($1,$2)',[actor,pending.id]);
        await client.query('SELECT sgci.void_expense($1,$2,true)',[actor,original]);
      });
      await gate.query('SELECT pg_advisory_unlock(300030)');
      assert.deepEqual(await pendingRead,before,'Ambos agregados deben usar el estado anterior, sin mezclar commits');
    } finally {
      await gate.query('SELECT pg_advisory_unlock(300030)'); await pendingRead?.catch(()=>{}); gate.release();
      await owner.query('DROP POLICY summary_test_gate ON sgci.expenses');
      await owner.query('ALTER TABLE sgci.expenses DISABLE ROW LEVEL SECURITY'); await owner.query('DROP FUNCTION sgci.summary_test_gate()');
    }
    assert.deepEqual(await read(),expected(today,today,(BigInt(before.salesCount)+1n).toString(),
      formatArs(parseArs(before.salesTotal)+725n),formatArs(parseArs(before.expensesTotal)-375n)));
  });
  await t.test('consultas repetidas no cambian historia y fallo de base devuelve error seguro, nunca resumen vacío', async () => {
    const before=await snapshot();
    for (const session of [admin,mobile]) { await read(today,today,session); await read('0001-01-01','9999-12-31',session); }
    assert.deepEqual(await snapshot(),before);
    const post=await fetch(base+'/summary',{method:'POST',headers:{Cookie:`sgci_session=${admin.token}`,Origin:origin,'Content-Type':'application/json'},body:'{}'});
    await error(post,404,'NOT_FOUND'); assert.deepEqual(await snapshot(),before);
    await owner.query(`REVOKE SELECT ON sgci.expenses FROM "${appUser}"`);
    try {
      const response=await error(await call(`/summary?from=${today}&through=${today}`),500,'INTERNAL_ERROR');
      assert.deepEqual(Object.keys(response),['error']); assert.doesNotMatch(JSON.stringify(response),/sgci\.expenses|SELECT|password|permission denied/);
    } finally { await owner.query(`GRANT SELECT ON sgci.expenses TO "${appUser}"`); }
    assert.equal(diagnostics.length,1); await read();
  });
});
