import assert from 'node:assert/strict';
import test from 'node:test';
import { createSalesApi, displayReadTime, displaySaleDate, parseSaleSummary, parseSales, registrationDay, SalesStore, validFilter } from '../src/sales.ts';
import type { SaleFilter, SaleQuery, SalesResult } from '../src/sales.ts';
import { displayPrice } from '../src/products.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const identity = { id: id(1), username: 'cajero', displayName: 'Nombre histórico' };
const at = '2026-11-11T03:00:00.000Z';
const filter: SaleFilter = { from: '2026-11-11', through: '2026-11-11', state: '' };
const query: SaleQuery = { kind: 'list', filter, after: null };
const detail: SaleQuery = { kind: 'detail', id: id(2), after: null, revisionId: null };
const summary = () => ({ id: id(2), responsible: identity, state: 'PENDIENTE', currency: 'ARS', total: '0.30', createdAt: at,
  reviewedAt: at, revisionId: id(3), fixedAt: null, confirmedAt: null, fiscalObligation: null, invoice: null,
  consolidation: { requiresAdministrator: false, reason: null, blockedAt: null }, payment: null, refund: null, resolution: null,
  actions: { cancel: false, confirm: false, recordRefund: false, cancelRefunded: false } });
const line = () => ({ productId: id(4), code: 'ORIGINAL', name: 'Producto original', description: 'Histórica', quantity: 3, unitPrice: '0.10', subtotal: '0.30' });
const sale = () => ({ ...summary(), items: [line()], itemCount: 1, next: null });
const paid = () => ({ ...summary(), fixedAt: at, payment: { id: id(5), method: 'EFECTIVO', state: 'APROBADO', amount: '0.30', currency: 'ARS',
  createdAt: at, receivedAt: at, responsible: identity } });
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };

test('período de registro inclusivo, calendario real y horario de Buenos Aires', () => {
  assert.equal(validFilter(filter), true);
  assert.equal(validFilter({ ...filter, from: '2024-02-29' }), true);
  for (const changes of [{ from: '2026-02-29' }, { through: '2026-11-10' }, { from: '' }, { through: '11/11/2026' }, { from: '0000-01-01' }]) {
    assert.equal(validFilter({ ...filter, ...changes }), false);
  }
  assert.equal(registrationDay(new Date('2026-11-11T02:59:59.999Z')), '2026-11-10');
  assert.equal(registrationDay(new Date(at)), '2026-11-11');
  assert.match(displaySaleDate(at), /11\/11\/26/); assert.match(displaySaleDate(at), /00:00/);
  assert.equal(displayReadTime(new Date('2026-11-12T01:45:57.000Z')), '22:45:57');
});
test('consulta ajena conserva responsable y precio histórico exacto sin convertir ARS a Number', () => {
  const value = sale(); value.total = '27021597764222979.03'; value.items = [{ ...line(), unitPrice: '9007199254740993.01', subtotal: value.total }];
  const parsed = parseSales({ sale: value }, detail); assert.equal(parsed.kind, 'sale');
  if (parsed.kind === 'sale') {
    assert.equal(parsed.sale.responsible.displayName, identity.displayName);
    assert.equal(parsed.sale.items[0]!.name, 'Producto original');
    assert.equal(displayPrice(parsed.sale.total), 'ARS 27.021.597.764.222.979,03');
  }
  assert.deepEqual(parseSales({ sales: [summary()], next: null }, query), { kind: 'page', sales: [summary()], next: null });
});
test('pago aprobado pendiente, confirmación fiscal pendiente y cancelación se conservan como hechos distintos', () => {
  const blocked = { ...paid(), consolidation: { requiresAdministrator: true, reason: 'INSUFFICIENT_STOCK', blockedAt: at } };
  const confirmed = { ...paid(), state: 'CONFIRMADA', confirmedAt: at, fiscalObligation: 'PENDIENTE' };
  const cancelled = { ...summary(), state: 'CANCELADA', resolution: { kind: 'CANCELACION', at, responsible: identity,
    previousBlocker: null, previousBlockedAt: null, refundId: null, noCashReceived: true } };
  const resolved = { ...confirmed, resolution: { kind: 'CONFIRMACION', at, responsible: { ...identity, id: id(6), username: 'admin' },
    previousBlocker: 'PRODUCT_INACTIVE', previousBlockedAt: at, refundId: null, noCashReceived: false } };
  for (const value of [summary(), paid(), blocked, confirmed, cancelled, resolved]) assert.ok(parseSaleSummary(value));
  for (const value of [{ ...summary(), confirmedAt: at }, { ...summary(), fiscalObligation: 'PENDIENTE' },
    { ...confirmed, payment: null }, { ...confirmed, fiscalObligation: null }, { ...cancelled, confirmedAt: at },
    { ...paid(), payment: { ...paid().payment, amount: '0.31' } }, { ...summary(), invoice: { state: 'AUTORIZADO' } },
    { ...summary(), actions: { cancel: true, confirm: false } }, { ...blocked, consolidation: { ...blocked.consolidation, blockedAt: null } }]) {
    assert.equal(parseSaleSummary(value), null);
  }
});
test('contratos inválidos, fechas falsas y estados desconocidos no acreditan una lectura', () => {
  for (const value of [null, {}, { ...summary(), total: 0.3 }, { ...summary(), state: 'DESCONOCIDA' },
    { ...summary(), createdAt: '2026-02-30T03:00:00.000Z' }, { ...summary(), resolution: {} }, { ...summary(), payment: {} }]) {
    assert.equal(parseSaleSummary(value), null);
  }
  for (const value of [{ sale: { ...sale(), id: id(9) } }, { sale: { ...sale(), items: [{ ...line(), subtotal: '0.31' }] } },
    { sale: { ...sale(), items: [{ ...line(), quantity: 0 }] } }, { sale: { ...sale(), total: '0.31' } }]) {
    assert.deepEqual(parseSales(value, detail), { kind: 'invalid' });
  }
});
test('listado acotado y ordenado conserva filtros, rechaza duplicados y distingue vacío', () => {
  assert.deepEqual(parseSales({ sales: [], next: null }, query), { kind: 'page', sales: [], next: null });
  const rows = [summary(), { ...summary(), id: id(1) }];
  assert.equal(parseSales({ sales: rows, next: 'Y3Vyc29y' }, query).kind, 'page');
  for (const sales of [[...rows].reverse(), [summary(), summary()], Array(101).fill(summary()),
    [{ ...summary(), createdAt: '2026-11-11T02:59:59.999Z' }]]) assert.equal(parseSales({ sales, next: null }, query).kind, 'invalid');
  assert.equal(parseSales({ sales: rows, next: 'x'.repeat(513) }, query).kind, 'invalid');
  assert.equal(parseSales({ sales: [], next: 'abc' }, query).kind, 'invalid');
  assert.equal(parseSales({ sales: rows, next: null }, { ...query, filter: { ...filter, state: 'CONFIRMADA' } }).kind, 'invalid');
});
test('renglones paginados conservan revisión, no repiten el cursor y no limitan la venta a 100 ítems', () => {
  const value = { ...sale(), itemCount: 101, total: '10.10', items: Array.from({ length: 100 }, (_, n) => ({ ...line(), productId: id(n + 10), quantity: 1, subtotal: '0.10' })), next: id(109) };
  assert.equal(parseSales({ sale: value }, detail).kind, 'sale');
  const next: SaleQuery = { ...detail, after: value.next, revisionId: value.revisionId };
  const last = { ...value, items: [{ ...line(), productId: id(110), quantity: 1, subtotal: '0.10' }], next: null };
  assert.equal(parseSales({ sale: last }, next).kind, 'sale');
  assert.equal(parseSales({ sale: { ...last, revisionId: id(9) } }, next).kind, 'invalid');
  assert.equal(parseSales({ sale: { ...last, items: [{ ...last.items[0]!, productId: id(109) }] } }, next).kind, 'invalid');
});
test('API Mobile usa solo GET, Bearer privado y filtros codificados, sin cookies ni reenvíos', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const api = createSalesApi('https://sgci.example.invalid/api', async (url, init) => {
    calls.push({ url: String(url), ...(init ? { init } : {}) }); return response({ sales: [], next: null });
  });
  assert.equal((await api('private-token', query)).kind, 'page');
  assert.equal(calls[0]!.url, 'https://sgci.example.invalid/api/sales?from=2026-11-11&through=2026-11-11');
  assert.equal(calls[0]!.init!.method, 'GET'); assert.equal(calls[0]!.init!.credentials, 'omit'); assert.equal(calls[0]!.init!.body, undefined);
  assert.equal(calls[0]!.init!.cache, undefined); assert.equal(new Headers(calls[0]!.init!.headers).get('Authorization'), 'Bearer private-token');
  assert.equal(new Headers(calls[0]!.init!.headers).get('Cache-Control'), 'no-cache');
  assert.equal((await api('private-token', { ...query, after: 'invalid cursor' })).kind, 'invalid');
  assert.equal((await api('private-token', { ...detail, after: id(4), revisionId: null })).kind, 'invalid');
  assert.equal(calls.length, 1);
});
test('HTTP, contrato inválido, desconexión y timeout se distinguen de resultados vacíos', async () => {
  for (const status of [400, 401, 403, 404, 409, 500, 503]) {
    const api = createSalesApi('https://example.invalid/api', async () => new Response('{}', { status }));
    assert.deepEqual(await api('token', query), { kind: 'http', status });
  }
  for (const result of [new Response('no-json', { headers: { 'Content-Type': 'application/json' } }), new Response('{}'), response({ sales: 'invalid' })]) {
    assert.deepEqual(await createSalesApi('https://example.invalid/api', async () => result)('token', query), { kind: 'invalid' });
  }
  assert.deepEqual(await createSalesApi('https://example.invalid/api', async () => { throw new Error('offline'); })('token', query), { kind: 'unavailable' });
  const timeout = createSalesApi('https://example.invalid/api', async (_url, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new Error('timeout')));
  }), 5);
  assert.deepEqual(await timeout('token', query), { kind: 'unavailable' });
});
test('nueva consulta y fallo retiran los datos anteriores; actualización reinicia la página', async () => {
  const next = deferred<SalesResult>(); const queries: SaleQuery[] = [];
  const store = new SalesStore(async q => { queries.push(q); return queries.length === 1 ? { kind: 'page', sales: [], next: 'abc' } : next.promise; }, filter);
  await store.load({ ...query, after: 'abc' }); assert.equal(store.getSnapshot().kind, 'ready');
  const loading = store.refresh(); assert.equal(store.getSnapshot().kind, 'loading'); assert.equal('data' in store.getSnapshot(), false);
  assert.deepEqual(queries[1], query); next.resolve({ kind: 'http', status: 503 }); await loading;
  assert.equal(store.getSnapshot().kind, 'error'); assert.equal('data' in store.getSnapshot(), false); store.dispose();
});
test('respuestas tardías de otra consulta o de una pantalla cerrada se descartan', async () => {
  const first = deferred<SalesResult>(); const second = deferred<SalesResult>(); let calls = 0;
  const store = new SalesStore(() => ++calls === 1 ? first.promise : second.promise, filter);
  const pending = store.load(); const latest = store.load(detail);
  second.resolve({ kind: 'http', status: 404 }); await latest; const observed = store.getSnapshot();
  first.resolve({ kind: 'page', sales: [], next: null }); await pending; assert.equal(store.getSnapshot(), observed);
  const delayed = deferred<SalesResult>(); const disposed = new SalesStore(() => delayed.promise, filter);
  let changes = 0; disposed.subscribe(() => changes++); const read = disposed.load(); disposed.dispose();
  delayed.resolve({ kind: 'page', sales: [], next: null }); await read;
  assert.equal(changes, 1); assert.equal(disposed.getSnapshot().kind, 'loading');
});
test('revisión reemplazada exige leer de nuevo sin cursor ni revisión anterior', async () => {
  const queries: SaleQuery[] = [];
  const store = new SalesStore(async q => { queries.push(q); return { kind: 'http', status: 409 }; }, filter);
  await store.load({ ...detail, after: id(4), revisionId: id(3) });
  const error = store.getSnapshot(); assert.equal(error.kind, 'error');
  if (error.kind === 'error') assert.match(error.message, /primera página/);
  await store.refresh(); assert.deepEqual(queries[1], detail); store.dispose();
});

test('cierre por devolución se puede consultar con pago aprobado sin habilitar escritura ni inventar ausencia de cobro', () => {
  const value = paid(); const refund = { id: id(8), paymentId: value.payment.id, method: 'EFECTIVO', amount: value.total,
    currency: 'ARS', refundedOn: '2026-11-11', reason: 'Devuelto', registeredAt: at, returned: true, responsible: identity,
    receiptReference: null, missingReceiptReason: null };
  const closed = { ...value, state: 'CANCELADA', refund, resolution: { kind: 'CANCELACION', at, responsible: identity,
    previousBlocker: 'INSUFFICIENT_STOCK', previousBlockedAt: at, noCashReceived: false, refundId: refund.id } };
  assert.ok(parseSaleSummary(closed));
  assert.equal(parseSales({ sales: [closed], next: null }, query).kind, 'page');
  assert.equal(parseSales({ sale: { ...closed, items: [line()], itemCount: 1, next: null } }, detail).kind, 'sale');
  for (const bad of [{ ...closed, refund: null }, { ...closed, refund: { ...refund, amount: '0.31' } },
    { ...closed, resolution: { ...closed.resolution, refundId: null } }, { ...closed, resolution: { ...closed.resolution, noCashReceived: true } },
    { ...closed, actions: { ...closed.actions, cancelRefunded: true } }, { ...closed, actions: { ...closed.actions, recordRefund: true } }]) {
    assert.equal(parseSaleSummary(bad), null);
  }
});


test('T68 listado enriquecido mantiene lectura Mobile y tamaño anterior de 100', () => {
  const sale = { ...summary(), productSummary: { itemCount: 1, items: [{ productId: id(4), name: 'Histórico', quantity: 3 }] } };
  const page = parseSales({ sales: [sale], next: null, total: '1', offset: '0', limit: 100 }, query);
  assert.equal(page.kind, 'page');
  if (page.kind === 'page') { assert.equal(page.sales[0]?.id, sale.id); assert.equal(page.sales[0]?.total, sale.total); }
});
