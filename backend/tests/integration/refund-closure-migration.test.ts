import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createInitialAdministrator } from '../../src/auth/service.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';

test('0011 conserva devoluciones, resoluciones ordinarias y ventas de 0010 sin cerrarlas automáticamente', async t => {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  const config = readDatabaseConfig(process.env); assert.match(config.database, /^sgci_[a-z0-9_]*test$/);
  const pool = createDatabasePool(config); t.after(() => pool.end()); await pool.query('DROP SCHEMA IF EXISTS sgci CASCADE');
  const names = (await readdir(new URL('../../migrations/', import.meta.url))).filter(name => name.endsWith('.sql') && name < '0011');
  const dir = await mkdtemp(join(tmpdir(), 'sgci-refund-closure-'));
  try {
    for (const name of names) await writeFile(join(dir, name), await readFile(new URL(`../../migrations/${name}`, import.meta.url)));
    await applyMigrations(pool, pathToFileURL(dir + '/'));
  } finally { for (const name of names) await unlink(join(dir, name)); await rmdir(dir); }
  await createInitialAdministrator(pool, 'admin.migration', 'Administrador', 'Frase exclusiva de migración de pruebas');
  const actor = (await pool.query('SELECT id FROM sgci.users')).rows[0].id as string;
  for (const mode of ['cancelled','pending-refund','confirmed-refund']) {
    const sale = randomUUID(); const product = randomUUID();
    await pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,$2,$2,'',1.25,0,4)", [product,mode]);
    const prepared = await pool.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) revision', [actor,sale,JSON.stringify([{ productId: product,quantity: 2 }])]);
    if (mode === 'cancelled') { await pool.query('SELECT sgci.cancel_sale($1,$2,$3,NULL,true)', [actor,sale,prepared.rows[0].revision]); continue; }
    await pool.query('SELECT sgci.start_cash_payment($1,$2,$3)', [actor,sale,prepared.rows[0].revision]);
    const payment = (await pool.query('SELECT id FROM sgci.payments WHERE sale_id=$1', [sale])).rows[0].id;
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor,sale,payment]);
    if (mode === 'confirmed-refund') await pool.query('SELECT sgci.consolidate_cash_sale($1,$2)', [actor,sale]);
    await pool.query("SELECT sgci.record_refund($1,$2,$3,2.50,'2024-02-29','Declaración de prueba',true,NULL,NULL)", [actor,sale,payment]);
  }
  const snapshot = async () => {
    const values: Record<string, unknown> = {};
    for (const table of ['sales','payments','refunds','sale_revisions','sale_lines','products','stock_movements']) {
      values[table] = (await pool.query(`SELECT to_jsonb(t)-'resolution_refund_id' data FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows.map(row => table === 'products'
        ? { data: { barcode: null, barcode_version: 0, ...row.data } } : table === 'payments' ? { value: { provider: null, channel: null, instrument: null, ...row.value } } : table === 'sales' ? { data: { consolidation_validation: null, ...row.data } } : row);
    }
    return values;
  };
  const before = await snapshot(); assert.deepEqual(await applyMigrations(pool), ['0011_refunded_sale_closure.sql', '0012_expenses.sql', '0013_summary_queries.sql', '0014_product_barcodes.sql', '0015_sale_validation.sql', '0016_external_payments.sql', '0017_external_resources.sql', '0018_external_evidence.sql', '0019_external_amount_precision.sql', '0020_local_adapter_commands.sql', '0021_local_polling.sql', '0022_local_reconciliation.sql', '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
  assert.deepEqual(await snapshot(), before); assert.deepEqual(await applyMigrations(pool), []); await verifyMigrations(pool);
  assert.equal((await pool.query('SELECT count(*) FROM sgci.sales WHERE resolution_refund_id IS NOT NULL')).rows[0].count, '0');
});
