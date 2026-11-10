import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { businessDayBounds } from '../db/dates.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { validateDateRange } from '../shared/dates.ts';

interface Review {
  id: string; product_id: string; responsible_id: string; product_code: string; product_name: string;
  username: string; display_name: string; previous_stock: number; expected_version: string;
  counted_stock: number; reason: string; reviewed_at: Date; confirmed_at: Date | null;
}
interface Movement {
  id: string; product_id: string; responsible_id: string; type: 'AJUSTE' | 'VENTA'; sale_id: string | null; product_code: string; product_name: string;
  username: string; display_name: string; difference: number; previous_stock: number; stock: number;
  stock_version: string; reason: string; occurred_at: Date;
}
function exactFields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== keys.sort().join(',')) throw new HttpError('INVALID_INPUT');
  return value as Record<string, unknown>;
}
export function adjustmentInput(body: unknown) {
  const value = exactFields(body, ['count', 'reason']);
  if (typeof value.count !== 'number' || !Number.isInteger(value.count) || value.count < 0 || value.count > 2147483647 ||
      typeof value.reason !== 'string' || !value.reason.trim() || [...value.reason.trim()].length > 1000 || value.reason.includes('\0')) {
    throw new HttpError('INVALID_INPUT');
  }
  return { count: value.count, reason: value.reason.trim() };
}
export function movementFilter(query: Record<string, unknown>) {
  if (Object.keys(query).some(key => !['from', 'through', 'after'].includes(key))) throw new HttpError('INVALID_INPUT');
  try { validateDateRange(query.from, query.through); } catch { throw new HttpError('INVALID_INPUT'); }
  const after = query.after;
  if (after !== undefined && (typeof after !== 'string' || !/^[1-9]\d{0,18}$/.test(after) || BigInt(after) > 9223372036854775807n)) {
    throw new HttpError('INVALID_INPUT');
  }
  return { from: query.from as string, through: query.through as string, after: after as string | undefined };
}
function presentReview(row: Review) {
  const difference = row.counted_stock - row.previous_stock;
  return { id: row.id, product: { id: row.product_id, code: row.product_code, name: row.product_name },
    responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
    previousStock: row.previous_stock, expectedStockVersion: row.expected_version, count: row.counted_stock, difference,
    reason: row.reason, reviewedAt: row.reviewed_at, confirmedAt: row.confirmed_at,
    result: row.confirmed_at === null ? 'REVIEWED' : difference === 0 ? 'UNCHANGED' : 'ADJUSTED',
    movementId: row.confirmed_at !== null && difference !== 0 ? row.id : null };
}
export class StockService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async review(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'stock.adjust');
    const id = productId(value);
    const input = adjustmentInput(body);
    // One snapshot captures both balance and version; no reservation, update or movement.
    const { rows } = await this.pool.query<Review>(`INSERT INTO sgci.stock_adjustments
      (id,product_id,responsible_id,product_code,product_name,username,display_name,previous_stock,expected_version,counted_stock,reason)
      SELECT $1,p.id,u.id,p.code,p.name,u.username,u.display_name,p.stock,p.stock_version,$4,$5
      FROM sgci.products p CROSS JOIN sgci.users u WHERE p.id=$2 AND u.id=$3 AND u.active AND u.role='ADMINISTRADOR'
      RETURNING *`, [randomUUID(), id, principal.userId, input.count, input.reason]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return presentReview(rows[0]);
  }
  async getReview(principal: Principal, value: unknown) {
    authorize(principal, 'stock.adjust');
    const { rows } = await this.pool.query<Review>('SELECT * FROM sgci.stock_adjustments WHERE id=$1 AND responsible_id=$2',
      [productId(value), principal.userId]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return presentReview(rows[0]);
  }
  async confirm(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'stock.adjust');
    if (exactFields(body, ['confirmed']).confirmed !== true) throw new HttpError('INVALID_INPUT');
    const id = productId(value);
    try {
      // A single PostgreSQL transaction locks the review/product and commits all effects or none.
      const { rows } = await this.pool.query<Review>('SELECT * FROM sgci.confirm_stock_adjustment($1,$2)', [id, principal.userId]);
      return presentReview(rows[0]!);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) {
        if (error.code === 'P1701') throw new HttpError('STOCK_CHANGED');
        if (error.code === 'P1702') throw new HttpError('NOT_FOUND');
        if (error.code === 'P1703') throw new HttpError('FORBIDDEN');
      }
      throw error;
    }
  }
  async history(principal: Principal, value: unknown, query: Record<string, unknown>) {
    authorize(principal, 'stock.history');
    const id = productId(value);
    const filter = movementFilter(query);
    if (!(await this.pool.query('SELECT 1 FROM sgci.products WHERE id=$1', [id])).rowCount) throw new HttpError('NOT_FOUND');
    const bounds = await businessDayBounds(this.pool, filter.from, filter.through);
    const { rows } = await this.pool.query<Movement>(`SELECT * FROM sgci.stock_movements WHERE product_id=$1
      AND occurred_at >= $2 AND occurred_at < $3 AND ($4::bigint IS NULL OR stock_version < $4)
      ORDER BY stock_version DESC LIMIT 101`, [id, bounds.start, bounds.endExclusive, filter.after ?? null]);
    const movements = rows.slice(0, 100).map(row => ({ id: row.id, type: row.type, ...(row.type === 'VENTA' ? { saleId: row.sale_id } : {}),
      product: { id: row.product_id, code: row.product_code, name: row.product_name },
      responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
      difference: row.difference, previousStock: row.previous_stock, stock: row.stock, stockVersion: row.stock_version,
      reason: row.reason, occurredAt: row.occurred_at }));
    return { movements, next: rows.length > 100 ? movements.at(-1)!.stockVersion : null };
  }
}
