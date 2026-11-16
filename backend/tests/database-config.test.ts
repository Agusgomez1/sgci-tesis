import assert from 'node:assert/strict';
import test from 'node:test';
import { readDatabaseConfig } from '../src/db/config.ts';

const valid = {
  NODE_ENV: 'test', PGHOST: '127.0.0.1', PGPORT: '5432', PGDATABASE: 'sgci_test',
  PGUSER: 'sgci_test', PGPASSWORD: 'private-test-value', PGSSLMODE: 'disable',
};

test('PostgreSQL requiere configuración explícita y TLS verificado en producción', () => {
  assert.equal(readDatabaseConfig(valid).ssl, false);
  assert.deepEqual(readDatabaseConfig({ ...valid, NODE_ENV: 'production', PGSSLMODE: 'verify-full' }).ssl,
    { rejectUnauthorized: true });
  assert.throws(() => readDatabaseConfig({ ...valid, NODE_ENV: 'production' }), /PGSSLMODE/);
  assert.throws(() => readDatabaseConfig({ ...valid, PGSSLMODE: 'no-verify' }), /PGSSLMODE/);
});

test('configuración inválida nunca revela valores privados', () => {
  for (const field of Object.keys(valid)) {
    assert.throws(() => readDatabaseConfig({ ...valid, [field]: '' }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(field));
      assert.ok(!error.message.includes(valid.PGPASSWORD));
      return true;
    });
  }
  for (const PGPORT of ['0', '65536', '1.5', '5e3', ' 5432 ']) {
    assert.throws(() => readDatabaseConfig({ ...valid, PGPORT }), /PGPORT/);
  }
});
