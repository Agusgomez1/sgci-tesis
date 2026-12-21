import { validBarcode } from './api/products.ts';
import type { Product, ProductResult } from './api/products.ts';
import { quantityInput } from './api/sales.ts';
import type { SaleItem } from './api/sales.ts';
import { parseArs, formatArs } from '../../backend/src/shared/money.ts';
import type { SaleValidation } from '../../backend/src/shared/sale-validation.ts';

export interface DraftLine extends SaleItem { code: string; name: string; unitPrice: string }
interface ReadingError { id: number; barcode: string | null; message: string }
interface Reading { id: number; barcode: string; controller: AbortController; result?: ProductResult<Product> }
interface DraftState {
  lines: DraftLine[]; pending: number; errors: ReadingError[]; barcode: string;
  quantityEdits: Record<string, string>;
  addition: { sequence: number; productId: string; code: string; quantity: number } | null;
  validation: SaleValidation | null;
}
type Lookup = (barcode: string, signal: AbortSignal) => Promise<ProductResult<Product>>;
const subtotalCents = (line: DraftLine) => parseArs(line.unitPrice) * BigInt(line.quantity);
export const lineSubtotal = (line: DraftLine) => formatArs(subtotalCents(line));
export const draftTotal = (lines: DraftLine[]) => formatArs(lines.reduce((sum, line) => sum + subtotalCents(line), 0n));

// Each complete reading has its own token. Completed results drain in input order;
// adding a unit and settling its pending token are published atomically.
export class SaleDraft {
  private state: DraftState;
  private listeners = new Set<() => void>();
  private readings: Reading[] = [];
  private nextId = 0;
  private lookup: Lookup;
  private current: () => boolean;
  private denied: () => void;
  constructor(initial: DraftLine[], lookup: Lookup, current: () => boolean, denied: () => void) {
    this.state = { lines: initial.map(line => ({ ...line })), pending: 0, errors: [], barcode: '', quantityEdits: {}, addition: null, validation: null };
    this.lookup = lookup; this.current = current; this.denied = denied;
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(change: Partial<DraftState>) {
    this.state = { ...this.state, ...change }; for (const listener of this.listeners) listener();
  }
  setValidation(validation: SaleValidation | null) { if (this.current()) this.set({ validation }); }
  private retireObservation(productId: string) {
    const validation = this.state.validation; if (!validation) return;
    const issues = validation.issues.filter(issue => !('productId' in issue) || issue.productId !== productId);
    this.state = { ...this.state, validation: issues.length ? { ...validation, issues } : null };
  }
  private incorporate(product: Pick<Product, 'id' | 'code' | 'name' | 'active' | 'price'>, quantity: number): boolean {
    if (!this.current() || !product.active || !Number.isInteger(quantity) || quantity < 1 ||
        !/^(0|[1-9]\d*)\.\d{2}$/.test(product.price) || parseArs(product.price) <= 0n || Object.keys(this.state.quantityEdits).length) return false;
    const existing = this.state.lines.find(line => line.productId === product.id);
    const total = (existing?.quantity ?? 0) + quantity; if (total > 2147483647) return false;
    const added = { productId: product.id, code: product.code, name: product.name, unitPrice: product.price, quantity: total };
    this.retireObservation(product.id);
    this.state = { ...this.state, lines: existing ? this.state.lines.map(line => line === existing ? added : line) : [...this.state.lines, added],
      addition: { sequence: (this.state.addition?.sequence ?? 0) + 1, productId: product.id, code: product.code, quantity: total } };
    return true;
  }
  add(product: Pick<Product, 'id' | 'code' | 'name' | 'active' | 'price'>, quantity: number): boolean {
    if (!this.incorporate(product, quantity)) return false; this.set({}); return true;
  }
  remove = (id: string) => {
    if (!this.current() || this.state.pending) return;
    this.retireObservation(id);
    const edits = { ...this.state.quantityEdits }; delete edits[id];
    this.set({ lines: this.state.lines.filter(line => line.productId !== id), quantityEdits: edits, addition: null });
  };
  editQuantity(id: string, text: string) {
    if (!this.current() || this.state.pending || !this.state.lines.some(line => line.productId === id)) return;
    this.retireObservation(id);
    this.set({ quantityEdits: { ...this.state.quantityEdits, [id]: text }, addition: null });
  }
  confirmQuantity(id: string): boolean {
    const text = this.state.quantityEdits[id]; if (text === undefined) return true;
    const quantity = quantityInput(text);
    if (!this.current() || this.state.pending || !quantity) return false;
    const edits = { ...this.state.quantityEdits }; delete edits[id];
    this.set({ lines: this.state.lines.map(line => line.productId === id ? { ...line, quantity } : line), quantityEdits: edits }); return true;
  }
  adjust(id: string, delta: -1 | 1) {
    const line = this.state.lines.find(line => line.productId === id);
    if (!this.current() || this.state.pending || Object.keys(this.state.quantityEdits).length || !line || line.quantity + delta < 1 || line.quantity + delta > 2147483647) return;
    this.retireObservation(id);
    this.set({ lines: this.state.lines.map(row => row === line ? { ...row, quantity: row.quantity + delta } : row), addition: null });
  }
  setBarcode = (barcode: string) => { if (this.current()) this.set({ barcode }); };
  acknowledgeErrors = () => { if (this.current() && !this.state.pending) this.set({ errors: [] }); };
  items(): SaleItem[] | null {
    if (!this.current() || this.state.pending || this.state.barcode || this.state.errors.length || Object.keys(this.state.quantityEdits).length || !this.state.lines.length) return null;
    return this.state.lines.map(({ productId, quantity }) => ({ productId, quantity }));
  }
  cancelPending = () => {
    if (!this.readings.length) return;
    const interrupted = this.readings.map(r => ({ id: r.id, barcode: r.barcode,
      message: 'Lectura interrumpida al salir del editor. No se agregó ninguna unidad; volvé a leer el código.' }));
    for (const reading of this.readings) reading.controller.abort(); this.readings = [];
    this.set({ pending: 0, errors: [...this.state.errors, ...interrupted] });
  };
  async scan(barcode: string) {
    if (!this.current()) return;
    const id = ++this.nextId;
    if (!validBarcode(barcode)) {
      this.set({ errors: [...this.state.errors, { id, barcode: null, message: 'Ingresá de 1 a 64 caracteres: letras ASCII, números, punto, guion o guion bajo, sin espacios.' }] }); return;
    }
    const reading: Reading = { id, barcode, controller: new AbortController() };
    this.readings.push(reading); this.set({ pending: this.readings.length });
    const result = await this.lookup(barcode, reading.controller.signal).catch(() => ({ kind: 'offline' as const }));
    if (reading.controller.signal.aborted) return;
    if (!this.current()) { this.cancelPending(); return; }
    if (result.kind === 'http-error' && [401,403].includes(result.status)) { this.cancelPending(); this.denied(); return; }
    reading.result = result;
    while (this.readings[0]?.result) {
      const next = this.readings.shift()!; const value = next.result!; let message = '';
      if (value.kind === 'data' && value.value.active && value.value.barcode === next.barcode) {
        if (!this.incorporate(value.value, 1)) message = 'No se agregó la lectura: revisá la cantidad del producto y las ediciones pendientes.';
      } else if (value.kind === 'http-error' && value.code === 'PRODUCT_BARCODE_INACTIVE') message = 'Producto inactivo. Revisá el catálogo.';
      else if (value.kind === 'http-error' && value.code === 'PRODUCT_BARCODE_UNAVAILABLE') message = 'Código sin producto disponible.';
      else if (value.kind === 'http-error' && value.code === 'PRODUCT_BARCODE_AMBIGUOUS') message = 'Código ambiguo. Revisá su asignación con el Administrador.';
      else message = 'No pudimos verificar este código. No se agregó ninguna unidad; revisá la conexión y volvé a ingresarlo.';
      if (message) this.state = { ...this.state, errors: [...this.state.errors, { id: next.id, barcode: next.barcode, message }] };
    }
    this.set({ pending: this.readings.length });
  }
}
