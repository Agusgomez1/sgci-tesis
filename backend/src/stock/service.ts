import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { businessDayBounds } from '../db/dates.ts';
import { HttpError } from '../http/errors.ts';
import { exactFields } from '../http/input.ts';
import { productId } from '../products/service.ts';
import { validateDateRange } from '../shared/dates.ts';
import { descriptiveText, tableCursor, tablePosition, tableQuery } from '../shared/table-query.ts';

interface Review {
  id: string; product_id: string; responsible_id: string; product_code: string; product_name: string;
  username: string; display_name: string; previous_stock: number; expected_version: string;
  counted_stock: number; reason: string; reviewed_at: Date; confirmed_at: Date | null;
}
interface Movement {
  id: string; product_id: string; responsible_id: string; type: 'AJUSTE' | 'VENTA' | 'ANULACION'; sale_id: string | null; product_code: string; product_name: string;
  username: string; display_name: string; difference: number; previous_stock: number; stock: number;
  stock_version: string; reason: string; occurred_at: Date;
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
export function movementTableFilter(id: string, query: Record<string, unknown>) {
  if (Object.keys(query).some(key => !['from', 'through', 'after', 'q', 'limit'].includes(key))) throw new HttpError('INVALID_INPUT');
  const { from, through } = movementFilter({ from: query.from, through: query.through });
  const { term, limit } = tableQuery(query);
  const scope = ['movements', id.toLowerCase(), from, through, term, limit];
  const position = tablePosition(query.after, scope);
  if (position && position.length !== 1) throw new HttpError('INVALID_INPUT');
  const after = position ? movementFilter({ from, through, after: position[0] }).after! : null;
  return { from, through, term, limit, scope, after };
}
function presentMovement(row: Movement) {
  return { id: row.id, type: row.type, ...(row.type !== 'AJUSTE' ? { saleId: row.sale_id } : {}),
    product: { id: row.product_id, code: row.product_code, name: row.product_name },
    responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
    difference: row.difference, previousStock: row.previous_stock, stock: row.stock, stockVersion: row.stock_version,
    reason: row.reason, occurredAt: row.occurred_at };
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
  async globalHistory(principal: Principal, query: Record<string, unknown>) {
    authorize(principal, 'stock.history');
    exactFields(query, ['from', 'through'], ['q', 'limit', 'after', 'type', 'productId', 'responsible']);
    const { from, through } = movementFilter({ from: query.from, through: query.through });
    const { term, limit } = tableQuery(query);
    const responsible = tableQuery({ q: query.responsible }).term;
    const product = query.productId === undefined ? null : productId(query.productId).toLowerCase();
    const type = query.type;
    if (type !== undefined && type !== 'VENTA' && type !== 'AJUSTE' && type !== 'ANULACION') throw new HttpError('INVALID_INPUT');
    const scope = ['global-stock', from, through, term, limit, product, type ?? null, responsible];
    const position = tablePosition(query.after, scope);
    const bounds = await businessDayBounds(this.pool, from, through);
    let at: Date | null = null;
    let id: string | null = null;
    if (position) {
      at = new Date(position[0]!);
      if (position.length !== 2 || !Number.isFinite(at.getTime()) || at.toISOString() !== position[0] ||
          at < bounds.start || at >= bounds.endExclusive) throw new HttpError('INVALID_INPUT');
      id = productId(position[1]);
    }
    // occurred_at is timestamptz(3). The UUID breaks ties even across products.
    // Count and page share a single snapshot; join only the selected rows.
    const { rows } = await this.pool.query<Movement & { total: string; page_offset: string }>(`
      WITH filtered AS MATERIALIZED (
        SELECT id, occurred_at FROM sgci.stock_movements
        WHERE occurred_at >= $1 AND occurred_at < $2
          AND ($3::uuid IS NULL OR product_id=$3)
          AND ($4::text IS NULL OR type=$4)
          AND ($5::text='' OR strpos(${descriptiveText('product_name')},${descriptiveText('$5::text')})>0
            OR strpos(lower(product_code),lower($5))>0)
          AND ($6::text='' OR strpos(${descriptiveText('display_name')},${descriptiveText('$6::text')})>0
            OR strpos(lower(username),lower($6))>0)
      ), meta AS (
        SELECT count(*)::text total,
          count(*) FILTER (WHERE (occurred_at,id)>=($7::timestamptz,$8::uuid))::text page_offset FROM filtered
      ), page AS (
        SELECT id FROM filtered WHERE $7::timestamptz IS NULL OR (occurred_at,id)<($7,$8)
        ORDER BY occurred_at DESC,id DESC LIMIT $9
      ), details AS (SELECT m.* FROM sgci.stock_movements m JOIN page USING(id))
      SELECT details.*,meta.* FROM meta LEFT JOIN details ON true ORDER BY occurred_at DESC,id DESC`,
    [bounds.start, bounds.endExclusive, product, type ?? null, term, responsible, at, id, limit + 1]);
    const movements = rows.filter(row => row.id !== null).slice(0, limit).map(presentMovement);
    const last = movements.at(-1);
    return { movements, next: last && rows.length > limit ? tableCursor(scope, [last.occurredAt.toISOString(), last.id]) : null,
      query: term, limit, total: rows[0]!.total, offset: rows[0]!.page_offset };
  }
  async history(principal: Principal, value: unknown, query: Record<string, unknown>) {
    authorize(principal, 'stock.history');
    const id = productId(value);
    if (query.q !== undefined || query.limit !== undefined) return this.historyTable(id, query);
    const filter = movementFilter(query);
    if (!(await this.pool.query('SELECT 1 FROM sgci.products WHERE id=$1', [id])).rowCount) throw new HttpError('NOT_FOUND');
    const bounds = await businessDayBounds(this.pool, filter.from, filter.through);
    const { rows } = await this.pool.query<Movement>(`SELECT * FROM sgci.stock_movements WHERE product_id=$1
      AND occurred_at >= $2 AND occurred_at < $3 AND ($4::bigint IS NULL OR stock_version < $4)
      ORDER BY stock_version DESC LIMIT 101`, [id, bounds.start, bounds.endExclusive, filter.after ?? null]);
    const movements = rows.slice(0, 100).map(presentMovement);
    return { movements, next: rows.length > 100 ? movements.at(-1)!.stockVersion : null };
  }
  private async historyTable(id: string, query: Record<string, unknown>) {
    const filter = movementTableFilter(id, query);
    if (!(await this.pool.query('SELECT 1 FROM sgci.products WHERE id=$1', [id])).rowCount) throw new HttpError('NOT_FOUND');
    const bounds = await businessDayBounds(this.pool, filter.from, filter.through);
    // All searchable identities are the immutable snapshots in each movement.
    // No join to the current user or product can rewrite historical attribution.
    const { rows } = await this.pool.query<Movement & { filtered_total: string; page_offset: string }>(`
      WITH filtered AS MATERIALIZED (
        SELECT id, stock_version FROM sgci.stock_movements WHERE product_id=$1
          AND occurred_at >= $2 AND occurred_at < $3
          AND ($4::text = '' OR strpos(${descriptiveText('reason')},${descriptiveText('$4::text')}) > 0
            OR strpos(${descriptiveText('type')},${descriptiveText('$4::text')}) > 0
            OR strpos(${descriptiveText('username')},${descriptiveText('$4::text')}) > 0
            OR strpos(${descriptiveText('display_name')},${descriptiveText('$4::text')}) > 0)
      ), meta AS (
        SELECT count(*)::text filtered_total, count(*) FILTER (WHERE stock_version >= $5::bigint)::text page_offset FROM filtered
      ), page AS (
        SELECT id FROM filtered WHERE ($5::bigint IS NULL OR stock_version < $5) ORDER BY stock_version DESC LIMIT $6
      ), details AS (SELECT m.* FROM sgci.stock_movements m JOIN page USING (id))
      SELECT details.*,meta.* FROM meta LEFT JOIN details ON true ORDER BY details.stock_version DESC`,
    [id, bounds.start, bounds.endExclusive, filter.term, filter.after, filter.limit + 1]);
    const movements = rows.filter(row => row.id !== null).slice(0, filter.limit).map(presentMovement);
    return { movements, next: rows.length > filter.limit ? tableCursor(filter.scope, [movements.at(-1)!.stockVersion]) : null,
      query: filter.term, limit: filter.limit, total: rows[0]!.filtered_total, offset: rows[0]!.page_offset };
  }
}
