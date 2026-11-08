import { requestJson } from './http.ts';
import { readSessionBase } from './session.ts';
import type { RequestResult } from './http.ts';

export interface Cashier { id: string; username: string; displayName: string; active: boolean }
export interface CashierPage { cashiers: Cashier[]; next: string | null }
type Failure = Exclude<RequestResult, { kind: 'data' }>;
export type Result<T> = { kind: 'data'; value: T } | Failure;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseCashier(value: unknown): Cashier | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Cashier>;
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.username !== 'string' || !row.username ||
      typeof row.displayName !== 'string' || !row.displayName || typeof row.active !== 'boolean') return null;
  return { id: row.id, username: row.username, displayName: row.displayName, active: row.active };
}
export function parseCashierPage(value: unknown): CashierPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<CashierPage>;
  if (!Array.isArray(page.cashiers) || page.cashiers.length > 100 ||
      (page.next !== null && (typeof page.next !== 'string' || !uuid.test(page.next)))) return null;
  const cashiers = page.cashiers.map(parseCashier);
  if (cashiers.some(row => row === null)) return null;
  return { cashiers: cashiers as Cashier[], next: page.next };
}
function url(path: string) {
  return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}/cashiers${path}`;
}
export async function listCashiers(after: string | null, signal: AbortSignal): Promise<Result<CashierPage>> {
  const result = await requestJson(url(after ? `?after=${encodeURIComponent(after)}` : ''), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseCashierPage(result.value);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function saveCashier(path: string, body: unknown, signal: AbortSignal): Promise<Result<Cashier>> {
  const result = await requestJson(url(path), { method: 'POST', credentials: 'same-origin', body }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseCashier((result.value as { cashier?: unknown } | null)?.cashier);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
