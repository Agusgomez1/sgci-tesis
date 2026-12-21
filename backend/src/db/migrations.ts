import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from './transaction.ts';

const defaultDirectory = new URL('../../migrations/', import.meta.url);
interface Migration { name: string; checksum: string; sql: string }
interface AppliedMigration { name: string; checksum: string }

async function readMigrations(directory: URL): Promise<Migration[]> {
  const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  if (!names.length) throw new Error('No hay migraciones disponibles.');
  return Promise.all(names.map(async (name, index) => {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name) || Number(name.slice(0, 4)) !== index + 1) {
      throw new Error('Secuencia de migraciones inválida.');
    }
    const sql = (await readFile(new URL(name, directory), 'utf8')).replace(/\r\n/g, '\n');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

function checkHistory(migrations: Migration[], applied: AppliedMigration[]): void {
  for (const [index, entry] of applied.entries()) {
    if (entry.name !== migrations[index]?.name || entry.checksum !== migrations[index]?.checksum) {
      throw new Error('El historial de migraciones no coincide con los archivos.');
    }
  }
}

/** One atomic batch, serialized across processes. Applied SQL must never be edited. */
export async function applyMigrations(pool: Pool, directory = defaultDirectory): Promise<string[]> {
  const migrations = await readMigrations(directory);
  return withTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(746709)');
    await client.query('CREATE SCHEMA IF NOT EXISTS sgci');
    await client.query(`CREATE TABLE IF NOT EXISTS sgci.schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    return applyPending(client, migrations);
  });
}

/** Existing installation only. The caller holds the migration lock and commits the grant with the DDL. */
export async function applySingleMigration(client: PoolClient, name: string) {
  return applyPending(client, await readMigrations(defaultDirectory), name);
}

async function applyPending(client: PoolClient, migrations: Migration[], only?: string) {
  const { rows } = await client.query<AppliedMigration>(
    'SELECT name, checksum FROM sgci.schema_migrations ORDER BY name',
  );
  checkHistory(migrations, rows);
  const pending = migrations.slice(rows.length);
  if (only && (migrations.at(-1)?.name !== only || pending.length > 1)) {
    throw new Error('La actualización no corresponde al corte autorizado.');
  }
  for (const migration of pending) {
    await client.query(migration.sql);
    await client.query('INSERT INTO sgci.schema_migrations (name, checksum) VALUES ($1, $2)',
      [migration.name, migration.checksum]);
  }
  return pending.map(migration => migration.name);
}

/** Read only: the HTTP process never runs DDL or applies migrations automatically. */
export async function verifyMigrations(pool: Pool | PoolClient): Promise<void> {
  const migrations = await readMigrations(defaultDirectory);
  const { rows } = await pool.query<AppliedMigration>(
    'SELECT name, checksum FROM sgci.schema_migrations ORDER BY name',
  );
  checkHistory(migrations, rows);
  if (rows.length !== migrations.length) throw new Error('Hay migraciones pendientes.');
}
