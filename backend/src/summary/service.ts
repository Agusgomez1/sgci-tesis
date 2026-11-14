import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { BUSINESS_TIME_ZONE, validateDateRange } from '../shared/dates.ts';
import { formatArs, parseArs } from '../shared/money.ts';

export function summaryPeriod(query: Record<string, unknown>) {
  if (Object.keys(query).sort().join(',') !== 'from,through') throw new HttpError('INVALID_INPUT');
  try { validateDateRange(query.from, query.through); } catch { throw new HttpError('INVALID_INPUT'); }
  return { from: query.from as string, through: query.through as string };
}

export class SummaryService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async get(principal: Principal, query: Record<string, unknown>) {
    authorize(principal, 'summary.read');
    const period = summaryPeriod(query);
    // One statement gives both aggregates the same MVCC snapshot. Aggregate each
    // domain before joining: a sale is counted once, regardless of lines/payments.
    const { rows } = await this.pool.query<{ sales_count: string; sales_total: string; expenses_total: string }>(`
      SELECT sales.sales_count, sales.sales_total, expenses.expenses_total FROM
        (SELECT count(*)::text sales_count, coalesce(sum(r.total),0)::text sales_total
          FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
          WHERE s.state='CONFIRMADA'
            AND s.confirmed_at >= ($1::date::timestamp AT TIME ZONE $3)
            AND s.confirmed_at < (($2::date + 1)::timestamp AT TIME ZONE $3)) sales
        CROSS JOIN
        (SELECT coalesce(sum(amount),0)::text expenses_total FROM sgci.expenses
          WHERE spent_on BETWEEN $1::date AND $2::date AND voided_at IS NULL) expenses
    `, [period.from, period.through, BUSINESS_TIME_ZONE]);
    const row = rows[0]!;
    const sales = parseArs(row.sales_total); const expenses = parseArs(row.expenses_total);
    return { ...period, timeZone: BUSINESS_TIME_ZONE, currency: 'ARS' as const,
      salesCount: row.sales_count, salesTotal: formatArs(sales), expensesTotal: formatArs(expenses),
      difference: formatArs(sales - expenses) };
  }
}
