import type { User } from './api.ts';

export interface Product {
  id: string; code: string; name: string; description: string;
  price: string; minimumStock: number; stock: number; active: boolean;
}
export type Query = { kind: 'catalog' | 'low'; after: string | null } | { kind: 'detail'; id: string };
export type ProductsResult =
  | { kind: 'page'; products: Product[]; next: string | null }
  | { kind: 'product'; product: Product }
  | { kind: 'invalid' | 'unavailable' | 'discarded' }
  | { kind: 'http'; status: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const units = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
export function parseProduct(value: unknown): Product | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Product>;
  if (typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.code !== 'string' || !row.code.trim() ||
      typeof row.name !== 'string' || !row.name.trim() || typeof row.description !== 'string' ||
      typeof row.price !== 'string' || !/^(0|[1-9]\d*)\.\d{2}$/.test(row.price) || row.price === '0.00' ||
      !units(row.stock) || !units(row.minimumStock) || typeof row.active !== 'boolean') return null;
  return { id: row.id, code: row.code, name: row.name, description: row.description, price: row.price,
    stock: row.stock, minimumStock: row.minimumStock, active: row.active };
}
export function parseProducts(value: unknown, query: Query, role: User['role']): ProductsResult {
  if (!value || typeof value !== 'object') return { kind: 'invalid' };
  const allowed = (product: Product | null): product is Product => !!product &&
    (role === 'ADMINISTRADOR' || product.active) && (query.kind !== 'low' || (role === 'ADMINISTRADOR' && product.active && product.stock <= product.minimumStock));
  if (query.kind === 'detail') {
    const product = parseProduct((value as { product?: unknown }).product);
    return allowed(product) && product.id === query.id ? { kind: 'product', product } : { kind: 'invalid' };
  }
  const page = value as { products?: unknown; next?: unknown };
  if (!Array.isArray(page.products) || page.products.length > 100 || (page.next !== null && (typeof page.next !== 'string' || !uuid.test(page.next)))) return { kind: 'invalid' };
  const products = page.products.map(parseProduct);
  if (!products.every(allowed) || products.some((p, i) => p.id <= (i ? products[i - 1]!.id : query.after ?? '')) ||
      (page.next !== null && page.next !== products.at(-1)?.id)) return { kind: 'invalid' };
  return { kind: 'page', products, next: page.next };
}
// Display the final ARS amount without converting exact decimal text to Number.
export function displayPrice(price: string): string {
  const [whole, cents] = price.split('.');
  return `ARS ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents}`;
}
export function createProductsApi(base: string, fetcher: typeof fetch = fetch, timeoutMs = 8000) {
  return async (token: string, query: Query, role: User['role']): Promise<ProductsResult> => {
    const key = query.kind === 'detail' ? query.id : query.after;
    if ((key !== null && !uuid.test(key)) || (query.kind === 'low' && role !== 'ADMINISTRADOR')) return { kind: 'invalid' };
    const path = query.kind === 'detail' ? `/${query.id}` : `${query.kind === 'low' ? '/low-stock' : ''}${query.after ? `?after=${query.after}` : ''}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // React Native's fetch polyfill adds an unsupported `_` query for cache:no-store.
      // Request revalidation through the header; the backend also responds Cache-Control:no-store.
      const response = await fetcher(`${base}/products${path}`, { method: 'GET', credentials: 'omit', redirect: 'error',
        signal: controller.signal, headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', Authorization: `Bearer ${token}` } });
      if (!response.ok) return { kind: 'http', status: response.status };
      if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return { kind: 'invalid' };
      let data: unknown;
      try { data = JSON.parse(await response.text()); } catch { return { kind: 'invalid' }; }
      return parseProducts(data, query, role);
    } catch { return { kind: 'unavailable' }; }
    finally { clearTimeout(timeout); }
  };
}

export type ProductsState = { query: Query } & (
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: Extract<ProductsResult, { kind: 'page' | 'product' }>; readAt: string }
);
export class ProductsStore {
  private state: ProductsState = { kind: 'loading', query: { kind: 'catalog', after: null } };
  private listeners = new Set<() => void>();
  private generation = 0;
  private request: (query: Query) => Promise<ProductsResult>;
  constructor(request: (query: Query) => Promise<ProductsResult>) { this.request = request; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(state: ProductsState) { this.state = state; for (const listener of this.listeners) listener(); }
  load = async (query: Query = this.state.query) => {
    const generation = ++this.generation;
    this.set({ kind: 'loading', query }); // Never present a previous page/detail as the result of a new query.
    let result: ProductsResult;
    try { result = await this.request(query); } catch { result = { kind: 'unavailable' }; }
    if (generation !== this.generation) return;
    if (result.kind === 'page' || result.kind === 'product') this.set({ kind: 'ready', query, data: result, readAt: new Date().toLocaleTimeString('es-AR') });
    else {
      const message = result.kind === 'http' && result.status === 403 ? 'No tenés permiso para esta consulta.' :
        result.kind === 'http' && result.status === 404 ? 'El producto no está disponible para tu cuenta.' :
          result.kind === 'discarded' ? 'Volvé a verificar tu sesión.' : 'No se pudo actualizar la consulta. Revisá la conexión y reintentá.';
      this.set({ kind: 'error', query, message });
    }
  };
  dispose = () => { this.generation++; this.listeners.clear(); };
}
