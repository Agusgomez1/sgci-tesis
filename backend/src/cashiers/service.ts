import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { normalizeUsername } from '../auth/identity.ts';
import { hashPassword } from '../auth/password.ts';
import { HttpError } from '../http/errors.ts';

const columns = 'id, username, display_name AS "displayName", active';
interface Cashier { id: string; username: string; displayName: string; active: boolean }

function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > 120 || /[\r\n\0]/.test(value)) {
    throw new HttpError('INVALID_INPUT');
  }
  return value.trim();
}
export function cashierId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError('INVALID_INPUT');
  }
  return value;
}
export function exactFields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== keys.sort().join(',')) throw new HttpError('INVALID_INPUT');
  return value as Record<string, unknown>;
}
async function unique<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      throw new HttpError('USERNAME_TAKEN');
    }
    throw error;
  }
}

export class CashierService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async list(after: unknown) {
    const cursor = after === undefined ? null : cashierId(after);
    // Immutable UUID cursor: updates to names/status do not move existing rows between pages.
    const { rows } = await this.pool.query<Cashier>(`SELECT ${columns} FROM sgci.users
      WHERE role='CAJERO' AND ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT 100`, [cursor]);
    return { cashiers: rows, next: rows.length === 100 ? rows.at(-1)!.id : null };
  }
  async get(id: string) {
    const { rows } = await this.pool.query<Cashier>(`SELECT ${columns} FROM sgci.users WHERE id=$1 AND role='CAJERO'`, [id]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return rows[0];
  }
  async create(body: unknown) {
    const input = exactFields(body, ['username', 'displayName', 'password']);
    const username = normalizeUsername(input.username);
    const displayName = name(input.displayName);
    if (typeof input.password !== 'string') throw new HttpError('INVALID_INPUT');
    const hash = await hashPassword(input.password);
    return unique(async () => {
      const { rows } = await this.pool.query<Cashier>(`INSERT INTO sgci.users (id,username,display_name,password_hash)
        VALUES ($1,$2,$3,$4) RETURNING ${columns}`, [randomUUID(), username, displayName, hash]);
      return rows[0]!;
    });
  }
  async edit(id: string, body: unknown) {
    const input = exactFields(body, ['username', 'displayName']);
    const username = normalizeUsername(input.username);
    const displayName = name(input.displayName);
    return unique(() => this.update(id, 'username=$2, display_name=$3', [username, displayName]));
  }
  async setActive(id: string, body: unknown) {
    const input = exactFields(body, ['active']);
    if (typeof input.active !== 'boolean') throw new HttpError('INVALID_INPUT');
    return this.update(id, 'active=$2', [input.active]);
  }
  async resetPassword(id: string, body: unknown) {
    const input = exactFields(body, ['password']);
    if (typeof input.password !== 'string') throw new HttpError('INVALID_INPUT');
    return this.update(id, 'password_hash=$2', [await hashPassword(input.password)]);
  }
  private async update(id: string, assignment: string, values: unknown[]) {
    // A single atomic UPDATE locks the target. The existing trigger increments session_version
    // on reset/deactivation, serialized with login's FOR SHARE; both channels are invalidated.
    const { rows } = await this.pool.query<Cashier>(`UPDATE sgci.users SET ${assignment}
      WHERE id=$1 AND role='CAJERO' RETURNING ${columns}`, [id, ...values]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return rows[0];
  }
}
