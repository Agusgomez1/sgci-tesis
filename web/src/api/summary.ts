import { requestJson } from './http.ts';
import { readSessionBase } from './session.ts';
import { validPeriod } from './stock.ts';
import type { ProductResult } from './products.ts';

export interface SummaryPeriod { from: string; through: string }
export interface CommercialSummary extends SummaryPeriod {
  timeZone: 'America/Argentina/Buenos_Aires'; currency: 'ARS';
  salesCount: string; salesTotal: string; expensesTotal: string; difference: string;
}
const amount = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d*)\.\d{2}$/.test(value);
export function parseSummary(value: unknown, period: SummaryPeriod): CommercialSummary | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<CommercialSummary>;
  if (row.from !== period.from || row.through !== period.through || !validPeriod(row.from, row.through) ||
      row.timeZone !== 'America/Argentina/Buenos_Aires' || row.currency !== 'ARS' ||
      typeof row.salesCount !== 'string' || !/^(0|[1-9]\d*)$/.test(row.salesCount) ||
      !amount(row.salesTotal) || !amount(row.expensesTotal) || typeof row.difference !== 'string' ||
      !/^-?(0|[1-9]\d*)\.\d{2}$/.test(row.difference) || row.difference === '-0.00') return null;
  // The backend owns the calculation; the client only validates and presents its contract.
  return { from: row.from, through: row.through, timeZone: row.timeZone, currency: row.currency,
    salesCount: row.salesCount, salesTotal: row.salesTotal, expensesTotal: row.expensesTotal, difference: row.difference };
}
export async function requestSummary(period: SummaryPeriod, signal: AbortSignal): Promise<ProductResult<CommercialSummary>> {
  const base = readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin);
  const result = await requestJson(`${base}/summary?${new URLSearchParams({ ...period })}`, { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const summary = parseSummary((result.value as { summary?: unknown } | null)?.summary, period);
  return summary ? { kind: 'data', value: summary } : { kind: 'invalid-response' };
}
