import { createApp } from './app.ts';
import { ConfigurationError, readConfig } from './config.ts';
import { readDatabaseConfig } from './db/config.ts';
import { verifyMigrations } from './db/migrations.ts';
import { createDatabasePool } from './db/pool.ts';
import type { Pool } from 'pg';

let pool: Pool | undefined;
let databaseClosing: Promise<void> | undefined;
const closeDatabase = () => databaseClosing ??= pool?.end() ?? Promise.resolve();
try {
  const config = readConfig(process.env);
  pool = createDatabasePool(readDatabaseConfig(process.env));
  await verifyMigrations(pool);
  const app = createApp();
  app.set('env', config.environment);
  const server = app.listen(config.port, config.host);
  server.once('listening', () => {
    console.info('Servidor HTTP iniciado.');
  });
  server.once('error', () => {
    console.error('No se pudo iniciar el servidor HTTP.');
    process.exitCode = 1;
    void closeDatabase();
  });
  server.once('close', () => { void closeDatabase(); });
  const stop = () => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error: unknown) {
  console.error(error instanceof ConfigurationError ? error.message : 'No se pudo iniciar el servidor HTTP.');
  process.exitCode = 1;
  await closeDatabase();
}
