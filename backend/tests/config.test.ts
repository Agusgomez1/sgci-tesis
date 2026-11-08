import assert from 'node:assert/strict';
import test from 'node:test';
import { ConfigurationError, readConfig } from '../src/config.ts';

const valid = { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000' };

test('admite la configuración explícita de cada ambiente e IP válida', () => {
  for (const environment of ['development', 'test', 'production']) {
    assert.deepEqual(readConfig({ ...valid, NODE_ENV: environment }), {
      environment, host: '127.0.0.1', port: 3000,
    });
  }
  assert.equal(readConfig({ ...valid, HOST: '::1', PORT: '65535' }).port, 65535);
});

test('rechaza configuración ausente sin usar valores implícitos', () => {
  assert.throws(() => readConfig({}), {
    name: 'ConfigurationError',
    message: 'Configuración ausente o inválida: NODE_ENV, HOST, PORT.',
  });
});

test('rechaza puertos e identidades de ambiente inválidos sin revelar valores', () => {
  const cases = [
    ...['', '0', '-1', '65536', '3.5', '3e3', '0xBB8', ' 3000 ', '3000x'].map(PORT => ({ PORT })),
    { HOST: 'https://usuario:clave@example.test' },
    { HOST: '' },
    { NODE_ENV: 'valor-privado-de-prueba' },
  ];
  for (const invalid of cases) {
    assert.throws(() => readConfig({ ...valid, ...invalid }), (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, /^Configuración ausente o inválida: (NODE_ENV|HOST|PORT)\.$/);
      return true;
    });
  }
});
