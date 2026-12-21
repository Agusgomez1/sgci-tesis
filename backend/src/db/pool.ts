import { Pool, types } from 'pg';
import type { DatabaseConfig } from './config.ts';

export function createDatabasePool(config: DatabaseConfig): Pool {
  const pool = new Pool({
    ...config,
    application_name: 'sgci-backend',
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 10000,
    options: '-c timezone=UTC -c datestyle=ISO,YMD',
    types: {
      getTypeParser(oid, format) {
        // DATE is a calendar date, never an instant in the host's timezone.
        if (oid === types.builtins.DATE && format !== 'binary') return (value: string) => value;
        return types.getTypeParser(oid, format);
      },
    },
  });
  pool.on('error', () => console.error(JSON.stringify({ event: 'database', result: 'idle_connection_lost' })));
  return pool;
}
