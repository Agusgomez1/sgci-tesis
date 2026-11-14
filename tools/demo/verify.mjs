import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseEnv } from 'node:util';
import { request } from 'node:https';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect as connectTcp } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import mobileConfig from '../../mobile/app.config.cjs';

// Real local TLS and database checks, without logging credentials or session tokens.
// Usage: node tools/demo/verify.mjs <private config directory> <PKI directory>
const directory = resolve(process.argv[2]); const pki = resolve(process.argv[3]);
const env = parseEnv(await readFile(join(directory, 'backend.env'), 'utf8'));
assert.equal(env.HOST, '127.0.0.1'); assert.equal(env.NODE_ENV, 'production');
const ca = await readFile(join(pki, 'ca.crt'));
const admin = parseEnv(await readFile(join(directory, 'administrator.env'), 'utf8'));
function get(path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: 'localhost', port: Number(env.PORT), path, ca, rejectUnauthorized: true, ...options }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', part => body += part);
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers, protocol: res.socket?.getProtocol() }));
    });
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('Timeout')));
    req.end(options.body);
  });
}
const passed = [];
const health = await get('/api/health'); assert.equal(health.status, 200);
passed.push('HTTPS de API con CA y nombre de extremo verificados');
assert.equal((await get('/')).status, 200);
assert.equal((await get('/api/unknown')).status, 404);
for (const path of ['/.env', '/server.key', '/backend.env', '/assets/.env']) assert.equal((await get(path)).status, 404);
passed.push('Web estática y aislamiento de API/archivos privados');
await assert.rejects(get('/api/health', { ca: [] }), /certificate|issuer|self-signed/i);
await assert.rejects(get('/api/health', { servername: 'wrong.invalid' }), /Hostname|IP|altnames/i);
await assert.rejects(get('/api/health', { maxVersion: 'TLSv1.1', minVersion: 'TLSv1' }));
passed.push('CA desconocida, nombre incorrecto y TLS antiguo rechazados');
const body = JSON.stringify({ username: admin.SGCI_ADMIN_USERNAME, password: admin.SGCI_ADMIN_PASSWORD });
const headers = { 'Content-Type': 'application/json', Origin: env.AUTH_WEB_ORIGIN };
const web = await get('/api/auth/web/login', { method: 'POST', headers, body }); assert.equal(web.status, 200);
assert.match(web.headers['set-cookie'][0], /__Host-sgci_session=/);
for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(web.headers['set-cookie'][0].includes(flag));
const cookie = web.headers['set-cookie'][0].split(';')[0];
const mobile = await get('/api/auth/mobile/login', { method: 'POST', headers, body }); assert.equal(mobile.status, 200);
const authorization = `Bearer ${JSON.parse(mobile.body).sessionToken}`;
for (const field of ['userId', 'username', 'displayName', 'role']) assert.equal(JSON.parse(web.body).user[field], JSON.parse(mobile.body).user[field]);
assert.equal(JSON.parse(web.body).user.channel, 'WEB'); assert.equal(JSON.parse(mobile.body).user.channel, 'MOBILE');
const a = await get('/api/products', { headers: { cookie } });
const b = await get('/api/products', { headers: { authorization } });
assert.equal(a.status, 200); assert.equal(b.status, 200); assert.deepEqual(JSON.parse(a.body), JSON.parse(b.body));
assert.equal((await get('/api/products', { method: 'POST', headers: { ...headers, authorization }, body: '{}' })).status, 403);
assert.equal((await get('/api/auth/logout', { method: 'POST', headers: { ...headers, cookie } })).status, 204);
assert.equal((await get('/api/auth/logout', { method: 'POST', headers: { authorization } })).status, 204);
passed.push('Sesiones reales Web/Mobile, cookie segura, lecturas compartidas y escritura Mobile denegada (clientes HTTP)');
const config = readDatabaseConfig(env);
const database = createDatabasePool({ ...config, ssl: { rejectUnauthorized: true, ca } });
try {
  const ssl = (await database.query('SELECT ssl,version FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0];
  assert.equal(ssl.ssl, true); assert.match(ssl.version, /^TLSv1\.[23]$/);
  const roles = (await database.query('SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user')).rows[0];
  assert.deepEqual(roles, { rolsuper: false, rolcreatedb: false, rolcreaterole: false });
} finally { await database.end(); }
for (const ssl of [false, { rejectUnauthorized: true, ca: [] }]) {
  const pool = createDatabasePool({ ...config, ssl });
  try { await assert.rejects(pool.query('SELECT 1')); } finally { await pool.end(); }
}
// PostgreSQL SSLRequest followed by a real TLS handshake with the wrong identity.
const socket = connectTcp({ host: config.host, port: config.port });
await once(socket, 'connect');
const response = once(socket, 'data');
const sslRequest = Buffer.alloc(8); sslRequest.writeInt32BE(8); sslRequest.writeInt32BE(80877103, 4); socket.write(sslRequest);
assert.equal((await response)[0].toString(), 'S');
await assert.rejects(new Promise((resolve, reject) => {
  const secure = connectTls({ socket, ca, rejectUnauthorized: true, servername: 'wrong.invalid' });
  secure.once('error', reject); secure.once('secureConnect', () => { secure.end(); resolve(); });
}), /Hostname|IP|altnames/i);
passed.push('PostgreSQL TLS, rol sin administración y rechazos de texto plano/CA/nombre incorrectos');
for (const changed of [
  { PGPASSWORD: '' }, { PGSSLMODE: 'disable' }, { HTTPS_KEY_FILE: '' },
  { HTTPS_KEY_FILE: join(pki, 'ca.key') }, { HTTPS_CERT_FILE: join(pki, 'missing.crt') },
  { WEB_DIST_DIR: join(directory, 'missing-build') }, { AUTH_TRUSTED_PROXY: '127.0.0.1' },
]) {
  const child = spawn(process.execPath, ['backend/src/server.ts'], {
    env: { ...process.env, ...env, NODE_EXTRA_CA_CERTS: join(pki, 'ca.crt'), PORT: '3445', ...changed },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000,
  });
  let output = ''; child.stdout.on('data', part => output += part); child.stderr.on('data', part => output += part);
  const [code] = await once(child, 'close'); assert.equal(code, 1);
  assert.doesNotMatch(output, /Servidor HTTP iniciado/);
  assert.ok(!output.includes(env.PGPASSWORD)); assert.ok(!output.includes(admin.SGCI_ADMIN_PASSWORD));
}
passed.push('7 arranques con configuración ausente/inválida fallan antes de atender, sin secretos en errores');
const originalCa = process.env.SGCI_DEMO_CA_FILE; const originalUrl = process.env.EXPO_PUBLIC_API_URL;
try {
  process.env.SGCI_DEMO_CA_FILE = join(pki,'ca.crt'); process.env.EXPO_PUBLIC_API_URL = 'https://10.0.2.2:3443/api';
  assert.equal(mobileConfig({ config: {} }).android.package, 'ar.edu.davinci.sgci.demo');
  for (const url of ['', 'http://10.0.2.2:3443/api', 'https://example.com/api', 'https://user@localhost/api']) {
    process.env.EXPO_PUBLIC_API_URL = url; assert.throws(() => mobileConfig({ config: {} }));
  }
  process.env.EXPO_PUBLIC_API_URL = 'https://10.0.2.2:3443/api';
  for (const file of ['missing.crt','server.crt','ca.key']) {
    process.env.SGCI_DEMO_CA_FILE = join(pki,file); assert.throws(() => mobileConfig({ config: {} }));
  }
  delete process.env.SGCI_DEMO_CA_FILE;
  const unchanged = { name: 'SGCI' }; assert.equal(mobileConfig({ config: unchanged }), unchanged);
} finally {
  if (originalCa === undefined) delete process.env.SGCI_DEMO_CA_FILE; else process.env.SGCI_DEMO_CA_FILE = originalCa;
  if (originalUrl === undefined) delete process.env.EXPO_PUBLIC_API_URL; else process.env.EXPO_PUBLIC_API_URL = originalUrl;
}
passed.push('Configuración Android: CA/URL local válidas; 7 variantes inválidas rechazadas; modo normal sin CA intacto');
console.log(JSON.stringify({ passed }, null, 2));
