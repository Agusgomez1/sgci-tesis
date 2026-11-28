import { HttpError } from '../http/errors.ts';

export interface TableQuery { term: string; limit: number }
export function tableQuery(query: Record<string, unknown>): TableQuery {
  const value = query.q ?? '';
  if (typeof value !== 'string' || /[\p{Cc}]/u.test(value) || [...value.trim()].length > 120 ||
      (query.q !== undefined && query.q === null) ||
      (query.limit !== undefined && !['10', '25', '50', '100'].includes(query.limit as string))) throw new HttpError('INVALID_INPUT');
  return { term: value.trim(), limit: query.limit === undefined ? 100 : Number(query.limit) };
}

// Domain-owned scopes contain the normalized filters and permission visibility.
// Positions remain domain-owned too; this helper only verifies the envelope.
export function tableCursor(scope: readonly unknown[], position: readonly string[]): string {
  return Buffer.from(JSON.stringify([1, scope, position])).toString('base64url');
}
export function tablePosition(value: unknown, scope: readonly unknown[]): string[] | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new HttpError('INVALID_INPUT');
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); }
  catch { throw new HttpError('INVALID_INPUT'); }
  if (!Array.isArray(decoded) || decoded.length !== 3 || decoded[0] !== 1 ||
      JSON.stringify(decoded[1]) !== JSON.stringify(scope) || !Array.isArray(decoded[2]) ||
      !decoded[2].every(item => typeof item === 'string') || tableCursor(scope, decoded[2]) !== value) throw new HttpError('INVALID_INPUT');
  return decoded[2] as string[];
}

// Only internal constant SQL expressions are accepted by callers, never user text.
// NFD folds descriptive accents for comparison without changing stored snapshots.
export function descriptiveText(expression: string): string {
  return `lower(regexp_replace(normalize(${expression}, NFD), '[\u0300-\u036f]', '', 'g'))`;
}
