import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { createApp } from '../../src/app.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { hashPassword } from '../../src/auth/password.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { createSaleRoutes } from '../../src/sales/http.ts';
import type { SaleService } from '../../src/sales/service.ts';

type Sale = Awaited<ReturnType<SaleService['get']>>;
type Page = Awaited<ReturnType<SaleService['list']>>;
const password = 'Frase exclusiva de pruebas de consultas 2026';
const origin = 'http://localhost:5173';
const period = 'from=2000-01-01&through=2099-12-31';

test('consulta histórica de ventas por HTTP y PostgreSQL reales', { timeout: 180000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/); assert.notEqual(appUser, config.user); assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  const owner = createDatabasePool(config);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await pool.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE'); await applyMigrations(owner);
  await createInitialAdministrator(owner, 'admin.query', 'Administrador consulta', password);
  const hash = await hashPassword(password);
  for (const name of ['caja.query', 'otra.query', 'historia.query']) await owner.query(
    'INSERT INTO sgci.users(id,username,display_name,password_hash) VALUES($1,$2,$2,$3)', [randomUUID(), name, hash]);
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users,sgci.products,sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds,sgci.external_orders,sgci.external_dispatch,sgci.external_occupancy,sgci.external_incidents,sgci.external_poll_schedule TO "${appUser}"`);
  await owner.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT,INSERT,UPDATE ON sgci.sessions,sgci.login_limits TO "${appUser}"`);
  const writeFunctions = `sgci.prepare_sale(uuid,uuid,uuid,jsonb),sgci.fix_sale_for_collection(uuid,uuid,uuid),
    sgci.start_cash_payment(uuid,uuid,uuid),sgci.receive_cash_payment(uuid,uuid,uuid,boolean),
    sgci.consolidate_cash_sale(uuid,uuid),sgci.record_cash_consolidation_failure(uuid,uuid,uuid)`;
  await owner.query(`GRANT EXECUTE ON FUNCTION ${writeFunctions} TO "${appUser}"`);
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const admin = await auth.login('admin.query', password, '192.0.2.1', 'WEB');
  const cash = await auth.login('caja.query', password, '192.0.2.2', 'WEB');
  const other = await auth.login('otra.query', password, '192.0.2.3', 'WEB');
  const historical = await auth.login('historia.query', password, '192.0.2.4', 'WEB');
  const mobiles = await Promise.all(['admin.query', 'caja.query'].map(name => auth.login(name, password, '192.0.2.5', 'MOBILE')));
  const readers = [admin, cash, other, ...mobiles];
  const routes = createAuthRoutes(auth); routes.use(createSaleRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = (path: string, body?: unknown, session = admin) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Origin: origin,
      ...(session.principal.channel === 'MOBILE' ? { Authorization: `Bearer ${session.token}` } : { Cookie: `sgci_session=${session.token}` }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = async (response: Response, status = 200): Promise<Sale> => {
    assert.equal(response.status, status, await response.clone().text()); return (await response.json()).sale as Sale;
  };
  const list = async (query = period, session = admin): Promise<Page> => {
    const response = await call('/sales?' + query, undefined, session);
    assert.equal(response.status, 200, await response.clone().text()); return await response.json() as Page;
  };
  const error = async (response: Response, code: string, status: number) => {
    assert.equal(response.status, status); const body = await response.json(); assert.equal(body.error.code, code); return body;
  };
  const product = async (stock = 10, price = '0.10') => {
    const id = randomUUID(); await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1::uuid,$1::text,'Original','Descripción',$2,0,$3)", [id, price, stock]); return id;
  };
  const create = async (items: Array<{ productId: string; quantity: number }>, session = admin) =>
    result(await call('/sales', { id: randomUUID(), items }, session), 201);
  const start = async (sale: Sale, session = admin) => result(await call(`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }, session));
  const receive = async (sale: Sale, session = admin) => result(await call(`/sales/${sale.id}/cash-payment/receive`, { paymentId: sale.payment!.id, received: true }, session));
  const get = async (sale: { id: string }, session = admin) => result(await call(`/sales/${sale.id}`, undefined, session));
  const snapshot = async () => {
    const tables = ['sales', 'sale_revisions', 'sale_lines', 'payments', 'products', 'stock_movements'];
    return Promise.all(tables.map(table => owner.query(`SELECT to_jsonb(row) value FROM sgci.${table} row ORDER BY to_jsonb(row)::text`).then(r => r.rows)));
  };
  // Synthetic registration instants exercise calendar boundaries without altering immutable history.
  const dated = async (instants: string[]) => {
    const p = await product(1000); const client = await owner.connect(); const ids: string[] = [];
    try {
      await client.query('BEGIN');
      for (const instant of instants) {
        const id = randomUUID(); const revision = randomUUID(); ids.push(id);
        await client.query(`INSERT INTO sgci.sales(id,responsible_id,username,display_name,current_revision_id,created_at)
          VALUES($1,$2,$3,$4,$5,$6)`, [id, admin.principal.userId, admin.principal.username, admin.principal.displayName, revision, instant]);
        await client.query('INSERT INTO sgci.sale_revisions(id,sale_id,total,reviewed_at) VALUES($1,$2,0.10,$3)', [revision, id, instant]);
        await client.query(`INSERT INTO sgci.sale_lines(revision_id,product_id,product_code,product_name,product_description,quantity,unit_price,subtotal)
          SELECT $1,id,code,name,description,1,price,price FROM sgci.products WHERE id=$2`, [revision, p]);
      }
      await client.query('COMMIT'); return ids;
    } catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
  };

  await t.test('listado vacío y acceso autenticado para ambos roles y canales', async () => {
    for (const reader of readers) assert.deepEqual(await list(period, reader), { sales: [], next: null, total: '0', offset: '0', limit: 100 });
    for (const path of ['/sales?' + period, '/sales/' + randomUUID()]) await error(await fetch(base + path), 'UNAUTHENTICATED', 401);
    const indexes = (await owner.query("SELECT indexname FROM pg_indexes WHERE schemaname='sgci' AND indexname IN ('sales_registered_page','sales_state_registered_page')")).rows;
    assert.equal(indexes.length, 2);
  });
  await t.test('detalle y listado comunes conservan estados, pago, ARS exactos y ausencia de comprobante', async () => {
    const pending = await create([{ productId: await product(), quantity: 1 }], cash);
    const collecting = await start(await create([{ productId: await product(), quantity: 1 }]));
    const confirmed = await receive(await start(await create([{ productId: await product(3, '9007199254740993.01'), quantity: 3 }], cash), cash), cash);
    const p = await product(); const fixed = await start(await create([{ productId: p, quantity: 1 }]));
    await owner.query('UPDATE sgci.products SET active=false WHERE id=$1', [p]); const blocked = await receive(fixed);
    assert.equal(pending.payment, null); assert.equal(pending.fiscalObligation, null);
    assert.equal(collecting.payment!.state, 'PENDIENTE'); assert.equal(collecting.payment!.receivedAt, null);
    assert.equal(confirmed.total, '27021597764222979.03'); assert.equal(confirmed.payment!.amount, confirmed.total);
    assert.equal(confirmed.state, 'CONFIRMADA'); assert.equal(confirmed.fiscalObligation, 'PENDIENTE'); assert.ok(confirmed.confirmedAt);
    assert.equal(blocked.state, 'PENDIENTE'); assert.equal(blocked.payment!.state, 'APROBADO');
    assert.equal(blocked.consolidation.reason, 'PRODUCT_INACTIVE'); assert.equal(blocked.consolidation.requiresAdministrator, true);
    for (const reader of readers) {
      const page = await list(period, reader); assert.equal(page.sales.length, 4); assert.equal(page.next, null);
      for (const expected of [pending, collecting, confirmed, blocked]) {
        const actions = { cancel: reader.principal.channel === 'WEB' && expected.state === 'PENDIENTE' && expected.payment?.state !== 'APROBADO' && expected.responsible.id === reader.principal.userId,
          confirm: reader.principal.channel === 'WEB' && reader.principal.role === 'ADMINISTRADOR' && expected.state === 'PENDIENTE' && expected.payment?.state === 'APROBADO',
          recordRefund: reader.principal.channel === 'WEB' && reader.principal.role === 'ADMINISTRADOR' && expected.payment?.state === 'APROBADO', cancelRefunded: false };
        const visible = { ...expected, actions, consolidation: expected.id === blocked.id && reader.principal.role === 'CAJERO'
          ? { ...expected.consolidation, validation: { ...expected.consolidation.validation!, issues: [{ reason: 'PRODUCT_UNAVAILABLE', productId: p }] } }
          : expected.consolidation };
        assert.deepEqual(await get(expected, reader), visible);
        const summary = page.sales.find(s => s.id === expected.id)!;
        assert.deepEqual(summary.productSummary, { itemCount: expected.itemCount, items: expected.items.slice(0,3).map(({ productId,name,quantity }) => ({ productId,name,quantity })) });
        const { productSummary: _preview, ...withoutPreview } = summary; void _preview;
        assert.deepEqual(withoutPreview, Object.fromEntries(Object.entries(visible).filter(([key]) => !['items', 'itemCount', 'next'].includes(key))));
        assert.equal(summary.invoice, null);
      }
    }
    assert.deepEqual((await list(period + '&state=CONFIRMADA')).sales.map(s => s.id), [confirmed.id]);
    assert.equal((await list(period + '&state=PENDIENTE')).sales.length, 3);
    for (const state of ['CANCELADA', 'ANULADA']) assert.deepEqual(await list(period + '&state=' + state), { sales: [], next: null, total: '0', offset: '0', limit: 100 });
  });
  await t.test('historia ajena sobrevive cambios y baja del producto y responsable', async () => {
    const p = await product(); const sale = await receive(await start(await create([{ productId: p, quantity: 2 }], historical), historical), historical);
    await owner.query("UPDATE sgci.products SET code='POSTERIOR',name='Nuevo nombre',description='Nueva',price=9.99,active=false WHERE id=$1", [p]);
    await owner.query("UPDATE sgci.users SET username='historico.baja',display_name='Modificado',active=false WHERE id=$1", [historical.principal.userId]);
    for (const reader of readers) {
      assert.deepEqual(await get(sale, reader), { ...sale, actions: { ...sale.actions,
        recordRefund: reader.principal.channel === 'WEB' && reader.principal.role === 'ADMINISTRADOR' } });
      const entry = (await list(period, reader)).sales.find(s => s.id === sale.id)!;
      assert.equal(entry.responsible.username, 'historia.query');
      assert.deepEqual(entry.productSummary, { itemCount: 1, items: [{ productId: p, name: 'Original', quantity: 2 }] });
    }
    await error(await call(`/sales/${sale.id}`, undefined, historical), 'UNAUTHENTICATED', 401);
  });
  await t.test('período inclusivo de registro en Buenos Aires, incluso pendientes y confirmadas en otro día', async () => {
    const ids = await dated(['2001-02-03T02:59:59.999Z', '2001-02-03T03:00:00.000Z', '2001-02-04T02:59:59.999Z', '2001-02-04T03:00:00.000Z']);
    const confirmed = await receive(await start(await get({ id: ids[1]! })));
    assert.notEqual(String(confirmed.confirmedAt).slice(0, 10), '2001-02-03');
    const page = await list('from=2001-02-03&through=2001-02-03');
    assert.deepEqual(page.sales.map(s => s.id), [ids[2], ids[1]]);
    assert.deepEqual(page.sales.map(s => s.state), ['PENDIENTE', 'CONFIRMADA']);
    assert.deepEqual((await list('from=2001-02-03&through=2001-02-03&state=CONFIRMADA')).sales.map(s => s.id), [ids[1]]);
  });
  await t.test('paginación de más de 200 ventas desempata UUID y no repite tras una nueva inserción', async () => {
    const ids = await dated(Array<string>(205).fill('2002-03-04T15:00:00.123Z'));
    const query = 'from=2002-03-04&through=2002-03-04';
    let page = await list(query, mobiles[0]!); assert.equal(page.sales.length, 100); assert.ok(page.next);
    const firstCursor = page.next; const found = page.sales.map(s => s.id);
    await dated(['2002-03-04T15:00:00.124Z']);
    while (page.next) { page = await list(query + '&after=' + page.next, mobiles[1]!); found.push(...page.sales.map(s => s.id)); }
    assert.equal(page.total, '206'); assert.equal(page.offset, '201'); assert.equal(page.sales.length, 5); assert.deepEqual(found, ids.sort().reverse()); assert.equal(new Set(found).size, 205);
    await error(await call('/sales?' + query + '&state=PENDIENTE&after=' + firstCursor), 'INVALID_INPUT', 400);
    await error(await call('/sales?from=2002-03-03&through=2002-03-04&after=' + firstCursor), 'INVALID_INPUT', 400);
  });
  await t.test('detalle de más de 100 renglones ajenos conserva revisión y rechaza páginas de una revisión reemplazada', async () => {
    const ids = (await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) SELECT gen_random_uuid(),'QUERY-'||n,'Original','',0.10,0,1 FROM generate_series(1,101) n RETURNING id")).rows.map(r => r.id as string);
    const sale = await create(ids.map(productId => ({ productId, quantity: 1 })), cash);
    for (const reader of readers) {
      const preview = (await list(period, reader)).sales.find(s => s.id === sale.id)!.productSummary;
      assert.equal(preview.itemCount, 101); assert.equal(preview.items.length, 3);
      assert.deepEqual(preview.items.map(i => i.productId), [...ids].sort().slice(0,3));
      const first = await get(sale, reader); assert.equal(first.items.length, 100); assert.equal(first.itemCount, 101);
      const last = await result(await call(`/sales/${sale.id}?after=${first.next}&revisionId=${first.revisionId}`, undefined, reader));
      assert.equal(last.items.length, 1); assert.equal(last.next, null);
      assert.deepEqual([...first.items, ...last.items].map(i => i.productId), [...ids].sort()); assert.equal(last.total, '10.10');
    }
    await result(await call(`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId }, cash));
    await error(await call(`/sales/${sale.id}?after=${sale.next}&revisionId=${sale.revisionId}`, undefined, mobiles[1]!), 'SALE_CHANGED', 409);
  });
  await t.test('lecturas repetidas no consolidan un pago recibido ni escriben datos comerciales', async () => {
    const sale = await start(await create([{ productId: await product(), quantity: 1 }]));
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [admin.principal.userId, sale.id, sale.payment!.id]);
    const before = await snapshot();
    await owner.query(`REVOKE EXECUTE ON FUNCTION ${writeFunctions} FROM "${appUser}"`);
    try {
      for (const reader of readers) {
        const observed = await get(sale, reader); assert.equal(observed.state, 'PENDIENTE'); assert.equal(observed.payment!.state, 'APROBADO');
        assert.equal(observed.confirmedAt, null); assert.equal(observed.fiscalObligation, null); assert.equal(observed.invoice, null);
        await list(period, reader); await get(sale, reader);
      }
      assert.deepEqual(await snapshot(), before);
    } finally { await owner.query(`GRANT EXECUTE ON FUNCTION ${writeFunctions} TO "${appUser}"`); }
  });
  await t.test('consulta no muestra escrituras sin commit y la actualización posterior lee el estado durable', async () => {
    const sale = await start(await create([{ productId: await product(), quantity: 1 }]));
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [admin.principal.userId, sale.id, sale.payment!.id]);
      await client.query('SELECT sgci.consolidate_cash_sale($1,$2)', [admin.principal.userId, sale.id]);
      const before = await get(sale, mobiles[1]!); assert.equal(before.state, 'PENDIENTE'); assert.equal(before.payment!.state, 'PENDIENTE');
      const page = await list(period + '&state=CONFIRMADA'); assert.equal(page.sales.some(s => s.id === sale.id), false);
      await client.query('COMMIT');
      const after = await get(sale, other); assert.equal(after.state, 'CONFIRMADA'); assert.equal(after.payment!.state, 'APROBADO');
      assert.ok(after.confirmedAt); assert.equal(after.fiscalObligation, 'PENDIENTE');
      assert.ok((await list(period + '&state=CONFIRMADA')).sales.some(s => s.id === sale.id));
    } finally { await client.query('ROLLBACK'); client.release(); }
  });
  await t.test('lectura compartida no habilita preparación ni cobros ajenos o desde Mobile', async () => {
    const p = await product(); const sale = await start(await create([{ productId: p, quantity: 1 }], cash), cash);
    const writes: Array<[string, unknown]> = [
      ['/sales', { id: sale.id, items: [{ productId: p, quantity: 1 }] }],
      [`/sales/${sale.id}/preparation`, { expectedRevisionId: sale.revisionId, items: [{ productId: p, quantity: 2 }] }],
      [`/sales/${sale.id}/review`, { expectedRevisionId: sale.revisionId }],
      [`/sales/${sale.id}/cash-payment`, { revisionId: sale.revisionId, accepted: true }],
      [`/sales/${sale.id}/cash-payment/receive`, { paymentId: sale.payment!.id, received: true }],
    ];
    const before = await snapshot();
    for (const reader of [admin, other, ...mobiles]) for (const [path, body] of writes) {
      const mobile = reader.principal.channel === 'MOBILE';
      await error(await call(path, body, reader), mobile ? 'FORBIDDEN' : 'NOT_FOUND', mobile ? 403 : 404);
    }
    assert.deepEqual(await snapshot(), before);
  });
  await t.test('filtros, cursores e identificadores inválidos se distinguen de ausencia real', async () => {
    for (const query of ['', 'from=2026-01-01', 'from=2026-02-30&through=2026-03-01', 'from=2026-02-02&through=2026-02-01',
      period + '&state=APROBADO', period + '&state=', period + '&state=PENDIENTE&state=CONFIRMADA', period + '&owner=' + admin.principal.userId,
      period + '&from=2026-01-01', period + '&after=not-json', period + '&after=' + 'a'.repeat(513), period + '&limit=1000']) {
      await error(await call('/sales?' + query), 'INVALID_INPUT', 400);
    }
    await error(await call('/sales/not-a-uuid'), 'INVALID_INPUT', 400);
    await error(await call('/sales/' + randomUUID()), 'NOT_FOUND', 404);
    const id = (await list()).sales[0]!.id;
    for (const query of ['after=' + randomUUID(), 'revisionId=no', 'revisionId=' + randomUUID(), 'state=PENDIENTE']) {
      await error(await call(`/sales/${id}?${query}`), query.startsWith('revisionId=') && query !== 'revisionId=no' ? 'SALE_CHANGED' : 'INVALID_INPUT',
        query.startsWith('revisionId=') && query !== 'revisionId=no' ? 409 : 400);
    }
    assert.deepEqual(await list('from=1990-01-01&through=1990-01-01'), { sales: [], next: null, total: '0', offset: '0', limit: 100 });
  });
  await t.test('T68 tamaños, bordes y total filtrado independiente del cursor', async () => {
    for (const [index,count] of [0,10,11,25,50,100,101].entries()) {
      const day = `2003-04-${String(index+1).padStart(2,'0')}`;
      const ids = await dated(Array<string>(count).fill(day + 'T15:00:00.000Z'));
      for (const limit of [10,25,50,100]) {
        const query = `from=${day}&through=${day}&state=PENDIENTE&limit=${limit}`;
        let page = await list(query); const found: string[] = [];
        do {
          assert.equal(page.total, String(count)); assert.equal(page.offset, String(found.length)); assert.equal(page.limit, limit);
          assert.equal(page.sales.length, Math.min(limit,count-found.length));
          found.push(...page.sales.map(s => s.id));
          if (!page.next) break;
          await error(await call('/sales?' + query.replace(`limit=${limit}`, `limit=${limit === 10 ? 25 : 10}`) + '&after=' + page.next), 'INVALID_INPUT', 400);
          page = await list(query + '&after=' + page.next);
        } while (page.sales.length > 0);
        assert.deepEqual(found, [...ids].sort().reverse());
      }
    }
  });
  await t.test('T68 filas y total comparten snapshot ante una inserción durante la consulta', async () => {
    const day = '2004-05-06'; const query = `from=${day}&through=${day}&limit=10`;
    await dated(Array<string>(11).fill(day+'T15:00:00.123Z'));
    const before = await list(query); const last = await list(query+'&after='+before.next);
    const gate = await owner.connect(); let pending: Promise<Page> | undefined;
    await owner.query(`CREATE FUNCTION sgci.sales_test_gate() RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
      BEGIN PERFORM pg_advisory_xact_lock(680068); RETURN true; END; $$`);
    await owner.query('ALTER TABLE sgci.sales ENABLE ROW LEVEL SECURITY');
    await owner.query(`CREATE POLICY sales_test_gate ON sgci.sales FOR SELECT TO "${appUser}" USING (sgci.sales_test_gate())`);
    let inserted: string[];
    try {
      await gate.query('SELECT pg_advisory_lock(680068)'); pending = list(query); void pending.catch(()=>{});
      let blocked = false;
      for (let i=0;i<100;i++) {
        blocked = (await owner.query("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=680068 AND NOT granted) blocked")).rows[0].blocked as boolean;
        if (blocked) break; await setTimeout(10);
      }
      assert.ok(blocked, 'La lectura debe estar dentro de PostgreSQL con su snapshot adquirido');
      inserted = await dated([day+'T15:00:00.124Z']);
      await gate.query('SELECT pg_advisory_unlock(680068)'); assert.deepEqual(await pending, before);
    } finally {
      await gate.query('SELECT pg_advisory_unlock(680068)'); await pending?.catch(()=>{}); gate.release();
      await owner.query('DROP POLICY sales_test_gate ON sgci.sales');
      await owner.query('ALTER TABLE sgci.sales DISABLE ROW LEVEL SECURITY'); await owner.query('DROP FUNCTION sgci.sales_test_gate()');
    }
    const after = await list(query); assert.equal(after.total,'12'); assert.equal(after.sales[0]!.id, inserted[0]);
    const continued = await list(query+'&after='+before.next);
    assert.equal(continued.total,'12'); assert.equal(continued.offset,'11'); assert.deepEqual(continued.sales,last.sales);
  });
  await t.test('T68 cursor agotado mantiene el total filtrado', async () => {
    const query = 'from=2004-05-06&through=2004-05-06&limit=10';
    const first = await list(query); const last = await list(query+'&after='+first.next); const row = last.sales.at(-1)!;
    const after = Buffer.from(JSON.stringify([1,'2004-05-06','2004-05-06',null,10,row.createdAt,row.id])).toString('base64url');
    assert.deepEqual(await list(query+'&after='+after), { sales: [], next: null, total: '12', offset: '12', limit: 10 });
  });
  for (const [count, clients] of [[10000,2],[20000,5]] as const) await t.test(`T68 medición dirigida: ${count} ventas con cinco líneas, ${clients} clientes`, async () => {
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      if (count === 10000) await client.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock)
        SELECT ('68000002-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'T68-'||n,'Producto histórico '||n,'',0.10,0 FROM generate_series(1,5) n`);
      const start = count === 10000 ? 1 : 10001;
      await client.query(`INSERT INTO sgci.sales(id,responsible_id,username,display_name,current_revision_id,created_at)
        SELECT ('68000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,$1,$2,$3,
          ('68000001-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,'2005-06-07T15:00:00.000Z' FROM generate_series($4::integer,$5::integer) n`,
        [admin.principal.userId,admin.principal.username,admin.principal.displayName,start,count]);
      await client.query(`INSERT INTO sgci.sale_revisions(id,sale_id,total,reviewed_at)
        SELECT ('68000001-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,('68000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,0.50,'2005-06-07T15:00:00.000Z'
        FROM generate_series($1::integer,$2::integer) n`,[start,count]);
      await client.query(`INSERT INTO sgci.sale_lines(revision_id,product_id,product_code,product_name,product_description,quantity,unit_price,subtotal)
        SELECT ('68000001-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,p.id,p.code,p.name,'',1,0.10,0.10
        FROM generate_series($1::integer,$2::integer) n CROSS JOIN sgci.products p WHERE p.code LIKE 'T68-%'`,[start,count]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    await owner.query('ANALYZE sgci.sales'); await owner.query('ANALYZE sgci.sale_revisions'); await owner.query('ANALYZE sgci.sale_lines');
    const query = 'from=2005-06-07&through=2005-06-07'; const first = await list(query);
    assert.equal(first.total,String(count)); assert.ok(first.sales.every(s => s.productSummary.itemCount === 5 && s.productSummary.items.length === 3));
    const queries = [query,query+'&limit=10',query+'&state=CONFIRMADA',query+'&after='+first.next];
    for (const q of queries) await list(q);
    const samples: number[] = []; let maximumBytes = 0;
    await Promise.all(Array.from({length:clients},async (_v, index) => {
      for (let n=0;n<100;n++) {
        const start = performance.now(); const page = await list(queries[n%queries.length]!, readers[index%readers.length]!);
        assert.equal(page.total,n%queries.length === 2 ? '0' : String(count));
        samples.push(performance.now()-start); maximumBytes = Math.max(maximumBytes,Buffer.byteLength(JSON.stringify(page)));
      }
    }));
    samples.sort((a,b)=>a-b); t.diagnostic(JSON.stringify({ sales:count,linesPerSale:5,clients,requests:samples.length,errors:0,
      p50Ms:samples[Math.ceil(samples.length*.5)-1],p95Ms:samples[Math.ceil(samples.length*.95)-1],maxMs:samples.at(-1),maximumBytes,
      node:process.version,postgresql:(await owner.query('SHOW server_version')).rows[0].server_version }));
  });
  await t.test('error de persistencia no se presenta como vacío ni expone SQL o credenciales', async () => {
    assert.deepEqual(diagnostics, []);
    const sale = (await list()).sales[0]!;
    await owner.query(`REVOKE SELECT ON sgci.sales FROM "${appUser}"`);
    try {
      for (const path of ['/sales?' + period, '/sales/' + sale.id]) {
        const response = await call(path); const requestId = response.headers.get('X-Request-Id');
        const body = await error(response, 'INTERNAL_ERROR', 500);
        assert.deepEqual(body, { error: { code: 'INTERNAL_ERROR', message: 'Ocurrió un error interno.', requestId } });
        assert.equal(diagnostics.at(-1), requestId);
      }
      assert.equal(diagnostics.length, 2);
    } finally { await owner.query(`GRANT SELECT ON sgci.sales TO "${appUser}"`); }
    assert.equal((await get(sale)).id, sale.id);
  });
});
