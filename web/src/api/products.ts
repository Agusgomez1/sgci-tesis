import { requestJson } from './http.ts';
import type { RequestResult } from './http.ts';
import { readSessionBase } from './session.ts';

export interface Product {
  id: string; code: string; name: string; description: string;
  price: string; minimumStock: number; stock: number; active: boolean;
}
export interface ProductPage { products: Product[]; next: string | null }
export type ProductInput = Pick<Product, 'code' | 'name' | 'description' | 'price' | 'minimumStock'>;
export type ProductResult<T> = { kind: 'data'; value: T } | Exclude<RequestResult, { kind: 'data' }>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const units = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;

export function parseProduct(value: unknown): Product | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Product>;
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.code !== 'string' || !row.code.trim() ||
      typeof row.name !== 'string' || !row.name.trim() || typeof row.description !== 'string' ||
      typeof row.price !== 'string' || !/^(0|[1-9]\d*)\.\d{2}$/.test(row.price) || /^0\.00$/.test(row.price) ||
      !units(row.stock) || !units(row.minimumStock) || typeof row.active !== 'boolean') return null;
  return { id: row.id, code: row.code, name: row.name, description: row.description,
    price: row.price, stock: row.stock, minimumStock: row.minimumStock, active: row.active };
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

// Presentation keeps decimal text intact, including amounts beyond Number's precision.
export function displayPrice(price: string): string {
  const [whole, cents] = price.split('.');
  return `ARS ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents}`;
}
export function productInput(fields: { code: string; name: string; description: string; price: string; minimumStock: string }): ProductInput | null {
  const price = fields.price.trim().replace(',', '.');
  if (!fields.code.trim() || [...fields.code.trim()].length > 64 || !fields.name.trim() || [...fields.name.trim()].length > 120 ||
      /[\r\n\0]/.test(fields.code + fields.name) || fields.description.includes('\0') || [...fields.description.trim()].length > 2000 ||
      !/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(price) || /^0(?:\.0{1,2})?$/.test(price) ||
      !/^\d+$/.test(fields.minimumStock) || !units(Number(fields.minimumStock))) return null;
  return { code: fields.code.trim(), name: fields.name.trim(), description: fields.description.trim(), price, minimumStock: Number(fields.minimumStock) };
}
function url(path: string) { return `${readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin)}/products${path}`; }
export async function listProducts(after: string | null, signal: AbortSignal): Promise<ProductResult<ProductPage>> {
  const result = await requestJson(url(after ? `?after=${encodeURIComponent(after)}` : ''), { credentials: 'same-origin' }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseProductPage(result.value);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
export async function requestProduct(id: string | null, signal: AbortSignal, body?: ProductInput | { active: boolean }): Promise<ProductResult<Product>> {
  const path = id === null ? '' : `/${encodeURIComponent(id)}${body === undefined ? '' : 'active' in body ? '/activation' : '/details'}`;
  const result = await requestJson(url(path), { credentials: 'same-origin', method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { body }) }, { signal });
  if (result.kind !== 'data') return result;
  const value = parseProduct((result.value as { product?: unknown } | null)?.product);
  return value ? { kind: 'data', value } : { kind: 'invalid-response' };
}
