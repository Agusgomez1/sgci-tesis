import type { Pool } from 'pg';
import { ConfigurationError, readConfig } from './config.ts';
import { readAuthConfig } from './auth/config.ts';
import { readDatabaseConfig } from './db/config.ts';
import { readListenerConfig } from './http/listener.ts';

export function readRemoteConfig(env: NodeJS.ProcessEnv): void {
  readConfig(env); readAuthConfig(env); readDatabaseConfig(env); readListenerConfig(env);
  const invalid: string[] = [];
  if (env.NODE_ENV !== 'production') invalid.push('NODE_ENV');
  if (env.HOST !== '0.0.0.0') invalid.push('HOST');
  if (env.PGUSER !== 'sgci_app') invalid.push('PGUSER');
  if (!env.AUTH_TRUSTED_PROXY) invalid.push('AUTH_TRUSTED_PROXY');
  if (env.AUTH_PROXY_MODE !== 'render-free') invalid.push('AUTH_PROXY_MODE');
  if (!env.WEB_DIST_DIR) invalid.push('WEB_DIST_DIR');
  if (env.RENDER !== 'true' || env.AUTH_WEB_ORIGIN !== env.RENDER_EXTERNAL_URL) invalid.push('RENDER_EXTERNAL_URL');
  for (const key of Object.keys(env)) {
    if (env[key] && (/^(HTTPS_|SGCI_DEMO_|SGCI_ADMIN_|MP_|MERCADO_?PAGO_|ARCA_)/.test(key) ||
        ['NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'DATABASE_URL', 'PGSSLROOTCERT', 'PGSSLCERT', 'PGSSLKEY'].includes(key))) invalid.push(key);
  }
  if (invalid.length) throw new ConfigurationError(invalid);
}

/** Fail closed if the HTTP credential has ownership, membership, or DDL powers. */
export async function verifyRuntimeRole(pool: Pool, expectedRole = 'sgci_app'): Promise<void> {
  const { rows } = await pool.query<{ safe: boolean }>(`SELECT
    current_user = $1 AND session_user = current_user AND
    NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AND
    NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AND
    NOT has_database_privilege(current_database(), 'CREATE') AND
    NOT has_database_privilege(current_database(), 'TEMP') AND
    NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%'
      AND nspname <> 'information_schema' AND (nspowner = r.oid OR has_schema_privilege(oid, 'CREATE'))) AND
    NOT has_table_privilege('sgci.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE') AND
    NOT has_column_privilege('sgci.users', 'role', 'INSERT,UPDATE') AS safe
    FROM pg_roles r WHERE rolname = current_user`, [expectedRole]);
  if (rows.length !== 1 || rows[0]?.safe !== true) throw new ConfigurationError(['PGUSER (privilegios de ejecución)']);
}
