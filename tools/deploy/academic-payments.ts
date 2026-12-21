import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { academicTarget } from '../../backend/src/remote-config.ts';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { verifyMigrations } from '../../backend/src/db/migrations.ts';
import { assertClientTls } from '../../backend/src/db/tls.ts';
import { withTransaction } from '../../backend/src/db/transaction.ts';

export async function setAcademicPayments(pool: ReturnType<typeof createDatabasePool>, endpoint: string, action: string) {
  if (!['enable','recover'].includes(action) || !/^[a-f0-9]{64}$/.test(endpoint)) throw Error();
  await verifyMigrations(pool);
  await withTransaction(pool, async c => {
    // Validate the transaction's own socket before taking the lock or changing the profile.
    if (process.env.NODE_ENV === 'production' || c.host !== '127.0.0.1') {
      assertClientTls(c, process.env.PGHOST, endpoint);
    }
    await c.query('SELECT pg_advisory_xact_lock(746709)');
    const guard = await c.query(`SELECT to_regnamespace('rehearsal') IS NOT NULL installed
      FROM sgci.assisted_installation WHERE training AND academic_host=$1
      AND current_database()='sgci_academic' AND current_user='sgci_migrator' AND session_user=current_user
      AND current_setting('sgci.restore_quarantine',true) IS DISTINCT FROM 'on'
      AND to_regclass('sgci.fiscal_sources') IS NULL AND to_regclass('sgci.qr_campaigns') IS NULL
      AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='sgci.assisted_installation'::regclass
        AND conname='academic_training_only' AND convalidated)`, [endpoint]);
    if (guard.rowCount !== 1) throw Error('Destino incompatible');
    if (!guard.rows[0].installed) {
      if (action !== 'enable') throw Error();
      await c.query('LOCK TABLE sgci.payments,sgci.external_orders IN ACCESS EXCLUSIVE MODE');
      const initial = await c.query(`SELECT FROM pg_constraint WHERE conrelid='sgci.payments'::regclass
        AND conname='academic_cash_only' AND convalidated AND NOT EXISTS(SELECT FROM sgci.external_orders)
        AND NOT EXISTS(SELECT FROM sgci.payments WHERE method<>'EFECTIVO')`);
      if (!initial.rowCount) throw Error('Se requiere el corte de efectivo');
      await c.query(await readFile(new URL('../../backend/fiscal-assisted/04-academic-payments.sql',import.meta.url),'utf8'));
    } else {
      const changed = await c.query('UPDATE rehearsal.profile SET accepting=$1 WHERE version=1',[action==='enable']);
      if (changed.rowCount !== 1) throw Error('Versión incompatible');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) try {
  if (process.argv.length!==3) throw Error();
  const endpoint=academicTarget(process.env,'sgci_migrator');
  const pool=createDatabasePool(readDatabaseConfig(process.env));
  try {
    await setAcademicPayments(pool,endpoint,process.argv[2]);
    console.info('Perfil académico actualizado. Verificar con el rol de ejecución antes de abrir el servicio.');
  } finally { await pool.end(); }
} catch { console.error('No se pudo actualizar el perfil académico.'); process.exitCode=1; }
