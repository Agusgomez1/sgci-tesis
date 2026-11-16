import { ConfigurationError } from '../config.ts';
import { readDatabaseConfig } from '../db/config.ts';
import { verifyMigrations } from '../db/migrations.ts';
import { createDatabasePool } from '../db/pool.ts';
import { createInitialAdministrator } from './service.ts';

try {
  const required = ['SGCI_ADMIN_USERNAME', 'SGCI_ADMIN_NAME', 'SGCI_ADMIN_PASSWORD'];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) throw new ConfigurationError(missing);
  const pool = createDatabasePool(readDatabaseConfig(process.env));
  try {
    await verifyMigrations(pool);
    await createInitialAdministrator(pool, process.env.SGCI_ADMIN_USERNAME, process.env.SGCI_ADMIN_NAME,
      process.env.SGCI_ADMIN_PASSWORD!);
    console.info('Administrador inicial creado.');
  } finally { await pool.end(); }
} catch (error: unknown) {
  console.error(error instanceof ConfigurationError ? error.message : 'No se pudo crear el Administrador inicial.');
  process.exitCode = 1;
}
