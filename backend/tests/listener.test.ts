import assert from 'node:assert/strict';
import test from 'node:test';
import { readListenerConfig } from '../src/http/listener.ts';

test('HTTPS requiere certificado y clave juntos; Web requiere producción y TLS directo o proxy explícito', () => {
  const tls = { HTTPS_CERT_FILE: '/private/server.pem', HTTPS_KEY_FILE: '/private/server.key' };
  assert.equal(readListenerConfig({}).certFile, undefined);
  assert.equal(readListenerConfig({ ...tls, NODE_ENV: 'production', WEB_DIST_DIR: '/public/build' }).webDirectory, '/public/build');
  assert.equal(readListenerConfig({ NODE_ENV: 'production', WEB_DIST_DIR: '/public/build', AUTH_TRUSTED_PROXY: '192.0.2.1' }).webDirectory, '/public/build');
  for (const env of [{ HTTPS_CERT_FILE: tls.HTTPS_CERT_FILE }, { HTTPS_KEY_FILE: tls.HTTPS_KEY_FILE },
    { ...tls, HTTPS_KEY_FILE: '' }, { ...tls, HTTPS_CERT_FILE: 'secret\nvalue' },
    { ...tls, WEB_DIST_DIR: '/public/build', NODE_ENV: 'test' }, { WEB_DIST_DIR: '/public/build', NODE_ENV: 'production' },
    { ...tls, AUTH_TRUSTED_PROXY: '127.0.0.1' }]) {
    assert.throws(() => readListenerConfig(env), error => {
      assert.ok(error instanceof Error); assert.match(error.message, /Configuración ausente o inválida/);
      assert.doesNotMatch(error.message, /private|secret|public/); return true;
    });
  }
});
