import assert from 'node:assert/strict';
import test from 'node:test';
import { isAcademicProfile, readApiBase, sessionKey } from '../src/config.ts';
import { createSessionApi, parseSession } from '../src/api.ts';

test('APK académico exige la procedencia remota sintética sin QR', () => {
  const valid = { academicRemote: true, training: true, simulatedQr: false };
  assert.equal(isAcademicProfile(valid), true);
  const simulated = { ...valid, simulatedQr:true, simulatedPoint:true, academicPayments:'simulated' };
  assert.equal(isAcademicProfile(simulated),true);
  assert.equal(isAcademicProfile({...simulated,academicPayments:'recovery'}),true);
  for(const invalid of [{simulatedQr:false},{simulatedPoint:false},{training:false},{academicRemote:false},{academicPayments:'official'}])
    assert.equal(isAcademicProfile({...simulated,...invalid}),false);
  for (const value of [null, {}, { ...valid, training: false }, { ...valid, simulatedQr: true },
    { ...valid, academicRemote: 'true' }, { training: true, simulatedQr: false }]) {
    assert.equal(isAcademicProfile(value), false);
  }
});

const token = 'a'.repeat(43);
const user = { userId: 'one', username: 'caja.uno', displayName: 'Caja', role: 'CAJERO', channel: 'MOBILE', expiresAt: new Date(Date.now() + 60_000).toISOString() };
test('API explícita HTTPS; HTTP solo en desarrollo local; credenciales separadas por dirección', () => {
  assert.equal(readApiBase('https://sgci.example/api/', false), 'https://sgci.example/api');
  assert.equal(readApiBase('http://10.0.2.2:3000/api', true), 'http://10.0.2.2:3000/api');
  for (const value of ['', undefined, '/api', 'https://u:p@sgci.example/api', 'https://sgci.example/api?secret=x',
    'https://sgci.example/api#x', 'http://192.168.1.2/api', 'file:///api']) assert.throws(() => readApiBase(value, true));
  assert.throws(() => readApiBase('http://10.0.2.2:3000/api', false));
  assert.notEqual(sessionKey('https://a/api'), sessionKey('https://b/api'));
  assert.match(sessionKey('http://10.0.2.2:3000/api'), /^[a-zA-Z0-9._-]+$/);
});
test('contrato rechaza sesiones Web, vencidas y tokens inválidos; copia solo datos públicos', () => {
  assert.equal(parseSession({ user, sessionToken: token }, true).kind, 'session');
  for (const data of [null, {}, { user }, { user, sessionToken: 'bad' }, { user: { ...user, channel: 'WEB' }, sessionToken: token },
    { user: { ...user, expiresAt: '2020-01-01T00:00:00Z' }, sessionToken: token }]) assert.equal(parseSession(data, true).kind, 'invalid');
  const result = parseSession({ user: { ...user, secret: 'privado' } }, false);
  assert.equal(result.kind, 'session'); assert.ok(!JSON.stringify(result).includes('privado'));
});
test('solicita Bearer y restricciones de transporte; no agrega cookie', async () => {
  const calls: Array<{ url: string; options?: RequestInit }> = [];
  const api = createSessionApi('https://sgci.example/api', async (url, options) => {
    calls.push({ url: String(url), ...(options ? { options } : {}) });
    return String(url).endsWith('logout') ? new Response(null, { status: 204 }) : Response.json({ user, sessionToken: token });
  });
  await api.login('caja.uno', 'privada'); await api.verify(token); await api.logout(token);
  assert.equal(calls[0]!.url, 'https://sgci.example/api/auth/mobile/login');
  assert.deepEqual(JSON.parse(calls[0]!.options!.body as string), { username: 'caja.uno', password: 'privada' });
  assert.equal((calls[1]!.options!.headers as Record<string, string>).Authorization, `Bearer ${token}`);
  for (const call of calls) {
    assert.equal(call.options!.credentials, 'omit'); assert.equal(call.options!.redirect, 'error'); assert.equal(call.options!.cache, 'no-store');
  }
});
test('error HTTP, HTML, cierre sin 204 y timeout nunca acreditan sesión o cierre', async () => {
  assert.deepEqual(await createSessionApi('https://api.example/api', async () => new Response(null, { status: 429 })).login('a', 'b'), { kind: 'http', status: 429 });
  assert.deepEqual(await createSessionApi('https://api.example/api', async () => new Response('<html>')).verify(token), { kind: 'invalid' });
  assert.deepEqual(await createSessionApi('https://api.example/api', async () => new Response('', { headers: { 'Content-Type': 'application/json' } })).login('a', 'b'), { kind: 'unavailable' });
  assert.deepEqual(await createSessionApi('https://api.example/api', async () => Response.json({})).logout(token), { kind: 'invalid' });
  const timed = createSessionApi('https://api.example/api', (_url, options) => new Promise((_resolve, reject) => {
    options!.signal!.addEventListener('abort', () => reject(new Error('private error')));
  }), 5);
  assert.deepEqual(await timed.verify(token), { kind: 'unavailable' });
});
