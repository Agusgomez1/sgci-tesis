import { validObservations } from '../../backend/src/shared/expense-observations.ts';
import { metadata, pageSize, validCursor, validSearch } from './list-search.ts';
import type { TableMeta } from './list-search.ts';
import { displayReadTime, validFilter } from './sales.ts';

export interface Period { from: string; through: string }
interface Identity { id: string; username: string; displayName: string }
export interface Expense {
  observations?: string | null;
  id: string; spentOn: string; concept: string; amount: string; currency: 'ARS';
  state: 'VIGENTE' | 'BAJA'; registeredAt: string; responsible: Identity;
  void: { registeredAt: string; responsible: Identity } | null;
}
export interface Summary extends Period {
  timeZone: 'America/Argentina/Buenos_Aires'; currency: 'ARS';
  salesCount: string; salesTotal: string; expensesTotal: string; difference: string;
}
export interface ExpenseFilter extends Period { state: '' | 'VIGENTE' | 'BAJA' }
export type AdminQuery = { kind: 'expenses'; filter: ExpenseFilter; after: string | null; q?: string }
  | { kind: 'expense'; id: string } | { kind: 'summary'; period: Period };
export type AdminResult = { kind: 'expenses'; expenses: Expense[]; next: string | null; meta?: TableMeta }
  | { kind: 'expense'; expense: Expense } | { kind: 'summary'; summary: Summary }
  | { kind: 'invalid' | 'unavailable' | 'discarded' } | { kind: 'http'; status: number };
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const cursor = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const instant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const money = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d*)\.\d{2}$/.test(v);
export const validPeriod = (period: Period): boolean => validFilter({ ...period, state: '' });
function identity(v: unknown): Identity | null {
  if (!v || typeof v !== 'object') return null;
  const row = v as Partial<Identity>;
  return uuid(row.id) && text(row.username) && text(row.displayName) ? { id: row.id, username: row.username, displayName: row.displayName } : null;
}
export function parseExpense(v: unknown): Expense | null {
  if (!v || typeof v !== 'object') return null;
  const row = v as Partial<Expense>;
  if (row.observations != null && (!validObservations(row.observations) || !row.observations.trim())) return null;
  if (!uuid(row.id) || typeof row.spentOn !== 'string' || !validPeriod({ from: row.spentOn, through: row.spentOn }) ||
      !text(row.concept) || !money(row.amount) || row.amount === '0.00' || row.currency !== 'ARS' || !instant(row.registeredAt)) return null;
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
  return { ...(row.observations !== undefined && { observations: row.observations }), id: row.id, spentOn: row.spentOn, concept: row.concept, amount: row.amount, currency: 'ARS',
    state: row.state, registeredAt: row.registeredAt, responsible, void: voided };
}
export function parseSummary(v: unknown, period: Period): Summary | null {
  if (!v || typeof v !== 'object') return null;
  const row = v as Partial<Summary>;
  if (row.from !== period.from || row.through !== period.through || !validPeriod(period) || row.timeZone !== 'America/Argentina/Buenos_Aires' ||
      row.currency !== 'ARS' || typeof row.salesCount !== 'string' || !/^(0|[1-9]\d*)$/.test(row.salesCount) ||
      !money(row.salesTotal) || !money(row.expensesTotal) || typeof row.difference !== 'string' ||
      !/^-?(0|[1-9]\d*)\.\d{2}$/.test(row.difference) || row.difference === '-0.00') return null;
  // Only validate the read contract. Aggregation and business rules belong to the backend.
  return { from: row.from, through: row.through, timeZone: row.timeZone, currency: row.currency,
    salesCount: row.salesCount, salesTotal: row.salesTotal, expensesTotal: row.expensesTotal, difference: row.difference };
}
export function parseAdministration(value: unknown, query: AdminQuery): AdminResult {
  if (!value || typeof value !== 'object') return { kind: 'invalid' };
  if (query.kind === 'summary') {
    const summary = parseSummary((value as { summary?: unknown }).summary, query.period);
    return summary ? { kind: 'summary', summary } : { kind: 'invalid' };
  }
  if (query.kind === 'expense') {
    const expense = parseExpense((value as { expense?: unknown }).expense);
    return expense?.id === query.id ? { kind: 'expense', expense } : { kind: 'invalid' };
  }
  const page = value as { expenses?: unknown; next?: unknown };
  if (!Array.isArray(page.expenses) || page.expenses.length > 100 || !(page.next === null || validCursor(page.next)) ||
      (query.q === undefined && page.next !== null && !cursor(page.next))) return { kind: 'invalid' };
  const expenses = page.expenses.map(parseExpense);
  if (!expenses.every((row): row is Expense => !!row) || new Set(expenses.map(row => row.id)).size !== expenses.length || page.next && !expenses.length ||
      expenses.some(row => row.spentOn < query.filter.from || row.spentOn > query.filter.through || query.filter.state && row.state !== query.filter.state)) return { kind: 'invalid' };
  if (query.q !== undefined) {
    const meta = metadata(value, query.q, query.after, expenses.length);
    return meta ? { kind: 'expenses', expenses, next: page.next, meta } : { kind: 'invalid' };
  }
  return { kind: 'expenses', expenses, next: page.next };
}
export function createAdministrationApi(base: string, fetcher: typeof fetch = fetch, timeoutMs = 8000) {
  return async (token: string, query: AdminQuery): Promise<AdminResult> => {
    let path: string;
    if (query.kind === 'expense') {
      if (!uuid(query.id)) return { kind: 'invalid' };
      path = '/expenses/' + query.id;
    } else if (query.kind === 'summary') {
      if (!validPeriod(query.period)) return { kind: 'invalid' };
      path = '/summary?' + new URLSearchParams({ ...query.period });
    } else {
      if (!validPeriod(query.filter) || !['', 'VIGENTE', 'BAJA'].includes(query.filter.state) || (query.q !== undefined && !validSearch(query.q)) ||
          (query.after !== null && !(query.q === undefined ? cursor(query.after) : validCursor(query.after)))) return { kind: 'invalid' };
      path = '/expenses?' + new URLSearchParams({ from: query.filter.from, through: query.filter.through,
        ...(query.q === undefined ? {} : { q: query.q.trim(), limit: String(pageSize) }),
        ...(query.filter.state ? { state: query.filter.state } : {}), ...(query.after ? { after: query.after } : {}) });
    }
    const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetcher(base + path, { method: 'GET', credentials: 'omit', redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', Authorization: `Bearer ${token}` } });
      if (!response.ok) return { kind: 'http', status: response.status };
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return { kind: 'invalid' };
      let data: unknown; try { data = JSON.parse(await response.text()); } catch { return { kind: 'invalid' }; }
      return parseAdministration(data, query);
    } catch { return { kind: 'unavailable' }; }
    finally { clearTimeout(timeout); }
  };
}
export type AdminState = { query: AdminQuery } & ({ kind: 'idle' | 'loading' } | { kind: 'error'; message: string }
  | { kind: 'ready'; data: Extract<AdminResult, { kind: 'expenses' | 'expense' | 'summary' }>; readAt: string });
export class AdministrationStore {
  private state: AdminState;
  private listeners = new Set<() => void>();
  private generation = 0;
  private request: (query: AdminQuery) => Promise<AdminResult>;
  constructor(request: (query: AdminQuery) => Promise<AdminResult>, query: AdminQuery) { this.request = request; this.state = { kind: 'idle', query }; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(state: AdminState) { this.state = state; for (const listener of this.listeners) listener(); }
  clear = () => { this.generation++; this.set({ kind: 'idle', query: this.state.query }); };
  load = async (query = this.state.query) => {
    const generation = ++this.generation; this.set({ kind: 'loading', query });
    let result: AdminResult; try { result = await this.request(query); } catch { result = { kind: 'unavailable' }; }
    if (generation !== this.generation) return;
    if (result.kind === 'expenses' || result.kind === 'expense' || result.kind === 'summary') this.set({ kind: 'ready', query, data: result, readAt: displayReadTime() });
    else this.set({ kind: 'error', query, message: result.kind === 'http' && result.status === 403 ? 'No tenés permiso para esta consulta.' :
      result.kind === 'http' && result.status === 404 ? 'El gasto no está disponible.' : result.kind === 'discarded' ? 'Volvé a verificar tu sesión.' :
        'No se pudo actualizar la consulta. Revisá el período y la conexión, y reintentá.' });
  };
  refresh = () => this.load(this.state.query.kind === 'expenses' ? { ...this.state.query, after: null } : this.state.query);
  dispose = () => { this.generation++; this.listeners.clear(); };
}
