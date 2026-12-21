import assert from 'node:assert/strict';
import test from 'node:test';
import { exactFields, uuid } from '../src/http/input.ts';
import { formatArs, parseArs } from '../src/shared/money.ts';
import { businessDate, validateDate, validateDateRange } from '../src/shared/dates.ts';

test('UT-ARS-01: suma centavos exactos', () => {
  assert.equal(formatArs(parseArs('0.10') + parseArs('0.20')), '0.30');
});

test('UT-ARS-02: multiplica un importe superior al rango seguro de Number', () => {
  assert.equal(formatArs(parseArs('9007199254740993.99') * 3n), '27021597764222981.97');
});

test('UT-ARS-03: conserva el signo al sumar importes', () => {
  assert.equal(formatArs(parseArs('-1.01') + parseArs('0.02')), '-0.99');
});

test('UT-ARS-04: normaliza el cero negativo', () => {
  assert.equal(formatArs(parseArs('-0')), '0.00');
});

test('UT-ARS-05: completa el segundo decimal', () => {
  assert.equal(formatArs(parseArs('12.5')), '12.50');
});

const invalidArsMessage = 'Importe ARS inválido: se requiere texto decimal con hasta dos decimales.';

for (const [name, value] of [
  ['UT-ARS-06: rechaza un número', 0.1],
  ['UT-ARS-07: rechaza null', null],
  ['UT-ARS-08: rechaza texto vacío', ''],
  ['UT-ARS-09: rechaza espacios alrededor del importe', ' 1 '],
  ['UT-ARS-10: rechaza la coma decimal', '1,50'],
  ['UT-ARS-11: rechaza la notación exponencial', '1e2'],
  ['UT-ARS-12: rechaza el texto NaN', 'NaN'],
  ['UT-ARS-13: rechaza el texto Infinity', 'Infinity'],
  ['UT-ARS-14: rechaza tres decimales', '1.001'],
  ['UT-ARS-15: rechaza el cero inicial', '01'],
  ['UT-ARS-16: rechaza el decimal sin parte entera', '.1'],
] as const) {
  test(name, () => {
    assert.throws(() => parseArs(value), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.strictEqual(Object.getPrototypeOf(error), Error.prototype);
      assert.equal(error.message, invalidArsMessage);
      return true;
    });
  });
}

test('fechas validan calendario y períodos sin depender de la zona del proceso', () => {
  for (const value of ['2024-02-29', '2000-02-29', '2026-11-08']) validateDate(value);
  for (const value of ['2023-02-29', '1900-02-29', '2026-04-31', '2026-13-01', '0000-01-01', '08/11/2026']) {
    assert.throws(() => validateDate(value));
  }
  assert.throws(() => validateDateRange('2026-11-09', '2026-11-08'));
  validateDateRange('2026-11-08', '2026-11-08');
  assert.equal(businessDate(new Date('2026-11-08T02:59:59.999Z')), '2026-11-07');
  assert.equal(businessDate(new Date('2026-11-08T03:00:00.000Z')), '2026-11-08');
  assert.throws(() => businessDate(new Date('invalid')));
});

test('campos propios exactos sin concatenar claves ni ordenar el esquema', () => {
  const keys = Object.freeze(['name', 'id']);
  for (const value of [{ id: 0, name: '' }, { name: '', id: 0, barcode: '000001' }]) {
    assert.equal(exactFields(value, keys, ['barcode']), value);
  }
  for (const value of [null, undefined, 42, 'id', [], [{ id: 0, name: '' }], { id: 0 },
    { id: 0, name: '', extra: true }, { 'id,name': 0 }, Object.create({ id: 0, name: '' })]) {
    assert.throws(() => exactFields(value, keys, ['barcode']), { code: 'INVALID_INPUT' });
  }
});

test('UUID estructural sin normalización ni coerción', () => {
  const id = 'AdCb0987-6543-210F-ABcd-123456789abc';
  assert.equal(uuid(id), id);
  for (const value of [null, [id], {}, ' ' + id, id.slice(1), id + 'g', id.replace('-', '_')]) {
    assert.throws(() => uuid(value), { code: 'INVALID_INPUT' });
  }
});
