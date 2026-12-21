import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductsApi, displayPrice, parseProduct, parseProducts, ProductsStore } from '../src/products.ts';
import type { Product, ProductsResult, Query } from '../src/products.ts';
const product: Product = { id: '00000000-0000-4000-8000-000000000001', code: 'P1', name: 'Producto', description: '', price: '9007199254740993.21', stock: 0, minimumStock: 0, active: true };
const catalog: Query = { kind: 'catalog', after: null };
const page = { products: [product], next: null };

test('la consulta Mobile conserva el contrato ante los campos opcionales de barras del backend', () => {
  for (const barcode of [null, '000Abc']) {
    const extended = { ...product, barcode, barcodeVersion: '9007199254740993' };
    assert.deepEqual(parseProduct(extended), product);
    assert.deepEqual(parseProducts({ product: extended }, { kind: 'detail', id: product.id }, 'CAJERO'), { kind: 'product', product });
    assert.deepEqual(parseProducts({ products: [extended], next: null }, catalog, 'ADMINISTRADOR'), { kind: 'page', ...page });
  }
});
test('precio decimal exacto, stock cero y proyección de campos públicos', () => {
  assert.equal(displayPrice(product.price), 'ARS 9.007.199.254.740.993,21');
  assert.deepEqual(parseProduct({ ...product, secret: 'private' }), product);
  for (const value of [null, {}, { ...product, stock: -1 }, { ...product, stock: 0.5 }, { ...product, minimumStock: 2147483648 },
    { ...product, price: 10 }, { ...product, price: '0.00' }, { ...product, price: '2.123' }, { ...product, active: 'true' }]) assert.equal(parseProduct(value), null);
});
test('páginas acotadas, ordenadas y sin duplicados; cursor avanza dentro del contrato', () => {
  assert.equal(parseProducts(page, catalog, 'CAJERO').kind, 'page');
  assert.deepEqual(parseProducts({ products: [], next: null }, catalog, 'CAJERO'), { kind: 'page', products: [], next: null });
  for (const value of [{ products: [product, product], next: null }, { products: Array(101).fill(product), next: null },
    { products: [], next: product.id }, { products: [product] }, { ...page, next: 'invalid' }]) assert.equal(parseProducts(value, catalog, 'ADMINISTRADOR').kind, 'invalid');
  assert.equal(parseProducts(page, { kind: 'catalog', after: product.id }, 'ADMINISTRADOR').kind, 'invalid');
});
test('defensa de lectura por rol, estado, igualdad con mínimo y detalle solicitado', () => {
  const inactive = { ...page, products: [{ ...product, active: false }] };
  assert.equal(parseProducts(inactive, catalog, 'ADMINISTRADOR').kind, 'page');
  assert.equal(parseProducts(inactive, catalog, 'CAJERO').kind, 'invalid');
  const low: Query = { kind: 'low', after: null };
  assert.equal(parseProducts(page, low, 'ADMINISTRADOR').kind, 'page');
  assert.equal(parseProducts(inactive, low, 'ADMINISTRADOR').kind, 'invalid');
  assert.equal(parseProducts(page, low, 'CAJERO').kind, 'invalid');
  assert.equal(parseProducts({ ...page, products: [{ ...product, stock: 1 }] }, low, 'ADMINISTRADOR').kind, 'invalid');
  assert.equal(parseProducts({ product }, { kind: 'detail', id: product.id }, 'CAJERO').kind, 'product');
  assert.equal(parseProducts({ product }, { kind: 'detail', id: '00000000-0000-4000-8000-000000000002' }, 'CAJERO').kind, 'invalid');
});
test('cliente comercial solo usa GET con Bearer, sin cookies, redirecciones ni caché', async () => {
  const calls: Array<{ url: string; options: RequestInit }> = [];
  const api = createProductsApi('https://sgci.example/api', async (url, options) => {
    calls.push({ url: String(url), options: options! }); return Response.json(String(url).endsWith(product.id) && !String(url).includes('?') ? { product } : { products: [], next: null });
  });
  await api('token', catalog, 'CAJERO');
  await api('token', { kind: 'low', after: product.id }, 'ADMINISTRADOR');
  await api('token', { kind: 'detail', id: product.id }, 'ADMINISTRADOR');
  assert.equal(calls[1]!.url, `https://sgci.example/api/products/low-stock?after=${product.id}`);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET'); assert.equal(options.body, undefined); assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error'); assert.equal(options.cache, undefined);
    assert.equal((options.headers as Record<string, string>)['Cache-Control'], 'no-cache');
    assert.equal((options.headers as Record<string, string>).Authorization, 'Bearer token');
  }
  await api('token', { kind: 'detail', id: '../auth' }, 'CAJERO');
  await api('token', { kind: 'low', after: null }, 'CAJERO'); assert.equal(calls.length, 3);
});
test('401/403/404/503, contrato inválido, HTML, desconexión y timeout no acreditan datos', async () => {
  for (const status of [401, 403, 404, 503]) assert.deepEqual(await createProductsApi('https://api.example', async () => new Response(null, { status }))('token', catalog, 'CAJERO'), { kind: 'http', status });
  for (const response of [new Response('<html>'), Response.json({}), new Response('{bad', { headers: { 'Content-Type': 'application/json' } })]) {
    assert.equal((await createProductsApi('https://api.example', async () => response)('token', catalog, 'CAJERO')).kind, 'invalid');
  }
  assert.equal((await createProductsApi('https://api.example', async () => { throw new Error('private'); })('token', catalog, 'CAJERO')).kind, 'unavailable');
  const timed = createProductsApi('https://api.example', (_url, options) => new Promise((_resolve, reject) => { options!.signal!.addEventListener('abort', () => reject(new Error('timeout'))); }), 5);
  assert.equal((await timed('token', catalog, 'CAJERO')).kind, 'unavailable');
});
test('consulta nueva elimina lectura anterior; error y recuperación nunca conservan stock viejo', async () => {
  let result: ProductsResult = { kind: 'page', ...page };
  const store = new ProductsStore(async () => result);
  await store.load(); assert.equal(store.getSnapshot().kind, 'ready');
  result = { kind: 'unavailable' }; const loading = store.load();
  assert.deepEqual(store.getSnapshot(), { kind: 'loading', query: catalog });
  await loading; assert.equal(store.getSnapshot().kind, 'error'); assert.ok(!JSON.stringify(store.getSnapshot()).includes(product.price));
  result = { kind: 'product', product: { ...product, stock: 8 } }; await store.load({ kind: 'detail', id: product.id });
  const state = store.getSnapshot(); assert.equal(state.kind, 'ready');
  if (state.kind === 'ready' && state.data.kind === 'product') assert.equal(state.data.product.stock, 8); else assert.fail();
});
test('cambio de vista y desmontaje descartan respuestas tardías', async () => {
  const pending: Array<(result: ProductsResult) => void> = [];
  const store = new ProductsStore(() => new Promise(resolve => pending.push(resolve)));
  const first = store.load(); const second = store.load({ kind: 'low', after: null });
  pending[1]!({ kind: 'page', products: [], next: null }); await second;
  pending[0]!({ kind: 'page', ...page }); await first;
  assert.equal(store.getSnapshot().query.kind, 'low'); assert.ok(!JSON.stringify(store.getSnapshot()).includes(product.price));
  const third = store.load(); store.dispose(); pending[2]!({ kind: 'page', ...page }); await third;
  assert.equal(store.getSnapshot().kind, 'loading');
});

test('catálogo y bajo stock recorren 128 coincidencias por consulta, incluidas las posteriores a la fila 100', async () => {
  const products = Array.from({ length: 128 }, (_, i) => ({ ...product, id: product.id.slice(0, -4) + String(i).padStart(4, '0') }));
  const term = 'Café 000001 & %_+';
  const cursor = (offset: number) => '_'.repeat(600) + '-' + offset;
  for (const kind of ['catalog', 'low'] as const) {
    const seen: string[] = [];
    const api = createProductsApi('https://example.invalid/api', async (url, options) => {
      const { pathname, searchParams } = new URL(String(url));
      assert.equal(options?.method, 'GET');
      assert.equal(pathname, kind === 'low' ? '/api/products/low-stock' : '/api/products');
      assert.equal(searchParams.get('q'), term);
      assert.equal(searchParams.get('limit'), '25');
      const offset = seen.length;
      assert.equal(searchParams.get('after'), offset ? cursor(offset) : null);
      return Response.json({ products: products.slice(offset, offset + 25), limit: 25, total: '128', offset: String(offset),
        query: term, next: offset < 125 ? cursor(offset + 25) : null });
    });
    let after: string | null = null;
    for (let i = 0; i < 6; i++) {
      const result: ProductsResult = await api('local', { kind, after, q: ' ' + term + ' ' }, kind === 'low' ? 'ADMINISTRADOR' : 'CAJERO');
      assert.equal(result.kind, 'page');
      assert.equal(result.meta?.total, '128');
      seen.push(...result.products.map(row => row.id));
      after = result.next;
    }
    assert.equal(after, null);
    assert.deepEqual(seen, products.map(row => row.id));
  }
});

test('la tabla rechaza metadatos incompatibles y no envía términos, cursores ni permisos inválidos', async () => {
  const table = { ...page, query: '000001', limit: 25, total: '1', offset: '0' };
  const query = { ...catalog, q: '000001' };
  for (const changes of [{ limit: 100 }, { total: '2' }, { offset: '1' }, { query: '1' }, { total: '01' }, { offset: 0 },
    { next: 'a'.repeat(2049) }, { next: 'a' }, { total: '9223372036854775808' }]) {
    assert.equal(parseProducts({ ...table, ...changes }, query, 'CAJERO').kind, 'invalid');
  }
  let sent = 0;
  const api = createProductsApi('https://example.invalid/api', async () => { sent++; return Response.json(table); });
  for (const changes of [{ q: 'a'.repeat(121) }, { q: 'a\nb' }, { after: '../' }, { after: 'A'.repeat(2049) }]) {
    assert.equal((await api('local', { ...query, ...changes }, 'CAJERO')).kind, 'invalid');
  }
  assert.equal((await api('local', { ...query, kind: 'low' }, 'CAJERO')).kind, 'invalid');
  assert.equal(sent, 0);
});

test('editar durante una consulta invalida la respuesta anterior incluso antes de lanzar la nueva', async () => {
  let resolve!: (value: ProductsResult) => void;
  const store = new ProductsStore(() => new Promise(done => { resolve = done; }));
  const pending = store.load({ ...catalog, q: 'c' });
  store.clear();
  resolve({ kind: 'page', ...page });
  await pending;
  assert.equal(store.getSnapshot().kind, 'idle');
});
