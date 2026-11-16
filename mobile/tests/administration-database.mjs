// Isolated native-test fixture. Never imported by the application.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const { Pool } = createRequire(new URL('../../backend/package.json', import.meta.url))('pg');
let pool;
try {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(process.env.PGDATABASE ?? '', /^sgci_[a-z0-9_]*test$/);
  assert.ok(process.env.SGCI_E2E_DB_USER && process.env.SGCI_E2E_DB_PASSWORD);
  assert.notEqual(process.env.SGCI_E2E_DB_USER, process.env.PGUSER);
  pool = new Pool({ user: process.env.SGCI_E2E_DB_USER, password: process.env.SGCI_E2E_DB_PASSWORD });
  const action = process.argv[2];
  if (action === 'pages') {
    await pool.query(`INSERT INTO sgci.expenses(id,spent_on,concept,amount,responsible_id,username,display_name)
      SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,DATE '2001-01-01','Gasto paginado '||lpad(n::text,3,'0'),
        0.10,u.id,u.username,u.display_name FROM generate_series(1,101) n CROSS JOIN sgci.users u WHERE u.username='mobile.admin'`);
  } else if (action === 'commercial') {
    const hash = createHash('sha256');
    for (const table of ['expenses', 'sales', 'sale_revisions', 'sale_lines', 'payments', 'refunds', 'products', 'stock_adjustments', 'stock_movements']) {
      const { rows } = await pool.query(`SELECT to_jsonb(row) value FROM sgci.${table} row ORDER BY to_jsonb(row)::text`);
      hash.update(JSON.stringify(rows));
    }
    process.stdout.write(JSON.stringify({ digest: hash.digest('hex') }));
  } else throw new Error('Unknown fixture action');
} catch { console.error('No se pudo preparar el escenario administrativo desechable.'); process.exitCode = 1; }
finally { await pool?.end(); }
