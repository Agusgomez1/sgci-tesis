import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Router } from 'express';
import { createApp } from '../src/app.ts';
import { readAuthConfig } from '../src/auth/config.ts';
import { createAuthRoutes } from '../src/auth/http.ts';
import type { AuthService } from '../src/auth/service.ts';
import { academicMode, academicTarget, readRemoteConfig } from '../src/remote-config.ts';

const env = { NODE_ENV: 'production', HOST: '0.0.0.0', PORT: '10000',
  AUTH_WEB_ORIGIN: 'https://sgci.onrender.com', AUTH_TRUSTED_PROXY: '127.0.0.1',
  WEB_DIST_DIR: 'web/dist', PGHOST: 'ep-test.neon.tech', PGPORT: '5432', PGDATABASE: 'sgci_academic',
  PGUSER: 'sgci_app', PGPASSWORD: 'synthetic-test-value', PGSSLMODE: 'verify-full',
  RENDER: 'true', RENDER_EXTERNAL_URL: 'https://sgci.onrender.com' };

test('entrega académica limitada al servicio, base, rol, endpoint directo y TLS acordados', () => {
  const url = 'https://sgci-academico.onrender.com';
  const app = { ...env, AUTH_PROXY_MODE: 'render-free', AUTH_WEB_ORIGIN: url, RENDER_EXTERNAL_URL: url,
    PGHOST: 'ep-academic.us-east-1.aws.neon.tech' };
  assert.equal(academicMode(app),'cash');
  assert.equal(academicMode({...app,SGCI_ACADEMIC_PAYMENTS:'simulated'}),'simulated');
  assert.throws(()=>academicMode({...app,SGCI_ACADEMIC_PAYMENTS:'official'}));
  for(const key of ['SGCI_POINT_TOKEN','SGCI_MP_SECRET','MP_ACCESS_TOKEN','QR_CREDENTIAL','ARCA_CERT']) {
    assert.throws(()=>academicTarget({...app,SGCI_ACADEMIC_PAYMENTS:'simulated',[key]:'forbidden'},'sgci_app'));
  }
  const endpoint = academicTarget(app, 'sgci_app');
  assert.match(endpoint, /^[a-f0-9]{64}$/);
  assert.equal(academicTarget({ ...app, PGUSER: 'sgci_migrator' }, 'sgci_migrator'), endpoint);
  assert.notEqual(academicTarget({ ...app, PGHOST: 'ep-other.us-east-1.aws.neon.tech' }, 'sgci_app'), endpoint);
  for (const change of [{ PGUSER: 'sgci_migrator' }, { PGDATABASE: 'sgci_commercial' }, { PGHOST: 'localhost' },
    { PGHOST: 'ep-other-pooler.us-east-1.aws.neon.tech' }, { PGHOST: app.PGHOST + '.invalid' },
    { PGSSLMODE: 'disable' }, { SGCI_TEST_ALLOW_RESET: 'yes' }, { AUTH_WEB_ORIGIN: env.AUTH_WEB_ORIGIN,
      RENDER_EXTERNAL_URL: env.RENDER_EXTERNAL_URL }, { MP_ACCESS_TOKEN: 'blocked' }, { WEB_DIST_DIR: 'other' }]) {
    assert.throws(() => academicTarget({ ...app, ...change }, 'sgci_app'));
  }
});

test('arranque remoto rechaza configuraciones locales, privilegios y secretos ajenos sin revelar valores', () => {
  const remoteEnv = { ...env, AUTH_PROXY_MODE: 'render-free' };
  readRemoteConfig(remoteEnv);
  for (const override of [{ NODE_ENV: 'test' }, { PGUSER: 'sgci_migrator' }, { PGSSLMODE: 'require' },
    { HOST: '127.0.0.1' }, { AUTH_TRUSTED_PROXY: undefined }, { AUTH_TRUSTED_PROXY: 'true' },
    { AUTH_TRUSTED_PROXY: '1' }, { AUTH_TRUSTED_PROXY: '0.0.0.0/0' }, { RENDER: undefined },
    { AUTH_WEB_ORIGIN: 'https://other.onrender.com' }, { WEB_DIST_DIR: undefined },
    { SGCI_DEMO_CA_FILE: 'private-test-value' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { NODE_EXTRA_CA_CERTS: 'private-test-value' }, { MP_ACCESS_TOKEN: 'private-test-value' },
    { ARCA_CERT: 'private-test-value' }, { SGCI_ADMIN_PASSWORD: 'private-test-value' },
    { AUTH_PROXY_MODE: undefined }, { AUTH_PROXY_MODE: 'single-peer' }, { AUTH_PROXY_MODE: 'unknown' },
    { AUTH_TRUSTED_PROXY: '192.0.2.1' }, { AUTH_TRUSTED_PROXY: '::1' },
    { AUTH_WEB_ORIGIN: 'https://custom.example', RENDER_EXTERNAL_URL: 'https://custom.example' }]) {
    assert.throws(() => readRemoteConfig({ ...remoteEnv, ...override }), error => {
      assert.ok(error instanceof Error); assert.doesNotMatch(error.message, /private-test-value/); return true;
    });
  }
});

test('proxy: peer explícito, HTTPS exacto, IP derecha, Origin estricto y cookies seguras', async t => {
  const config = readAuthConfig(env);
  const logins: string[] = [];
  const service = { config, login: async (_u: string, _p: string, ip: string) => {
    logins.push(ip); return { token: 'synthetic-token', principal: { role: 'ADMINISTRADOR' } };
  } } as unknown as AuthService;
  const routes = Router();
  routes.get('/health', (_req, res) => res.json({ status: 'ok' }));
  routes.use(createAuthRoutes(service));
  const server = createApp(routes, undefined, undefined, config).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as AddressInfo).port;
  const send = (headers: Record<string, string>, path = '/api/auth/web/login') => new Promise<{ status: number; cookie: string[] | undefined }>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method: path.endsWith('health') ? 'GET' : 'POST', headers }, res => {
      res.resume(); res.on('end', () => resolve({ status: res.statusCode!, cookie: res.headers['set-cookie'] }));
    });
    req.on('error', reject); req.end(JSON.stringify({ username: 'synthetic', password: 'synthetic' }));
  });
  const headers = { Host: 'sgci.onrender.com', Origin: env.AUTH_WEB_ORIGIN, 'Content-Type': 'application/json',
    'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.90, 198.51.100.7' };
  const accepted = await send(headers);
  assert.equal(accepted.status, 200); assert.deepEqual(logins, ['198.51.100.7']);
  assert.match(accepted.cookie![0]!, /^__Host-sgci_session=/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(accepted.cookie![0]!.includes(flag));
  assert.doesNotMatch(accepted.cookie![0]!, /Domain=/);
  for (const override of [{ Origin: 'https://evil.example' }, { Origin: '' }, { Host: 'evil.example' },
    { 'X-Forwarded-Proto': '' }, { 'X-Forwarded-Proto': 'http' }, { 'X-Forwarded-Proto': 'https, http' },
    { 'X-Forwarded-For': '' }, { 'X-Forwarded-For': 'client' }, { 'X-Forwarded-For': '198.51.100.7:123' }]) {
    assert.equal((await send({ ...headers, ...override })).status, 403);
  }
  assert.equal(logins.length, 1);
  assert.equal((await send({ ...headers, 'X-Forwarded-For': '192.0.2.99, 198.51.100.7',
    'X-Forwarded-Host': 'evil.example', Forwarded: 'proto=http;host=evil.example' })).status, 200);
  assert.equal(logins.at(-1), '198.51.100.7');
  assert.equal((await send({}, '/api/health')).status, 200);
});

test('un peer no autorizado no puede fabricar req.secure con X-Forwarded-Proto', async t => {
  const app = createApp(undefined, undefined, undefined, readAuthConfig({ ...env, AUTH_TRUSTED_PROXY: '192.0.2.1' }));
  const trust = app.get('trust proxy fn') as (ip: string, hop: number) => boolean;
  assert.equal(trust('192.0.2.1', 0), true);
  assert.equal(trust('::ffff:192.0.2.1', 0), true);
  assert.equal(trust('192.0.2.1', 1), false);
  assert.equal(trust('127.0.0.1', 0), false);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
    headers: { Host: 'sgci.onrender.com', 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.1' },
  });
  assert.equal(response.status, 403);
});
