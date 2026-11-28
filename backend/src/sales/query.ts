import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { businessDate, validateDateRange } from '../shared/dates.ts';

export type SaleState = 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'ANULADA';
export interface SaleFilter {
  from: string; through: string; state: SaleState | null;
  limit: number;
  after: { createdAt: string; id: string } | null;
}
export function saleFilter(query: Record<string, unknown>): SaleFilter {
  if (Object.keys(query).some(key => !['from', 'through', 'state', 'after', 'limit'].includes(key))) throw new HttpError('INVALID_INPUT');
  if (query.limit !== undefined && (typeof query.limit !== 'string' || !['10','25','50','100'].includes(query.limit))) throw new HttpError('INVALID_INPUT');
  try { validateDateRange(query.from, query.through); } catch { throw new HttpError('INVALID_INPUT'); }
  if (query.state !== undefined && (typeof query.state !== 'string' || !['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].includes(query.state))) {
    throw new HttpError('INVALID_INPUT');
  }
  const filter: SaleFilter = { from: query.from as string, through: query.through as string, state: (query.state as SaleState | undefined) ?? null, limit: Number(query.limit ?? 100), after: null };
  if (query.after !== undefined) {
    try {
      if (typeof query.after !== 'string' || query.after.length > 512 || !/^[A-Za-z0-9_-]+$/.test(query.after)) throw new Error();
      const buffer = Buffer.from(query.after, 'base64url');
      if (buffer.toString('base64url') !== query.after) throw new Error();
      let cursor: unknown = JSON.parse(buffer.toString('utf8'));
      if (Array.isArray(cursor) && cursor.length === 7) {
        if (cursor[0] !== 1 || cursor[4] !== filter.limit) throw new Error();
        cursor = [cursor[1],cursor[2],cursor[3],cursor[5],cursor[6]];
      } else if (filter.limit !== 100) throw new Error();
      if (!Array.isArray(cursor) || cursor.length !== 5 || cursor[0] !== filter.from || cursor[1] !== filter.through ||
          cursor[2] !== filter.state || typeof cursor[3] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(cursor[3])) throw new Error();
      const instant = new Date(cursor[3]);
      if (instant.toISOString() !== cursor[3] || businessDate(instant) < filter.from || businessDate(instant) > filter.through) throw new Error();
      filter.after = { createdAt: cursor[3], id: productId(cursor[4]).toLowerCase() };
    } catch { throw new HttpError('INVALID_INPUT'); }
  }
  return filter;
}
export function saleCursor(filter: SaleFilter, row: { created_at: Date; id: string }): string {
  return Buffer.from(JSON.stringify([1, filter.from, filter.through, filter.state, filter.limit, row.created_at.toISOString(), row.id])).toString('base64url');
}
