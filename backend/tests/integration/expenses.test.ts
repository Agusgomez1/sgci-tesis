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
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { withTransaction } from '../../src/db/transaction.ts';
import { createExpenseRoutes } from '../../src/expenses/http.ts';
import type { ExpenseService } from '../../src/expenses/service.ts';
import { formatArs, parseArs } from '../../src/shared/money.ts';

type Expense = Awaited<ReturnType<ExpenseService['get']>>;
type Page = Awaited<ReturnType<ExpenseService['list']>>;
const password = 'Frase exclusiva para pruebas de gastos';
const origin = 'http://localhost:5173';
const period = 'from=0001-01-01&through=9999-12-31';
const recordSql = 'SELECT sgci.record_expense($1,$2,$3,$4,$5)';
const voidSql = 'SELECT sgci.void_expense($1,$2,true)';

test('gastos: HTTP, migración e integridad con PostgreSQL real', { timeout: 120000 }, async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const names = (await readdir(new URL('../../migrations/', import.meta.url))).filter(name => name.endsWith('.sql') && name < '0012');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-expenses-'));
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(owner, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(owner, 'admin.expenses', 'Administrador original', password);
  const actor = (await owner.query('SELECT id FROM sgci.users')).rows[0].id as string;
  const cashier = randomUUID();
  await owner.query("INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,'caja.expenses','Caja',$2)", [cashier, await hashPassword(password)]);
  const product = randomUUID(); const sale = randomUUID();
  await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'HISTORIA','Original','',1.25,0,3)", [product]);
  const revision = (await owner.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) revision', [actor,sale,JSON.stringify([{ productId: product, quantity: 1 }])])).rows[0].revision;
  await owner.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor,sale,revision]);
  const payment = (await owner.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [sale])).rows[0].id;
  await owner.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor,sale,payment]);
  await owner.query("SELECT sgci.record_refund($1,$2,$3,1.25,'2024-02-29','Historia de migración',true,NULL,NULL)", [actor,sale,payment]);
  const refund = (await owner.query('SELECT id FROM sgci.refunds WHERE sale_id=$1', [sale])).rows[0].id;
  await owner.query('SELECT sgci.cancel_refunded_sale($1,$2,$3,$4,$5,true)', [actor,sale,revision,payment,refund]);
  const commercialSnapshot = async () => Promise.all(['products','sales','sale_revisions','sale_lines','payments','refunds','stock_movements']
    .map(table => owner.query(`SELECT to_jsonb(t) value FROM sgci.${table} t ORDER BY to_jsonb(t)::text`).then(r => r.rows.map(row => table === 'products'
      ? { value: { barcode: null, barcode_version: 0, ...row.value } } : table === 'payments' ? { value: { provider: null, channel: null, instrument: null, ...row.value } } : table === 'sales' ? { value: { consolidation_validation: null, ...row.value } } : row))));
  const before = await commercialSnapshot();
  await t.test('migra desde 0011 conservando historia comercial y sin fabricar gastos', async () => {
    assert.deepEqual(await applyMigrations(owner), ['0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(owner), []); await verifyMigrations(owner);
    assert.deepEqual(await commercialSnapshot(), before);
    assert.equal((await owner.query('SELECT count(*) FROM sgci.expenses')).rows[0].count, '0');
  });
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.expenses TO "${appUser}"`);
  await owner.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  const functions = 'sgci.record_expense(uuid,uuid,date,text,numeric,text),sgci.record_expense(uuid,uuid,date,text,numeric),sgci.void_expense(uuid,uuid,boolean)';
  await owner.query(`GRANT EXECUTE ON FUNCTION ${functions} TO "${appUser}"`);
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const admin = await auth.login('admin.expenses', password, '192.0.2.1', 'WEB');
  const cash = await auth.login('caja.expenses', password, '192.0.2.2', 'WEB');
  const mobile = await auth.login('admin.expenses', password, '192.0.2.3', 'MOBILE');
  const mobileCash = await auth.login('caja.expenses', password, '192.0.2.4', 'MOBILE');
  const routes = createAuthRoutes(auth); routes.use(createExpenseRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, body?: unknown, session = admin, requestOrigin = origin) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin,
      ...(session.principal.channel === 'MOBILE' ? { Authorization: `Bearer ${session.token}` } : { Cookie: `sgci_session=${session.token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = async (response: Response, status = 200): Promise<Expense> => {
    assert.equal(response.status, status, await response.clone().text()); return (await response.json()).expense as Expense;
  };
  const error = async (response: Response, status: number, code: string) => {
    assert.equal(response.status, status, await response.clone().text()); const data = await response.json(); assert.equal(data.error.code, code); return data;
  };
  const list = async (query = period, session = admin): Promise<Page> => {
    const response = await call('/expenses?' + query, undefined, session);
    assert.equal(response.status, 200, await response.clone().text()); return await response.json() as Page;
  };
  const body = (spentOn = '2024-02-29', amount = '0.10') => ({ id: randomUUID(), spentOn, concept: 'Luz', amount });
  const create = async (input = body()) => result(await call('/expenses', input), 201);
  const get = async (id: string, session = admin) => result(await call('/expenses/' + id, undefined, session));
  const cancel = async (id: string) => result(await call(`/expenses/${id}/void`, { confirmed: true }));
  const snapshot = async () => (await owner.query('SELECT to_jsonb(t) value FROM sgci.expenses t ORDER BY id')).rows;
  const total = async (from: string, through = from) => formatArs(parseArs((await owner.query(
    'SELECT coalesce(sum(amount),0) amount FROM sgci.expenses WHERE spent_on BETWEEN $1 AND $2 AND voided_at IS NULL', [from,through])).rows[0].amount));

  await t.test('consulta vacía y escritura solo Administrador Web; sesiones, canal y origen no falsificables', async () => {
    assert.deepEqual(await list(), { expenses: [], next: null }); assert.deepEqual(await list(period, mobile), { expenses: [], next: null });
    const input = body(); const expense = await create(input);
    for (const session of [cash,mobileCash]) {
      await error(await call('/expenses?' + period, undefined, session), 403, 'FORBIDDEN');
      await error(await call('/expenses/' + expense.id, undefined, session), 403, 'FORBIDDEN');
    }
    for (const session of [cash,mobile,mobileCash]) {
      await error(await call('/expenses', body(), session), 403, 'FORBIDDEN');
      await error(await call(`/expenses/${expense.id}/void`, { confirmed: true }, session), 403, 'FORBIDDEN');
    }
    for (const path of ['/expenses?' + period, '/expenses/' + expense.id]) await error(await fetch(base + path), 401, 'UNAUTHENTICATED');
    await error(await call('/expenses', body(), admin, 'http://untrusted.invalid'), 403, 'FORBIDDEN');
    await error(await call('/expenses', { ...body(), channel: 'WEB', role: 'ADMINISTRADOR' }, mobile), 403, 'FORBIDDEN');
    assert.deepEqual(await get(expense.id, mobile), expense);
    await assert.rejects(pool.query(recordSql, [cashier,randomUUID(),'2024-02-29','Luz','1']), { code: 'P2003' });
    await assert.rejects(pool.query(voidSql, [cashier,expense.id]), { code: 'P2003' });
    const revoked = await auth.login('admin.expenses', password, '192.0.2.5', 'WEB');
    assert.equal((await call('/auth/logout', {}, revoked)).status, 204);
    await error(await call('/expenses', body(), revoked), 401, 'UNAUTHENTICATED');
    assert.equal((await list()).expenses.length, 1);
  });
  await t.test('validación estricta, fechas reales, ARS positivos exactos y referencias inexistentes', async () => {
    const initial = await snapshot(); const valid = body();
    for (const change of [{ amount: '0' }, { amount: '-1' }, { amount: 1.25 }, { amount: '1.001' },
      { amount: 'NaN' }, { amount: 'Infinity' }, { spentOn: '2023-02-29' }, { concept: ' ' }, { concept: 'x'.repeat(501) },
      { id: 'sql' }, { concept: 'Luz\0' }, { currency: 'USD' }, { responsibleId: cashier }]) {
      await error(await call('/expenses', { ...valid, ...change }), 400, 'INVALID_INPUT');
    }
    for (const query of ['', 'from=2024-01-01', 'from=2024-03-01&through=2024-02-29', period + '&state=ACTIVO',
      period + '&from=2020-01-01', period + '&after=invalid', period + '&limit=1000']) {
      await error(await call('/expenses?' + query), 400, 'INVALID_INPUT');
    }
    await error(await call('/expenses', [], admin), 400, 'INVALID_INPUT');
    await error(await call('/expenses/sql'), 400, 'INVALID_INPUT');
    await error(await call('/expenses/' + randomUUID()), 404, 'NOT_FOUND');
    await error(await call(`/expenses/${randomUUID()}/void`, { confirmed: true }), 404, 'NOT_FOUND');
    assert.deepEqual(await snapshot(), initial);
    const big = await create(body('2024-02-29', '9007199254740993.01'));
    assert.equal(big.amount, '9007199254740993.01'); assert.equal(big.currency, 'ARS'); assert.equal(big.state, 'VIGENTE'); assert.equal(big.void, null);
    for (const invalid of ['0','-1','1.001','NaN','Infinity','-Infinity']) {
      await assert.rejects(pool.query(recordSql, [actor,randomUUID(),'2024-02-29','Luz',invalid]), { code: 'P2001' });
    }
    for (const spentOn of ['infinity','-infinity','0001-01-01 BC','10000-01-01']) {
      await assert.rejects(pool.query(recordSql, [actor,randomUUID(),spentOn,'Luz','1']), { code: 'P2001' });
    }
  });
  await t.test('período por fecha del gasto inclusiva, independiente de registro y zona de la conexión', async () => {
    const dates = ['0001-01-01','2001-02-02','2001-02-03','2001-02-04','9999-12-31'];
    const expenses = await Promise.all(dates.map(date => create(body(date))));
    assert.deepEqual((await list('from=2001-02-03&through=2001-02-03')).expenses.map(e => e.id), [expenses[2]!.id]);
    assert.deepEqual((await list('from=2001-02-02&through=2001-02-04')).expenses.map(e => e.spentOn), ['2001-02-04','2001-02-03','2001-02-02']);
    assert.notEqual(expenses[2]!.registeredAt.slice(0,10), '2001-02-03');
    for (const date of ['0001-01-01','9999-12-31']) assert.equal((await list(`from=${date}&through=${date}`)).expenses[0]!.spentOn, date);
    const client = await pool.connect();
    try {
      await client.query("SET TIME ZONE 'Pacific/Auckland'");
      assert.equal((await client.query('SELECT spent_on FROM sgci.expenses WHERE id=$1', [expenses[2]!.id])).rows[0].spent_on, '2001-02-03');
    } finally { await client.query("SET TIME ZONE 'UTC'"); client.release(); }
  });
  await t.test('alta concurrente y repetida con mismo UUID no duplica; otro contenido produce conflicto', async () => {
    const input = body('2002-01-01'); const responses = await Promise.all([create(input),create(input),create(input)]);
    assert.deepEqual(responses[0], responses[1]); assert.deepEqual(responses[0], responses[2]);
    assert.equal(await total('2002-01-01'), '0.10');
    for (const change of [{ amount: '0.11' }, { spentOn: '2002-01-02' }, { concept: 'Otro' }]) {
      await error(await call('/expenses', { ...input, ...change }), 409, 'EXPENSE_CONFLICT');
    }
    const conflicting = body('2002-02-01');
    const requests = await Promise.all([call('/expenses', conflicting),call('/expenses', { ...conflicting, amount: '1.20' })]);
    assert.deepEqual(requests.map(r => r.status).sort(), [201,409]);
    assert.equal((await list('from=2002-02-01&through=2002-02-01')).expenses.length, 1);
    const closed = await cancel(input.id); assert.deepEqual(await create(input), closed); assert.equal(await total('2002-01-01'), '0.00');
  });
  await t.test('corregir excluye original, conserva historia y admite nueva carga separada sin doble conteo', async () => {
    const original = await create(body('2003-01-01','0.10'));
    for (const input of [{}, { confirmed: false }, { confirmed: 'true' }, { confirmed: true, amount: '0.20' }]) {
      await error(await call(`/expenses/${original.id}/void`, input), 400, 'INVALID_INPUT');
    }
    assert.deepEqual(await get(original.id), original);
    const closed = await cancel(original.id);
    assert.equal(closed.state, 'BAJA'); assert.equal(closed.void!.responsible.id, actor);
    assert.deepEqual({ ...closed, state: original.state, void: null }, original);
    assert.equal(await total('2003-01-01'), '0.00');
    // Failed/interrupted replacement leaves the first operation durably voided.
    await error(await call('/expenses', body('2003-01-01','0')), 400, 'INVALID_INPUT');
    assert.deepEqual(await get(original.id), closed); assert.equal(await total('2003-01-01'), '0.00');
    const replacement = await create(body('2003-01-01','0.20'));
    assert.notEqual(replacement.id, original.id); assert.equal(await total('2003-01-01'), '0.20');
    const summary = (expense: Expense) => {
      const { observations, ...row } = expense;
      assert.equal(observations,null);
      return row;
    };
    assert.deepEqual((await list('from=2003-01-01&through=2003-01-01&state=VIGENTE')).expenses, [summary(replacement)]);
    assert.deepEqual((await list('from=2003-01-01&through=2003-01-01&state=BAJA')).expenses, [summary(closed)]);
    assert.equal((await list('from=2003-01-01&through=2003-01-01')).expenses.length, 2);
    assert.deepEqual(await cancel(original.id), closed);
  });
  await t.test('baja concurrente conserva una sola fecha y responsable; rollback no deja un efecto parcial', async () => {
    const expense = await create(body('2004-01-01','1.25'));
    const responses = await Promise.all([cancel(expense.id),cancel(expense.id),cancel(expense.id)]);
    assert.deepEqual(responses[0], responses[1]); assert.deepEqual(responses[0], responses[2]);
    assert.equal(await total('2004-01-01'), '0.00');
    const preserved = await create(body('2004-01-02'));
    await assert.rejects(withTransaction(pool, async client => {
      await client.query(voidSql, [actor,preserved.id]); await client.query('SELECT 1/0');
    }), { code: '22012' });
    assert.deepEqual(await get(preserved.id), preserved);
    const input = body('2004-01-03');
    await assert.rejects(withTransaction(pool, async client => {
      await client.query(recordSql, [actor,input.id,input.spentOn,input.concept,input.amount]); await client.query('SELECT 1/0');
    }), { code: '22012' });
    await error(await call('/expenses/' + input.id), 404, 'NOT_FOUND');
  });
  await t.test('intercalación real: reiterar alta espera la baja y no reactiva el registro', async () => {
    const input = body('2005-01-01'); await create(input);
    const first = await pool.connect(); const second = await pool.connect();
    let waiting: Promise<unknown> | undefined;
    try {
      const pid = (await second.query('SELECT pg_backend_pid() pid')).rows[0].pid;
      await first.query('BEGIN'); await first.query(voidSql, [actor,input.id]);
      waiting = second.query(recordSql, [actor,input.id,input.spentOn,input.concept,input.amount]);
      // Prevent an unhandled rejection if a broken lock causes the query to fail early.
      void waiting.catch(() => {});
      let blocked = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        blocked = (await owner.query('SELECT cardinality(pg_blocking_pids($1))>0 blocked', [pid])).rows[0].blocked as boolean;
        if (blocked) break; await setTimeout(10);
      }
      assert.ok(blocked, 'La reiteración debe esperar el bloqueo real del gasto');
      await first.query('COMMIT'); await waiting;
      assert.equal((await get(input.id)).state, 'BAJA'); assert.equal(await total('2005-01-01'), '0.00');
    } finally { await first.query('ROLLBACK'); await waiting?.catch(() => {}); first.release(); second.release(); }
  });
  await t.test('historia protegida por permisos y trigger; responsables originales conservados', async () => {
    const expense = await create(body('2006-01-01')); const closed = await cancel(expense.id);
    for (const sql of ['DELETE FROM sgci.expenses WHERE id=$1', "UPDATE sgci.expenses SET amount=5 WHERE id=$1", 'UPDATE sgci.expenses SET voided_at=NULL WHERE id=$1']) {
      await assert.rejects(pool.query(sql, [expense.id]), { code: '42501' });
      await assert.rejects(owner.query(sql, [expense.id]), { code: 'P2301' });
    }
    const active = await create(body('2006-01-02'));
    await assert.rejects(owner.query('UPDATE sgci.expenses SET concept=$2 WHERE id=$1', [active.id,'Editado']), { code: 'P2301' });
    await assert.rejects(pool.query('INSERT INTO sgci.expenses(id) VALUES($1)', [randomUUID()]), { code: '42501' });
    await assert.rejects(owner.query('DELETE FROM sgci.users WHERE id=$1', [actor]));
    const grants = await owner.query(`SELECT has_function_privilege('public','sgci.record_expense(uuid,uuid,date,text,numeric)','EXECUTE') record,
      has_function_privilege('public','sgci.void_expense(uuid,uuid,boolean)','EXECUTE') void`);
    assert.deepEqual(grants.rows[0], { record: false, void: false });
    // The initial administrator cannot be renamed through normal maintenance.
    // Verify that restriction without relaxing it to manufacture a historical change.
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await assert.rejects(client.query("UPDATE sgci.users SET display_name='Otro' WHERE id=$1", [actor]));
    } finally { await client.query('ROLLBACK'); client.release(); }
    assert.deepEqual(await get(expense.id), closed);
  });
  await t.test('B2 observaciones opcionales, inmutables y exclusivas del detalle', async () => {
    const date = '2008-03-01';
    for (const observations of [undefined, null, '', '   ', ' a ', '💡'.repeat(500)]) {
      const input = { ...body(date), observations };
      const first = await create(input);
      assert.equal(first.observations, observations?.trim() || null);
      assert.deepEqual(await create(input), first);
      assert.deepEqual(await get(input.id, mobile), first);
      assert.equal((await call('/expenses', { ...input, observations: 'otra' })).status, 409);
      if(first.observations) {
        await assert.rejects(pool.query(recordSql, [actor,input.id,date,'Luz','0.10']), { code:'P2301' });
        await assert.rejects(owner.query(`UPDATE sgci.expenses SET observations=NULL,voided_at=now(),
          voided_by=responsible_id,voided_username=username,voided_display_name=display_name WHERE id=$1`,[input.id]),{code:'P2301'});
      }
      const closed = await cancel(input.id);
      assert.equal(closed.observations, first.observations);
      assert.deepEqual(await get(input.id,mobile),closed);
      assert.deepEqual(await create(input),closed);
    }
    for(const observations of [true, 4, {}, [], 'a'.repeat(501), 'texto\n', 'x\0', '\ud800']) {
      assert.equal((await call('/expenses',{...body(date),observations})).status,400);
    }
    for(const invalid of ['a'.repeat(501),'x\n','\u0085']) {
      await assert.rejects(pool.query('SELECT sgci.record_expense($1,$2,$3,$4,$5,$6)',[actor,randomUUID(),date,'Luz','0.10',invalid]),{code:'P2001'});
    }
    const race=body(date);
    const simultaneous=await Promise.all(['A','B'].map(observations=>call('/expenses',{...race,observations})));
    assert.deepEqual(simultaneous.map(r=>r.status).sort(),[201,409]);
    assert.equal(await total(date),'0.10');
    for (const suffix of ['', '&limit=25&q=Luz']) {
      const response=await list('from='+date+'&through='+date+suffix,mobile);
      assert.equal(response.expenses.length,7);
      assert.ok(response.expenses.every(e=>!Object.hasOwn(e,'observations')));
    }
    assert.equal((await call('/expenses/'+race.id,undefined,cash)).status,403);
    assert.equal((await call('/expenses',{...body(date),observations:'X'},mobile)).status,403);
    assert.equal((await owner.query("SELECT has_function_privilege('public','sgci.record_expense(uuid,uuid,date,text,numeric,text)','EXECUTE') allowed")).rows[0].allowed,false);
  });
  await t.test('paginación acotada sin omisiones y lecturas de ambos canales sin efectos comerciales', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 205; index++) {
      const input = body(index % 2 ? '2007-01-01' : '2007-01-02'); ids.push(input.id);
      await pool.query(recordSql, [actor,input.id,input.spentOn,input.concept,input.amount]);
      if (index % 5 === 0) await pool.query(voidSql, [actor,input.id]);
    }
    const initial = await snapshot();
    await owner.query(`REVOKE EXECUTE ON FUNCTION ${functions} FROM "${appUser}"`);
    try {
      for (const session of [admin,mobile]) {
        for (const state of ['', '&state=VIGENTE', '&state=BAJA']) {
          const query = 'from=2007-01-01&through=2007-01-02' + state;
          let after: string | null = null; const all: Page['expenses'] = []; const cursors = new Set<string>();
          do {
            const page = await list(query + (after ? '&after=' + after : ''), session);
            assert.ok(page.expenses.length <= 100); all.push(...page.expenses); after = page.next;
            if (after) { assert.ok(!cursors.has(after)); cursors.add(after); }
          } while (after);
          assert.equal(all.length, state === '' ? 205 : state.includes('VIGENTE') ? 164 : 41);
          assert.equal(new Set(all.map(e => e.id)).size, all.length);
          if (!state) assert.deepEqual(all.map(e => e.id).sort(), ids.sort());
          for (let index = 1; index < all.length; index++) {
            const a = all[index - 1]!; const b = all[index]!;
            assert.ok(a.spentOn > b.spentOn || (a.spentOn === b.spentOn && a.id > b.id));
          }
        }
      }
    } finally { await owner.query(`GRANT EXECUTE ON FUNCTION ${functions} TO "${appUser}"`); }
    assert.deepEqual(await snapshot(), initial); assert.deepEqual(await commercialSnapshot(), before);
    assert.equal(diagnostics.length, 0);
  });
});

test('B2 actualización 24 a 25 conserva gastos vigentes y dados de baja', async t=>{
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
  const config=readDatabaseConfig(process.env);
  assert.match(config.database,/^sgci_[a-z0-9_]*test$/);
  const owner=createDatabasePool(config);
  t.after(()=>owner.end());
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const migrations = new URL('../../migrations/',import.meta.url);
  const names=(await readdir(migrations)).filter(name=>name.endsWith('.sql') && name<'0025');
  const dir=await mkdtemp(join(tmpdir(),'sgci-observaciones-'));
  try {
    for(const name of names) await writeFile(join(dir,name),await readFile(new URL(name,migrations)));
    assert.equal((await applyMigrations(owner,pathToFileURL(dir+'/'))).length,24);
  } finally {for(const name of names) await unlink(join(dir,name));await rmdir(dir);}
  await createInitialAdministrator(owner,'admin.test','Administración',password);
  const actor=(await owner.query('SELECT id FROM sgci.users')).rows[0].id;
  const ids=[randomUUID(),randomUUID()];
  for(const id of ids) await owner.query(recordSql,[actor,id,'2026-01-02','Gasto previo','12.00']);
  await owner.query(voidSql,[actor,ids[1]]);
  const before=(await owner.query('SELECT to_jsonb(e) AS original FROM sgci.expenses e ORDER BY id')).rows;
  assert.deepEqual(await applyMigrations(owner),['0025_expense_observations.sql']);
  assert.deepEqual(await applyMigrations(owner),[]);
  await verifyMigrations(owner);
  const after=(await owner.query("SELECT to_jsonb(e)-'observations' AS original FROM sgci.expenses e WHERE observations IS NULL ORDER BY id")).rows;
  assert.deepEqual(after,before);
  await owner.query(recordSql,[actor,ids[0],'2026-01-02','Gasto previo','12.00']);
  await assert.rejects(owner.query('SELECT sgci.record_expense($1,$2,$3,$4,$5,$6)',[actor,ids[0],'2026-01-02','Gasto previo','12.00','Cambio']),{code:'P2301'});
});
