import { requestJson } from './http.ts';
import { readSessionBase } from './session.ts';
import { uuidPattern, validPeriod } from './stock.ts';
import type { ProductResult } from './products.ts';
import { tableMetadata, tableParameters } from '../table-criteria.ts';
import type { TableCriteria, TableMetadata } from '../table-criteria.ts';

interface Identity { id: string; username: string; displayName: string }
export interface Expense {
  id: string; spentOn: string; concept: string; amount: string; currency: 'ARS';
  state: 'VIGENTE' | 'BAJA'; registeredAt: string; responsible: Identity;
  void: { registeredAt: string; responsible: Identity } | null;
}
export interface ExpenseInput { id: string; spentOn: string; concept: string; amount: string }
export interface ExpenseFilter { from: string; through: string; state: '' | 'VIGENTE' | 'BAJA' }
export interface ExpensePage { expenses: Expense[]; next: string | null }
export interface ExpenseTablePage extends ExpensePage, TableMetadata {}
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const instant = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
function identity(value: unknown): Identity | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Identity>;
  return typeof row.id === 'string' && uuidPattern.test(row.id) && text(row.username) && text(row.displayName)
    ? { id: row.id, username: row.username, displayName: row.displayName } : null;
}
export function expenseInput(fields: ExpenseInput): ExpenseInput | null {
  const amount = fields.amount.trim().replace(',', '.');
  const concept = fields.concept.trim();
  if (!uuidPattern.test(fields.id) || !validPeriod(fields.spentOn, fields.spentOn) || !concept || [...concept].length > 500 ||
      [...fields.concept].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || amount.length > 100 ||
      !/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(amount) || /^0(?:\.0{1,2})?$/.test(amount)) return null;
  return { id: fields.id, spentOn: fields.spentOn, concept, amount };
}
export function parseExpense(value: unknown): Expense | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Expense>;
  if (typeof row.id !== 'string' || !uuidPattern.test(row.id) || typeof row.spentOn !== 'string' || !validPeriod(row.spentOn, row.spentOn) ||
      !text(row.concept) || typeof row.amount !== 'string' || !/^(0|[1-9]\d*)\.\d{2}$/.test(row.amount) || row.amount === '0.00' ||
      row.currency !== 'ARS' || !instant(row.registeredAt)) return null;
  const responsible = identity(row.responsible);
  if (!responsible) return null;
  let voided: Expense['void'] = null;
  if (row.state === 'VIGENTE') { if (row.void !== null) return null; }
  else if (row.state === 'BAJA') {
    if (!row.void || !instant(row.void.registeredAt) || row.void.registeredAt < row.registeredAt) return null;
    const actor = identity(row.void.responsible);
    if (!actor) return null;
    voided = { registeredAt: row.void.registeredAt, responsible: actor };
  } else return null;
  return { id: row.id, spentOn: row.spentOn, concept: row.concept, amount: row.amount, currency: 'ARS',
    state: row.state, registeredAt: row.registeredAt, responsible, void: voided };
}
export function parseExpensePage(value: unknown): ExpensePage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<ExpensePage>;
  if (!Array.isArray(page.expenses) || page.expenses.length > 100 ||
      !(page.next === null || typeof page.next === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(page.next))) return null;
  const rows = page.expenses.map(parseExpense);
  if (rows.some(row => !row) || new Set(rows.map(row => row!.id)).size !== rows.length || page.next && !rows.length) return null;
  return { expenses: rows as Expense[], next: page.next };
}
export function parseExpenseTablePage(value: unknown, criteria: TableCriteria): ExpenseTablePage | null {
  if (!value || typeof value !== 'object' || !validPeriod(criteria.from ?? '', criteria.through ?? '') ||
      !['', 'VIGENTE', 'BAJA'].includes(criteria.state ?? '')) return null;
  const page = parseExpensePage({ ...value, next: null });
  if (!page) return null;
  const metadata = tableMetadata(value, criteria, page.expenses.length);
  if (!metadata || page.expenses.some((row, index) => row.spentOn < criteria.from! || row.spentOn > criteria.through! ||
      (criteria.state && row.state !== criteria.state) || (index > 0 && (row.spentOn > page.expenses[index - 1]!.spentOn ||
      (row.spentOn === page.expenses[index - 1]!.spentOn && row.id >= page.expenses[index - 1]!.id))))) return null;
  return { expenses: page.expenses, ...metadata };
}
function url(path: string) { return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}/expenses${path}`; }
export async function expenseTable(criteria: TableCriteria, signal: AbortSignal): Promise<ProductResult<ExpenseTablePage>> {
  const query = tableParameters(criteria);
  query.set('from', criteria.from ?? ''); query.set('through', criteria.through ?? '');
  if (criteria.state) query.set('state', criteria.state);
  const result = await requestJson(url(`?${query}`), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const page = parseExpenseTablePage(result.value, criteria);
  return page ? { kind: 'data', value: page } : { kind: 'invalid-response' };
}
export async function listExpenses(filter: ExpenseFilter, after: string | null, signal: AbortSignal): Promise<ProductResult<ExpensePage>> {
  const query = new URLSearchParams({ from: filter.from, through: filter.through,
    ...(filter.state ? { state: filter.state } : {}), ...(after ? { after } : {}) });
  const result = await requestJson(url(`?${query}`), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const page = parseExpensePage(result.value);
  return page ? { kind: 'data', value: page } : { kind: 'invalid-response' };
}
export async function requestExpense(id: string, signal: AbortSignal, body?: ExpenseInput | { confirmed: true }): Promise<ProductResult<Expense>> {
  const path = body && 'spentOn' in body ? '' : `/${id}${body ? '/void' : ''}`;
  const result = await requestJson(url(path), { credentials: 'same-origin', method: body ? 'POST' : 'GET', ...(body ? { body } : {}) }, { signal });
  if (result.kind !== 'data') return result;
  const expense = parseExpense((result.value as { expense?: unknown } | null)?.expense);
  return expense?.id === id ? { kind: 'data', value: expense } : { kind: 'invalid-response' };
}
