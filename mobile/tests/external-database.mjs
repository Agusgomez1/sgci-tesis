// Guarded fixture for the native payment-read test. Output credentials only to its private harness.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { seedExternalSales } from '../../backend/tests/fixtures/external-sales.mjs';
const require = createRequire(new URL('../../backend/package.json',import.meta.url));
const { Pool } = require('pg');
let pool;
try {
  assert.equal(process.env.NODE_ENV,'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET,'yes');
  assert.match(process.env.PGDATABASE ?? '',/^sgci_[a-z0-9_]*test$/);
  assert.ok(process.env.SGCI_E2E_DB_USER && process.env.SGCI_E2E_DB_PASSWORD);
  pool = new Pool({user:process.env.SGCI_E2E_DB_USER,password:process.env.SGCI_E2E_DB_PASSWORD});
  if (process.argv[2] === 'prepare') {
    const credentials = JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('./database.mjs',import.meta.url)),'prepare'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}));
    const appUser=process.env.PGUSER; assert.match(appUser,/^sgci_[a-z0-9_]+$/);
    await pool.query((await readFile(new URL('../../backend/permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"','"'+appUser+'"'));
    const actor=(await pool.query("SELECT id FROM sgci.users WHERE username='mobile.admin'")).rows[0].id;
    process.stdout.write(JSON.stringify({...credentials,ids:await seedExternalSales(pool,actor)}));
  } else if (process.argv[2] === 'snapshot') {
    const hash=createHash('sha256');
    for(const table of ['sales','sale_revisions','sale_lines','payments','products','stock_movements','refunds','external_orders','external_dispatch','external_checks','external_incidents','external_occupancy']) {
      hash.update(JSON.stringify((await pool.query(`SELECT to_jsonb(t) FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows));
    }
    process.stdout.write(hash.digest('hex'));
  } else throw new Error();
} catch { console.error('Falló el fixture externo desechable; no se imprimen credenciales ni datos SQL.');process.exitCode=1; }
finally {await pool?.end();}
