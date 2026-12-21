import assert from 'node:assert/strict';
import test from 'node:test';
import { countInput, parseMovementPage, parseMovementTablePage, parseReview, todayInBuenosAires, validPeriod } from '../src/api/stock.ts';

const id = '00000000-0000-0000-0000-000000000001';
const review = { id, product: { id, code: 'P-1', name: 'Producto' }, responsible: { id, username: 'admin', displayName: 'Administrador' },
  previousStock: 7, expectedStockVersion: '9007199254740993', count: 10, difference: 3, reason: 'Conteo',
  reviewedAt: '2026-11-09T14:00:00.000Z', confirmedAt: null, result: 'REVIEWED', movementId: null };

test('revisión coherente con efecto, confirmación y versión exacta; rechaza éxitos contradictorios', () => {
  assert.deepEqual(parseReview(review), review);
  const adjusted = { ...review, confirmedAt: '2026-11-09T14:01:00.000Z', result: 'ADJUSTED', movementId: id };
  assert.deepEqual(parseReview(adjusted), adjusted);
  const unchanged = { ...adjusted, count: 7, difference: 0, result: 'UNCHANGED', movementId: null };
  assert.deepEqual(parseReview(unchanged), unchanged);
  for (const value of [null, {}, { ...review, expectedStockVersion: 1 }, { ...review, count: 0.5 }, { ...review, difference: 4 },
    { ...review, product: null }, { ...review, responsible: {} }, { ...review, reason: '' }, { ...review, result: 'ADJUSTED' },
    { ...adjusted, movementId: null }, { ...unchanged, movementId: id }, { ...adjusted, confirmedAt: '2026-11-08T00:00:00.000Z' }]) {
    assert.equal(parseReview(value), null);
  }
});
test('historial acotado y ordenado por versión, del producto solicitado y sin duplicados', () => {
  const movement = { id, type: 'AJUSTE', product: review.product, responsible: review.responsible, previousStock: 7,
    stock: 10, difference: 3, stockVersion: '9007199254740993', reason: 'Conteo', occurredAt: review.reviewedAt };
  assert.deepEqual(parseMovementPage({ movements: [movement], next: null }, id), { movements: [movement], next: null });
  const sale = { ...movement, type: 'VENTA', saleId: id, difference: -2, stock: 5 };
  assert.deepEqual(parseMovementPage({ movements: [sale], next: null }, id), { movements: [sale], next: null });
  for (const invalid of [{ ...sale, saleId: undefined }, { ...sale, saleId: 'otro' }, { ...sale, difference: 1, stock: 8 },
    { ...movement, saleId: id }]) assert.equal(parseMovementPage({ movements: [invalid], next: null }, id), null);
  assert.deepEqual(parseMovementPage({ movements: [], next: null }, id), { movements: [], next: null });
  for (const value of [{ movements: [movement], next: '1' }, { movements: [movement, movement], next: null },
    { movements: [{ ...movement, stock: 7 }], next: null }, { movements: [{ ...movement, stockVersion: '0' }], next: null },
    { movements: [{ ...movement, product: { ...movement.product, id: 'otro' } }], next: null },
    { movements: Array(101).fill(movement), next: null }, { movements: [], next: '1' }]) assert.equal(parseMovementPage(value, id), null);
});
test('conteos y períodos válidos, sin redondear y con día de Buenos Aires', () => {
  assert.deepEqual(countInput('0', ' Conteo físico '), { count: 0, reason: 'Conteo físico' });
  assert.equal(countInput('2147483647', 'Límite')?.count, 2147483647);
  for (const count of ['-1', '1.5', '1e2', '', '2147483648']) assert.equal(countInput(count, 'Motivo'), null);
  for (const reason of ['', ' ', 'x'.repeat(1001), 'a\0b']) assert.equal(countInput('1', reason), null);
  assert.ok(validPeriod('2024-02-29', '2024-02-29'));
  for (const [from, through] of [['2023-02-29','2023-03-01'], ['2026-11-10','2026-11-09'], ['0000-01-01','2026-01-01'], ['', '']]) assert.equal(validPeriod(from!, through!), false);
  assert.equal(todayInBuenosAires(new Date('2026-11-09T02:59:59.999Z')), '2026-11-08');
  assert.equal(todayInBuenosAires(new Date('2026-11-09T03:00:00.000Z')), '2026-11-09');
});
test('tabla de movimientos valida metadatos, producto y día local de las filas', () => {
  const movement={id,type:'AJUSTE',product:review.product,responsible:review.responsible,previousStock:7,stock:10,difference:3,
    stockVersion:'9007199254740993',reason:'Conteo',occurredAt:'2026-11-10T02:59:59.999Z'};
  const criteria={q:'conteo',limit:25,after:null,from:'2026-11-09',through:'2026-11-09'};
  const page={movements:[movement],next:null,total:'1',offset:'0',limit:25,query:'conteo'};
  assert.deepEqual(parseMovementTablePage(page,id,criteria),page);
  const early = { ...page, movements: [{ ...movement, occurredAt: '0001-01-02T12:00:00.000Z' }] };
  assert.deepEqual(parseMovementTablePage(early,id,{...criteria,from:'0001-01-02',through:'0001-01-02'}),early);
  for(const occurredAt of ['2026-11-09T02:59:59.999Z','2026-11-10T03:00:00.000Z'])
    assert.equal(parseMovementTablePage({...page,movements:[{...movement,occurredAt}]},id,criteria),null);
  assert.equal(parseMovementTablePage(page,'00000000-0000-0000-0000-000000000002',criteria),null);
  assert.equal(parseMovementTablePage({...page,total:'0'},id,criteria),null);
  assert.equal(parseMovementTablePage(page,id,{...criteria,q:'otro'}),null);
});

test('B1 el cursor global se conserva opaco aunque todas las versiones de stock sean iguales', () => {
  // Cursor e identificadores de la primera página de GET /api/stock/movements
  // en PostgreSQL aislado con 126 productos de una misma venta sintética.
  const criteria = { q: '', limit: 10, after: null, from: '2026-12-01', through: '2026-12-31' };
  const next = 'WzEsWyJnbG9iYWwtc3RvY2siLCIyMDI2LTEyLTAxIiwiMjAyNi0xMi0zMSIsIiIsMTAsbnVsbCxudWxsLCIiXSxbIjIwMjYtMTItMThUMjM6NDU6MjkuMDc4WiIsImVjZmE0Zjc3LTk3ZmItNGYxMS1hYzIyLWI0MmNhMGNkYTI0ZSJdXQ';
  const movements = [
    'ff05025f-c788-4778-93cf-e99b4a7e3d42',
    'fc329b55-a276-43ee-8f08-b1f581b1820b',
    'fa082aac-bd7d-4cbc-8995-1a16b0e0fb49',
    'f5246766-3cbd-462e-8bdb-0d7f77554d2a',
    'f5026db1-410a-4bb5-85a5-596235eb2d1b',
    'f4b2b0ab-e10f-4938-8208-0c4ae0008242',
    'f16c6106-e0cb-468c-a8dd-76eaf10c0e5c',
    'ed9b2aa7-1762-415d-a936-ff8efd08c81b',
    'ed971494-2264-4bbd-89d0-6257d373102a',
    'ecfa4f77-97fb-4f11-ac22-b42ca0cda24e',
  ].map((movementId, index) => ({
    id: movementId, occurredAt: '2026-12-18T23:45:29.078Z', type: 'VENTA', saleId: id,
    product: { id: `10000000-0000-0000-0000-${String(index).padStart(12, '0')}`, code: 'P' + index, name: 'Artículo' },
    previousStock: 3, stock: 2, difference: -1, stockVersion: '1', responsible: review.responsible, reason: 'Venta',
  }));
  const page = { movements, next, total: '126', offset: '0', limit: 10, query: '' };
  assert.deepEqual(parseMovementTablePage(page, null, criteria, true), page);
  for (const invalid of [null, '', next + '=', 'a'.repeat(2049), 1]) {
    assert.equal(parseMovementTablePage({ ...page, next: invalid }, null, criteria, true), null);
  }
  assert.equal(parseMovementTablePage({ ...page, offset: '10' }, null, { ...criteria, after: next }, true), null);
  assert.equal(parseMovementTablePage({ ...page, movements: movements.toReversed() }, null, criteria, true), null);
  const first = movements[0]!;
  const individual = { movements: [first], next: first.stockVersion };
  assert.deepEqual(parseMovementPage(individual, first.product.id), individual);
  assert.equal(parseMovementPage({ ...individual, next }, first.product.id), null);
});
