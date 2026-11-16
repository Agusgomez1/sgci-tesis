import { isIP } from 'node:net';

export interface Config {
  readonly environment: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
}

export class ConfigurationError extends Error {
  constructor(fields: string[]) {
    super(`Configuración ausente o inválida: ${fields.join(', ')}.`);
    this.name = 'ConfigurationError';
  }
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const invalid: string[] = [];
  if (!['development', 'test', 'production'].includes(env.NODE_ENV ?? '')) {
    invalid.push('NODE_ENV');
  }
  if (!env.HOST || isIP(env.HOST) === 0) {
    invalid.push('HOST');
  }
  const port = Number(env.PORT);
  if (!/^\d+$/.test(env.PORT ?? '') || !Number.isInteger(port) || port < 1 || port > 65535) {
    invalid.push('PORT');
  }
  if (invalid.length > 0) {
    throw new ConfigurationError(invalid);
  }

  return Object.freeze({
    environment: env.NODE_ENV as Config['environment'],
    host: env.HOST as string,
    port,
  });
}
