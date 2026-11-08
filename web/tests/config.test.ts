import assert from 'node:assert/strict';
import test from 'node:test';
import { readApiBase, readProxyTarget } from '../src/config.ts';

test('direcciones de API relativas y HTTP(S) normalizadas, sin credenciales ni parámetros', () => {
  assert.equal(readApiBase('/api/'), '/api');
  assert.equal(readApiBase('https://example.test/api/'), 'https://example.test/api');
  assert.equal(readProxyTarget('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');
  assert.throws(() => readProxyTarget('http://127.0.0.1:3000/api'));
  for (const value of [undefined, '', ' /api', '//example.test/api', 'api', 'javascript:alert(1)',
    'https://user:fake-private-value@example.test/api', '/api?token=fake-private-value', '/api#fragment', '/api\\health']) {
    assert.throws(() => readApiBase(value), { message: 'Configuración de conexión inválida. Revisá VITE_API_BASE_URL.' });
  }
});
