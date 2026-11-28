import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createApp } from '../../src/app.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { readAuthConfig } from '../../src/auth/config.ts';
import { createAuthRoutes, requireSession } from '../../src/auth/http.ts';
import { AuthService, createInitialAdministrator, digest } from '../../src/auth/service.ts';
import { hashPassword, verifyPassword } from '../../src/auth/password.ts';

const password = 'Una frase exclusiva de pruebas 2026';
const origin = 'http://localhost:5173';

test('autenticación y autorización con PostgreSQL real', { timeout: 120000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  await pool.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  await applyMigrations(pool);
  const authConfig = readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: origin });
  const appUser = process.env.SGCI_TEST_APP_USER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.ok(process.env.SGCI_TEST_APP_PASSWORD);
  assert.notEqual(appUser, config.user);
  await pool.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
  await pool.query(`GRANT SELECT ON sgci.users, sgci.schema_migrations TO "${appUser}"`);
  // PostgreSQL requires UPDATE on a column for FOR SHARE; the immutable-id trigger prevents changing it.
  await pool.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO "${appUser}"`);
  const appPool = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(() => appPool.end());
  const service = new AuthService(appPool, authConfig);
  const cashierId = randomUUID();
  const secondId = randomUUID();
  const hash = await hashPassword(password);
  await pool.query(`INSERT INTO sgci.users (id,username,display_name,password_hash,role)
    VALUES ($1,'cajero.uno','Primer cajero',$3,'CAJERO'), ($2,'cajero.dos','Segundo cajero',$3,'CAJERO')`, [cashierId, secondId, hash]);

  await t.test('rol HTTP restringido: sin DDL, altas de usuarios, cambio de roles ni borrado de historia', async () => {
    await assert.rejects(appPool.query('CREATE TABLE sgci.forbidden(id integer)'), { code:'42501' });
    await assert.rejects(appPool.query("UPDATE sgci.users SET role='ADMINISTRADOR' WHERE id=$1",[cashierId]),{code:'42501'});
    await assert.rejects(appPool.query('UPDATE sgci.users SET id=$2 WHERE id=$1',[cashierId,randomUUID()]));
    await assert.rejects(appPool.query('DELETE FROM sgci.users WHERE id=$1',[cashierId]),{code:'42501'});
    await assert.rejects(appPool.query(`INSERT INTO sgci.users (id,username,display_name,password_hash,role)
      VALUES ($1,'prohibido','Prohibido',$2,'CAJERO')`,[randomUUID(),hash]),{code:'42501'});
  });

  await t.test('Administrador inicial único, preparación concurrente y CLI sin filtración', async () => {
    const results = await Promise.allSettled([
      createInitialAdministrator(pool, 'Admin', 'Administrador', password),
      createInitialAdministrator(pool, 'otro.admin', 'Otro', password),
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    const users = await pool.query("SELECT * FROM sgci.users WHERE role = 'ADMINISTRADOR'");
    assert.equal(users.rows.length, 1);
    assert.equal(await verifyPassword(password, users.rows[0].password_hash), true);
    await assert.rejects(pool.query("UPDATE sgci.users SET role = 'ADMINISTRADOR' WHERE id = $1", [cashierId]));
    await assert.rejects(pool.query("UPDATE sgci.users SET active = false WHERE role = 'ADMINISTRADOR'"));
    await assert.rejects(pool.query(`INSERT INTO sgci.users (id,username,display_name,password_hash,role)
      VALUES ($1,'cajero.uno','Duplicado',$2,'CAJERO')`, [randomUUID(), hash]), { code: '23505' });
    const env = { ...process.env, SGCI_ADMIN_USERNAME: 'tercero', SGCI_ADMIN_NAME: 'Tercero', SGCI_ADMIN_PASSWORD: password };
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../src/auth/bootstrap.ts', import.meta.url))],
      { env, encoding: 'utf8', timeout: 10000, windowsHide: true });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), 'No se pudo crear el Administrador inicial.');
    assert.doesNotMatch(result.stdout + result.stderr, /Una frase|scrypt|SELECT|stack/);
  });

  await t.test('sesiones opacas separadas por canal; reiniciar el servicio conserva sesión y cierre', async () => {
    const web = await service.login('CAJERO.UNO', password, '192.0.2.1', 'WEB');
    const mobile = await service.login('cajero.uno', password, '192.0.2.1', 'MOBILE');
    assert.notEqual(web.token, mobile.token);
    const stored = await pool.query('SELECT * FROM sgci.sessions WHERE user_id = $1', [cashierId]);
    assert.equal(stored.rows.length, 2);
    assert.ok(stored.rows.every(row => row.token_hash !== web.token && row.token_hash !== mobile.token));
    assert.equal((await new AuthService(appPool, authConfig).authenticate(web.token, 'WEB')).role, 'CAJERO');
    await assert.rejects(service.authenticate(mobile.token, 'WEB'), { code: 'UNAUTHENTICATED' });
    await assert.rejects(service.authenticate(web.token, 'MOBILE'), { code: 'UNAUTHENTICATED' });
    await assert.rejects(service.authenticate(web.token.slice(0, 42) + (web.token.endsWith('A') ? 'B' : 'A'), 'WEB'));
    await service.authenticate(web.token, 'WEB', true);
    await assert.rejects(new AuthService(appPool, authConfig).authenticate(web.token, 'WEB'));
    await service.authenticate(mobile.token, 'MOBILE');
  });

  await t.test('inactividad de 30 minutos, vigencia absoluta de 8 horas y actividad sin ampliar el máximo', async () => {
    const idle = await service.login('cajero.uno', password, '192.0.2.2', 'WEB');
    await pool.query(`UPDATE sgci.sessions SET created_at=clock_timestamp()-interval '31 minutes',
      last_seen_at=clock_timestamp()-interval '30 minutes' WHERE token_hash=$1`, [digest(idle.token)]);
    await assert.rejects(service.authenticate(idle.token, 'WEB'), { code: 'UNAUTHENTICATED' });
    const absolute = await service.login('cajero.uno', password, '192.0.2.2', 'MOBILE');
    await pool.query(`UPDATE sgci.sessions SET created_at=clock_timestamp()-interval '8 hours',
      expires_at=clock_timestamp()-interval '1 millisecond' WHERE token_hash=$1`, [digest(absolute.token)]);
    await assert.rejects(service.authenticate(absolute.token, 'MOBILE'));
    const active = await service.login('cajero.uno', password, '192.0.2.2', 'WEB');
    await pool.query(`UPDATE sgci.sessions SET created_at=clock_timestamp()-interval '29 minutes',
      last_seen_at=clock_timestamp()-interval '29 minutes' WHERE token_hash=$1`, [digest(active.token)]);
    const identity = await service.authenticate(active.token, 'WEB');
    assert.equal(identity.expiresAt.getTime(), active.principal.expiresAt.getTime());
    const row = (await pool.query('SELECT last_seen_at > clock_timestamp()-interval \'1 minute\' AS fresh FROM sgci.sessions WHERE token_hash=$1', [digest(active.token)])).rows[0];
    assert.equal(row.fresh, true);
  });

  await t.test('desactivación y cambio de contraseña revocan ambos canales incluso tras reactivar', async () => {
    const before = await Promise.all(['WEB', 'MOBILE'].map(channel => service.login('cajero.uno', password, '192.0.2.3', channel as 'WEB' | 'MOBILE')));
    await pool.query('UPDATE sgci.users SET active = false WHERE id = $1', [cashierId]);
    for (const session of before) await assert.rejects(service.authenticate(session.token, session.principal.channel));
    await assert.rejects(service.login('cajero.uno', password, '192.0.2.3', 'WEB'), { code: 'AUTH_FAILED' });
    await pool.query('UPDATE sgci.users SET active = true WHERE id = $1', [cashierId]);
    for (const session of before) await assert.rejects(service.authenticate(session.token, session.principal.channel));
    const newer = await service.login('cajero.uno', password, '192.0.2.3', 'MOBILE');
    await pool.query('UPDATE sgci.users SET password_hash = $2 WHERE id = $1', [cashierId, await hashPassword(password)]);
    await assert.rejects(service.authenticate(newer.token, 'MOBILE'));
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('cinco fallos concurrentes por cuenta bloquean otras IP; bloqueo no se prolonga por intentos', async () => {
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) =>
      service.login('cajero.uno', 'incorrecta', `192.0.2.${10+i}`, 'WEB')));
    assert.equal(results.filter(r => r.status === 'rejected' && r.reason.code === 'AUTH_FAILED').length, 4);
    assert.equal(results.filter(r => r.status === 'rejected' && r.reason.code === 'AUTH_THROTTLED').length, 1);
    const key = `account:${digest('cajero.uno')}`;
    const before = (await pool.query('SELECT * FROM sgci.login_limits WHERE key=$1', [key])).rows[0];
    assert.equal(before.failures.length, 5);
    assert.equal(before.blocked_until.getTime() - before.failures[4].getTime(), 15 * 60000);
    await assert.rejects(service.login('cajero.uno', password, '192.0.2.99', 'MOBILE'), { code: 'AUTH_THROTTLED' });
    assert.equal((await pool.query('SELECT blocked_until FROM sgci.login_limits WHERE key=$1', [key])).rows[0].blocked_until.getTime(), before.blocked_until.getTime());
    await service.login('cajero.dos', password, '192.0.2.98', 'WEB');
    await pool.query(`UPDATE sgci.login_limits SET failures=ARRAY[clock_timestamp()-interval '16 minutes'],
      blocked_until=clock_timestamp()-interval '1 millisecond' WHERE key=$1`, [key]);
    await service.login('cajero.uno', password, '192.0.2.99', 'WEB');
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('login concurrente con desactivación nunca deja utilizable una sesión anterior', async () => {
    const [login, deactivated] = await Promise.allSettled([
      service.login('cajero.uno', password, '192.0.2.88', 'WEB'),
      pool.query('UPDATE sgci.users SET active=false WHERE id=$1',[cashierId]),
    ]);
    assert.equal(deactivated.status,'fulfilled');
    if(login.status==='fulfilled') await assert.rejects(service.authenticate(login.value.token,'WEB'));
    else assert.equal(login.reason.code,'AUTH_FAILED');
    await pool.query('UPDATE sgci.users SET active=true WHERE id=$1',[cashierId]);
    if(login.status==='fulfilled') await assert.rejects(service.authenticate(login.value.token,'WEB'));
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('cinco fallos por IP contra cuentas distintas bloquean el origen, incluidos usuarios inexistentes', async () => {
    for (let i=0; i<5; i++) await assert.rejects(service.login(`inexistente${i}`, 'incorrecta', '192.0.2.55', 'MOBILE'),
      { code: i === 4 ? 'AUTH_THROTTLED' : 'AUTH_FAILED' });
    await assert.rejects(service.login('cajero.dos', password, '::ffff:192.0.2.55', 'WEB'), { code: 'AUTH_THROTTLED' });
    await service.login('cajero.dos', password, '192.0.2.56', 'WEB');
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('ventana móvil descarta fallos vencidos; un éxito no borra fallos recientes', async () => {
    const key = `account:${digest('cajero.uno')}`;
    await pool.query(`INSERT INTO sgci.login_limits (key,failures) VALUES ($1,
      ARRAY[clock_timestamp()-interval '16 minutes',clock_timestamp()-interval '16 minutes',
      clock_timestamp()-interval '16 minutes',clock_timestamp()-interval '16 minutes'])`, [key]);
    await assert.rejects(service.login('cajero.uno','incorrecta','192.0.2.70','WEB'), { code:'AUTH_FAILED' });
    await service.login('cajero.uno',password,'192.0.2.70','WEB');
    assert.equal((await pool.query('SELECT cardinality(failures) AS count FROM sgci.login_limits WHERE key=$1',[key])).rows[0].count,1);
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('HTTP real: sesión, cookies, CSRF, permisos por propietario y cabeceras de canal/IP falsas', async sub => {
    const routes = createAuthRoutes(service);
    routes.post('/test/admin', requireSession(service, 'users.manage'), (_req,res) => res.json({ok:true}));
    // The owner is resolved server-side; body.ownerId cannot select it.
    routes.post('/test/own', requireSession(service, 'sales.collect', async () => secondId), (_req,res) => res.json({ok:true}));
    const app = createApp(routes);
    const server = app.listen(0,'127.0.0.1');
    sub.after(async () => { const closed=once(server,'close');server.closeAllConnections();server.close();await closed; });
    await once(server,'listening');
    const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const post=(path:string,body:unknown,headers:Record<string,string>={}) => fetch(url+path,
      {method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify(body)});
    const web=await post('/auth/web/login',{username:'cajero.uno',password});
    assert.equal(web.status,200);
    const setCookie=web.headers.get('set-cookie')!;
    assert.match(setCookie,/HttpOnly/);assert.match(setCookie,/SameSite=Strict/);
    const cookie=setCookie.split(';')[0]!;
    assert.doesNotMatch(await web.text(), /sessionToken|password|token_hash|scrypt/);
    assert.equal((await fetch(url+'/auth/session',{headers:{Cookie:cookie}})).status,200);
    assert.equal((await post('/test/admin',{}, {Cookie:cookie,'X-Role':'ADMINISTRADOR'})).status,403);
    assert.equal((await post('/test/own',{ownerId:cashierId},{Cookie:cookie})).status,403);
    const adminName=(await pool.query("SELECT username FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].username;
    const admin=await post('/auth/web/login',{username:adminName,password});
    const adminCookie=admin.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await post('/test/admin',{}, {Cookie:adminCookie})).status,200);
    assert.equal((await post('/auth/web/login',{username:'cajero.uno',password},{Origin:'https://evil.example'})).status,403);
    assert.equal((await post('/auth/web/login',{username:'cajero.uno',password,role:'ADMINISTRADOR'})).status,400);
    assert.equal((await post('/auth/logout',{}, {Cookie:cookie,Origin:'https://evil.example'})).status,403);
    const mobile=await post('/auth/mobile/login',{username:'cajero.uno',password});
    const mobileData=await mobile.json();
    assert.equal(mobile.status,200);
    const authorization=`Bearer ${mobileData.sessionToken}`;
    assert.equal((await post('/test/admin',{}, {Authorization:authorization,'X-Channel':'WEB'})).status,403);
    assert.equal((await fetch(url+'/auth/session',{headers:{Cookie:`sgci_session=${mobileData.sessionToken}`,'X-Channel':'WEB'}})).status,401);
    assert.equal((await fetch(url+'/auth/session',{headers:{Cookie:cookie,Authorization:authorization}})).status,401);
    assert.equal((await post('/auth/logout',{}, {Cookie:cookie})).status,204);
    assert.equal((await fetch(url+'/auth/session',{headers:{Cookie:cookie}})).status,401);
    assert.equal((await fetch(url+'/auth/session',{headers:{Authorization:authorization}})).status,200);
    assert.equal((await post('/auth/logout',{}, {Authorization:authorization})).status,204);
    assert.equal((await fetch(url+'/auth/session',{headers:{Authorization:authorization}})).status,401);
    for(let i=0;i<5;i++) {
      const r=await post('/auth/mobile/login',{username:`ghost${i}`,password:'incorrecta'},{'X-Forwarded-For':`192.0.2.${i}`});
      assert.equal(r.status,i===4?429:401);
      assert.doesNotMatch(await r.text(),/ghost|incorrecta|scrypt|password_hash|stack/);
    }
    assert.equal((await post('/auth/mobile/login',{username:'cajero.dos',password},{'X-Forwarded-For':'203.0.113.99'})).status,429);
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('Render conserva P1 por cliente aunque roten los proxies y los prefijos XFF falsos', async sub => {
    const renderOrigin = 'https://sgci.onrender.com';
    const renderConfig = readAuthConfig({ NODE_ENV: 'production', AUTH_WEB_ORIGIN: renderOrigin,
      AUTH_TRUSTED_PROXY: '127.0.0.1', AUTH_PROXY_MODE: 'render-free', RENDER: 'true', RENDER_EXTERNAL_URL: renderOrigin });
    const app = createApp(createAuthRoutes(new AuthService(appPool, renderConfig)), undefined, undefined, renderConfig);
    const server = app.listen(0, '127.0.0.1');
    sub.after(async () => { const closed = once(server, 'close'); server.closeAllConnections(); server.close(); await closed; });
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/web/login`;
    const login = (username: string, client: string, attempt: number) => new Promise<number>((resolve, reject) => {
      const req = request(url, { method: 'POST', headers: {
        'Content-Type': 'application/json', Origin: renderOrigin, Host: 'sgci.onrender.com',
        'X-Forwarded-Proto': 'https', 'CF-Connecting-IP': client,
        'X-Forwarded-For': `203.0.113.${attempt}, ${client}, 192.0.2.${attempt}, 192.0.2.${100 + attempt}`,
      } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode!)); });
      req.on('error', reject); req.end(JSON.stringify({ username, password }));
    });
    for (let i = 0; i < 5; i++) {
      const response = await login(`render.inexistente${i}`, '198.51.100.7', i);
      assert.equal(response, i === 4 ? 429 : 401);
    }
    const blocked = await login('cajero.dos', '198.51.100.7', 5);
    assert.equal(blocked, 429);
    const other = await login('cajero.dos', '198.51.100.8', 6);
    assert.equal(other, 200);
    const persisted = await pool.query('SELECT cardinality(failures) AS failures FROM sgci.login_limits WHERE key=$1',
      [`ip:${digest('198.51.100.7')}`]);
    assert.equal(persisted.rows[0].failures, 5);
    await pool.query('TRUNCATE sgci.login_limits');
  });

  await t.test('producción rechaza HTTP y solo confía en el proxy explícito; cookie Secure sin token en JSON', async sub => {
    const prodConfig=readAuthConfig({NODE_ENV:'production',AUTH_WEB_ORIGIN:'https://sgci.example',AUTH_TRUSTED_PROXY:'127.0.0.1'});
    const app=createApp(createAuthRoutes(new AuthService(appPool,prodConfig)));
    app.set('trust proxy',prodConfig.trustedProxy);
    const server=app.listen(0,'127.0.0.1');
    sub.after(async()=>{const closed=once(server,'close');server.closeAllConnections();server.close();await closed;});
    await once(server,'listening');
    const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/auth/web/login`;
    const init={method:'POST',headers:{'Content-Type':'application/json',Origin:'https://sgci.example'},body:JSON.stringify({username:'cajero.uno',password})};
    assert.equal((await fetch(url,init)).status,403);
    const response=await fetch(url,{...init,headers:{...init.headers,'X-Forwarded-Proto':'https'}});
    assert.equal(response.status,200);
    assert.match(response.headers.get('set-cookie')!,/^__Host-sgci_session=.*; Path=\/; HttpOnly; Secure; SameSite=Strict/);
    assert.doesNotMatch(await response.text(),/sessionToken|password|token_hash/);
    // Controlled proxy-header test only; it does not attest deployed TLS.
  });
});
