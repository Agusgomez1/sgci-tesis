import assert from 'node:assert/strict';
import test from 'node:test';
import { formatArs, parseArs } from '../src/shared/money.ts';
import { businessDate, validateDate, validateDateRange } from '../src/shared/dates.ts';

test('ARS conserva centavos, signo y valores mayores que Number.MAX_SAFE_INTEGER', () => {
  assert.equal(formatArs(parseArs('0.10') + parseArs('0.20')), '0.30');
  assert.equal(formatArs(parseArs('9007199254740993.99') * 3n), '27021597764222981.97');
  assert.equal(formatArs(parseArs('-1.01') + parseArs('0.02')), '-0.99');
  assert.equal(formatArs(parseArs('-0')), '0.00');
  assert.equal(formatArs(parseArs('12.5')), '12.50');
  for (const value of [0.1, null, '', ' 1 ', '1,50', '1e2', 'NaN', 'Infinity', '1.001', '01', '.1']) {
    assert.throws(() => parseArs(value));
  }
});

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
