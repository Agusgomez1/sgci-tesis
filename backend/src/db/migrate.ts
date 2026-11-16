import { ConfigurationError } from '../config.ts';
import { readDatabaseConfig } from './config.ts';
import { applyMigrations } from './migrations.ts';
import { createDatabasePool } from './pool.ts';

try {
  const pool = createDatabasePool(readDatabaseConfig(process.env));
  try {
    const applied = await applyMigrations(pool);
    console.info(`Migraciones aplicadas: ${applied.length}.`);
  } finally {
    await pool.end();
  }
} catch (error: unknown) {
  console.error(error instanceof ConfigurationError ? error.message : 'No se pudieron aplicar las migraciones.');
  process.exitCode = 1;
}
