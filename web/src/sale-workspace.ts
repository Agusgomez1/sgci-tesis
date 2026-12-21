import { lookupBarcode } from './api/products.ts';
import { SaleDraft } from './sale-draft.ts';
import type { DraftLine } from './sale-draft.ts';
import type { SessionStore } from './session.ts';

export interface EditingSale {
  draft: SaleDraft;
  revision: string | null;
  attempted: boolean;
  uncertain: boolean;
}

// In-memory, per verified session. Route changes and session rechecks may unmount
// React editors; neither should discard the operator's uncommitted detail.
export class SaleWorkspace {
  private entries = new Map<string, EditingSale>();
  private identity = '';
  newId: string | null = null;
  paymentReviewId: string | null = null;
  private store: SessionStore;
  private currentId: () => string | undefined;
  private unsubscribe: () => void;
  constructor(store: SessionStore, currentId: () => string | undefined) {
    this.store = store; this.currentId = currentId;
    const observe = () => {
      const state = store.getSnapshot();
      if (state.kind === 'authenticated') {
        const identity = `${state.user.userId}/${state.user.role}/${state.user.expiresAt}`;
        if (identity !== this.identity) this.clear();
        this.identity = identity;
      } else {
        for (const entry of this.entries.values()) entry.draft.cancelPending();
        if (['anonymous', 'closing', 'submitting'].includes(state.kind) || (state.kind === 'uncertain' && state.closing)) {
          this.clear(); this.identity = '';
        }
      }
    };
    this.unsubscribe = store.subscribe(observe); observe();
  }
  private clear() { for (const entry of this.entries.values()) entry.draft.cancelPending(); this.entries.clear(); this.newId = null; this.paymentReviewId = null; }
  dispose() { this.unsubscribe(); this.clear(); }
  get(id: string) { return this.entries.get(id); }
  edit(id: string, initial: DraftLine[], revision: string | null) {
    let entry = this.entries.get(id);
    if (!entry) {
      const identity = this.identity;
      entry = { revision, attempted: false, uncertain: false,
        draft: new SaleDraft(initial, lookupBarcode, () => this.identity === identity && this.store.getSnapshot().kind === 'authenticated' && this.currentId() === id,
          () => this.store.suspend()) };
      this.entries.set(id, entry);
      if (revision === null) this.newId = id;
    }
    return entry;
  }
  discard(id: string) { this.entries.get(id)?.draft.cancelPending(); this.entries.delete(id); if (this.newId === id) this.newId = null; }
  hasChanges() { return [...this.entries.values()].some(entry => {
    const draft = entry.draft.getSnapshot();
    return entry.revision !== null || entry.uncertain || draft.lines.length > 0 || draft.pending > 0 || Object.keys(draft.quantityEdits).length > 0 || draft.errors.length > 0 || draft.barcode !== '';
  }); }
}

const workspaces = new WeakMap<SessionStore, SaleWorkspace>();
export function saleWorkspace(store: SessionStore) {
  let workspace = workspaces.get(store);
  if (!workspace) {
    workspace = new SaleWorkspace(store, () => window.location.hash.split('/').at(-1));
    workspaces.set(store, workspace);
    const current = workspace;
    window.addEventListener('beforeunload', event => {
      if (current.hasChanges()) { event.preventDefault(); event.returnValue = ''; }
    });
  }
  return workspace;
}
