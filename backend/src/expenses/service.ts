import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { formatArs, parseArs } from '../shared/money.ts';
import { expenseCursor, expenseFields, expenseFilter, expenseInput, expenseTableFilter } from './input.ts';
import { descriptiveText, tableCursor } from '../shared/table-query.ts';

interface ExpenseRow {
  id: string; spent_on: string; concept: string; amount: string; currency: 'ARS';
  responsible_id: string; username: string; display_name: string; registered_at: Date;
  voided_at: Date | null; voided_by: string | null; voided_username: string | null; voided_display_name: string | null;
}
const columns = 'id,spent_on,concept,amount,currency,responsible_id,username,display_name,registered_at,voided_at,voided_by,voided_username,voided_display_name';
function present(row: ExpenseRow) {
  return { id: row.id, spentOn: row.spent_on, concept: row.concept, amount: formatArs(parseArs(row.amount)), currency: row.currency,
    state: row.voided_at ? 'BAJA' as const : 'VIGENTE' as const, registeredAt: row.registered_at.toISOString(),
    responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
    void: row.voided_at ? { registeredAt: row.voided_at.toISOString(), responsible: {
      id: row.voided_by!, username: row.voided_username!, displayName: row.voided_display_name! } } : null };
}
async function domain(operation: () => Promise<unknown>): Promise<void> {
  try { await operation(); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      if (error.code === 'P2001') throw new HttpError('INVALID_INPUT');
      if (error.code === 'P2003') throw new HttpError('FORBIDDEN');
      if (error.code === 'P2004') throw new HttpError('NOT_FOUND');
      if (error.code === 'P2301') throw new HttpError('EXPENSE_CONFLICT');
    }
    throw error;
  }
}
export class ExpenseService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async list(principal: Principal, query: Record<string, unknown>) {
    authorize(principal, 'expenses.read');
    if (query.q !== undefined || query.limit !== undefined) return this.listTable(query);
    const filter = expenseFilter(query);
    const { rows } = await this.pool.query<ExpenseRow>(`SELECT ${columns} FROM sgci.expenses
      WHERE spent_on BETWEEN $1::date AND $2::date
        AND ($3::boolean IS NULL OR (voided_at IS NULL)=$3)
        AND ($4::date IS NULL OR (spent_on,id)<($4::date,$5::uuid))
      ORDER BY spent_on DESC,id DESC LIMIT 101`, [filter.from, filter.through,
      filter.state === null ? null : filter.state === 'VIGENTE', filter.after?.spentOn ?? null, filter.after?.id ?? null]);
    const page = rows.slice(0, 100);
    return { expenses: page.map(present), next: rows.length > 100 ? expenseCursor(filter, page.at(-1)!) : null };
  }
  private async listTable(query: Record<string, unknown>) {
    const filter = expenseTableFilter(query);
    // Expense dates are calendar DATEs, not registration instants. Search only
    // the original responsible snapshots, never the identity that voided them.
    const { rows } = await this.pool.query<ExpenseRow & { filtered_total: string; page_offset: string }>(`
      WITH filtered AS MATERIALIZED (
        SELECT id,spent_on FROM sgci.expenses WHERE spent_on BETWEEN $1::date AND $2::date
          AND ($3::boolean IS NULL OR (voided_at IS NULL)=$3)
          AND ($4::text = '' OR strpos(${descriptiveText('concept')},${descriptiveText('$4::text')}) > 0
            OR strpos(${descriptiveText('username')},${descriptiveText('$4::text')}) > 0
            OR strpos(${descriptiveText('display_name')},${descriptiveText('$4::text')}) > 0)
      ), meta AS (
        SELECT count(*)::text filtered_total, count(*) FILTER (WHERE (spent_on,id) >= ($5::date,$6::uuid))::text page_offset FROM filtered
      ), page AS (
        SELECT id FROM filtered WHERE ($5::date IS NULL OR (spent_on,id) < ($5::date,$6::uuid))
        ORDER BY spent_on DESC,id DESC LIMIT $7
      ), details AS (SELECT ${columns} FROM sgci.expenses JOIN page USING (id))
      SELECT details.*,meta.* FROM meta LEFT JOIN details ON true ORDER BY details.spent_on DESC,details.id DESC`,
    [filter.from, filter.through, filter.state === null ? null : filter.state === 'VIGENTE', filter.term,
      filter.after?.spentOn ?? null, filter.after?.id ?? null, filter.limit + 1]);
    const expenses = rows.filter(row => row.id !== null).slice(0, filter.limit).map(present);
    const last = expenses.at(-1);
    return { expenses, next: rows.length > filter.limit ? tableCursor(filter.scope, [last!.spentOn, last!.id]) : null,
      query: filter.term, limit: filter.limit, total: rows[0]!.filtered_total, offset: rows[0]!.page_offset };
  }
  async get(principal: Principal, value: unknown) {
    authorize(principal, 'expenses.read');
    const { rows } = await this.pool.query<ExpenseRow & { observations: string | null }>(`SELECT ${columns},observations FROM sgci.expenses WHERE id=$1`, [productId(value)]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return { ...present(rows[0]), observations: rows[0].observations };
  }
  async create(principal: Principal, body: unknown) {
    authorize(principal, 'expenses.manage');
    const input = expenseInput(body);
    await domain(() => this.pool.query('SELECT sgci.record_expense($1,$2,$3,$4,$5,$6)',
      [principal.userId, input.id, input.spentOn, input.concept, input.amount, input.observations]));
    return this.get(principal, input.id);
  }
  async void(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'expenses.manage');
    const id = productId(value);
    if (expenseFields(body, ['confirmed']).confirmed !== true) throw new HttpError('INVALID_INPUT');
    await domain(() => this.pool.query('SELECT sgci.void_expense($1,$2,true)', [principal.userId, id]));
    return this.get(principal, id);
  }
}
