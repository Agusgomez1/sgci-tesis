import { createApp } from './app.ts';
import { ConfigurationError, readConfig } from './config.ts';
import { readDatabaseConfig } from './db/config.ts';
import { verifyMigrations } from './db/migrations.ts';
import { createDatabasePool } from './db/pool.ts';
import type { Pool } from 'pg';
import { readAuthConfig } from './auth/config.ts';
import { AuthService } from './auth/service.ts';
import { createAuthRoutes } from './auth/http.ts';
import { createRoutes } from './http/routes.ts';
import { createCashierRoutes } from './cashiers/http.ts';
import { createProductRoutes } from './products/http.ts';
import { createStockRoutes } from './stock/http.ts';
import { createSaleRoutes } from './sales/http.ts';
import { createExpenseRoutes } from './expenses/http.ts';
import { createSummaryRoutes } from './summary/http.ts';
import { createListener, createWebRoutes, readListenerConfig } from './http/listener.ts';

let pool: Pool | undefined;
let databaseClosing: Promise<void> | undefined;
const closeDatabase = () => databaseClosing ??= pool?.end() ?? Promise.resolve();
try {
  const config = readConfig(process.env);
  const listenerConfig = readListenerConfig(process.env);
  pool = createDatabasePool(readDatabaseConfig(process.env));
  await verifyMigrations(pool);
  const authConfig = readAuthConfig(process.env);
  const routes = createRoutes();
  const auth = new AuthService(pool, authConfig);
  routes.use(createAuthRoutes(auth));
  routes.use(createCashierRoutes(auth));
  routes.use(createProductRoutes(auth));
  routes.use(createStockRoutes(auth));
  routes.use(createSaleRoutes(auth));
  routes.use(createExpenseRoutes(auth));
  routes.use(createSummaryRoutes(auth));
  const app = createApp(routes, undefined, await createWebRoutes(listenerConfig.webDirectory));
  app.set('trust proxy', authConfig.trustedProxy ?? false);
  app.set('env', config.environment);
  const server = (await createListener(app, listenerConfig)).listen(config.port, config.host);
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
