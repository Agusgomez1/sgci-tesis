import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import type { Principal } from '../src/auth/identity.ts';
import { barcodeValue, barcodeVersion } from '../src/products/barcode.ts';
import { ProductService } from '../src/products/service.ts';

test('código de barras es texto ASCII exacto de 1 a 64 caracteres', () => {
  for (const value of ['0', '00001', 'Abc', 'abc', 'A._-9', 'x'.repeat(64)]) assert.equal(barcodeValue(value), value);
  for (const value of [null, undefined, 1, {}, [], '', 'x'.repeat(65), ' A', 'A ', 'A B', 'é', 'Ａ', 'a\n', 'a\r', 'a\t', 'a\0', '😀']) {
    assert.throws(() => barcodeValue(value), { code: 'INVALID_INPUT' });
  }
});

test('versión es bigint decimal textual sin conversión a number', () => {
  for (const value of ['0', '1', '9007199254740993', '9223372036854775807']) assert.equal(barcodeVersion(value), value);
  for (const value of [null, undefined, 0, -1, '', '00', '01', '-1', '1.0', '1e2', ' 1', '1\n', '9223372036854775808']) {
    assert.throws(() => barcodeVersion(value), { code: 'INVALID_INPUT' });
  }
});

test('lookup no elige una coincidencia ambigua y rechaza Mobile antes de consultar', async () => {
  const principal: Principal = { userId: 'actor', username: 'actor', displayName: 'Actor', role: 'CAJERO', channel: 'WEB', expiresAt: new Date() };
  let queries = 0;
  // Fault injection: uniqueness in PostgreSQL prevents this result in normal operation.
  const pool = { query: async () => { queries++; return { rows: [{ active: true }, { active: false }] }; } } as unknown as Pool;
  const service = new ProductService(pool);
  await assert.rejects(service.lookupBarcode(principal, '001'), { code: 'PRODUCT_BARCODE_AMBIGUOUS' });
  assert.equal(queries, 1);
  for (const role of ['ADMINISTRADOR', 'CAJERO'] as const) {
    await assert.rejects(service.lookupBarcode({ ...principal, role, channel: 'MOBILE' }, '001'), { code: 'FORBIDDEN' });
  }
  assert.equal(queries, 1);
});
