// Native E2E fixture only; never imported by the application.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { applyMigrations } from '../../backend/src/db/migrations.ts';
import { hashPassword } from '../../backend/src/auth/password.ts';
const requireBackend = createRequire(new URL('../../backend/package.json', import.meta.url));
const { Pool } = requireBackend('pg');
let pool;
try {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(process.env.PGDATABASE ?? '', /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.PGUSER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.ok(process.env.SGCI_E2E_DB_USER && process.env.SGCI_E2E_DB_PASSWORD);
  assert.notEqual(appUser, process.env.SGCI_E2E_DB_USER);
  pool = new Pool({ user: process.env.SGCI_E2E_DB_USER, password: process.env.SGCI_E2E_DB_PASSWORD });
  const action = process.argv[2];
  if (action === 'prepare') {
    await applyMigrations(pool);
    await pool.query('DELETE FROM sgci.sessions');
    await pool.query('DELETE FROM sgci.login_limits');
    await pool.query('DELETE FROM sgci.users');
    const password = randomBytes(20).toString('hex');
    const hash = await hashPassword(password);
    await pool.query(`INSERT INTO sgci.users(id,username,display_name,password_hash,role) VALUES
      ($1,'mobile.admin','Administrador de prueba',$3,'ADMINISTRADOR'),
      ($2,'mobile.cajero','Cajero de prueba',$3,'CAJERO')`, [randomUUID(), randomUUID(), hash]);
    await pool.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.users, sgci.schema_migrations TO "${appUser}"`);
    await pool.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO "${appUser}"`);
    process.stdout.write(JSON.stringify({ password }));
  } else if (action === 'expire') {
    await pool.query("UPDATE sgci.sessions SET created_at=clock_timestamp()-interval '31 minutes', last_seen_at=clock_timestamp()-interval '30 minutes'");
  } else if (action === 'deactivate' || action === 'activate') {
    await pool.query("UPDATE sgci.users SET active=$1 WHERE username='mobile.cajero'", [action === 'activate']);
  } else if (action === 'inspect') {
    const result = await pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked,
      count(*) FILTER (WHERE channel <> 'MOBILE')::int AS other_channels FROM sgci.sessions`);
    process.stdout.write(JSON.stringify(result.rows[0]));
  } else throw new Error('Unknown fixture action');
} catch { console.error('No se pudo preparar la base desechable Mobile.'); process.exitCode = 1; }
finally { await pool?.end(); }
