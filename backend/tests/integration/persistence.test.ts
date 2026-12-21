import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { businessDayBounds } from '../../src/db/dates.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { createDatabasePool } from '../../src/db/pool.ts';
import { withTransaction } from '../../src/db/transaction.ts';
import { parseArs, formatArs } from '../../src/shared/money.ts';

const serverFile = fileURLToPath(new URL('../../src/server.ts', import.meta.url));

test('persistencia y proceso contra PostgreSQL real', { timeout: 60000 }, async t => {
  const config = readDatabaseConfig(process.env);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.match(config.database, /^sgci_[a-z0-9_]*test$/,
    'Se requiere una base de pruebas dedicada con nombre sgci_*test.');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes', 'Falta autorizar el reinicio del esquema de pruebas.');
  const pool = createDatabasePool(config);
  t.after(() => pool.end());
  // Only the explicitly selected disposable test database; never .env or production.
  await pool.query('DROP SCHEMA IF EXISTS sgci CASCADE');

  const fixture = await mkdtemp(join(tmpdir(), 'sgci-t09-'));
  const directory = pathToFileURL(fixture + '/');
  const first = '0001_ars_amount.sql';
  const second = '0002_failure.sql';
  const authMigration = '0002_authentication.sql';
  const cashierMigration = '0003_cashier_default.sql';
  const productMigration = '0004_products.sql';
  const stockMigration = '0005_stock_adjustments.sql';
  const saleMigration = '0006_sale_preparation.sql';
  const cashMigration = '0007_cash_sales.sql';
  const queryMigration = '0008_sale_queries.sql';
  const resolutionMigration = '0009_sale_resolution.sql';
  const refundMigration = '0010_external_refunds.sql';
  const closureMigration = '0011_refunded_sale_closure.sql';
  const expenseMigration = '0012_expenses.sql';
  const summaryMigration = '0013_summary_queries.sql';
  const barcodeMigration = '0014_product_barcodes.sql';
  const validationMigration = '0015_sale_validation.sql';
  const externalMigration = '0016_external_payments.sql';
const resourceMigration = '0017_external_resources.sql';
const evidenceMigration = '0018_external_evidence.sql';
const precisionMigration = '0019_external_amount_precision.sql';
const adapterMigration = '0020_local_adapter_commands.sql';
const pollMigration = '0021_local_polling.sql';
const reconciliationMigration = '0022_local_reconciliation.sql';
  const original = await readFile(new URL('../../migrations/0001_ars_amount.sql', import.meta.url), 'utf8');
  await writeFile(join(fixture, first), original);
  await writeFile(join(fixture, second), 'CREATE TABLE sgci.partial (id integer); SELECT 1 / 0;');
  t.after(async () => {
    for (const name of [first, second, authMigration, cashierMigration, productMigration, stockMigration, saleMigration, cashMigration, queryMigration, resolutionMigration, refundMigration, closureMigration, expenseMigration, summaryMigration, barcodeMigration, validationMigration, externalMigration, resourceMigration, evidenceMigration, precisionMigration, adapterMigration, pollMigration, reconciliationMigration, '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']) {
      try { await unlink(join(fixture, name)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    await rmdir(fixture);
  });

  await t.test('una migración fallida revierte DDL e historial; una base vacía migra una sola vez bajo concurrencia', async () => {
    await assert.rejects(verifyMigrations(pool));
    await assert.rejects(applyMigrations(pool, directory), { code: '22012' });
    assert.equal((await pool.query("SELECT to_regnamespace('sgci') AS schema")).rows[0].schema, null);
    const applied = await Promise.all([applyMigrations(pool), applyMigrations(pool)]);
    assert.deepEqual(applied.flat(), [first, authMigration, cashierMigration, productMigration, stockMigration, saleMigration, cashMigration, queryMigration, resolutionMigration, refundMigration, closureMigration, expenseMigration, summaryMigration, barcodeMigration, validationMigration, externalMigration, resourceMigration, evidenceMigration, precisionMigration, adapterMigration, pollMigration, reconciliationMigration, '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    assert.deepEqual(await applyMigrations(pool), []);
    await verifyMigrations(pool);
    await writeFile(join(fixture, first), original.replace(/\r?\n/g, '\r\n'));
    await writeFile(join(fixture, externalMigration), await readFile(new URL(`../../migrations/${externalMigration}`, import.meta.url)));
    await writeFile(join(fixture, resourceMigration), await readFile(new URL(`../../migrations/${resourceMigration}`, import.meta.url)));
    await writeFile(join(fixture, evidenceMigration), await readFile(new URL(`../../migrations/${evidenceMigration}`, import.meta.url)));
    await writeFile(join(fixture, precisionMigration), await readFile(new URL(`../../migrations/${precisionMigration}`, import.meta.url)));
    for(const name of [adapterMigration,pollMigration,reconciliationMigration, '0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']) await writeFile(join(fixture,name),await readFile(new URL(`../../migrations/${name}`,import.meta.url)));
    // Rebuild the fixture with all applied migrations, preserving CRLF on the first.
    await unlink(join(fixture, second));
    await writeFile(join(fixture, authMigration), await readFile(new URL(`../../migrations/${authMigration}`, import.meta.url)));
    await writeFile(join(fixture, cashierMigration), await readFile(new URL(`../../migrations/${cashierMigration}`, import.meta.url)));
    await writeFile(join(fixture, productMigration), await readFile(new URL(`../../migrations/${productMigration}`, import.meta.url)));
    await writeFile(join(fixture, stockMigration), await readFile(new URL(`../../migrations/${stockMigration}`, import.meta.url)));
    await writeFile(join(fixture, saleMigration), await readFile(new URL(`../../migrations/${saleMigration}`, import.meta.url)));
    await writeFile(join(fixture, cashMigration), await readFile(new URL(`../../migrations/${cashMigration}`, import.meta.url)));
    await writeFile(join(fixture, queryMigration), await readFile(new URL(`../../migrations/${queryMigration}`, import.meta.url)));
    await writeFile(join(fixture, resolutionMigration), await readFile(new URL(`../../migrations/${resolutionMigration}`, import.meta.url)));
    await writeFile(join(fixture, refundMigration), await readFile(new URL(`../../migrations/${refundMigration}`, import.meta.url)));
    await writeFile(join(fixture, closureMigration), await readFile(new URL(`../../migrations/${closureMigration}`, import.meta.url)));
    await writeFile(join(fixture, expenseMigration), await readFile(new URL(`../../migrations/${expenseMigration}`, import.meta.url)));
    await writeFile(join(fixture, summaryMigration), await readFile(new URL(`../../migrations/${summaryMigration}`, import.meta.url)));
    await writeFile(join(fixture, barcodeMigration), await readFile(new URL(`../../migrations/${barcodeMigration}`, import.meta.url)));
    await writeFile(join(fixture, validationMigration), await readFile(new URL(`../../migrations/${validationMigration}`, import.meta.url)));
    assert.deepEqual(await applyMigrations(pool, directory), []);
    await writeFile(join(fixture, first), original + '\n-- changed after application');
    await assert.rejects(applyMigrations(pool, directory), /historial/);
    assert.equal((await pool.query('SELECT count(*) FROM sgci.schema_migrations')).rows[0].count, '25');
  });

  await t.test('ARS, DATE e instantes conservan precisión; PostgreSQL rechaza fracciones de centavo y no finitos', async () => {
    await pool.query(`CREATE TABLE sgci.t09_probe (
      id integer PRIMARY KEY, amount sgci.ars_amount NOT NULL,
      business_date date, occurred_at timestamptz(3)
    )`);
    const amount = formatArs(parseArs('9007199254740993.99'));
    const { rows } = await pool.query(`INSERT INTO sgci.t09_probe VALUES ($1, $2, $3, $4) RETURNING *`,
      [1, amount, '2024-02-29', '2026-11-08T00:00:00.123-03:00']);
    assert.equal(rows[0].amount, amount);
    assert.equal(rows[0].business_date, '2024-02-29');
    assert.equal(rows[0].occurred_at.toISOString(), '2026-11-08T03:00:00.123Z');
    for (const invalid of ['1.001', '1.000', '-0.001', 'NaN', 'Infinity', '-Infinity']) {
      await assert.rejects(pool.query('INSERT INTO sgci.t09_probe (id, amount) VALUES (99, $1)', [invalid]),
        { code: '23514' });
    }
    await assert.rejects(pool.query("SELECT '2023-02-29'::date"), { code: '22008' });
  });

  await t.test('commit, rollback y concurrencia conservan efectos completos y liberan conexiones', async () => {
    await withTransaction(pool, async client => {
      await client.query("INSERT INTO sgci.t09_probe (id, amount) VALUES (2, '0.30')");
    });
    await assert.rejects(withTransaction(pool, async client => {
      await client.query("UPDATE sgci.t09_probe SET amount = '99.99' WHERE id = 2");
      throw new Error('controlled failure');
    }), /controlled failure/);
    await assert.rejects(withTransaction(pool, async client => {
      await client.query("UPDATE sgci.t09_probe SET amount = '99.99' WHERE id = 2");
      await client.query("INSERT INTO sgci.t09_probe (id, amount) VALUES (2, '1.00')");
    }), { code: '23505' });
    await assert.rejects(withTransaction(pool, async client => {
      try { await client.query('SELECT 1 / 0'); } catch { /* Prove aborted transactions cannot report success. */ }
    }), /no se confirmó/);
    assert.equal((await pool.query('SELECT amount FROM sgci.t09_probe WHERE id = 2')).rows[0].amount, '0.30');
    await Promise.all([1, 2].map(() => withTransaction(pool, async client => {
      const { rows } = await client.query('SELECT amount FROM sgci.t09_probe WHERE id = 2 FOR UPDATE');
      await client.query('UPDATE sgci.t09_probe SET amount = $1 WHERE id = 2',
        [formatArs(parseArs(rows[0].amount) + 1n)]);
    })));
    assert.equal((await pool.query('SELECT amount FROM sgci.t09_probe WHERE id = 2')).rows[0].amount, '0.32');
  });

  await t.test('una conexión perdida se descarta aunque también falle el rollback', async () => {
    await assert.rejects(withTransaction(pool, async client => {
      const { rows } = await client.query('SELECT pg_backend_pid() AS pid');
      const failed = once(client, 'error');
      await pool.query('SELECT pg_terminate_backend($1)', [rows[0].pid]);
      await failed;
    }), /Se perdió la conexión/);
    assert.equal((await pool.query('SELECT 1 AS ok')).rows[0].ok, 1);
  });

  await t.test('días inclusivos en Buenos Aires, año bisiesto y cambio histórico de huso', async () => {
    const bounds = await businessDayBounds(pool, '2026-11-08', '2026-11-08');
    assert.equal(bounds.start.toISOString(), '2026-11-08T03:00:00.000Z');
    assert.equal(bounds.endExclusive.toISOString(), '2026-11-09T03:00:00.000Z');
    const leap = await businessDayBounds(pool, '2024-02-29', '2024-02-29');
    assert.equal(leap.endExclusive.toISOString(), '2024-03-01T03:00:00.000Z');
    const dst = await businessDayBounds(pool, '2008-10-19', '2008-10-19');
    assert.equal(dst.endExclusive.getTime() - dst.start.getTime(), 23 * 60 * 60 * 1000);
    await assert.rejects(businessDayBounds(pool, '2026-11-09', '2026-11-08'));
    const result = await pool.query(`SELECT count(*) FROM (VALUES
      ($1::timestamptz - interval '1 millisecond'), ($1::timestamptz),
      ($2::timestamptz - interval '1 millisecond'), ($2::timestamptz)
    ) AS sample(instant) WHERE instant >= $1 AND instant < $2`, [bounds.start, bounds.endExclusive]);
    assert.equal(result.rows[0].count, '2');
  });

  await t.test('arranque real, puerto ocupado y credencial inválida con errores sanitizados', async sub => {
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = (probe.address() as AddressInfo).port;
    const env = { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), AUTH_WEB_ORIGIN: 'http://localhost:5173' };
    const occupied = spawnSync(process.execPath, [serverFile], { env, encoding: 'utf8', timeout: 10000, windowsHide: true });
    const closed = once(probe, 'close');
    probe.close();
    await closed;
    assert.equal(occupied.status, 1);
    assert.equal(occupied.stderr.trim(), 'No se pudo iniciar el servidor HTTP.');
    const invalid = spawnSync(process.execPath, [serverFile], {
      env: { ...env, PGPASSWORD: 'invalid-private-test-value' }, encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stderr.trim(), 'No se pudo iniciar el servidor HTTP.');
    assert.equal(invalid.stdout, '');
    const child = spawn(process.execPath, [serverFile], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    sub.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    });
    const [output] = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => { throw new Error('Terminó antes de arrancar.'); }),
    ]);
    assert.match(String(output), /Servidor HTTP iniciado/);
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/products`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/stock/products/invalid/movements`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/summary?from=2024-01-01&through=2024-01-01`)).status, 401);
  });
});
