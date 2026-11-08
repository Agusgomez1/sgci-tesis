import { createApp } from './app.ts';
import { ConfigurationError, readConfig } from './config.ts';

try {
  const config = readConfig(process.env);
  const app = createApp();
  app.set('env', config.environment);
  const server = app.listen(config.port, config.host);
  server.once('listening', () => {
    console.info('Servidor HTTP iniciado.');
  });
  server.once('error', () => {
    console.error('No se pudo iniciar el servidor HTTP.');
    process.exitCode = 1;
  });
  const stop = () => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error: unknown) {
  console.error(error instanceof ConfigurationError ? error.message : 'No se pudo iniciar el servidor HTTP.');
  process.exitCode = 1;
}
