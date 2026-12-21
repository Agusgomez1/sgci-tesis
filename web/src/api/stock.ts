import { businessCalendar, BUSINESS_TIME_ZONE } from '../../../backend/src/shared/dates.ts';
import { requestJson } from './http.ts';
import { readSessionBase } from './session.ts';
import type { ProductResult } from './products.ts';
import { tableMetadata, tableParameters } from '../table-criteria.ts';
import type { TableCriteria, TableMetadata } from '../table-criteria.ts';

export interface StockReview {
  id: string; product: { id: string; code: string; name: string };
  responsible: { id: string; username: string; displayName: string };
  previousStock: number; expectedStockVersion: string; count: number; difference: number;
  reason: string; reviewedAt: string; confirmedAt: string | null;
  result: 'REVIEWED' | 'UNCHANGED' | 'ADJUSTED'; movementId: string | null;
}
export interface Movement {
  id: string; type: 'AJUSTE' | 'VENTA' | 'ANULACION'; saleId?: string; product: StockReview['product']; responsible: StockReview['responsible'];
  previousStock: number; difference: number; stock: number; stockVersion: string; reason: string; occurredAt: string;
}
export interface MovementPage { movements: Movement[]; next: string | null }
export interface MovementTablePage extends MovementPage, TableMetadata {}
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const units = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
const version = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d{0,18})$/.test(v) && BigInt(v) <= 9223372036854775807n;
const instant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
function identities(row: Partial<StockReview>) {
  return typeof row.id === 'string' && uuidPattern.test(row.id) && row.product && uuidPattern.test(row.product.id) &&
    text(row.product.code) && text(row.product.name) && row.responsible && uuidPattern.test(row.responsible.id) &&
    text(row.responsible.username) && text(row.responsible.displayName) && text(row.reason);
}
export function parseReview(value: unknown): StockReview | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Partial<StockReview>;
  if (!identities(r) || !units(r.previousStock) || !units(r.count) || r.difference !== r.count - r.previousStock ||
      !version(r.expectedStockVersion) || !instant(r.reviewedAt)) return null;
  if (r.result === 'REVIEWED') {
    if (r.confirmedAt !== null || r.movementId !== null) return null;
  } else {
    if (!instant(r.confirmedAt) || r.confirmedAt < r.reviewedAt ||
        r.result !== (r.difference === 0 ? 'UNCHANGED' : 'ADJUSTED') ||
        r.movementId !== (r.difference === 0 ? null : r.id)) return null;
  }
  return r as StockReview;
}
export function parseMovementPage(value: unknown, productId: string | null, global = false): MovementPage | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Partial<MovementPage>;
  if (!Array.isArray(p.movements) || p.movements.length > 100 || (p.next !== null && !version(p.next))) return null;
  const ids = new Set<string>(); let previous: Movement | undefined;
  for (const m of p.movements) {
    if (!m || !identities(m) || (productId !== null && m.product.id !== productId) || !['AJUSTE', 'VENTA', 'ANULACION'].includes(m.type) || !units(m.previousStock) || !units(m.stock) ||
        m.difference !== m.stock - m.previousStock || m.difference === 0 || !version(m.stockVersion) || m.stockVersion === '0' ||
        !instant(m.occurredAt) || ids.has(m.id)) return null;
    if (previous && (global
      ? m.occurredAt > previous.occurredAt || (m.occurredAt === previous.occurredAt && m.id >= previous.id)
      : BigInt(m.stockVersion) >= BigInt(previous.stockVersion))) return null;
    if (m.type === 'AJUSTE' ? m.saleId !== undefined : !m.saleId || !uuidPattern.test(m.saleId)) return null;
    if ((m.type === 'VENTA' && m.difference >= 0) || (m.type === 'ANULACION' && m.difference <= 0)) return null;
    ids.add(m.id); previous = m;
  }
  if (p.next !== null && p.next !== p.movements.at(-1)?.stockVersion) return null;
  return p as MovementPage;
}
export function parseMovementTablePage(value: unknown, productId: string | null, criteria: TableCriteria, global = false): MovementTablePage | null {
  if (!value || typeof value !== 'object' || !criteria.from || !criteria.through || !validPeriod(criteria.from, criteria.through)) return null;
  const parsed = parseMovementPage({ ...value, next: null }, productId, global);
  if (!parsed || parsed.movements.some(m => {
    const day = todayInBuenosAires(new Date(m.occurredAt));
    return (!!criteria.movementType && m.type !== criteria.movementType) || day < criteria.from! || day > criteria.through!;
  })) return null;
  const metadata = tableMetadata(value, criteria, parsed.movements.length);
  return metadata ? { movements: parsed.movements, ...metadata } : null;
}
export function countInput(count: string, reason: string) {
  if (!/^\d+$/.test(count) || !units(Number(count)) || !reason.trim() || [...reason.trim()].length > 1000 || reason.includes('\0')) return null;
  return { count: Number(count), reason: reason.trim() };
}
export function validPeriod(from: string, through: string): boolean {
  return from <= through && [from, through].every(value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  });
}
export function todayInBuenosAires(instant = new Date()) {
  const parts = businessCalendar.formatToParts(instant);
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type)!.value.padStart(type === 'year' ? 4 : 2, '0')).join('-');
}
const stockTime = new Intl.DateTimeFormat('es-AR', {
  timeZone: BUSINESS_TIME_ZONE, dateStyle: 'short', timeStyle: 'medium', hour12: false,
});
export const displayStockTime = (value: string) => stockTime.format(new Date(value));
function url(path: string) { return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}${path}`; }
export async function stockReview(productId: string, reviewId: string | null, signal: AbortSignal,
  body?: { count: number; reason: string } | { confirmed: true }): Promise<ProductResult<StockReview>> {
  const path = reviewId ? `/stock/adjustments/${reviewId}${body ? '/confirm' : ''}` : `/stock/products/${productId}/adjustments`;
  const result = await requestJson(url(path), { credentials: 'same-origin', method: body ? 'POST' : 'GET', ...(body ? { body } : {}) }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseReview((result.value as { review?: unknown } | null)?.review);
  return value && value.product.id === productId && (!reviewId || value.id === reviewId) ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function movementTable(productId: string | null, criteria: TableCriteria, signal: AbortSignal, global = false): Promise<ProductResult<MovementTablePage>> {
  const query = tableParameters(criteria); query.set('from', criteria.from ?? ''); query.set('through', criteria.through ?? '');
  if (global) {
    if (productId) query.set('productId', productId);
    if (criteria.movementType) query.set('type', criteria.movementType);
    if (criteria.responsible?.trim()) query.set('responsible', criteria.responsible.trim());
  }
  const path = global ? '/stock/movements' : `/stock/products/${productId}/movements`;
  const result = await requestJson(url(`${path}?${query}`), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseMovementTablePage(result.value, productId, criteria, global);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
