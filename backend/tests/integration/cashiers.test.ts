import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { AuthService, createInitialAdministrator } from '../../src/auth/service.ts';
import { createAuthRoutes } from '../../src/auth/http.ts';
import { createCashierRoutes } from '../../src/cashiers/http.ts';

const password = 'Frase exclusiva del ensayo de Cajeros';
const origin = 'http://localhost:5173';

test('gestión de Cajeros por HTTP y PostgreSQL reales', { timeout: 120000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const owner = createDatabasePool(config);
  t.after(() => owner.end());
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  await applyMigrations(owner);
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser, config.user);
  assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  await owner.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await owner.query(`GRANT SELECT ON sgci.users, sgci.schema_migrations TO "${appUser}"`);
  await owner.query(`GRANT INSERT(id,username,display_name,password_hash), UPDATE(id,username,display_name,active,password_hash) ON sgci.users TO "${appUser}"`);
  await owner.query(`GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO "${appUser}"`);
  const pool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(() => pool.end());
  await createInitialAdministrator(owner, 'admin', 'Administrador', password);
  const adminId = (await owner.query("SELECT id FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].id as string;
  const auth = new AuthService(pool, readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin }));
  const routes = createAuthRoutes(auth);
  routes.use(createCashierRoutes(auth));
  const diagnostics: string[] = [];
  const server = createApp(routes, id => diagnostics.push(id)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/cashiers`;
  const admin = await auth.login('admin', password, '192.0.2.1', 'WEB');
  const cookie = `sgci_session=${admin.token}`;
  const call = (path = '', body?: unknown, credentials: Record<string, string> = { Cookie: cookie }) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...credentials },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let id = '';
  await t.test('alta identificable, hash privado y duplicados concurrentes sin distinción de mayúsculas', async () => {
    const body = { username: 'Caja.Uno', displayName: 'Caja uno', password };
    const results = await Promise.all([call('', body), call('', { ...body, username: 'caja.uno' })]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const data = await results.find(r => r.status === 201)!.json();
    assert.deepEqual(Object.keys(data.cashier).sort(), ['active', 'displayName', 'id', 'username']);
    assert.equal(data.cashier.username, 'caja.uno');
    assert.equal(data.cashier.active, true);
    id = data.cashier.id;
    const row = (await owner.query('SELECT * FROM sgci.users WHERE id=$1', [id])).rows[0];
    assert.equal(row.role, 'CAJERO');
    assert.match(row.password_hash, /^scrypt\$/);
    assert.notEqual(row.password_hash, password);
  });
  await t.test('solo Administrador Web; no basta un rol o canal enviado por cliente', async () => {
    const cashier = await auth.login('caja.uno', password, '192.0.2.2', 'WEB');
    const mobile = await auth.login('admin', password, '192.0.2.2', 'MOBILE');
    const actions: Array<[string, unknown?]> = [[''], [`/${id}`], ['', { username: 'nuevo', displayName: 'Nuevo', password }],
      [`/${id}/identity`, { username: 'otro', displayName: 'Otro' }], [`/${id}/activation`, { active: false }], [`/${id}/password`, { password }]];
    for (const [path, body] of actions) {
      assert.equal((await call(path, body, {})).status, 401);
      assert.equal((await call(path, body, { Cookie: `sgci_session=${cashier.token}`, 'X-Role': 'ADMINISTRADOR' })).status, 403);
      assert.equal((await call(path, body, { Authorization: `Bearer ${mobile.token}`, 'X-Channel': 'WEB' })).status, 403);
    }
    assert.equal((await call(`/${id}/activation`, { active: false }, { Cookie: cookie, Origin: 'https://otro.example' })).status, 403);
    for (const [path, body] of actions.filter(([path]) => path.includes(id))) {
      assert.equal((await call(path.replace(id, adminId), body)).status, 404);
    }
  });
  await t.test('entradas inválidas y roles rechazados; edición conserva identidad e historia', async () => {
    for (const extra of [{ role: 'ADMINISTRADOR' }, { active: false }, { id: randomUUID() }]) {
      assert.equal((await call('', { username: 'otro', displayName: 'Otro', password, ...extra })).status, 400);
    }
    for (const body of [{ username: 'xx', displayName: 'Otro' }, { username: 'otro', displayName: ' ' },
      { username: 'otro', displayName: 'Otro', role: 'ADMINISTRADOR' }]) {
      assert.equal((await call(`/${id}/identity`, body)).status, 400);
    }
    assert.equal((await call(`/${id}/password`, { password: 'corta' })).status, 400);
    assert.equal((await call(`/${id}/activation`, { active: 'false' })).status, 400);
    const session = await auth.login('caja.uno', password, '192.0.2.3', 'WEB');
    const edited = await call(`/${id}/identity`, { username: 'Caja.Editada', displayName: 'Caja editada' });
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).cashier.id, id);
    assert.equal((await auth.authenticate(session.token, 'WEB')).userId, id);
    assert.equal((await auth.authenticate(session.token, 'WEB')).username, 'caja.editada');
    assert.equal((await call(`/${id}/identity`, { username: 'admin', displayName: 'Colisión' })).status, 409);
    assert.equal((await (await call(`/${id}`)).json()).cashier.displayName, 'Caja editada');
    assert.equal((await fetch(`${base}/${id}`, { method: 'DELETE', headers: { Cookie: cookie, Origin: origin } })).status, 404);
  });
  await t.test('desactivar bloquea acceso y sesiones previas; reactivar no recupera sesiones ni borra referencias', async () => {
    const sessions = await Promise.all((['WEB', 'MOBILE'] as const).map(channel => auth.login('caja.editada', password, '192.0.2.4', channel)));
    const count = (await owner.query('SELECT count(*) FROM sgci.sessions WHERE user_id=$1', [id])).rows[0].count;
    assert.equal((await call(`/${id}/activation`, { active: false })).status, 200);
    for (const session of sessions) await assert.rejects(auth.authenticate(session.token, session.principal.channel), { code: 'UNAUTHENTICATED' });
    await assert.rejects(auth.login('caja.editada', password, '192.0.2.4', 'WEB'), { code: 'AUTH_FAILED' });
    assert.equal((await owner.query('SELECT count(*) FROM sgci.sessions WHERE user_id=$1', [id])).rows[0].count, count);
    assert.equal((await call(`/${id}/activation`, { active: true })).status, 200);
    for (const session of sessions) await assert.rejects(auth.authenticate(session.token, session.principal.channel));
    assert.equal((await auth.login('caja.editada', password, '192.0.2.4', 'WEB')).principal.userId, id);
  });
  await t.test('restablecimiento invalida todos los canales y serializa login concurrente', async () => {
    const sessions = await Promise.all((['WEB', 'MOBILE'] as const).map(channel => auth.login('caja.editada', password, '192.0.2.5', channel)));
    const replacement = 'Nueva frase exclusiva de este ensayo';
    const [login, reset] = await Promise.allSettled([
      auth.login('caja.editada', password, '192.0.2.5', 'WEB'), call(`/${id}/password`, { password: replacement }),
    ]);
    assert.equal(reset.status, 'fulfilled');
    if (reset.status === 'fulfilled') assert.equal(reset.value.status, 200);
    if (login.status === 'fulfilled') sessions.push(login.value);
    else assert.equal(login.reason.code, 'AUTH_FAILED');
    for (const session of sessions) await assert.rejects(auth.authenticate(session.token, session.principal.channel));
    await assert.rejects(auth.login('caja.editada', password, '192.0.2.5', 'WEB'), { code: 'AUTH_FAILED' });
    assert.equal((await auth.login('caja.editada', replacement, '192.0.2.5', 'MOBILE')).principal.userId, id);
  });
  await t.test('rol SQL mínimo impide Administradores, cambio de rol, borrado y alteración del esquema', async () => {
    await assert.rejects(pool.query(`INSERT INTO sgci.users(id,username,display_name,password_hash,role) VALUES($1,'otro.admin','Otro','hash','ADMINISTRADOR')`, [randomUUID()]), { code: '42501' });
    await assert.rejects(pool.query("UPDATE sgci.users SET role='ADMINISTRADOR' WHERE id=$1", [id]), { code: '42501' });
    await assert.rejects(pool.query('UPDATE sgci.users SET active=false WHERE id=$1', [adminId]));
    await assert.rejects(pool.query('DELETE FROM sgci.users WHERE id=$1', [id]), { code: '42501' });
    await assert.rejects(pool.query('ALTER TABLE sgci.users ADD COLUMN forbidden text'), { code: '42501' });
  });
  await t.test('listado acotado a 100 sin Administrador y recorrido de todas las páginas', async () => {
    const hash = (await owner.query('SELECT password_hash FROM sgci.users WHERE id=$1', [id])).rows[0].password_hash;
    await owner.query(`INSERT INTO sgci.users(id,username,display_name,password_hash)
      SELECT gen_random_uuid(), 'pagina.' || n, 'Cajero ' || n, $1 FROM generate_series(1,101) n`, [hash]);
    const first = await (await call()).json();
    assert.equal(first.cashiers.length, 100);
    const second = await (await call(`?after=${first.next}`)).json();
    assert.equal(second.cashiers.length, 2);
    assert.equal(second.next, null);
    const ids = [...first.cashiers, ...second.cashiers].map((row: { id: string }) => row.id);
    assert.equal(new Set(ids).size, 102);
    assert.ok(!ids.includes(adminId));
    assert.equal((await call('?after=invalido')).status, 400);
    assert.equal((await call('?limit=1000')).status, 400);
    assert.deepEqual(diagnostics, []);
  });
});
