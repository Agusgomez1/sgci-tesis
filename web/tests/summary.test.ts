import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSummary } from '../src/api/summary.ts';
import { displayPrice } from '../src/api/products.ts';

const period = { from: '2024-02-29', through: '2024-03-01' };
const summary = { ...period, timeZone: 'America/Argentina/Buenos_Aires', currency: 'ARS',
  salesCount: '9007199254740993', salesTotal: '9007199254740993.30', expensesTotal: '9007199254740993.31', difference: '-0.01' };
test('resumen conserva cantidad e importes exactos y diferencia negativa al presentarlos', () => {
  assert.deepEqual(parseSummary(summary, period), summary);
  assert.equal(displayPrice(summary.salesTotal), 'ARS 9.007.199.254.740.993,30');
  assert.equal(displayPrice(summary.difference), 'ARS -0,01');
});
test('resumen rechaza respuestas incompletas, números inexactos y otro período o zona', () => {
  for (const value of [null, {}, [], { ...summary, from: '2024-02-28' }, { ...summary, through: '2024-03-02' },
    { ...summary, timeZone: 'UTC' }, { ...summary, currency: 'USD' }, { ...summary, salesCount: 1 },
    { ...summary, salesCount: '-1' }, { ...summary, salesCount: '1.0' }, { ...summary, salesTotal: 1.23 },
    { ...summary, salesTotal: '-1.00' }, { ...summary, expensesTotal: '1.001' },
    { ...summary, difference: '-0.00' }, { ...summary, difference: null }, { ...summary, difference: '1e10' }]) {
    assert.equal(parseSummary(value, period), null);
  }
  assert.equal(parseSummary({ ...summary, from: '2023-02-29' }, { ...period, from: '2023-02-29' }), null);
});
test('resumen sin operaciones conserva ceros válidos, distintos de un error', () => {
  const zero = { ...summary, salesCount: '0', salesTotal: '0.00', expensesTotal: '0.00', difference: '0.00' };
  assert.deepEqual(parseSummary(zero, period), zero); assert.equal(displayPrice(zero.difference), 'ARS 0,00');
});
