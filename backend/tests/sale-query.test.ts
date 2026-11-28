import assert from 'node:assert/strict';
import test from 'node:test';
import { saleCursor, saleFilter } from '../src/sales/query.ts';

const period = { from: '2026-11-10', through: '2026-11-10' };

test('UT-CON-01: conserva el período sin estado ni cursor', () => {
  assert.deepEqual(saleFilter(period), { ...period, state: null, limit: 100, after: null });
});

for (const [caseId, state] of [
  ['UT-CON-02', 'PENDIENTE'],
  ['UT-CON-03', 'CONFIRMADA'],
  ['UT-CON-04', 'CANCELADA'],
  ['UT-CON-05', 'ANULADA'],
] as const) {
  test(`${caseId}: conserva el estado ${state}`, () => {
    assert.equal(saleFilter({ ...period, state }).state, state);
  });
}

for (const [name, query] of [
  ['UT-CON-06: rechaza la consulta sin fechas', {}],
  ['UT-CON-07: rechaza una fecha de inicio imposible', { ...period, from: '2026-02-30' }],
  ['UT-CON-08: rechaza un período invertido', { ...period, through: '2026-11-09' }],
  ['UT-CON-09: rechaza un estado ajeno a las ventas', { ...period, state: 'APROBADO' }],
  ['UT-CON-10: rechaza un arreglo de estados', { ...period, state: ['PENDIENTE'] }],
  ['UT-CON-11: rechaza un arreglo de fechas', { ...period, from: ['2026-11-10'] }],
  ['UT-CON-12: rechaza el campo adicional responsibleId', { ...period, responsibleId: 'otro' }],
  ['UT-CON-13: rechaza un límite fuera de los tamaños admitidos', { ...period, limit: 1000 }],
] as const) {
  test(name, () => {
    assert.throws(() => saleFilter(query), { code: 'INVALID_INPUT' });
  });
}

const query = { ...period, state: 'CONFIRMADA' };
const id = '00000000-0000-0000-0000-000000000001';
const createdAt = '2026-11-10T03:00:00.000Z';

function validCursor() {
  return saleCursor(saleFilter(query), { id, created_at: new Date(createdAt) });
}

function encodedCursor(date: string, saleId: string, ...extra: string[]) {
  return Buffer.from(JSON.stringify([query.from, query.through, query.state, date, saleId, ...extra])).toString('base64url');
}

test('T68 limita tamaños, liga el cursor al tamaño y conserva el cursor anterior solo para 100', () => {
  for (const limit of ['10','25','50','100']) {
    const filter = saleFilter({ ...query, limit });
    const after = saleCursor(filter, { id, created_at: new Date(createdAt) });
    assert.deepEqual(saleFilter({ ...query, limit, after }).after, { id, createdAt });
    assert.throws(() => saleFilter({ ...query, limit: limit === '10' ? '25' : '10', after }), { code: 'INVALID_INPUT' });
  }
  for (const limit of [10,'','010','1','101','1000',['10'],null]) assert.throws(() => saleFilter({ ...query, limit }), { code: 'INVALID_INPUT' });
  const after = encodedCursor(createdAt,id);
  assert.deepEqual(saleFilter({ ...query, after }).after, { id, createdAt });
  assert.throws(() => saleFilter({ ...query, limit: '10', after }), { code: 'INVALID_INPUT' });
});

test('UT-CUR-01: reconstruye la fecha y el ID del cursor', () => {
  assert.deepEqual(saleFilter({ ...query, after: validCursor() }).after, { id, createdAt });
});

test('UT-CUR-05: rechaza un signo igual añadido al cursor válido', () => {
  const after = validCursor() + '=';
  assert.throws(() => saleFilter({ ...query, after }), { code: 'INVALID_INPUT' });
});

test('UT-CUR-07: rechaza un arreglo con el cursor válido', () => {
  const after = [validCursor()];
  assert.throws(() => saleFilter({ ...query, after }), { code: 'INVALID_INPUT' });
});

for (const [name, after] of [
  ['UT-CUR-02: rechaza un cursor vacío', ''],
  ['UT-CUR-03: rechaza un cursor de 513 caracteres', 'a'.repeat(513)],
  ['UT-CUR-04: rechaza un cursor formado solo por signos igual', '===='],
  ['UT-CUR-06: rechaza el texto null', 'null'],
  ['UT-CUR-08: rechaza una fecha fuera del día local', encodedCursor('2026-11-10T02:59:59.999Z', id)],
  ['UT-CUR-09: rechaza una fecha imposible en el cursor', encodedCursor('2026-02-30T12:00:00.000Z', id)],
  ['UT-CUR-10: rechaza un UUID inválido en el cursor', encodedCursor('2026-11-10T12:00:00.000Z', 'sql')],
  ['UT-CUR-11: rechaza un sexto elemento en el cursor', encodedCursor('2026-11-10T12:00:00.000Z', id, 'extra')],
] as const) {
  test(name, () => {
    assert.throws(() => saleFilter({ ...query, after }), { code: 'INVALID_INPUT' });
  });
}

for (const [name, changed] of [
  ['UT-CUR-12: rechaza reutilizar el cursor con otro estado', { ...query, state: 'PENDIENTE' }],
  ['UT-CUR-13: rechaza reutilizar el cursor con otro período', { ...query, from: '2026-11-09' }],
] as const) {
  test(name, () => {
    const after = validCursor();
    assert.throws(() => saleFilter({ ...changed, after }), { code: 'INVALID_INPUT' });
  });
}
