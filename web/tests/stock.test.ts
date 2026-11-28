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
