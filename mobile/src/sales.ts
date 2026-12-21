import {validAssistedFlag,type AssistedFlag} from '../../backend/src/shared/assisted-fiscal.ts';
import { validPaymentMetadata, validRefundEvidence } from '../../backend/src/shared/payments.ts';
import type { PaymentMetadata, PaymentMethod } from '../../backend/src/shared/payments.ts';
import { validFiscalHistory } from '../../backend/src/shared/fiscal-history.ts';
import type { FiscalHistory } from '../../backend/src/shared/fiscal-history.ts';
export type SaleState = 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'ANULADA';
interface Identity { id: string; username: string; displayName: string }
type Blocker = 'PRODUCT_INACTIVE' | 'INSUFFICIENT_STOCK' | 'CONSOLIDATION_FAILED' | null;
export interface SaleSummary {
  id: string; responsible: Identity; state: SaleState; currency: 'ARS'; total: string;
  createdAt: string; reviewedAt: string; revisionId: string; fixedAt: string | null; confirmedAt: string | null;
  fiscalObligation: 'PENDIENTE' | null; invoice: null; fiscalSimulation?: FiscalHistory; assistedFiscal?: AssistedFlag;
  consolidation: { requiresAdministrator: boolean; reason: Blocker; blockedAt: string | null };
  payment: (PaymentMetadata & { id: string; state: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'CANCELADO'; amount: string;
    currency: 'ARS'; createdAt: string; receivedAt: string | null; responsible: Identity }) | null;
  refund: { id: string; paymentId: string; method: PaymentMethod; amount: string; currency: 'ARS';
    refundedOn: string; reason: string; registeredAt: string; returned: true; responsible: Identity;
    receiptReference: string | null; missingReceiptReason: string | null } | null;
  resolution: { kind: 'CANCELACION' | 'CONFIRMACION'; at: string; responsible: Identity;
    previousBlocker: Blocker; previousBlockedAt: string | null; noCashReceived: boolean; refundId: string | null } | null;
}
export interface SaleLine { productId: string; code: string; name: string; description: string; quantity: number; unitPrice: string; subtotal: string }
export interface Sale extends SaleSummary { items: SaleLine[]; itemCount: number; next: string | null }
export interface SaleFilter { from: string; through: string; state: SaleState | '' }
export type SaleQuery = { kind: 'list'; filter: SaleFilter; after: string | null }
  | { kind: 'detail'; id: string; after: string | null; revisionId: string | null };
export type SalesResult = { kind: 'page'; sales: SaleSummary[]; next: string | null } | { kind: 'sale'; sale: Sale }
  | { kind: 'invalid' | 'unavailable' | 'discarded' } | { kind: 'http'; status: number };
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const money = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d*)\.\d{2}$/.test(v) && v !== '0.00';
const instant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const identity = (v: Identity | undefined | null) => v && uuid(v.id) && text(v.username) && text(v.displayName);
const cents = (v: string) => BigInt(v.replace('.', ''));
const cursor = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(v);
const blocker = (reason: unknown, at: unknown) => reason === null ? at === null :
  ['PRODUCT_INACTIVE', 'INSUFFICIENT_STOCK', 'CONSOLIDATION_FAILED'].includes(String(reason)) && instant(at);
export function validFilter(filter: SaleFilter): boolean {
  const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000-') &&
    Number.isFinite(Date.parse(value + 'T00:00:00.000Z')) && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
  return date(filter.from) && date(filter.through) && filter.from <= filter.through && ['', 'PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].includes(filter.state);
}
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' });
const saleDate = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
const readTime = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function registrationDay(value = new Date()): string {
  const parts = calendar.formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)!.value;
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}
export function displaySaleDate(value: string): string {
  return saleDate.format(new Date(value));
}
export function displayReadTime(value = new Date()): string {
  return readTime.format(value);
}
const validRefundDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !v.startsWith('0000-') && Number.isFinite(Date.parse(v + 'T00:00:00.000Z')) && new Date(v + 'T00:00:00.000Z').toISOString().slice(0, 10) === v;
export function parseSaleSummary(value: unknown): SaleSummary | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Partial<SaleSummary> & { actions?: { cancel?: unknown; confirm?: unknown; recordRefund?: unknown; cancelRefunded?: unknown } };
  if (!uuid(s.id) || !identity(s.responsible) || !['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].includes(s.state ?? '') ||
      s.currency !== 'ARS' || !money(s.total) || !uuid(s.revisionId) || !instant(s.createdAt) || !instant(s.reviewedAt) ||
      !(s.fixedAt === null || instant(s.fixedAt)) || !(s.confirmedAt === null || instant(s.confirmedAt)) ||
      !(s.fiscalObligation === null || s.fiscalObligation === 'PENDIENTE') || s.invoice !== null || (s.assistedFiscal !== undefined && (!validAssistedFlag(s.assistedFiscal) || s.fiscalSimulation !== undefined)) || (s.fiscalSimulation !== undefined && !validFiscalHistory(s.fiscalSimulation)) ||
      s.actions?.cancel !== false || s.actions?.confirm !== false || s.actions?.recordRefund !== false || s.actions?.cancelRefunded !== false) return null;
  const c = s.consolidation;
  if (!c || typeof c.requiresAdministrator !== 'boolean' || !blocker(c.reason, c.blockedAt) || c.requiresAdministrator !== (c.reason !== null)) return null;
  const p = s.payment;
  if (p !== null && (!p || !uuid(p.id) || !validPaymentMetadata(p) || !['PENDIENTE', 'APROBADO', 'RECHAZADO', 'CANCELADO'].includes(p.state) ||
      p.currency !== 'ARS' || p.amount !== s.total || !instant(p.createdAt) || !identity(p.responsible) || p.responsible.id !== s.responsible!.id ||
      (p.state === 'APROBADO' ? !instant(p.receivedAt) : p.receivedAt !== null))) return null;
  if ((p === null) !== (s.fixedAt === null) || (c.requiresAdministrator && (s.state !== 'PENDIENTE' || p?.state !== 'APROBADO'))) return null;
  if (s.state === 'PENDIENTE' && (s.confirmedAt !== null || s.fiscalObligation !== null)) return null;
  const refund = s.refund;
  if (refund !== null && (!refund || !uuid(refund.id) || refund.paymentId !== p?.id || p?.state !== 'APROBADO' ||
      refund.method !== p.method || refund.amount !== p.amount || refund.currency !== 'ARS' || refund.returned !== true ||
      !identity(refund.responsible) || !instant(refund.registeredAt) || !text(refund.reason) ||
      !validRefundDay(refund.refundedOn) || !(refund.receiptReference === null || text(refund.receiptReference)) ||
      !validRefundEvidence(refund.method,refund.receiptReference,refund.missingReceiptReason))) return null;
  if (s.state === 'CONFIRMADA' && (!instant(s.confirmedAt) || s.fiscalObligation !== 'PENDIENTE' || p?.state !== 'APROBADO')) return null;
  const r = s.resolution;
  if (r !== null && (!r || !['CANCELACION', 'CONFIRMACION'].includes(r.kind) || !instant(r.at) || !identity(r.responsible) ||
      typeof r.noCashReceived !== 'boolean' || !blocker(r.previousBlocker, r.previousBlockedAt) ||
      (r.kind === 'CANCELACION' ? s.state !== 'CANCELADA' || (r.noCashReceived ? r.refundId !== null : !uuid(r.refundId) || r.refundId !== refund?.id) : !['CONFIRMADA','ANULADA'].includes(s.state!) || r.noCashReceived || r.refundId !== null))) return null;
  if (s.state === 'CANCELADA' && (r?.kind !== 'CANCELACION' || s.confirmedAt !== null || s.fiscalObligation !== null ||
      (r?.refundId ? p?.state !== 'APROBADO' : p !== null && !['RECHAZADO', 'CANCELADO'].includes(p.state)))) return null;
  return s as SaleSummary;
}
export function parseSales(value: unknown, query: SaleQuery): SalesResult {
  if (!value || typeof value !== 'object') return { kind: 'invalid' };
  if (query.kind === 'list') {
    const page = value as { sales?: unknown; next?: unknown };
    if (!Array.isArray(page.sales) || page.sales.length > 100 || !(page.next === null || cursor(page.next))) return { kind: 'invalid' };
    const sales = page.sales.map(parseSaleSummary);
    if (!sales.every((s): s is SaleSummary => !!s) || new Set(sales.map(s => s.id)).size !== sales.length || (page.next && !sales.length)) return { kind: 'invalid' };
    if (sales.some((s, index) => {
      const day = registrationDay(new Date(s.createdAt)); const prev = sales[index - 1];
      return day < query.filter.from || day > query.filter.through || (query.filter.state && s.state !== query.filter.state) ||
        (prev && (prev.createdAt < s.createdAt || (prev.createdAt === s.createdAt && prev.id <= s.id)));
    })) return { kind: 'invalid' };
    return { kind: 'page', sales, next: page.next };
  }
  const s = (value as { sale?: Sale }).sale;
  if (!parseSaleSummary(s) || !s || s.id !== query.id || (query.revisionId && s.revisionId !== query.revisionId) ||
      !Number.isInteger(s.itemCount) || s.itemCount < 1 || !Array.isArray(s.items) || s.items.length > 100 || s.items.length > s.itemCount ||
      !(s.next === null || uuid(s.next))) return { kind: 'invalid' };
  let previous = query.after ?? '';
  for (const line of s.items) {
    if (!line || !uuid(line.productId) || line.productId <= previous || !text(line.code) || !text(line.name) || typeof line.description !== 'string' ||
        !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 2147483647 || !money(line.unitPrice) || !money(line.subtotal) ||
        cents(line.unitPrice) * BigInt(line.quantity) !== cents(line.subtotal)) return { kind: 'invalid' };
    previous = line.productId;
  }
  if ((s.next !== null && s.next !== s.items.at(-1)?.productId) || (!query.after && !s.items.length) ||
      (s.items.length === s.itemCount && (s.next !== null || s.items.reduce((sum, line) => sum + cents(line.subtotal), 0n) !== cents(s.total)))) return { kind: 'invalid' };
  return { kind: 'sale', sale: s };
}
export function createSalesApi(base: string, fetcher: typeof fetch = fetch, timeoutMs = 8000) {
  return async (token: string, query: SaleQuery): Promise<SalesResult> => {
    const params = new URLSearchParams(); let path = '';
    if (query.kind === 'list') {
      if (!validFilter(query.filter) || (query.after !== null && !cursor(query.after))) return { kind: 'invalid' };
      params.set('from', query.filter.from); params.set('through', query.filter.through);
      if (query.filter.state) params.set('state', query.filter.state);
    } else {
      if (!uuid(query.id) || (query.after !== null && (!uuid(query.after) || !uuid(query.revisionId))) ||
          (query.revisionId !== null && !uuid(query.revisionId))) return { kind: 'invalid' };
      path = '/' + query.id;
      if (query.revisionId) params.set('revisionId', query.revisionId);
    }
    if (query.after) params.set('after', query.after);
    const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const search = params.toString();
      const response = await fetcher(`${base}/sales${path}${search ? '?' + search : ''}`, { method: 'GET', credentials: 'omit', redirect: 'error',
        signal: controller.signal, headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', Authorization: `Bearer ${token}` } });
      if (!response.ok) return { kind: 'http', status: response.status };
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return { kind: 'invalid' };
      let data: unknown; try { data = JSON.parse(await response.text()); } catch { return { kind: 'invalid' }; }
      return parseSales(data, query);
    } catch { return { kind: 'unavailable' }; }
    finally { clearTimeout(timeout); }
  };
}
export type SalesState = { query: SaleQuery } & ({ kind: 'loading' } | { kind: 'error'; message: string }
  | { kind: 'ready'; data: Extract<SalesResult, { kind: 'page' | 'sale' }>; readAt: string });
export class SalesStore {
  private state: SalesState;
  private listeners = new Set<() => void>();
  private generation = 0;
  private request: (query: SaleQuery) => Promise<SalesResult>;
  constructor(request: (query: SaleQuery) => Promise<SalesResult>, filter: SaleFilter) {
    this.request = request; this.state = { kind: 'loading', query: { kind: 'list', filter, after: null } };
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(state: SalesState) { this.state = state; for (const listener of this.listeners) listener(); }
  load = async (query: SaleQuery = this.state.query) => {
    const generation = ++this.generation; this.set({ kind: 'loading', query });
    let result: SalesResult; try { result = await this.request(query); } catch { result = { kind: 'unavailable' }; }
    if (generation !== this.generation) return;
    if (result.kind === 'page' || result.kind === 'sale') this.set({ kind: 'ready', query, data: result, readAt: displayReadTime() });
    else {
      const message = result.kind === 'http' && result.status === 403 ? 'No tenés permiso para esta consulta.' :
        result.kind === 'http' && result.status === 404 ? 'La venta no está disponible.' :
          result.kind === 'http' && result.status === 409 ? 'El detalle cambió. Actualizá la consulta para volver a la primera página.' :
            result.kind === 'discarded' ? 'Volvé a verificar tu sesión.' : 'No se pudo actualizar la consulta. Revisá el período y la conexión, y reintentá.';
      this.set({ kind: 'error', query, message });
    }
  };
  refresh = () => this.load(this.state.query.kind === 'list' ? { ...this.state.query, after: null } : { ...this.state.query, after: null, revisionId: null });
  dispose = () => { this.generation++; this.listeners.clear(); };
}
