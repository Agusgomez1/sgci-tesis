import assert from 'node:assert/strict';
import test from 'node:test';
import { SessionStore } from '../src/session.ts';
import type { Credential, CredentialStorage } from '../src/session.ts';
import type { SessionApi, Result, User } from '../src/api.ts';

const token = 'a'.repeat(43);
const user: User = { userId: 'one', username: 'caja.uno', displayName: 'Caja uno', role: 'CAJERO', channel: 'MOBILE', expiresAt: new Date(Date.now() + 60_000).toISOString() };
const authenticated: Result = { kind: 'session', user, token };
function fixture(record: Credential | null = null) {
  let saved = record;
  const calls: string[] = [];
  const storage: CredentialStorage = {
    read: async () => { calls.push('read'); return saved; },
    write: async value => { calls.push('write'); saved = { ...value }; },
    clear: async () => { calls.push('clear'); saved = null; },
  };
  const api: SessionApi = {
    login: async () => { calls.push('login'); return authenticated; },
    verify: async () => { calls.push('verify'); return authenticated; },
    logout: async () => { calls.push('logout'); return { kind: 'empty' }; },
  };
  const store = new SessionStore(api, storage);
  return { store, storage, api, calls, saved: () => saved };
}
test('sesión guardada se verifica con el servidor; no publica credenciales', async t => {
  const f = fixture({ token, closing: false }); t.after(f.store.dispose);
  await f.store.verify();
  assert.deepEqual(f.calls, ['read', 'verify']);
  assert.deepEqual(f.store.getSnapshot(), { kind: 'authenticated', user });
  assert.ok(!JSON.stringify(f.store.getSnapshot()).includes(token));
});
test('doble envío de ingreso crea una sola sesión y guarda únicamente token/intención', async t => {
  const f = fixture(); t.after(f.store.dispose);
  await f.store.verify();
  await Promise.all([f.store.login('caja.uno', 'privada'), f.store.login('caja.uno', 'privada')]);
  assert.equal(f.calls.filter(c => c === 'login').length, 1);
  assert.deepEqual(f.saved(), { token, closing: false });
});
test('cierre sin respuesta conserva intención; reiniciar reintenta logout sin restaurar identidad', async t => {
  const f = fixture({ token, closing: false }); t.after(f.store.dispose);
  f.api.logout = async () => ({ kind: 'unavailable' });
  await f.store.logout();
  assert.deepEqual(f.saved(), { token, closing: true });
  assert.equal(f.store.getSnapshot().kind, 'uncertain');
  f.api.logout = async () => { f.calls.push('retryLogout'); return { kind: 'http', status: 401 }; };
  const restored = new SessionStore(f.api, f.storage); t.after(restored.dispose);
  await restored.verify();
  assert.equal(restored.getSnapshot().kind, 'anonymous');
  assert.equal(f.saved(), null);
  assert.ok(!f.calls.includes('verify'));
});
test('401 borra credencial vencida; una desconexión oculta datos sin descartar token', async t => {
  const f = fixture({ token, closing: false }); t.after(f.store.dispose);
  await f.store.verify();
  f.api.verify = async () => ({ kind: 'unavailable' });
  await f.store.verify();
  assert.equal(f.store.getSnapshot().kind, 'uncertain');
  assert.ok(!JSON.stringify(f.store.getSnapshot()).includes(user.username));
  assert.deepEqual(f.saved(), { token, closing: false });
  f.api.verify = async () => ({ kind: 'http', status: 401 });
  await f.store.verify();
  assert.equal(f.store.getSnapshot().kind, 'anonymous'); assert.equal(f.saved(), null);
});
test('login lento y cierre se serializan; no reaparece la cuenta', async t => {
  const f = fixture(); t.after(f.store.dispose);
  await f.store.verify();
  let finish!: (value: Result) => void;
  f.api.login = () => new Promise(resolve => { finish = resolve; });
  const login = f.store.login('caja.uno', 'privada');
  await Promise.resolve();
  const close = f.store.logout();
  finish(authenticated);
  await Promise.all([login, close]);
  assert.equal(f.store.getSnapshot().kind, 'anonymous'); assert.equal(f.saved(), null);
  assert.deepEqual(f.calls.slice(-3), ['write', 'logout', 'clear']);
});
test('background oculta datos y descarta publicación tardía; volver exige verificar', async t => {
  const f = fixture(); t.after(f.store.dispose);
  await f.store.verify();
  let finish!: (value: Result) => void;
  f.api.login = () => new Promise(resolve => { finish = resolve; });
  const login = f.store.login('caja.uno', 'privada'); await Promise.resolve();
  f.store.background(); finish(authenticated); await login;
  assert.equal(f.store.getSnapshot().kind, 'hidden');
  await f.store.resume();
  assert.equal(f.store.getSnapshot().kind, 'authenticated'); assert.ok(f.calls.includes('verify'));
});
test('fallo de almacenamiento nunca acredita acceso e intenta revocar el token recibido', async t => {
  const f = fixture(); t.after(f.store.dispose);
  f.storage.write = async () => { throw new Error('fallo controlado'); };
  await f.store.verify(); await f.store.login('caja.uno', 'privada');
  assert.equal(f.store.getSnapshot().kind, 'uncertain'); assert.ok(f.calls.includes('logout'));
});
test('vencimiento local oculta la cuenta sin tráfico que renueve inactividad', async t => {
  const f = fixture({ token, closing: false }); t.after(f.store.dispose);
  f.api.verify = async () => { f.calls.push('verify'); return { kind: 'session', user: { ...user, expiresAt: new Date(Date.now() + 20).toISOString() } }; };
  await f.store.verify(); await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(f.store.getSnapshot().kind, 'uncertain'); assert.deepEqual(f.calls, ['read', 'verify']);
});

test('lecturas requieren sesión verificada y descartan datos después de background/logout', async t => {
  const f = fixture({ token, closing: false }); t.after(f.store.dispose);
  let called = false;
  assert.deepEqual(await f.store.read(async () => { called = true; return { kind: 'data' }; }), { kind: 'discarded' });
  assert.equal(called, false); await f.store.verify();
  let finish!: (value: { kind: string }) => void;
  const read = f.store.read(received => { assert.equal(received, token); return new Promise<{ kind: string }>(resolve => { finish = resolve; }); });
  f.store.background(); await f.store.resume(); finish({ kind: 'data' });
  assert.deepEqual(await read, { kind: 'discarded' });
  const next = f.store.read(() => new Promise<{ kind: string }>(resolve => { finish = resolve; }));
  await f.store.logout(); finish({ kind: 'data' }); assert.deepEqual(await next, { kind: 'discarded' });
});
test('401 comercial oculta la vista y reconcilia la revocación; 403 no expone credenciales', async t => {
  const f = fixture({ token, closing: false }); t.after(f.store.dispose); await f.store.verify();
  assert.deepEqual(await f.store.read(async () => ({ kind: 'http', status: 403 })), { kind: 'http', status: 403 });
  f.api.verify = async () => ({ kind: 'http', status: 401 });
  assert.deepEqual(await f.store.read(async () => ({ kind: 'http', status: 401 })), { kind: 'discarded' });
  assert.equal(f.store.getSnapshot().kind, 'anonymous'); assert.equal(f.saved(), null);
});
