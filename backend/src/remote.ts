import { ConfigurationError } from './config.ts';
import { readDatabaseConfig } from './db/config.ts';
import { createDatabasePool } from './db/pool.ts';
import { verifyMigrations } from './db/migrations.ts';
import { readRemoteConfig, verifyRuntimeRole } from './remote-config.ts';

try {
  readRemoteConfig(process.env);
  const pool = createDatabasePool(readDatabaseConfig(process.env));
  try { await verifyMigrations(pool); await verifyRuntimeRole(pool); }
  finally { await pool.end(); }
  await import('./server.ts');
} catch (error: unknown) {
  console.error(error instanceof ConfigurationError ? error.message : 'No se pudo validar el despliegue remoto.');
  process.exitCode = 1;
}
