export const pageSize = 25;
export type Cursor = string | null;
export interface TableMeta { total: string; offset: string }
export function validCursor(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2048 && !/[^A-Za-z0-9_-]/.test(value);
}
export function validSearch(q: string): boolean {
  return !/\p{Cc}/u.test(q) && [...q.trim()].length <= 120;
}
function count(value: unknown): value is string {
  return typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

// Cursors belong to the server. Never use one as a product ID or synthesize an offset.
export function metadata(value: object, q: string, after: Cursor, length: number): TableMeta | null {
  const { query, limit, offset, total, next } = value as Record<string, unknown>;
  if (query !== q.trim() || limit !== pageSize || !count(offset) || !count(total) ||
      length > pageSize || (after === null && offset !== '0')) return null;
  const end = BigInt(offset) + BigInt(length);
  if (next === null ? end !== BigInt(total) :
    !validCursor(next) || next === after || length !== pageSize || end >= BigInt(total)) return null;
  return { total, offset };
}
