import { validBarcode } from './api/products.ts';
import type { Product, ProductResult } from './api/products.ts';
import type { SaleItem } from './api/sales.ts';

export interface DraftLine extends SaleItem { code: string; name: string }
interface ReadingError { id: number; barcode: string | null; message: string }
interface DraftState { lines: DraftLine[]; pending: number; errors: ReadingError[] }
type Lookup = (barcode: string, signal: AbortSignal) => Promise<ProductResult<Product>>;

// Each Enter is an independent intent, including repeated codes. All additions use
// the current draft, never the snapshot from when an asynchronous lookup began.
export class SaleDraft {
  private state: DraftState;
  private listeners = new Set<() => void>();
  private requests = new Set<AbortController>();
  private nextId = 0;
  private lookup: Lookup;
  private current: () => boolean;
  private denied: () => void;
  constructor(initial: DraftLine[], lookup: Lookup, current: () => boolean, denied: () => void) {
    this.state = { lines: initial.map(line => ({ ...line })), pending: 0, errors: [] };
    this.lookup = lookup; this.current = current; this.denied = denied;
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(change: Partial<DraftState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
  add(product: Pick<Product, 'id' | 'code' | 'name' | 'active'>, quantity: number): boolean {
    if (!this.current() || !product.active || !Number.isInteger(quantity) || quantity < 1) return false;
    const existing = this.state.lines.find(line => line.productId === product.id);
    const total = (existing?.quantity ?? 0) + quantity;
    if (total > 2147483647) return false;
    this.set({ lines: existing ? this.state.lines.map(line => line === existing ? { ...line, quantity: total } : line)
      : [...this.state.lines, { productId: product.id, code: product.code, name: product.name, quantity }] });
    return true;
  }
  remove = (id: string) => {
    if (this.current() && !this.state.pending) this.set({ lines: this.state.lines.filter(line => line.productId !== id) });
  };
  acknowledgeErrors = () => { if (!this.state.pending) this.set({ errors: [] }); };
  items(): SaleItem[] | null {
    if (!this.current() || this.state.pending || this.state.errors.length || !this.state.lines.length) return null;
    return this.state.lines.map(({ productId, quantity }) => ({ productId, quantity }));
  }
  cancelPending = () => {
    for (const request of this.requests) request.abort();
    this.requests.clear(); this.set({ pending: 0 });
  };
  async scan(barcode: string) {
    if (!this.current()) return;
    const id = ++this.nextId;
    const fail = (message: string) => this.set({ errors: [...this.state.errors, { id, barcode: validBarcode(barcode) ? barcode : null, message }] });
    if (!validBarcode(barcode)) {
      fail('Ingresá de 1 a 64 caracteres: letras ASCII, números, punto, guion o guion bajo, sin espacios.'); return;
    }
    const request = new AbortController(); this.requests.add(request);
    this.set({ pending: this.requests.size });
    const result = await this.lookup(barcode, request.signal).catch(() => ({ kind: 'offline' as const }));
    if (request.signal.aborted) return;
    if (!this.current()) { this.cancelPending(); return; }
    this.requests.delete(request); this.set({ pending: this.requests.size });
    if (result.kind === 'http-error' && [401, 403].includes(result.status)) {
      this.cancelPending(); this.denied(); return;
    }
    if (result.kind === 'data' && result.value.active && result.value.barcode === barcode) {
      if (!this.add(result.value, 1)) fail('No se agregó la unidad: se alcanzó el límite de cantidad del producto.');
    } else if (result.kind === 'http-error' && result.code === 'PRODUCT_BARCODE_UNAVAILABLE') {
      fail('Código sin producto disponible: no existe o corresponde a un producto inactivo.');
    } else if (result.kind === 'http-error' && result.code === 'PRODUCT_BARCODE_AMBIGUOUS') {
      fail('Código ambiguo. Revisá su asignación con el Administrador.');
    } else fail('No pudimos verificar este código. No se agregó ninguna unidad; revisá la conexión y volvé a ingresarlo.');
  }
}
