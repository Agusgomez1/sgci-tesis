import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';

test('actualización desde 0008 conserva pagos, ventas confirmadas, impedimentos y movimientos sin fabricar resoluciones', async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const pool = createDatabasePool(config); t.after(() => pool.end());
  await pool.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const names = ['0001_ars_amount.sql','0002_authentication.sql','0003_cashier_default.sql','0004_products.sql',
    '0005_stock_adjustments.sql','0006_sale_preparation.sql','0007_cash_sales.sql','0008_sale_queries.sql'];
  const dir = await mkdtemp(join(tmpdir(), 'sgci-t24-'));
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(pool, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(pool, 'admin.migration', 'Administrador', 'Frase exclusiva de migración de pruebas');
  const actor = (await pool.query('SELECT id FROM sgci.users')).rows[0].id as string;
  for (const mode of ['prepared','started','confirmed','blocked']) {
    const sale = randomUUID(); const product = randomUUID();
    await pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,$2,$2,'',1.25,0,4)", [product,mode]);
    const prepared = await pool.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) revision', [actor,sale,JSON.stringify([{ productId: product,quantity: 2 }])]);
    if (mode === 'prepared') continue;
    await pool.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor,sale,prepared.rows[0].revision]);
    if (mode === 'started') continue;
    const payment = (await pool.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [sale])).rows[0].id;
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor,sale,payment]);
    if (mode === 'blocked') await pool.query('UPDATE sgci.products SET stock=0 WHERE id=$1', [product]);
    await pool.query('SELECT sgci.consolidate_cash_sale($1,$2)', [actor,sale]);
  }
  const snapshots = new Map<string, unknown[]>();
  for (const table of ['sales','payments','sale_revisions','sale_lines','products','stock_movements']) {
    snapshots.set(table, (await pool.query(`SELECT to_jsonb(t) data FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows);
  }
  assert.deepEqual(await applyMigrations(pool), ['0009_sale_resolution.sql', '0010_external_refunds.sql', '0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
  assert.deepEqual(await applyMigrations(pool), []); await verifyMigrations(pool);
  for (const [table,before] of snapshots) {
    const after = (await pool.query(`SELECT to_jsonb(t) data FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows;
    if (table === 'payments') for (const row of after) for (const key of ['provider','channel','instrument']) {
      assert.equal(row.data[key], null); delete row.data[key];
    }
    if (table === 'sales') for (const row of after) for (const key of Object.keys(row.data)) {
      if (key.startsWith('resolved_') || key === 'resolution_kind' || key === 'resolution_refund_id' || key === 'cash_not_received' || key === 'consolidation_validation') { assert.equal(row.data[key], null); delete row.data[key]; }
    }
    if (table === 'products') for (const row of after) {
      assert.equal(row.data.barcode, null); assert.equal(row.data.barcode_version, 0);
      delete row.data.barcode; delete row.data.barcode_version;
    }
    // Sort again after stripping new nullable fields: JSON key order can affect the SQL ordering.
    const stable = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).sort();
    assert.deepEqual(stable(after), stable(before));
  }
});
