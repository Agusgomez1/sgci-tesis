import { requestJson } from './http.ts';
import { readSessionBase } from './session.ts';
import { uuidPattern } from './stock.ts';
import type { ProductResult } from './products.ts';

export type SaleState = 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'ANULADA';
interface Identity { id: string; username: string; displayName: string }
export interface SaleItem { productId: string; quantity: number }
export interface SaleLine extends SaleItem { code: string; name: string; description: string; unitPrice: string; subtotal: string }
export interface SaleSummary {
  id: string; responsible: Identity; state: SaleState; currency: 'ARS'; total: string;
  createdAt: string; reviewedAt: string; revisionId: string; fixedAt: string | null; confirmedAt: string | null;
  fiscalObligation: 'PENDIENTE' | null; invoice: null;
  consolidation: { requiresAdministrator: boolean; reason: 'PRODUCT_INACTIVE' | 'INSUFFICIENT_STOCK' | 'CONSOLIDATION_FAILED' | null; blockedAt: string | null };
  payment: { id: string; method: 'EFECTIVO'; state: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'CANCELADO'; amount: string; currency: 'ARS'; createdAt: string; receivedAt: string | null; responsible: Identity } | null;
  actions: { cancel: boolean; confirm: boolean; recordRefund: boolean; cancelRefunded: boolean };
  refund: { id: string; paymentId: string; method: 'EFECTIVO'; amount: string; currency: 'ARS';
    refundedOn: string; reason: string; registeredAt: string; returned: true; responsible: Identity;
    receiptReference: string | null; missingReceiptReason: null } | null;
  resolution: { kind: 'CANCELACION' | 'CONFIRMACION'; at: string; responsible: Identity;
    previousBlocker: SaleSummary['consolidation']['reason']; previousBlockedAt: string | null; noCashReceived: boolean; refundId: string | null } | null;
}
export interface Sale extends SaleSummary { items: SaleLine[]; itemCount: number; next: string | null }
export interface SalePage { sales: SaleSummary[]; next: string | null }
export interface SaleFilter { from: string; through: string; state: SaleState | '' }
const uuid = (v: unknown): v is string => typeof v === 'string' && uuidPattern.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const money = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d*)\.\d{2}$/.test(v) && v !== '0.00';
const instant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));
const identity = (v: Identity | undefined | null) => v && uuid(v.id) && text(v.username) && text(v.displayName);
const cents = (v: string) => BigInt(v.replace('.', ''));
const validRefundDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !v.startsWith('0000-') && Number.isFinite(Date.parse(v + 'T00:00:00.000Z')) && new Date(v + 'T00:00:00.000Z').toISOString().slice(0, 10) === v;
export function parseSaleSummary(value: unknown): SaleSummary | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Partial<SaleSummary>;
  if (!uuid(s.id) || !identity(s.responsible) || !['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].includes(s.state ?? '') ||
      s.currency !== 'ARS' || !money(s.total) || !uuid(s.revisionId) || !instant(s.createdAt) || !instant(s.reviewedAt) ||
      !(s.fixedAt === null || instant(s.fixedAt)) || !(s.confirmedAt === null || instant(s.confirmedAt)) ||
      !(s.fiscalObligation === null || s.fiscalObligation === 'PENDIENTE') || s.invoice !== null) return null;
  const c = s.consolidation;
  if (!c || typeof c.requiresAdministrator !== 'boolean' || (c.requiresAdministrator
    ? !['PRODUCT_INACTIVE', 'INSUFFICIENT_STOCK', 'CONSOLIDATION_FAILED'].includes(c.reason ?? '') || !instant(c.blockedAt)
    : c.reason !== null || c.blockedAt !== null)) return null;
  const p = s.payment;
  if (p !== null && (!p || !uuid(p.id) || p.method !== 'EFECTIVO' || !['PENDIENTE', 'APROBADO', 'RECHAZADO', 'CANCELADO'].includes(p.state) ||
      p.currency !== 'ARS' || p.amount !== s.total || !instant(p.createdAt) || !identity(p.responsible) ||
      p.responsible.id !== s.responsible!.id || (p.state === 'APROBADO' ? !instant(p.receivedAt) : p.receivedAt !== null))) return null;
  if ((p === null) !== (s.fixedAt === null) || (c.requiresAdministrator && (s.state !== 'PENDIENTE' || p?.state !== 'APROBADO'))) return null;
  const refund = s.refund;
  if (refund !== null && (!refund || !uuid(refund.id) || refund.paymentId !== p?.id || p?.state !== 'APROBADO' ||
      refund.method !== p.method || refund.amount !== p.amount || refund.currency !== 'ARS' || refund.returned !== true ||
      !identity(refund.responsible) || !instant(refund.registeredAt) || !text(refund.reason) ||
      !validRefundDay(refund.refundedOn) || !(refund.receiptReference === null || text(refund.receiptReference)) ||
      refund.missingReceiptReason !== null)) return null;
  if (s.state === 'PENDIENTE' && (s.confirmedAt !== null || s.fiscalObligation !== null)) return null;
  if (s.state === 'CONFIRMADA' && (!instant(s.confirmedAt) || s.fiscalObligation !== 'PENDIENTE' || p?.state !== 'APROBADO')) return null;
  const a = s.actions; const r = s.resolution;
  if (!a || typeof a.cancel !== 'boolean' || typeof a.confirm !== 'boolean' ||
      ((a.cancel || a.confirm) && s.state !== 'PENDIENTE') || (a.cancel && (p?.state === 'APROBADO' || c.requiresAdministrator)) ||
      (a.confirm && (p?.state !== 'APROBADO' || refund !== null)) ||
      typeof a.recordRefund !== 'boolean' || typeof a.cancelRefunded !== 'boolean' ||
      (a.recordRefund && (!['PENDIENTE', 'CONFIRMADA'].includes(s.state!) || p?.state !== 'APROBADO' || refund !== null)) ||
      (a.cancelRefunded && (s.state !== 'PENDIENTE' || p?.state !== 'APROBADO' || !refund))) return null;
  if (r !== null && (!r || !['CANCELACION', 'CONFIRMACION'].includes(r.kind) || !instant(r.at) || !identity(r.responsible) ||
      typeof r.noCashReceived !== 'boolean' || (r.previousBlocker === null ? r.previousBlockedAt !== null :
        !['PRODUCT_INACTIVE', 'INSUFFICIENT_STOCK', 'CONSOLIDATION_FAILED'].includes(r.previousBlocker) || !instant(r.previousBlockedAt)) ||
      (r.kind === 'CANCELACION' ? s.state !== 'CANCELADA' || (r.noCashReceived ? r.refundId !== null : !uuid(r.refundId) || r.refundId !== refund?.id) : s.state !== 'CONFIRMADA' || r.noCashReceived || r.refundId !== null))) return null;
  if (s.state === 'CANCELADA' && (r?.kind !== 'CANCELACION' || s.confirmedAt !== null || s.fiscalObligation !== null ||
      (r?.refundId ? p?.state !== 'APROBADO' : p !== null && !['RECHAZADO', 'CANCELADO'].includes(p.state)))) return null;
  return s as SaleSummary;
}
export function parseSale(value: unknown): Sale | null {
  if (!parseSaleSummary(value)) return null;
  const s = value as Sale;
  if (!Number.isInteger(s.itemCount) || s.itemCount < 1 || !Array.isArray(s.items) || !s.items.length || s.items.length > 100 ||
      s.items.length > s.itemCount || !(s.next === null || uuid(s.next))) return null;
  let previous = '';
  for (const line of s.items) {
    if (!line || !uuid(line.productId) || line.productId <= previous || !text(line.code) || !text(line.name) || typeof line.description !== 'string' ||
        !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 2147483647 || !money(line.unitPrice) || !money(line.subtotal) ||
        cents(line.unitPrice) * BigInt(line.quantity) !== cents(line.subtotal)) return null;
    previous = line.productId;
  }
  if (s.next !== null && s.next !== s.items.at(-1)?.productId) return null;
  if (s.items.length === s.itemCount && (s.next !== null || s.items.reduce((sum, line) => sum + cents(line.subtotal), 0n) !== cents(s.total))) return null;
  return s;
}
export function parseSalePage(value: unknown): SalePage | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<SalePage>;
  if (!Array.isArray(p.sales) || p.sales.length > 100 || !(p.next === null || (typeof p.next === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(p.next)))) return null;
  const rows = p.sales.map(parseSaleSummary);
  if (rows.some(row => !row) || new Set(rows.map(row => row!.id)).size !== rows.length || (p.next && !rows.length)) return null;
  return { sales: rows as SaleSummary[], next: p.next };
}
export function quantityInput(value: string): number | null {
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 2147483647 ? Number(value) : null;
}
function url(path: string) { return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}/sales${path}`; }
export async function requestSale(id: string, signal: AbortSignal, action = '', body?: unknown, after?: { id: string; revision: string }): Promise<ProductResult<Sale>> {
  const query = after ? `?${new URLSearchParams({ after: after.id, revisionId: after.revision })}` : '';
  const result = await requestJson(url(`${action === 'create' ? '' : `/${id}${action ? `/${action}` : ''}`}${query}`),
    { credentials: 'same-origin', ...(body === undefined ? {} : { method: 'POST' as const, body }) }, { signal });
  if (result.kind !== 'data') return result;
  const sale = parseSale((result.value as { sale?: unknown } | null)?.sale);
  return sale?.id === id ? { kind: 'data', value: sale } : { kind: 'invalid-response' };
}
export async function listSales(filter: SaleFilter, after: string | null, signal: AbortSignal): Promise<ProductResult<SalePage>> {
  const query = new URLSearchParams({ from: filter.from, through: filter.through, ...(filter.state ? { state: filter.state } : {}), ...(after ? { after } : {}) });
  const result = await requestJson(url(`?${query}`), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const page = parseSalePage(result.value);
  return page ? { kind: 'data', value: page } : { kind: 'invalid-response' };
}
