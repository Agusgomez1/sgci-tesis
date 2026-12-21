import { createHash } from 'node:crypto';
import { verifyPoolTls } from '../../backend/src/db/tls.ts';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { verifyMigrations } from '../../backend/src/db/migrations.ts';
import { academicMode, verifyAcademicDatabase, verifyRuntimeRole } from '../../backend/src/remote-config.ts';

try {
  const academic = process.argv[2] === '--academico-remoto';
  if (process.argv.length !== (academic ? 3 : 2)) throw Error();
  const config = readDatabaseConfig(process.env);
  if (process.env.NODE_ENV !== 'production' || !config.ssl) throw new Error();
  const pool = createDatabasePool(config);
  try {
    await verifyPoolTls(pool, config.host);
    await verifyMigrations(pool); await verifyRuntimeRole(pool);
    if (academic) await verifyAcademicDatabase(pool, createHash('sha256').update(config.host).digest('hex'), academicMode(process.env));
    const { rows } = await pool.query(`SELECT current_setting('server_version_num')::integer AS version,
      (SELECT count(*)::integer FROM sgci.schema_migrations) AS migrations,
      (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS tls`);
    const result = rows[0];
    if (result.version < 180000 || result.version >= 190000) throw new Error();
    console.info(JSON.stringify({ postgresVersion: result.version, migrations: result.migrations, tls: true, serverTls: result.tls, runtimeRole: 'restricted' }));
  } finally { await pool.end(); }
} catch { console.error('No se acreditaron PostgreSQL 18, TLS, el historial de migraciones y el rol restringido.'); process.exitCode = 1; }
