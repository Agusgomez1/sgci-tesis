import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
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
    if (env[key] && (/^(HTTPS_|SGCI_DEMO_|SGCI_ADMIN_|(?:SGCI_)?(?:MP|MERCADO_?PAGO|ARCA|POINT|QR|WSAA|WSFE|AFIP)_)/.test(key) ||
        ['NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'DATABASE_URL', 'PGSSLROOTCERT', 'PGSSLCERT', 'PGSSLKEY'].includes(key))) invalid.push(key);
  }
  if (invalid.length) throw new ConfigurationError(invalid);
}

// Explicit academic target only. The database retains a fingerprint of its direct endpoint.
export function academicTarget(env: NodeJS.ProcessEnv, role: 'sgci_app' | 'sgci_migrator') {
  const db = readDatabaseConfig(env);
  if (role === 'sgci_app') readRemoteConfig(env);
  if (env.NODE_ENV !== 'production' || db.database !== 'sgci_academic' || db.user !== role ||
      !db.ssl || db.port !== 5432 || !/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(db.host) ||
      db.host.includes('-pooler.') || env.SGCI_TEST_ALLOW_RESET || env.NODE_TLS_REJECT_UNAUTHORIZED ||
      (role === 'sgci_app' && (env.AUTH_WEB_ORIGIN !== 'https://sgci-academico.onrender.com' ||
        env.WEB_DIST_DIR !== 'web/dist'))) throw new ConfigurationError(['ACADEMICO_REMOTO']);
  return createHash('sha256').update(db.host).digest('hex');
}

export type AcademicMode = 'cash' | 'simulated' | 'recovery';
export function academicMode(env: NodeJS.ProcessEnv): AcademicMode {
  const value = env.SGCI_ACADEMIC_PAYMENTS ?? 'cash';
  if (value !== 'cash' && value !== 'simulated' && value !== 'recovery') throw new ConfigurationError(['SGCI_ACADEMIC_PAYMENTS']);
  return value;
}

export async function verifyAcademicDatabase(pool: Pool, endpoint: string, mode: AcademicMode='cash') {
  return checkAcademicProfile(pool, endpoint, mode, 'sgci_app');
}

// Both checks inspect the HTTP role's grants, even when run by the migrator.
async function checkAcademicProfile(pool: Pool | PoolClient, endpoint: string, mode: AcademicMode, login: 'sgci_app' | 'sgci_migrator') {
  if (mode!=='cash' && mode!=='simulated' && mode!=='recovery') throw new ConfigurationError(['SGCI_ACADEMIC_PAYMENTS']);
  const check = mode==='cash' ? `to_regnamespace('rehearsal') IS NULL
    AND NOT has_function_privilege('sgci_app','sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text)','EXECUTE')
    AND EXISTS (SELECT FROM pg_constraint WHERE conname='academic_cash_only'
      AND conrelid='sgci.payments'::regclass AND convalidated)` : `
    (SELECT count(*) FROM rehearsal.profile)=1 AND EXISTS (SELECT FROM rehearsal.profile WHERE version=1 AND accepting=$3)
    AND has_function_privilege('sgci_app','sgci.start_external_payment(uuid,uuid,uuid,text,text,text,text,text,text)','EXECUTE')
    AND NOT has_table_privilege('sgci_app','rehearsal.daily','INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('sgci_app','rehearsal.profile','INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_table_privilege('sgci_app','rehearsal.orders','INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_column_privilege('sgci_app','rehearsal.orders','created_at','UPDATE')
    AND has_column_privilege('sgci_app','rehearsal.orders','approved','UPDATE')
    AND EXISTS (SELECT FROM pg_constraint WHERE conname='academic_payment' AND conrelid='sgci.payments'::regclass AND convalidated)
    AND EXISTS (SELECT FROM pg_constraint WHERE conname='academic_resource' AND conrelid='sgci.external_orders'::regclass AND convalidated)
    AND 4=(SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgname,tgrelid) IN
      (('academic_reservation','sgci.external_orders'::regclass),('academic_result','sgci.external_checks'::regclass),
       ('academic_binding','sgci.payments'::regclass),('academic_approval','rehearsal.orders'::regclass)))`;
  const { rows } = await pool.query(`SELECT
    current_database()='sgci_academic' AND current_user=$2 AND session_user=current_user AND training AND academic_host=$1
    AND current_setting('sgci.restore_quarantine',true) IS DISTINCT FROM 'on'
    AND to_regclass('sgci.qr_campaigns') IS NULL AND to_regclass('sgci.fiscal_sources') IS NULL
    AND NOT has_table_privilege('sgci_app','sgci.assisted_installation','INSERT,UPDATE,DELETE,TRUNCATE')
    AND (${check})
    AND EXISTS (SELECT FROM pg_constraint WHERE conname='academic_training_only'
      AND conrelid='sgci.assisted_installation'::regclass AND convalidated)
    AS valid FROM sgci.assisted_installation`, mode==='cash'?[endpoint,login]:[endpoint,login,mode==='simulated']);
  if (rows.length !== 1 || rows[0].valid !== true) throw new ConfigurationError(['ACADEMICO_REMOTO']);
}

/** Fail closed if the HTTP credential has ownership, membership, or DDL powers. */
export async function verifyRuntimeRole(pool: Pool, expectedRole = 'sgci_app'): Promise<void> {
  return checkRuntimePrivileges(pool, expectedRole, expectedRole);
}

async function checkRuntimePrivileges(pool: Pool | PoolClient, role: string, login: string) {
  const { rows } = await pool.query<{ safe: boolean }>(`SELECT
    current_user = $1 AND session_user = current_user AND
    NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AND
    NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AND
    NOT has_database_privilege(r.oid, current_database(), 'CREATE') AND
    NOT has_database_privilege(r.oid, current_database(), 'TEMP') AND
    NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%'
      AND nspname <> 'information_schema' AND (nspowner = r.oid OR has_schema_privilege(r.oid, oid, 'CREATE'))) AND
    NOT has_table_privilege(r.oid, 'sgci.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE') AND
    NOT has_column_privilege(r.oid, 'sgci.users', 'role', 'INSERT,UPDATE') AS safe
    FROM pg_roles r WHERE rolname = $2`, [login, role]);
  if (rows.length !== 1 || rows[0]?.safe !== true) throw new ConfigurationError(['PGUSER (privilegios de ejecución)']);
}

export async function verifyAcademicUpgrade(client: PoolClient, endpoint: string, mode: 'simulated' | 'recovery') {
  await checkRuntimePrivileges(client, 'sgci_app', 'sgci_migrator');
  await checkAcademicProfile(client, endpoint, mode, 'sgci_migrator');
}
