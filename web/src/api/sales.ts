import {validAssistedFlag,type AssistedFlag} from '../../../backend/src/shared/assisted-fiscal.ts';
import { validPaymentMetadata, validRefundEvidence } from '../../../backend/src/shared/payments.ts';
import type { PaymentMetadata, PaymentMethod } from '../../../backend/src/shared/payments.ts';
import { requestJson } from './http.ts';
import { readSessionBase } from './session.ts';
import { uuidPattern } from './stock.ts';
import type { ProductResult } from './products.ts';
import { parseSaleValidation } from '../../../backend/src/shared/sale-validation.ts';
import type { SaleValidation } from '../../../backend/src/shared/sale-validation.ts';

import { validFiscalHistory } from '../../../backend/src/shared/fiscal-history.ts';
import type { FiscalHistory } from '../../../backend/src/shared/fiscal-history.ts';
export type SaleState = 'PENDIENTE' | 'CONFIRMADA' | 'CANCELADA' | 'ANULADA';
interface Identity { id: string; username: string; displayName: string }
export interface SaleItem { productId: string; quantity: number }
export interface SaleLine extends SaleItem { code: string; name: string; description: string; unitPrice: string; subtotal: string }
export interface SaleSummary {
  id: string; responsible: Identity; state: SaleState; currency: 'ARS'; total: string;
  createdAt: string; reviewedAt: string; revisionId: string; fixedAt: string | null; confirmedAt: string | null;
  paymentDemo?: {accepting:boolean;qrData:string|null;retry:'dispatch'|'replay'|null};
  fiscalObligation: 'PENDIENTE' | null; invoice: null; fiscalSimulation?: FiscalHistory; assistedFiscal?: AssistedFlag;
  consolidation: { requiresAdministrator: boolean; reason: 'PRODUCT_INACTIVE' | 'INSUFFICIENT_STOCK' | 'CONSOLIDATION_FAILED' | null; blockedAt: string | null; validation?: SaleValidation };
  payment: (PaymentMetadata & { id: string; state: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'CANCELADO'; amount: string; currency: 'ARS'; createdAt: string; receivedAt: string | null; responsible: Identity }) | null;
  actions: { cancel: boolean; confirm: boolean; recordRefund: boolean; cancelRefunded: boolean };
  refund: { id: string; paymentId: string; method: PaymentMethod; amount: string; currency: 'ARS';
    refundedOn: string; reason: string; registeredAt: string; returned: true; responsible: Identity;
    receiptReference: string | null; missingReceiptReason: string | null } | null;
  resolution: { kind: 'CANCELACION' | 'CONFIRMACION'; at: string; responsible: Identity;
    previousBlocker: SaleSummary['consolidation']['reason']; previousBlockedAt: string | null; noCashReceived: boolean; refundId: string | null } | null;
}
export interface Sale extends SaleSummary { items: SaleLine[]; itemCount: number; next: string | null }
export interface SaleListEntry extends SaleSummary { productSummary: { itemCount: number; items: Array<SaleItem & { name: string }> } }
export interface SalePage { sales: SaleListEntry[]; next: string | null; total: string; offset: string; limit: number }
export interface SaleFilter { from: string; through: string; state: SaleState | ''; limit?: number }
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
  const demo=s.paymentDemo;
  if(demo!==undefined && (!demo || typeof demo.accepting!=='boolean' || s.fiscalSimulation!==undefined ||
      (demo.qrData!==null && (demo.qrData!=='SGCI-ENSAYO-SIN-VALOR:'+s.id || s.payment?.channel!=='QR')) ||
      (demo.retry!==null && demo.retry!=='dispatch' && demo.retry!=='replay') ||
      (s.payment && s.payment.method!=='EFECTIVO' && s.payment.simulated!==true))) return null;
  if (!uuid(s.id) || !identity(s.responsible) || !['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].includes(s.state ?? '') ||
      s.currency !== 'ARS' || !money(s.total) || !uuid(s.revisionId) || !instant(s.createdAt) || !instant(s.reviewedAt) ||
      !(s.fixedAt === null || instant(s.fixedAt)) || !(s.confirmedAt === null || instant(s.confirmedAt)) ||
      !(s.fiscalObligation === null || s.fiscalObligation === 'PENDIENTE') || s.invoice !== null || (s.assistedFiscal !== undefined && (!validAssistedFlag(s.assistedFiscal) || s.fiscalSimulation !== undefined)) || (s.fiscalSimulation !== undefined && !validFiscalHistory(s.fiscalSimulation))) return null;
  const c = s.consolidation;
  if (!c || typeof c.requiresAdministrator !== 'boolean' || (c.requiresAdministrator
    ? !['PRODUCT_INACTIVE', 'INSUFFICIENT_STOCK', 'CONSOLIDATION_FAILED'].includes(c.reason ?? '') || !instant(c.blockedAt)
    : c.reason !== null || c.blockedAt !== null)) return null;
  const validation = parseSaleValidation(c.validation);
  if (c.validation !== undefined && (!validation || !c.requiresAdministrator || validation.phase !== 'CONSOLIDATION' ||
      validation.revisionId !== s.revisionId || validation.observedAt !== c.blockedAt)) return null;
  const p = s.payment;
  if (p !== null && (!p || !uuid(p.id) || !validPaymentMetadata(p) || !['PENDIENTE', 'APROBADO', 'RECHAZADO', 'CANCELADO'].includes(p.state) ||
      p.currency !== 'ARS' || p.amount !== s.total || !instant(p.createdAt) || !identity(p.responsible) ||
      p.responsible.id !== s.responsible!.id || (p.state === 'APROBADO' ? !instant(p.receivedAt) : p.receivedAt !== null))) return null;
  if ((p === null) !== (s.fixedAt === null) || (c.requiresAdministrator && (s.state !== 'PENDIENTE' || p?.state !== 'APROBADO'))) return null;
  const refund = s.refund;
  if (refund !== null && (!refund || !uuid(refund.id) || refund.paymentId !== p?.id || p?.state !== 'APROBADO' ||
      refund.method !== p.method || refund.amount !== p.amount || refund.currency !== 'ARS' || refund.returned !== true ||
      !identity(refund.responsible) || !instant(refund.registeredAt) || !text(refund.reason) ||
      !validRefundDay(refund.refundedOn) || !(refund.receiptReference === null || text(refund.receiptReference)) ||
      !validRefundEvidence(refund.method,refund.receiptReference,refund.missingReceiptReason))) return null;
  if (s.state === 'PENDIENTE' && (s.confirmedAt !== null || s.fiscalObligation !== null)) return null;
  if (s.state === 'CONFIRMADA' && (!instant(s.confirmedAt) || s.fiscalObligation !== 'PENDIENTE' || p?.state !== 'APROBADO')) return null;
  const a = s.actions; const r = s.resolution;
  if (!a || typeof a.cancel !== 'boolean' || typeof a.confirm !== 'boolean' ||
      ((a.cancel || a.confirm) && s.state !== 'PENDIENTE') || (a.cancel && (p?.state === 'APROBADO' || c.requiresAdministrator || p?.external?.requiresAdministrator || (p?.external && p.state === 'PENDIENTE'))) ||
      (a.confirm && (p?.state !== 'APROBADO' || refund !== null)) ||
      typeof a.recordRefund !== 'boolean' || typeof a.cancelRefunded !== 'boolean' ||
      (a.recordRefund && (!['PENDIENTE', 'CONFIRMADA'].includes(s.state!) || p?.state !== 'APROBADO' || refund !== null)) ||
      (a.cancelRefunded && (s.state !== 'PENDIENTE' || p?.state !== 'APROBADO' || !refund))) return null;
  if (r !== null && (!r || !['CANCELACION', 'CONFIRMACION'].includes(r.kind) || !instant(r.at) || !identity(r.responsible) ||
      typeof r.noCashReceived !== 'boolean' || (r.previousBlocker === null ? r.previousBlockedAt !== null :
        !['PRODUCT_INACTIVE', 'INSUFFICIENT_STOCK', 'CONSOLIDATION_FAILED'].includes(r.previousBlocker) || !instant(r.previousBlockedAt)) ||
      (r.kind === 'CANCELACION' ? s.state !== 'CANCELADA' || (r.noCashReceived ? r.refundId !== null : !uuid(r.refundId) || r.refundId !== refund?.id) : !['CONFIRMADA','ANULADA'].includes(s.state!) || r.noCashReceived || r.refundId !== null))) return null;
  if (s.state === 'CANCELADA' && (r?.kind !== 'CANCELACION' || s.confirmedAt !== null || s.fiscalObligation !== null ||
      (r?.refundId ? p?.state !== 'APROBADO' : p !== null && !['RECHAZADO', 'CANCELADO'].includes(p.state)))) return null;
  return { ...s, consolidation: { requiresAdministrator: c.requiresAdministrator, reason: c.reason, blockedAt: c.blockedAt,
    ...(validation ? { validation } : {}) } } as SaleSummary;
}
export function parseSale(value: unknown): Sale | null {
  const summary = parseSaleSummary(value); if (!summary) return null;
  const s = { ...(value as Sale), ...summary };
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
  if (typeof p.total !== 'string' || !/^(0|[1-9]\d*)$/.test(p.total) || typeof p.offset !== 'string' || !/^(0|[1-9]\d*)$/.test(p.offset) ||
      ![10,25,50,100].includes(p.limit ?? 0) || rows.length > p.limit!) return null;
  const end = BigInt(p.offset) + BigInt(rows.length); const total = BigInt(p.total);
  if (end > total || (!!p.next !== (end < total)) || (p.next !== null && rows.length !== p.limit)) return null;
  for (const [index,row] of p.sales.entries()) {
    const summary = row.productSummary; const previous = p.sales[index-1];
    if (!summary || !Number.isInteger(summary.itemCount) || summary.itemCount < 1 || summary.itemCount > 2147483647 ||
        !Array.isArray(summary.items) || summary.items.length !== Math.min(3,summary.itemCount) ||
        (previous && (previous.createdAt < row.createdAt || (previous.createdAt === row.createdAt && previous.id <= row.id)))) return null;
    let last = '';
    for (const item of summary.items) {
      if (!item || !uuid(item.productId) || item.productId <= last || !text(item.name) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 2147483647) return null;
      last = item.productId;
    }
  }
  return { sales: p.sales.map((row, index) => ({ ...row, ...rows[index]! })), next: p.next, total: p.total, offset: p.offset, limit: p.limit! };
}
export function quantityInput(value: string): number | null {
  return /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 2147483647 ? Number(value) : null;
}
export function salesUrl(path: string) { return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}/sales${path}`; }
export async function requestSale(id: string, signal: AbortSignal, action = '', body?: unknown, after?: { id: string; revision: string }): Promise<ProductResult<Sale>> {
  const query = after ? `?${new URLSearchParams({ after: after.id, revisionId: after.revision })}` : '';
  const result = await requestJson(salesUrl(`${action === 'create' ? '' : `/${id}${action ? `/${action}` : ''}`}${query}`),
    { credentials: 'same-origin', errorCodes: ['INVALID_INPUT', 'SALE_CHANGED', 'SALE_FIXED', 'SALE_UNAVAILABLE', 'CASH_NOT_RECEIVED', 'PAYMENT_CONFLICT', 'REFUND_CONFLICT', 'SALE_REFUNDED'],
      saleValidation: true, ...(body === undefined ? {} : { method: 'POST' as const, body }) }, { signal });
  if (result.kind !== 'data') return result;
  const sale = parseSale((result.value as { sale?: unknown } | null)?.sale);
  return sale?.id === id ? { kind: 'data', value: sale } : { kind: 'invalid-response' };
}
export async function listSales(filter: SaleFilter, after: string | null, signal: AbortSignal): Promise<ProductResult<SalePage>> {
  const query = new URLSearchParams({ from: filter.from, through: filter.through, limit: String(filter.limit ?? 100), ...(filter.state ? { state: filter.state } : {}), ...(after ? { after } : {}) });
  const result = await requestJson(salesUrl(`?${query}`), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const page = parseSalePage(result.value);
  return page && page.limit === (filter.limit ?? 100) ? { kind: 'data', value: page } : { kind: 'invalid-response' };
}

// Recovery and printing need every historical line, not just the first page.
export async function requestCompleteSale(id: string, signal: AbortSignal): Promise<ProductResult<Sale>> {
  const first = await requestSale(id, signal);
  if (first.kind !== 'data') return first;
  let sale = first.value;
  while (sale.next && !signal.aborted) {
    const result = await requestSale(id, signal, '', undefined, { id: sale.next, revision: sale.revisionId });
    if (result.kind !== 'data') return result;
    const page = result.value;
    if (page.revisionId !== sale.revisionId || page.total !== sale.total || page.state !== sale.state || page.itemCount !== sale.itemCount ||
        page.items[0]!.productId <= sale.items.at(-1)!.productId || sale.items.length + page.items.length > sale.itemCount) return { kind: 'invalid-response' };
    sale = { ...page, items: [...sale.items, ...page.items] };
  }
  if (signal.aborted || sale.items.length !== sale.itemCount || sale.items.reduce((sum, line) => sum + cents(line.subtotal), 0n) !== cents(sale.total)) return { kind: 'invalid-response' };
  return { kind: 'data', value: sale };
}
