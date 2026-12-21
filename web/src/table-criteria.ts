import type { SessionStore } from './session.ts';

export interface TableCriteria { q: string; limit: number; after: string | null; from?: string; through?: string; movementType?: string; responsible?: string; state?: '' | 'VIGENTE' | 'BAJA' }
export const initialTableCriteria = (): TableCriteria => ({ q: '', limit: 25, after: null });
export const validTableText = (value: string) => !/[\p{Cc}]/u.test(value) && [...value.trim()].length <= 120;
// Criteria only, never rows or credentials. Session rechecks and route changes
// preserve the operator's view; a different login cannot inherit it.
export class TableCriteriaMemory {
  private entries = new Map<string, TableCriteria>();
  private identity = '';
  private unsubscribe: () => void;
  private store: SessionStore;
  constructor(store: SessionStore) {
    this.store = store;
    const observe = () => {
      const state = store.getSnapshot();
      if (state.kind === 'authenticated') {
        const identity = `${state.user.userId}/${state.user.role}/${state.user.expiresAt}`;
        if (identity !== this.identity) this.entries.clear();
        this.identity = identity;
      } else if (['anonymous', 'closing', 'submitting'].includes(state.kind) || (state.kind === 'uncertain' && state.closing)) {
        this.entries.clear(); this.identity = '';
      }
    };
    this.unsubscribe = store.subscribe(observe); observe();
  }
  get(key: string, initial = initialTableCriteria()): TableCriteria {
    const existing = this.entries.get(key);
    if (existing) return existing;
    this.set(key, initial); return initial;
  }
  set(key: string, value: TableCriteria) { if (this.store.getSnapshot().kind === 'authenticated') this.entries.set(key, value); }
  dispose() { this.unsubscribe(); this.entries.clear(); }
}
const memories = new WeakMap<SessionStore, TableCriteriaMemory>();
export function tableCriteriaMemory(store: SessionStore) {
  let memory = memories.get(store);
  if (!memory) { memory = new TableCriteriaMemory(store); memories.set(store, memory); }
  return memory;
}

export interface TableMetadata { next: string | null; total: string; offset: string; limit: number; query: string }
const count = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value) && !/[^0-9]/.test(value) && BigInt(value) <= 9223372036854775807n;
export function tableMetadata(value: unknown, criteria: TableCriteria, length: number): TableMetadata | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<TableMetadata>;
  if (page.query !== criteria.q.trim() || page.limit !== criteria.limit || ![10,25,50,100].includes(criteria.limit) ||
      !count(page.total) || !count(page.offset) || length > criteria.limit ||
      (page.next !== null && (typeof page.next !== 'string' || !page.next.length || page.next.length > 2048 || /[^A-Za-z0-9_-]/.test(page.next)))) return null;
  const end = BigInt(page.offset) + BigInt(length); const total = BigInt(page.total);
  if (end > total || (criteria.after === null && page.offset !== '0') ||
      (page.next !== null ? length !== criteria.limit || end >= total || page.next === criteria.after : end !== total)) return null;
  return { next: page.next, total: page.total, offset: page.offset, limit: page.limit, query: page.query };
}
export function tableRange(page: Pick<TableMetadata, 'total' | 'offset'>, length: number): string {
  return `Mostrando ${length ? BigInt(page.offset) + 1n : 0n}–${length ? BigInt(page.offset) + BigInt(length) : 0n} de ${page.total} resultados`;
}
export function tableParameters(criteria: TableCriteria): URLSearchParams {
  return new URLSearchParams({ q: criteria.q.trim(), limit: String(criteria.limit), ...(criteria.after ? { after: criteria.after } : {}) });
}
