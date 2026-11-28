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

const env = { NODE_ENV: 'production', AUTH_WEB_ORIGIN: 'https://sgci.onrender.com',
  AUTH_TRUSTED_PROXY: '127.0.0.1', AUTH_PROXY_MODE: 'render-free',
  RENDER: 'true', RENDER_EXTERNAL_URL: 'https://sgci.onrender.com' };

test('perfil Render solo se habilita explícitamente en su origen HTTPS y peer medidos', () => {
  assert.equal(readAuthConfig(env).proxyMode, 'render-free');
  for (const override of [{ RENDER: undefined }, { NODE_ENV: 'test' },
    { AUTH_TRUSTED_PROXY: undefined }, { AUTH_TRUSTED_PROXY: '::1' },
    { AUTH_TRUSTED_PROXY: '10.0.0.1' }, { AUTH_PROXY_MODE: 'true' },
    { RENDER_EXTERNAL_URL: 'https://other.onrender.com' },
    { AUTH_WEB_ORIGIN: 'https://sgci.example', RENDER_EXTERNAL_URL: 'https://sgci.example' },
    { AUTH_WEB_ORIGIN: 'https://sgci.onrender.com:444', RENDER_EXTERNAL_URL: 'https://sgci.onrender.com:444' }]) {
    assert.throws(() => readAuthConfig({ ...env, ...override }));
  }
});

test('Render: identidad del borde estable ante prefijos falsos y saltos internos variables', async t => {
  const config = readAuthConfig(env);
  const logins: string[] = [];
  const service = { config, login: async (_u: string, _p: string, ip: string) => {
    logins.push(ip); return { token: 'synthetic-token', principal: { role: 'ADMINISTRADOR' } };
  } } as unknown as AuthService;
  const routes = Router();
  routes.use(createAuthRoutes(service));
  routes.get('/identity', (req, res) => res.json({ ip: req.ip, ips: req.ips, secure: req.secure,
    overrides: ['forwarded', 'x-forwarded-host', 'x-real-ip', 'true-client-ip'].some(key => key in req.headers) }));
  const app = createApp(routes, undefined, undefined, config);
  const trust = app.get('trust proxy fn') as (ip: string, hop: number) => boolean;
  assert.equal(trust('127.0.0.1', 0), true);
  assert.equal(trust('::ffff:127.0.0.1', 0), true);
  assert.equal(trust('127.0.0.1', 1), false);
  assert.equal(trust('10.0.0.1', 0), false);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as AddressInfo).port;
  const send = (headers: Record<string, string | string[]>, path = '/api/auth/web/login') =>
    new Promise<{ status: number; cookie: string[] | undefined; body: string }>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, method: path.endsWith('login') ? 'POST' : 'GET', headers }, res => {
        let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, cookie: res.headers['set-cookie'], body }));
      });
      req.on('error', reject); req.end(path.endsWith('login') ? JSON.stringify({ username: 'synthetic', password: 'synthetic' }) : undefined);
    });
  const headers = { Host: 'sgci.onrender.com', Origin: env.AUTH_WEB_ORIGIN, 'Content-Type': 'application/json',
    'X-Forwarded-Proto': 'https', 'CF-Connecting-IP': '198.51.100.7',
    'X-Forwarded-For': '198.51.100.7, 192.0.2.20, 192.0.2.30' };
  for (const xff of [headers['X-Forwarded-For'], '203.0.113.9, 198.51.100.7, 192.0.2.21, 192.0.2.31',
    '127.0.0.1, 203.0.113.9, 198.51.100.7, 192.0.2.22, 192.0.2.32']) {
    const response = await send({ ...headers, 'X-Forwarded-For': xff });
    assert.equal(response.status, 200);
    assert.match(response.cookie![0]!, /^__Host-sgci_session=/);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(response.cookie![0]!.includes(flag));
    assert.doesNotMatch(response.cookie![0]!, /Domain=/);
  }
  assert.deepEqual(logins, ['198.51.100.7', '198.51.100.7', '198.51.100.7']);
  assert.equal((await send({ ...headers, 'CF-Connecting-IP': '2001:db8::7',
    'X-Forwarded-For': '2001:db8::7, 192.0.2.22, 192.0.2.32' })).status, 200);
  assert.equal(logins.at(-1), '2001:db8::7');
  const identity = await send({ ...headers, Forwarded: 'for=203.0.113.9;proto=http',
    'X-Forwarded-Host': 'evil.example', 'X-Real-IP': '203.0.113.9', 'True-Client-IP': '203.0.113.9' }, '/api/identity');
  assert.deepEqual(JSON.parse(identity.body), { ip: '198.51.100.7', ips: ['198.51.100.7'], secure: true, overrides: false });
  for (const override of [{ 'CF-Connecting-IP': '' }, { 'CF-Connecting-IP': 'invalid' },
    { 'CF-Connecting-IP': ['198.51.100.7', '203.0.113.9'] }, { 'CF-Connecting-IP': '203.0.113.9' },
    { 'X-Forwarded-For': '198.51.100.7, 192.0.2.20' },
    { 'X-Forwarded-For': '198.51.100.7, 192.0.2.20, 192.0.2.30, 192.0.2.40' },
    { 'X-Forwarded-For': 'invalid, 198.51.100.7, 192.0.2.20, 192.0.2.30' },
    { 'X-Forwarded-For': Array(17).fill('198.51.100.7').join(', ') },
    { 'X-Forwarded-Proto': ['http', 'https'] }, { 'X-Forwarded-Proto': 'http' },
    { Host: 'evil.example' }, { Origin: '' }, { Origin: 'https://evil.example' }]) {
    assert.equal((await send({ ...headers, ...override })).status, 403);
  }
  assert.equal(logins.length, 4, 'invalid proxy/origin never reaches authentication');
});
