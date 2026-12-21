import { pathToFileURL } from 'node:url';
import { academicMode, academicTarget, verifyAcademicUpgrade, type AcademicMode } from '../../backend/src/remote-config.ts';
import { installAssistedSchema } from '../../backend/src/db/assisted-schema.ts';
import { readFile } from 'node:fs/promises';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { assertClientTls } from '../../backend/src/db/tls.ts';
import { withTransaction } from '../../backend/src/db/transaction.ts';
import { applyMigrations, applySingleMigration, verifyMigrations } from '../../backend/src/db/migrations.ts';

// Extension v1 is already installed. Never run schema installation or replay its grants here.
async function upgradeAcademicPayments(pool: ReturnType<typeof createDatabasePool>, endpoint: string, mode: 'simulated' | 'recovery') {
  return withTransaction(pool, async client => {
    const local = process.env.NODE_ENV === 'test' && client.host === '127.0.0.1' && endpoint === 'a'.repeat(64);
    if (!local) {
      if (client.port !== 5432 || academicTarget(process.env, 'sgci_migrator') !== endpoint || academicMode(process.env) !== mode) throw Error('Destino incorrecto');
      assertClientTls(client, process.env.PGHOST, endpoint);
    }
    await client.query('SET LOCAL search_path = pg_catalog, pg_temp');
    await client.query('SELECT pg_advisory_xact_lock(746709)');
    const guard = await client.query(`SELECT FROM pg_roles r JOIN pg_database d ON d.datdba=r.oid
      WHERE d.datname=current_database() AND d.datname='sgci_academic'
        AND r.rolname='sgci_migrator' AND current_user=r.rolname AND session_user=current_user
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
        AND (NOT $1::boolean OR (inet_server_port()=55659 AND host(inet_server_addr())='127.0.0.1'))
        AND current_setting('server_version_num')::integer BETWEEN 180000 AND 189999
        AND current_setting('sgci.restore_quarantine',true) IS DISTINCT FROM 'on'
        AND 2=(SELECT count(*) FROM pg_namespace WHERE nspname IN ('sgci','rehearsal') AND nspowner=r.oid)
        AND 3=(SELECT count(*) FROM pg_class WHERE relnamespace='rehearsal'::regnamespace
          AND relname IN ('profile','orders','daily') AND relkind='r' AND relowner=r.oid)
        AND NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='sgci.payments'::regclass AND conname='academic_cash_only')
        AND EXISTS (SELECT FROM pg_constraint WHERE conname='assisted_document_origin' AND convalidated
          AND conrelid='sgci.assisted_documents'::regclass AND confrelid='sgci.assisted_installation'::regclass)
        AND has_schema_privilege('sgci_app','rehearsal','USAGE')
        AND NOT EXISTS (SELECT FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
          WHERE t.relnamespace='rehearsal'::regnamespace AND t.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
          AND (NOT has_table_privilege('sgci_app',t.oid,'SELECT')
            OR has_column_privilege('sgci_app',t.oid,a.attnum,'INSERT')
            OR has_column_privilege('sgci_app',t.oid,a.attnum,'UPDATE')<>(t.relname='orders' AND a.attname='approved')))
        AND has_table_privilege('sgci_app','sgci.assisted_documents','SELECT')
        AND has_table_privilege('sgci_app','sgci.expenses','SELECT')
        AND NOT has_any_column_privilege('sgci_app','sgci.expenses','INSERT,UPDATE')
        AND NOT has_table_privilege('sgci_app','sgci.expenses','DELETE,TRUNCATE')
        AND has_function_privilege('sgci_app','sgci.record_expense(uuid,uuid,date,text,numeric)','EXECUTE')`, [local]);
    if (guard.rowCount !== 1) throw Error('Instalación académica incompatible');
    await client.query('LOCK TABLE sgci.assisted_installation, rehearsal.profile IN SHARE MODE');
    await verifyAcademicUpgrade(client, endpoint, mode);
    const applied = await applySingleMigration(client, '0025_expense_observations.sql');
    await client.query('GRANT EXECUTE ON FUNCTION sgci.record_expense(uuid,uuid,date,text,numeric,text) TO sgci_app');
    await verifyMigrations(client);
    return applied;
  });
}

export async function migrateDatabase(pool: ReturnType<typeof createDatabasePool>, assisted: boolean, endpoint?: string, mode: AcademicMode = 'cash') {
  if (mode !== 'cash') {
    if (!assisted || !endpoint || (mode !== 'simulated' && mode !== 'recovery')) throw Error('Perfil incompatible');
    return upgradeAcademicPayments(pool, endpoint, mode);
  }
  const academic = endpoint !== undefined;
  if (academic && !assisted) throw Error();
  const { rows: [state] } = await pool.query(`SELECT
    current_setting('sgci.restore_quarantine',true)='on' AS held,
    to_regclass('sgci.assisted_installation') IS NOT NULL AS installed,
    to_regnamespace('rehearsal') IS NOT NULL OR to_regclass('sgci.fiscal_sources') IS NOT NULL OR to_regclass('sgci.qr_campaigns') IS NOT NULL AS other`);
  if (state.held || state.other) throw Error();
  if (state.installed) {
    const existing = await pool.query("SELECT training,to_jsonb(i)->>'academic_host' AS endpoint FROM sgci.assisted_installation i");
    if (!assisted || existing.rowCount !== 1 || existing.rows[0].training !== academic ||
        existing.rows[0].endpoint !== (endpoint ?? null)) throw Error();
  }
  const applied = await applyMigrations(pool);
  // Use the existing restricted grants; never grant ALL or enable local payment adapters.
  const permissions = (await readFile(new URL('../../backend/permissions.sql', import.meta.url), 'utf8'))
    .replaceAll(':"app_role"', '"sgci_app"');
  await pool.query(permissions);
  await verifyMigrations(pool);
  if (assisted) await installAssistedSchema(pool, 'sgci_app', academic ? 'ENSAYO' : 'EXTERNO', endpoint);
  return applied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) try {
  const academic = process.argv[2] === '--academico-remoto';
  const endpoint = academic ? academicTarget(process.env, 'sgci_migrator') : undefined;
  const assisted = academic || process.argv[2] === '--fiscal-asistida';
  if (process.argv.length !== (assisted ? 3 : 2)) throw new Error();
  const config = readDatabaseConfig(process.env);
  if ((assisted && !academic && config.database === 'sgci_academic') ||
      process.env.NODE_ENV !== 'production' || config.user !== 'sgci_migrator' || !config.ssl ||
      config.host.includes('-pooler.')) throw new Error();
  const pool = createDatabasePool(config);
  try {
    const applied = await migrateDatabase(pool, assisted, endpoint, academicMode(process.env));
    console.info(`Migraciones nuevas: ${applied.length}; historial verificado y permisos aplicados.`);
  } finally { await pool.end(); }
} catch { console.error('Falló la migración remota. Comprobar rol migrador, TLS, conexión directa e historial.'); process.exitCode = 1; }
