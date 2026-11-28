import assert from 'node:assert/strict';
import test from 'node:test';
import { HttpError } from '../src/http/errors.ts';
import { saleDomain, saleItems } from '../src/sales/service.ts';
import { parseSaleValidation, visibleSaleValidation } from '../src/shared/sale-validation.ts';
import type { SaleValidation } from '../src/shared/sale-validation.ts';

const id = 'abcdef00-0000-0000-0000-000000000001';
const stock: SaleValidation = { phase: 'PREPARE', revisionId: null, observedAt: '2026-11-23T15:00:00.123Z',
  issues: [{ reason: 'INSUFFICIENT_STOCK', productId: id, requested: 5, available: 3 }] };

test('diagnóstico proyecta solo campos conocidos y normaliza fecha, UUID e importes exactos', () => {
  assert.deepEqual(parseSaleValidation({ ...stock, sql: 'privado', issues: [{ ...stock.issues[0], message: 'privado' }] }), stock);
  const parsed = parseSaleValidation({ ...stock, observedAt: '2026-11-23T12:00:00.123456-03:00', issues: [
    { reason: 'PRICE_CHANGED', productId: id.toUpperCase(), previous: '9007199254740993.01', current: '9007199254740993.02' },
  ] });
  assert.equal(parsed?.observedAt, stock.observedAt);
  assert.deepEqual(parsed?.issues, [{ reason: 'PRICE_CHANGED', productId: id, previous: '9007199254740993.01', current: '9007199254740993.02' }]);
});

test('diagnóstico inválido no se convierte en una causa comercial', () => {
  for (const value of [null, {}, { ...stock, phase: { toString: 'x' } }, { ...stock, phase: 'PROVIDER' }, { ...stock, observedAt: 'ayer' }, { ...stock, revisionId: 'otro' },
    { ...stock, issues: [] }, { ...stock, issues: [{ reason: 'SQL_ERROR' }] },
    ...[NaN, Infinity, -1, 0, 0.5, '5', 2147483648].map(requested => ({ ...stock, issues: [{ ...stock.issues[0], requested }] })),
    { ...stock, issues: [{ reason: 'STATE_CHANGED', productId: id }] },
    { ...stock, issues: [{ reason: 'PRICE_CHANGED', productId: id, previous: '1.00', current: '1.001' }] },
    { ...stock, issues: [{ reason: 'PRICE_CHANGED', productId: id, previous: '1.00', current: 2 }] },
  ]) assert.equal(parseSaleValidation(value), undefined);
});

test('Cajero no recibe actividad ni información adicional del producto inactivo', () => {
  const value = { ...stock, issues: [{ reason: 'PRODUCT_INACTIVE', productId: id }, ...stock.issues] };
  assert.deepEqual(visibleSaleValidation(value, false)?.issues, [{ reason: 'PRODUCT_UNAVAILABLE', productId: id }]);
  assert.deepEqual(visibleSaleValidation(value, true)?.issues, value.issues);
});

test('errores SQL conocidos conservan diagnóstico permitido y rechazan mensajes arbitrarios', async () => {
  await assert.rejects(saleDomain(async () => { throw { code: 'P2006', detail: JSON.stringify(stock), message: 'SQL privado' }; }), error => {
    assert.ok(error instanceof HttpError); assert.deepEqual(error.validation, stock); assert.doesNotMatch(error.message, /SQL privado/); return true;
  });
  for (const code of ['P2003', 'P2004']) {
    await assert.rejects(saleDomain(async () => { throw { code, detail: JSON.stringify(stock) }; }), error => {
      assert.ok(error instanceof HttpError); assert.equal(error.validation, undefined); return true;
    });
  }
  for (const detail of ['SQL privado', '{}', JSON.stringify({ ...stock, issues: [{ reason: 'SQL privado' }] })]) {
    await assert.rejects(saleDomain(async () => { throw { code: 'P2006', detail }; }), error => {
      assert.ok(error instanceof HttpError); assert.equal(error.validation, undefined); return true;
    });
  }
});

test('cantidades inválidas identifican todas las filas sin reflejar entradas arbitrarias ni consultar catálogo', () => {
  const other = id.replace(/1$/, '2');
  assert.throws(() => saleItems([{ productId: id, quantity: 'secreto' }, { productId: other, quantity: 0 }]), error => {
    assert.ok(error instanceof HttpError);
    assert.deepEqual(error.validation?.issues, [{ reason: 'INVALID_QUANTITY', productId: id }, { reason: 'INVALID_QUANTITY', productId: other }]);
    assert.doesNotMatch(JSON.stringify(error.validation), /secreto/); return true;
  });
});

test('el diagnóstico conserva más de100 problemas, sin declarar válidas filas omitidas', () => {
  const issues = Array.from({ length: 101 }, (_, n) => ({ reason: 'INSUFFICIENT_STOCK', productId: `abcdef00-0000-0000-0000-${String(n).padStart(12, '0')}`, requested: 1, available: 0 }));
  assert.deepEqual(parseSaleValidation({ ...stock, issues })?.issues, issues);
});
