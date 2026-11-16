import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { businessDate, validateDateRange } from '../shared/dates.ts';

export type SaleState = 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'ANULADA';
export interface SaleFilter {
  from: string; through: string; state: SaleState | null;
  after: { createdAt: string; id: string } | null;
}
export function saleFilter(query: Record<string, unknown>): SaleFilter {
  if (Object.keys(query).some(key => !['from', 'through', 'state', 'after'].includes(key))) throw new HttpError('INVALID_INPUT');
  try { validateDateRange(query.from, query.through); } catch { throw new HttpError('INVALID_INPUT'); }
  if (query.state !== undefined && (typeof query.state !== 'string' || !['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].includes(query.state))) {
    throw new HttpError('INVALID_INPUT');
  }
  const filter: SaleFilter = { from: query.from as string, through: query.through as string, state: (query.state as SaleState | undefined) ?? null, after: null };
  if (query.after !== undefined) {
    try {
      if (typeof query.after !== 'string' || query.after.length > 512 || !/^[A-Za-z0-9_-]+$/.test(query.after)) throw new Error();
      const buffer = Buffer.from(query.after, 'base64url');
      if (buffer.toString('base64url') !== query.after) throw new Error();
      const cursor: unknown = JSON.parse(buffer.toString('utf8'));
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
  return Buffer.from(JSON.stringify([filter.from, filter.through, filter.state, row.created_at.toISOString(), row.id])).toString('base64url');
}
