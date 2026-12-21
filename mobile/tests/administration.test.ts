import assert from 'node:assert/strict';
import test from 'node:test';
import { AdministrationStore, createAdministrationApi, parseAdministration, parseExpense, parseSummary, validPeriod } from '../src/administration.ts';
import type { AdminQuery, AdminResult } from '../src/administration.ts';
import { displayPrice } from '../src/products.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const period = { from: '2026-11-01', through: '2026-11-14' };
const query: AdminQuery = { kind: 'expenses', filter: { ...period, state: '' }, after: null };
const identity = { id: id(1), username: 'admin', displayName: 'Nombre histórico' };
const expense = () => ({ id: id(2), spentOn: period.through, concept: 'Insumos', amount: '0.10', currency: 'ARS', state: 'VIGENTE',
  registeredAt: '2026-11-14T03:00:00.000Z', responsible: identity, void: null });
const summary = () => ({ ...period, timeZone: 'America/Argentina/Buenos_Aires', currency: 'ARS', salesCount: '1', salesTotal: '0.10', expensesTotal: '0.30', difference: '-0.20' });
const response = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const deferred = () => { let resolve!: (result: AdminResult) => void; const promise = new Promise<AdminResult>(done => { resolve = done; }); return { promise, resolve }; };

test('B2 detalle de gasto compatible con respuestas históricas y observaciones opcionales', () => {
  const detail = (observations:unknown) => parseAdministration({expense:{...expense(),observations}},{kind:'expense',id:id(2)});
  for (const notes of [undefined,null,'a','💡'.repeat(500)]) {
    const result=detail(notes);
    assert.equal(result.kind,'expense');
    if (result.kind==='expense') assert.equal(result.expense.observations,notes);
  }
  for (const invalid of [true,'x'.repeat(501),'\u0001']) assert.equal(detail(invalid).kind,'invalid');
});

test('gasto vigente y baja conservan datos e identidades históricos, importes exactos y fechas reales', () => {
  const original = { ...expense(), amount: '9007199254740993.01' };
  assert.equal(displayPrice(parseExpense(original)!.amount), 'ARS 9.007.199.254.740.993,01');
  const voided = { ...original, state: 'BAJA', void: { registeredAt: '2026-11-14T03:01:00.000Z', responsible: { ...identity, id: id(3) } } };
  assert.deepEqual(parseExpense(voided), voided);
  for (const changes of [{ amount: 0.1 }, { amount: '0.00' }, { amount: '-0.10' }, { amount: '1.234' }, { spentOn: '2026-02-30' },
    { state: 'BAJA' }, { currency: 'USD' }, { responsible: null }, { registeredAt: '2026-02-30T03:00:00.000Z' }]) assert.equal(parseExpense({ ...original, ...changes }), null);
  assert.equal(parseExpense({ ...original, void: voided.void }), null);
  assert.equal(parseExpense({ ...voided, void: { ...voided.void, registeredAt: '2026-11-13T03:00:00.000Z' } }), null);
});
test('gastos paginados conservan filtros y detalle solicitado; vacío, duplicados y cursor inválido se distinguen', () => {
  assert.deepEqual(parseAdministration({ expenses: [], next: null }, query), { kind: 'expenses', expenses: [], next: null });
  assert.equal(parseAdministration({ expenses: [expense()], next: 'YWJj' }, query).kind, 'expenses');
  for (const page of [{ expenses: [], next: 'YWJj' }, { expenses: [expense(), expense()], next: null },
    { expenses: Array.from({ length: 101 }, (_, n) => ({ ...expense(), id: id(n + 10) })), next: null },
    { expenses: [expense()], next: '../escape' }, { expenses: [{ ...expense(), spentOn: '2026-10-31' }], next: null }]) assert.equal(parseAdministration(page, query).kind, 'invalid');
  assert.equal(parseAdministration({ expenses: [expense()], next: null }, { ...query, filter: { ...period, state: 'BAJA' } }).kind, 'invalid');
  assert.equal(parseAdministration({ expense: expense() }, { kind: 'expense', id: id(3) }).kind, 'invalid');
});
test('resumen valida período, moneda y zona; conserva ceros, negativos y valores superiores al entero seguro', () => {
  assert.deepEqual(parseSummary(summary(), period), summary()); assert.equal(displayPrice(summary().difference), 'ARS -0,20');
  assert.equal(parseSummary({ ...summary(), salesCount: '9007199254740993', salesTotal: '9007199254740993.01' }, period)?.salesTotal, '9007199254740993.01');
  assert.equal(parseSummary({ ...summary(), salesCount: '0', salesTotal: '0.00', expensesTotal: '0.00', difference: '0.00' }, period)?.difference, '0.00');
  for (const changes of [{ salesCount: 1 }, { salesCount: '-1' }, { salesTotal: 0.1 }, { expensesTotal: '-0.10' }, { difference: '-0.00' },
    { difference: '1.234' }, { currency: 'USD' }, { timeZone: 'UTC' }, { through: '2026-11-15' }]) assert.equal(parseSummary({ ...summary(), ...changes }, period), null);
  for (const p of [{ from: '2026-02-29', through: period.through }, { from: period.through, through: period.from }, { ...period, from: '0000-01-01' }]) assert.equal(validPeriod(p), false);
});
test('consulta administrativa solo GET con Bearer privado y filtros codificados; no cookies ni escrituras', async () => {
  const urls: string[] = [];
  const api = createAdministrationApi('https://example.invalid/api', async (url, options) => {
    urls.push(String(url)); assert.equal(options?.method, 'GET'); assert.equal(options?.credentials, 'omit'); assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer test'); assert.equal(new Headers(options?.headers).get('Cache-Control'), 'no-cache');
    assert.equal(options?.body, undefined);
    return response(String(url).includes('/summary') ? { summary: summary() } : String(url).includes('/expenses/') ? { expense: expense() } : { expenses: [], next: null });
  });
  assert.equal((await api('test', { ...query, filter: { ...period, state: 'BAJA' }, after: 'YWJj' })).kind, 'expenses');
  assert.equal((await api('test', { kind: 'expense', id: id(2) })).kind, 'expense');
  assert.equal((await api('test', { kind: 'summary', period })).kind, 'summary');
  assert.match(urls[0]!, /from=2026-11-01&through=2026-11-14&state=BAJA&after=YWJj$/);
  assert.equal((await api('test', { ...query, after: '../escape' })).kind, 'invalid'); assert.equal(urls.length, 3);
});
test('401/403/404/503, JSON inválido, desconexión y timeout nunca se presentan como resultado vacío', async () => {
  for (const status of [401, 403, 404, 503]) assert.deepEqual(await createAdministrationApi('', async () => new Response('', { status }))('test', query), { kind: 'http', status });
  for (const result of [new Response('<html>'), new Response('{invalid', { headers: { 'Content-Type': 'application/json' } }), response({})]) {
    assert.equal((await createAdministrationApi('', async () => result)('test', query)).kind, 'invalid');
  }
  assert.equal((await createAdministrationApi('', async () => { throw new Error('offline'); })('test', query)).kind, 'unavailable');
  assert.equal((await createAdministrationApi('', (_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
  }), 5)('test', query)).kind, 'unavailable');
});
test('nueva lectura retira datos previos; error no conserva totales y actualizar reinicia la paginación', async () => {
  const pending = deferred(); let calls = 0;
  const store = new AdministrationStore(async q => { calls++; if (calls === 1) return { kind: 'expenses', expenses: [parseExpense(expense())!], next: 'YWJj' };
    assert.equal(q.kind === 'expenses' && q.after, null); return pending.promise; }, { ...query, after: 'YWJj' });
  await store.load(); assert.equal(store.getSnapshot().kind, 'ready');
  const reading = store.refresh(); assert.equal(store.getSnapshot().kind, 'loading'); assert.equal('data' in store.getSnapshot(), false);
  pending.resolve({ kind: 'unavailable' }); await reading; assert.equal(store.getSnapshot().kind, 'error'); assert.equal('data' in store.getSnapshot(), false);
});
test('edición de filtros, otra consulta y desmontaje descartan respuestas tardías', async () => {
  const pending = deferred(); const store = new AdministrationStore(() => pending.promise, query);
  const reading = store.load(); store.clear(); pending.resolve({ kind: 'expenses', expenses: [], next: null }); await reading;
  assert.equal(store.getSnapshot().kind, 'idle');
  const older = deferred(); let calls = 0;
  const second = new AdministrationStore(() => ++calls === 1 ? older.promise : Promise.resolve({ kind: 'summary', summary: parseSummary(summary(), period)! }), query);
  const old = second.load(); await second.load({ kind: 'summary', period }); older.resolve({ kind: 'expenses', expenses: [], next: null }); await old;
  assert.equal(second.getSnapshot().query.kind, 'summary');
  const last = deferred(); const closed = new AdministrationStore(() => last.promise, query);
  const closing = closed.load(); closed.dispose(); last.resolve({ kind: 'expenses', expenses: [], next: null }); await closing; assert.equal(closed.getSnapshot().kind, 'loading');
});

test('gastos combina criterio, rango, estado y cursor de tabla sin confundirlo con el cursor corto', async () => {
  const q = 'Histórico %_+';
  const after = 'a'.repeat(2048);
  const table = { query: q, limit: 25, total: '101', offset: '100', expenses: [expense()], next: null };
  const client = createAdministrationApi('https://example.invalid/api', async (url, init) => {
    assert.equal(init?.method, 'GET');
    assert.deepEqual(Object.fromEntries(new URL(String(url)).searchParams), { ...period, q, state: 'VIGENTE', limit: '25', after });
    return response(table);
  });
  const request = { kind: 'expenses', after, q, filter: { ...period, state: 'VIGENTE' } } as const;
  const result = await client('local', request);
  assert.equal(result.kind, 'expenses');
  assert.equal(result.meta?.offset, '100');
  assert.equal((await client('local', { ...request, after: after + 'a' })).kind, 'invalid');
  assert.equal(parseAdministration(table, { ...request, filter: { ...period, state: 'BAJA' } }).kind, 'invalid');
  assert.equal(parseAdministration(table, { ...request, q: '' }).kind, 'invalid');
  const late = deferred();
  const store = new AdministrationStore(() => late.promise, request);
  const pending = store.load();
  store.clear();
  late.resolve(result);
  await pending;
  assert.equal(store.getSnapshot().kind, 'idle');
});
