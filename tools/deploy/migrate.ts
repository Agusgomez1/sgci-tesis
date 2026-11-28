import { readFile } from 'node:fs/promises';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { applyMigrations, verifyMigrations } from '../../backend/src/db/migrations.ts';

try {
  const config = readDatabaseConfig(process.env);
  if (process.env.NODE_ENV !== 'production' || config.user !== 'sgci_migrator' || !config.ssl ||
      config.host.includes('-pooler.')) throw new Error();
  const pool = createDatabasePool(config);
  try {
    const applied = await applyMigrations(pool);
    // Use the existing restricted grants; never grant ALL or enable local payment adapters.
    const permissions = (await readFile(new URL('../../backend/permissions.sql', import.meta.url), 'utf8'))
      .replaceAll(':"app_role"', '"sgci_app"');
    await pool.query(permissions);
    await verifyMigrations(pool);
    console.info(`Migraciones nuevas: ${applied.length}; historial verificado y permisos aplicados.`);
  } finally { await pool.end(); }
} catch { console.error('Falló la migración remota. Comprobar rol migrador, TLS, conexión directa e historial.'); process.exitCode = 1; }
