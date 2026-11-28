import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { verifyRuntimeRole } from '../../src/remote-config.ts';

test('despliegue: 22 migraciones idempotentes y rol HTTP sin DDL, cambio de rol ni migraciones', async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const appUser = process.env.SGCI_TEST_APP_USER!;
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.notEqual(appUser, config.user);
  const owner = createDatabasePool(config);
  const app = createDatabasePool({ ...config, user: appUser, password: process.env.SGCI_TEST_APP_PASSWORD! });
  t.after(async () => { await app.end(); await owner.end(); });
  await owner.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  assert.equal((await applyMigrations(owner)).length, 22);
  assert.equal((await applyMigrations(owner)).length, 0);
  await owner.query(`REVOKE ALL ON DATABASE "${config.database}" FROM PUBLIC`);
  await owner.query(`GRANT CONNECT ON DATABASE "${config.database}" TO "${appUser}"`);
  await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  const grants = (await readFile(new URL('../../permissions.sql', import.meta.url), 'utf8')).replaceAll(':"app_role"', `"${appUser}"`);
  // File is relative to this integration directory.
  await owner.query(grants);
  await verifyMigrations(app); await verifyRuntimeRole(app, appUser);
  await assert.rejects(verifyRuntimeRole(owner, config.user));
  await assert.rejects(app.query('CREATE TABLE sgci.forbidden(id integer)'), { code: '42501' });
  await assert.rejects(app.query('DELETE FROM sgci.schema_migrations'), { code: '42501' });
  await assert.rejects(app.query("UPDATE sgci.users SET role='ADMINISTRADOR'"), { code: '42501' });
  await assert.rejects(applyMigrations(app));
  await owner.query(`GRANT UPDATE(role) ON sgci.users TO "${appUser}"`);
  await assert.rejects(verifyRuntimeRole(app, appUser));
  await owner.query(`REVOKE UPDATE(role) ON sgci.users FROM "${appUser}"`);
  await verifyRuntimeRole(app, appUser);
});
