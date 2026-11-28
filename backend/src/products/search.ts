import { HttpError } from '../http/errors.ts';

export function productSearch(query: Record<string, unknown>) {
  if (Object.keys(query).some(key => !['q', 'after'].includes(key)) || typeof query.q !== 'string' ||
      [...query.q.trim()].length > 120 || /[\r\n\0]/.test(query.q)) throw new HttpError('INVALID_INPUT');
  const term = query.q.trim(); let after: string | null = null;
  if (query.after !== undefined) {
    try {
      if (typeof query.after !== 'string' || query.after.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(query.after)) throw new Error();
      const decoded = Buffer.from(query.after, 'base64url');
      if (decoded.toString('base64url') !== query.after) throw new Error();
      const cursor: unknown = JSON.parse(decoded.toString('utf8'));
      if (!Array.isArray(cursor) || cursor.length !== 3 || cursor[0] !== 1 || cursor[1] !== term ||
          typeof cursor[2] !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(cursor[2])) throw new Error();
      after = cursor[2];
    } catch { throw new HttpError('INVALID_INPUT'); }
  }
  return { term, after };
}
export function productSearchCursor(term: string, id: string) {
  return Buffer.from(JSON.stringify([1, term, id])).toString('base64url');
}
