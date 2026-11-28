import { requestJson } from './http.ts';
import type { RequestResult } from './http.ts';
import { readSessionBase } from './session.ts';
import { tableMetadata, tableParameters } from '../table-criteria.ts';
import type { TableCriteria, TableMetadata } from '../table-criteria.ts';

export interface Product {
  id: string; code: string; name: string; description: string;
  price: string; minimumStock: number; stock: number; active: boolean;
  barcode: string | null; barcodeVersion: string;
}
export interface ProductPage { products: Product[]; next: string | null }
export interface ProductSearchPage extends ProductPage { query: string }
export interface ProductTablePage extends ProductPage, TableMetadata {}
export type ProductInput = Pick<Product, 'code' | 'name' | 'description' | 'price' | 'minimumStock' | 'barcode'> & { expectedBarcodeVersion?: string };
export type ProductResult<T> = { kind: 'data'; value: T } | Exclude<RequestResult, { kind: 'data' }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const units = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
export const validBarcode = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 64 && !/[^A-Za-z0-9._-]/.test(value);
const validBarcodeVersion = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) && !/[^0-9]/.test(value) && BigInt(value) <= 9223372036854775807n;

export function parseProduct(value: unknown): Product | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Product>;
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.code !== 'string' || !row.code.trim() ||
      typeof row.name !== 'string' || !row.name.trim() || typeof row.description !== 'string' ||
      typeof row.price !== 'string' || !/^(0|[1-9]\d*)\.\d{2}$/.test(row.price) || /^0\.00$/.test(row.price) ||
      !units(row.stock) || !units(row.minimumStock) || typeof row.active !== 'boolean' ||
      (row.barcode !== null && !validBarcode(row.barcode)) || !validBarcodeVersion(row.barcodeVersion)) return null;
  return { id: row.id, code: row.code, name: row.name, description: row.description,
    price: row.price, stock: row.stock, minimumStock: row.minimumStock, active: row.active,
    barcode: row.barcode, barcodeVersion: row.barcodeVersion };
}
export function parseProductPage(value: unknown): ProductPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<ProductPage>;
  if (!Array.isArray(page.products) || page.products.length > 100 ||
      (page.next !== null && (typeof page.next !== 'string' || !uuid.test(page.next)))) return null;
  const products = page.products.map(parseProduct);
  if (products.some(row => !row) || new Set(products.map(row => row!.id)).size !== products.length) return null;
  if (page.next !== null && page.next !== products.at(-1)?.id) return null;
  return { products: products as Product[], next: page.next };
}
export function parseProductSearchPage(value: unknown, term: string): ProductSearchPage | null {
  if (!value || typeof value !== 'object') return null;
  const page = value as Partial<ProductSearchPage>;
  if (page.query !== term.trim() || (page.next !== null && (typeof page.next !== 'string' || page.next.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(page.next)))) return null;
  const parsed = parseProductPage({ ...page, next: null });
  if (!parsed || parsed.products.some(p => !p.active) || (page.next !== null && parsed.products.length !== 100) ||
      parsed.products.some((p,n) => n > 0 && p.id <= parsed.products[n-1]!.id)) return null;
  return { products: parsed.products, query: page.query, next: page.next };
}
export function parseProductTablePage(value: unknown, criteria: TableCriteria, admin: boolean, low: boolean): ProductTablePage | null {
  if (!value || typeof value !== 'object') return null;
  const parsed = parseProductPage({ ...value, next: null });
  if (!parsed || parsed.products.some((p,n) => (!admin && !p.active) || (low && (!p.active || p.stock > p.minimumStock)) ||
      (n > 0 && p.id <= parsed.products[n-1]!.id))) return null;
  const metadata = tableMetadata(value, criteria, parsed.products.length);
  return metadata ? { ...parsed, ...metadata } : null;
}

// Presentation keeps decimal text intact, including amounts beyond Number's precision.
export function displayPrice(price: string): string {
  const [whole, cents] = price.split('.');
  return `ARS ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents}`;
}
export function productInput(fields: { code: string; name: string; description: string; price: string; minimumStock: string; barcode: string }, expectedBarcodeVersion?: string): ProductInput | null {
  const price = fields.price.trim().replace(',', '.');
  if (!fields.code.trim() || [...fields.code.trim()].length > 64 || !fields.name.trim() || [...fields.name.trim()].length > 120 ||
      /[\r\n\0]/.test(fields.code + fields.name) || fields.description.includes('\0') || [...fields.description.trim()].length > 2000 ||
      !/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(price) || /^0(?:\.0{1,2})?$/.test(price) ||
      !/^\d+$/.test(fields.minimumStock) || !units(Number(fields.minimumStock)) ||
      (fields.barcode !== '' && !validBarcode(fields.barcode)) ||
      (expectedBarcodeVersion !== undefined && !validBarcodeVersion(expectedBarcodeVersion))) return null;
  return { code: fields.code.trim(), name: fields.name.trim(), description: fields.description.trim(), price, minimumStock: Number(fields.minimumStock),
    barcode: fields.barcode === '' ? null : fields.barcode, ...(expectedBarcodeVersion === undefined ? {} : { expectedBarcodeVersion }) };
}
function url(path: string) { return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}/products${path}`; }
export function parseBarcodeProduct(value: unknown, barcode: string): Product | null {
  const product = parseProduct((value as { product?: unknown } | null)?.product);
  return product?.active && product.barcode === barcode && validBarcode(barcode) ? product : null;
}
export async function lookupBarcode(barcode: string, signal: AbortSignal): Promise<ProductResult<Product>> {
  if (!validBarcode(barcode)) return { kind: 'http-error', status: 400 };
  const result = await requestJson(url(`/by-barcode?barcode=${encodeURIComponent(barcode)}`), {
    credentials: 'same-origin', errorCodes: ['PRODUCT_BARCODE_UNAVAILABLE', 'PRODUCT_BARCODE_AMBIGUOUS'],
  }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseBarcodeProduct(result.value, barcode);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function listProducts(after: string | null, signal: AbortSignal): Promise<ProductResult<ProductPage>> {
  const result = await requestJson(url(after ? `?after=${encodeURIComponent(after)}` : ''), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseProductPage(result.value);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function productTable(criteria: TableCriteria, signal: AbortSignal, admin: boolean, low = false): Promise<ProductResult<ProductTablePage>> {
  const result = await requestJson(url(`${low ? '/low-stock' : ''}?${tableParameters(criteria)}`), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseProductTablePage(result.value, criteria, admin, low);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function searchProducts(term: string, after: string | null, signal: AbortSignal): Promise<ProductResult<ProductSearchPage>> {
  const result = await requestJson(url(`/search?q=${encodeURIComponent(term.trim())}${after ? `&after=${encodeURIComponent(after)}` : ''}`),
    { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseProductSearchPage(result.value, term);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function requestProduct(id: string | null, signal: AbortSignal, body?: ProductInput | { active: boolean }): Promise<ProductResult<Product>> {
  const path = id === null ? '' : `/${encodeURIComponent(id)}${body === undefined ? '' : 'active' in body ? '/activation' : '/details'}`;
  const result = await requestJson(url(path), { credentials: 'same-origin', method: body === undefined ? 'GET' : 'POST',
    errorCodes: ['PRODUCT_CODE_TAKEN', 'PRODUCT_BARCODE_TAKEN', 'PRODUCT_BARCODE_CHANGED'],
    ...(body === undefined ? {} : { body }) }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseProduct((result.value as { product?: unknown } | null)?.product);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
