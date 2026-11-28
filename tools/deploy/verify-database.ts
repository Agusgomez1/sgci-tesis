import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { verifyMigrations } from '../../backend/src/db/migrations.ts';
import { verifyRuntimeRole } from '../../backend/src/remote-config.ts';

try {
  const config = readDatabaseConfig(process.env);
  if (process.env.NODE_ENV !== 'production' || !config.ssl) throw new Error();
  const pool = createDatabasePool(config);
  try {
    await verifyMigrations(pool); await verifyRuntimeRole(pool);
    const { rows } = await pool.query(`SELECT current_setting('server_version_num')::integer AS version,
      (SELECT count(*)::integer FROM sgci.schema_migrations) AS migrations,
      (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS tls`);
    const result = rows[0];
    if (result.version < 180000 || result.version >= 190000 || result.migrations !== 22 || result.tls !== true) throw new Error();
    console.info(JSON.stringify({ postgresVersion: result.version, migrations: result.migrations, tls: true, runtimeRole: 'restricted' }));
  } finally { await pool.end(); }
} catch { console.error('No se acreditaron PostgreSQL 18, TLS, las 22 migraciones y el rol restringido.'); process.exitCode = 1; }
