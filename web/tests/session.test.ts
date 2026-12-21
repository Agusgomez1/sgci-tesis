import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionApi, readSessionBase } from '../src/api/session.ts';
import type { SessionApi, SessionResult, SessionUser } from '../src/api/session.ts';
import { SessionStore } from '../src/session.ts';

const user: SessionUser = { userId: 'id', username: 'cajero', displayName: 'Cajero', role: 'CAJERO', channel: 'WEB', expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString() };
const authenticated: SessionResult = { kind: 'authenticated', user };
const apiWith = (result: SessionResult): SessionApi => ({ verify: async () => result, login: async () => result, logout: async () => result });

test('sesión restringida al mismo origen y transporte HttpOnly sin Bearer ni redirecciones', async () => {
  assert.equal(readSessionBase('/api/', 'https://sgci.test'), '/api');
  assert.equal(readSessionBase('https://sgci.test/api', 'https://sgci.test'), '/api');
  for (const base of ['https://other.test/api', '//other.test/api', '', 'https://a:b@sgci.test/api']) {
    assert.throws(() => readSessionBase(base, 'https://sgci.test'));
  }
  const api = createSessionApi('/api', { fetcher: async (url, init) => {
    assert.equal(url, '/api/auth/web/login');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), { username: 'cajero', password: 'dato-de-prueba' });
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    return Response.json({ user, sessionToken: 'never-copy', password: 'never-copy' });
  } });
  assert.deepEqual(await api.login('cajero', 'dato-de-prueba', new AbortController().signal), authenticated);
});

test('respuesta de sesión inválida, Mobile o vencida y cierre sin 204 no acreditan acceso ni cierre', async () => {
  for (const value of [null, {}, { user: { ...user, role: 'OTRO' } }, { user: { ...user, channel: 'MOBILE' } },
    { user: { ...user, expiresAt: '2020-01-01T00:00:00Z' } }]) {
    const api = createSessionApi('/api', { fetcher: async () => Response.json(value) });
    assert.deepEqual(await api.verify(new AbortController().signal), { kind: 'invalid-response' });
  }
  const api = createSessionApi('/api', { fetcher: async () => new Response('') });
  assert.deepEqual(await api.logout(new AbortController().signal), { kind: 'invalid-response' });
});

test('verificación fallida oculta identidad; bloqueo e invalidez tienen mensajes sin detalles internos', async t => {
  const api = apiWith(authenticated);
  const store = new SessionStore(api);
  t.after(store.dispose);
  await store.verify();
  assert.equal(store.getSnapshot().kind, 'authenticated');
  api.verify = async () => ({ kind: 'offline' });
  await store.verify();
  assert.equal(store.getSnapshot().kind, 'uncertain');
  assert.equal('user' in store.getSnapshot(), false);
  api.login = async () => ({ kind: 'http-error', status: 429 });
  await store.login('cajero', 'incorrecta');
  assert.match(JSON.stringify(store.getSnapshot()), /15 minutos/);
  api.verify = async () => ({ kind: 'http-error', status: 401 });
  await store.verify();
  assert.equal(store.getSnapshot().kind, 'anonymous');
});

test('cierre incierto solo permite reintentar cierre y un 401 acredita ausencia de sesión', async t => {
  const api = apiWith(authenticated);
  const store = new SessionStore(api);
  t.after(store.dispose);
  await store.verify();
  api.logout = async () => ({ kind: 'timeout' });
  await store.logout();
  assert.deepEqual(store.getSnapshot().kind, 'uncertain');
  api.verify = async () => { throw new Error('No debe reabrir sesión tras solicitar cierre'); };
  api.logout = async () => ({ kind: 'http-error', status: 401 });
  await store.verify();
  assert.deepEqual(store.getSnapshot(), { kind: 'anonymous', message: 'Sesión cerrada.' });
});

test('respuesta atrasada de login no restaura una sesión suspendida o cerrada', async t => {
  let release!: (value: SessionResult) => void;
  const api = apiWith({ kind: 'empty' });
  api.login = () => new Promise(resolve => { release = resolve; });
  const store = new SessionStore(api);
  t.after(store.dispose);
  const pending = store.login('cajero', 'no-persistir');
  store.suspend();
  await store.logout();
  release(authenticated);
  await pending;
  assert.equal(store.getSnapshot().kind, 'anonymous');
  assert.doesNotMatch(JSON.stringify(store.getSnapshot()), /no-persistir/);
});

test('límite local oculta datos sin polling que renueve la inactividad', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  let calls = 0;
  const api = apiWith(authenticated);
  api.verify = async () => { calls++; return authenticated; };
  const store = new SessionStore(api);
  t.after(store.dispose);
  await store.verify();
  t.mock.timers.tick(30 * 60_000);
  assert.equal(store.getSnapshot().kind, 'uncertain');
  assert.equal(calls, 1);
});

test('el cambio rápido de pestaña conserva el plazo y descarta una lectura anterior', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const api = apiWith(authenticated);
  const reads: Array<(value: SessionResult) => void> = [];
  const store = new SessionStore(api);
  t.after(store.dispose);
  await store.verify();
  api.verify = () => new Promise(resolve => reads.push(resolve));
  t.mock.timers.tick(29 * 60_000);
  store.refresh();
  store.refresh();
  assert.equal(reads.length, 1);
  store.onHidden();
  store.onVisible();
  store.refresh();
  assert.equal(reads.length, 2);
  reads[0]!({ kind: 'http-error', status: 401 });
  await Promise.resolve();
  assert.deepEqual(store.getSnapshot(), { kind: 'authenticated', user, verifying: true });
  t.mock.timers.tick(60_000);
  reads[1]!(authenticated);
  await Promise.resolve();
  assert.equal(store.getSnapshot().kind, 'uncertain');
});

test('borradores en memoria sólo para la misma sesión, usuario y rol', async () => {
  for (const change of [{ userId: 'otro' }, { role: 'ADMINISTRADOR' as const }, { expiresAt: new Date(Date.now() + 100000).toISOString() }]) {
    let current = user;
    const store: SessionStore = new SessionStore({ ...apiWith(authenticated), verify: async () => ({ kind: 'authenticated', user: current }) });
    try {
      await store.verify();
      store.drafts.set('sample', 'propuesta');
      store.suspend();
      await store.verify();
      assert.equal(store.drafts.get('sample'), 'propuesta');
      current = { ...user, ...change };
      await store.verify();
      assert.equal(store.drafts.size, 0);
      store.drafts.set('sample', 'otro');
      store.suspend('Acceso denegado');
      await store.verify();
      assert.equal(store.drafts.size, 0);
    } finally { store.dispose(); }
  }
});
