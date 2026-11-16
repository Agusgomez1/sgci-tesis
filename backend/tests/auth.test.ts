import assert from 'node:assert/strict';
import test from 'node:test';
import { readAuthConfig } from '../src/auth/config.ts';
import { authorize, normalizeUsername } from '../src/auth/identity.ts';
import type { Principal, Permission } from '../src/auth/identity.ts';
import { hashPassword, verifyPassword, validPassword, dummyPasswordHash } from '../src/auth/password.ts';
import { normalizeIp } from '../src/auth/service.ts';

test('política P1 configurable, origen explícito y proxy limitado a una IP controlada', () => {
  const config = readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: 'http://localhost:5173' });
  assert.equal(config.idleMs, 30 * 60000);
  assert.equal(config.lifetimeMs, 8 * 3600000);
  assert.equal(config.failureLimit, 5);
  assert.equal(config.windowMs, 15 * 60000);
  assert.equal(config.blockMs, 15 * 60000);
  assert.equal(config.trustedProxy, undefined);
  assert.throws(() => readAuthConfig({}), /AUTH_WEB_ORIGIN/);
  for (const override of [
    { NODE_ENV: 'production' }, { AUTH_MAX_FAILURES: '0' }, { AUTH_WINDOW_MINUTES: '1.5' },
    { AUTH_BLOCK_MINUTES: '-1' }, { AUTH_TRUSTED_PROXY: 'true' }, { AUTH_TRUSTED_PROXY: '*' },
    { AUTH_WEB_ORIGIN: 'https://user:private@example.org' }, { AUTH_WEB_ORIGIN: 'http://localhost/api' },
    { AUTH_LIFETIME_MINUTES: '10' },
  ]) assert.throws(() => readAuthConfig({ NODE_ENV: 'test', AUTH_WEB_ORIGIN: 'http://localhost:5173', ...override }));
  const production = readAuthConfig({ NODE_ENV: 'production', AUTH_WEB_ORIGIN: 'https://sgci.example', AUTH_TRUSTED_PROXY: '127.0.0.1' });
  assert.equal(production.secureCookies, true);
});

test('identificador canónico e IP no permiten eludir contadores con variantes equivalentes', () => {
  assert.equal(normalizeUsername('Cajero.UNO'), 'cajero.uno');
  for (const value of ['', 'ab', 'user@example.com', ' user', 'a'.repeat(65), {}, 'usu\0ario']) {
    assert.throws(() => normalizeUsername(value));
  }
  assert.equal(normalizeIp('::ffff:192.0.2.8'), '192.0.2.8');
  assert.equal(normalizeIp('2001:db8:0:0:0:0:0:1'), normalizeIp('2001:db8::1'));
  assert.throws(() => normalizeIp('cliente'));
});

test('contraseñas: sal aleatoria, perfil seguro, comparación y límites sin truncar', async () => {
  const password = 'Frase privada para pruebas 2026';
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first, second);
  assert.match(first, /^scrypt\$131072\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword(password + 'x', first), false);
  assert.equal(await verifyPassword(password, dummyPasswordHash), false);
  assert.equal(validPassword('a'.repeat(128)), true);
  assert.equal(validPassword('a'.repeat(129)), false);
  assert.equal(validPassword('corta'), false);
  await assert.rejects(hashPassword('corta'));
});

test('matriz por rol, canal y propietario: denegación por defecto sin confiar en campos cliente', () => {
  const base: Principal = { userId: 'owner', username: 'cajero', displayName: 'Cajero', role: 'CAJERO', channel: 'WEB', expiresAt: new Date() };
  for (const role of ['CAJERO', 'ADMINISTRADOR'] as const) {
    for (const channel of ['WEB', 'MOBILE'] as const) {
      const user = { ...base, role, channel };
      authorize(user, 'products.read');
      authorize(user, 'sales.read');
      for (const operation of ['users.manage', 'products.manage', 'stock.adjust', 'expenses.manage', 'fiscal.manage'] as const) {
        if (role === 'ADMINISTRADOR' && channel === 'WEB') authorize(user, operation);
        else assert.throws(() => authorize(user, operation), { code: 'FORBIDDEN' });
      }
      if (role === 'ADMINISTRADOR') authorize(user, 'summary.read');
      else assert.throws(() => authorize(user, 'summary.read'));
      for (const operation of ['sales.collect', 'sales.cancel'] as const) {
        if (channel === 'WEB') authorize(user, operation, user.userId);
        else assert.throws(() => authorize(user, operation, user.userId));
        assert.throws(() => authorize(user, operation, 'someone-else'));
        assert.throws(() => authorize(user, operation));
      }
    }
  }
  assert.throws(() => authorize(base, 'unknown' as Permission));
  assert.throws(() => authorize(base, 'invoices.request', 'someone-else'));
  authorize({ ...base, role: 'ADMINISTRADOR' }, 'invoices.request', 'someone-else');
});
