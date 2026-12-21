import { validObservations } from '../shared/expense-observations.ts';
import { HttpError } from '../http/errors.ts';
import { exactFields as expenseFields } from '../http/input.ts';
import { productId } from '../products/service.ts';
import { validateDate, validateDateRange } from '../shared/dates.ts';
import { formatArs, parseArs } from '../shared/money.ts';
import { tablePosition, tableQuery } from '../shared/table-query.ts';

export { expenseFields };
export function expenseInput(value: unknown) {
  const input = expenseFields(value, ['id', 'spentOn', 'concept', 'amount'], ['observations']);
  const notes = input.observations ?? '';
  if (!validObservations(notes)) throw new HttpError('INVALID_INPUT');
  const id = productId(input.id).toLowerCase();
  try {
    validateDate(input.spentOn);
    if (typeof input.concept !== 'string' || !input.concept.trim() || [...input.concept.trim()].length > 500 ||
        [...input.concept].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
        typeof input.amount !== 'string' || input.amount.length > 100 ||
        parseArs(input.amount) <= 0n) throw new Error();
    return { id, observations: notes.trim() || null, spentOn: input.spentOn, concept: input.concept.trim(), amount: formatArs(parseArs(input.amount)) };
  } catch { throw new HttpError('INVALID_INPUT'); }
}

export interface ExpenseFilter {
  from: string; through: string; state: 'VIGENTE' | 'BAJA' | null;
  after: { spentOn: string; id: string } | null;
}
export function expenseFilter(query: Record<string, unknown>): ExpenseFilter {
  if (Object.keys(query).some(key => !['from', 'through', 'state', 'after'].includes(key))) throw new HttpError('INVALID_INPUT');
  try { validateDateRange(query.from, query.through); } catch { throw new HttpError('INVALID_INPUT'); }
  if (query.state !== undefined && query.state !== 'VIGENTE' && query.state !== 'BAJA') throw new HttpError('INVALID_INPUT');
  const filter: ExpenseFilter = { from: query.from as string, through: query.through as string, state: query.state ?? null, after: null };
  if (query.after !== undefined) {
    try {
      if (typeof query.after !== 'string' || query.after.length > 512 || !/^[A-Za-z0-9_-]+$/.test(query.after)) throw new Error();
      const buffer = Buffer.from(query.after, 'base64url');
      if (buffer.toString('base64url') !== query.after) throw new Error();
      const cursor: unknown = JSON.parse(buffer.toString('utf8'));
      if (!Array.isArray(cursor) || cursor.length !== 5 || cursor[0] !== filter.from || cursor[1] !== filter.through || cursor[2] !== filter.state) throw new Error();
      validateDate(cursor[3]);
      if (cursor[3] < filter.from || cursor[3] > filter.through) throw new Error();
      filter.after = { spentOn: cursor[3], id: productId(cursor[4]).toLowerCase() };
    } catch { throw new HttpError('INVALID_INPUT'); }
  }
  return filter;
}
export function expenseCursor(filter: ExpenseFilter, row: { spent_on: string; id: string }): string {
  return Buffer.from(JSON.stringify([filter.from, filter.through, filter.state, row.spent_on, row.id])).toString('base64url');
}
export function expenseTableFilter(query: Record<string, unknown>) {
  if (Object.keys(query).some(key => !['from', 'through', 'state', 'after', 'q', 'limit'].includes(key))) throw new HttpError('INVALID_INPUT');
  const filter = expenseFilter({ from: query.from, through: query.through, ...(query.state === undefined ? {} : { state: query.state }) });
  const { term, limit } = tableQuery(query);
  const scope = ['expenses', filter.from, filter.through, filter.state, term, limit];
  const position = tablePosition(query.after, scope);
  if (position) {
    if (position.length !== 2) throw new HttpError('INVALID_INPUT');
    try { validateDate(position[0]); } catch { throw new HttpError('INVALID_INPUT'); }
    if (position[0] < filter.from || position[0] > filter.through) throw new HttpError('INVALID_INPUT');
    filter.after = { spentOn: position[0], id: productId(position[1]).toLowerCase() };
  }
  return { ...filter, term, limit, scope };
}
