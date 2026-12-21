import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { withTransaction } from './transaction.ts';

// The optional schema is installed once, by the owner. Its provenance cannot be changed on restart.
export async function installAssistedSchema(pool: Pool, role: string, origin: 'ENSAYO' | 'EXTERNO', academicHost?: string) {
  if (academicHost !== undefined && (origin !== 'ENSAYO' || role !== 'sgci_app' || !/^[a-f0-9]{64}$/.test(academicHost))) {
    throw Error('Destino académico inválido');
  }
  if (!/^sgci_[a-z0-9_]+$/.test(role) || !['ENSAYO', 'EXTERNO'].includes(origin)) throw Error('Perfil fiscal inválido');
  const files = ['fiscal-common/amounts.sql', 'fiscal-assisted/01-register.sql', 'fiscal-assisted/02-annul.sql',
    'fiscal-assisted/03-origin.sql', 'fiscal-common/closure.sql'];
  const scripts = await Promise.all(files.map(file => readFile(new URL('../../' + file, import.meta.url), 'utf8')));
  return withTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(746709)');
    const { rows } = await client.query(`SELECT to_regclass('sgci.assisted_installation') IS NOT NULL installed,
      current_setting('sgci.restore_quarantine',true)='on' held`);
    if (rows[0].held) throw Error('Restauración en cuarentena');
    if (!rows[0].installed) {
      for (const sql of scripts) {
        await client.query(sql.replaceAll(':"app_role"', '"' + role + '"').replaceAll(":'assisted_origin'", "'" + origin + "'"));
      }
      if (academicHost) {
        await client.query(`ALTER TABLE sgci.assisted_installation ADD COLUMN academic_host text;
          ALTER TABLE sgci.payments ADD CONSTRAINT academic_cash_only CHECK (method='EFECTIVO')`);
        await client.query('UPDATE sgci.assisted_installation SET academic_host=$1', [academicHost]);
        await client.query(`ALTER TABLE sgci.assisted_installation ALTER COLUMN academic_host SET NOT NULL,
          ADD CONSTRAINT academic_training_only CHECK (training AND length(academic_host)=64);
          INSERT INTO sgci.assisted_issuer(name,identity) VALUES ('Emisor académico de ensayo','00000000000')`);
      }
    }
    const check = await client.query(`SELECT training, to_jsonb(i)->>'academic_host' AS endpoint, has_table_privilege($1, 'sgci.assisted_documents', 'SELECT') AS readable,
      EXISTS(SELECT FROM pg_constraint WHERE conname='assisted_document_origin' AND convalidated
        AND conrelid='sgci.assisted_documents'::regclass AND confrelid='sgci.assisted_installation'::regclass) AS bound
      FROM sgci.assisted_installation i`, [role]);
    if (check.rowCount !== 1 || check.rows[0].endpoint !== (academicHost ?? null) || !check.rows[0].readable || !check.rows[0].bound || check.rows[0].training !== (origin === 'ENSAYO')) {
      throw Error('Procedencia o esquema fiscal incompatible');
    }
    return !rows[0].installed;
  });
}
