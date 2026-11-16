import { ConfigurationError } from '../config.ts';

export interface DatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl: false | { readonly rejectUnauthorized: true };
}

export function readDatabaseConfig(env: NodeJS.ProcessEnv): DatabaseConfig {
  const invalid: string[] = [];
  // Separate fields avoid URL parameters overriding TLS or leaking a password in a URL.
  for (const field of ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD']) {
    if (!env[field]?.trim() || /[\r\n\0]/.test(env[field] ?? '')) invalid.push(field);
  }
  const port = Number(env.PGPORT);
  if (!/^\d+$/.test(env.PGPORT ?? '') || port < 1 || port > 65535) invalid.push('PGPORT');
  if (!['development', 'test', 'production'].includes(env.NODE_ENV ?? '')) invalid.push('NODE_ENV');
  const tls = env.PGSSLMODE === 'verify-full';
  if (!tls && (env.PGSSLMODE !== 'disable' || env.NODE_ENV === 'production')) invalid.push('PGSSLMODE');
  if (invalid.length) throw new ConfigurationError(invalid);
  return Object.freeze({
    host: env.PGHOST!, port, database: env.PGDATABASE!, user: env.PGUSER!, password: env.PGPASSWORD!,
    ssl: tls ? Object.freeze({ rejectUnauthorized: true as const }) : false,
  });
}
