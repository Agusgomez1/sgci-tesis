import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCashierPage } from '../src/api/cashiers.ts';

test('listado valida contrato y copia solo datos públicos', () => {
  const cashier = { id: '00000000-0000-0000-0000-000000000001', username: 'caja.uno', displayName: 'Caja', active: true };
  assert.deepEqual(parseCashierPage({ cashiers: [{ ...cashier, password_hash: 'privado' }], next: null }), { cashiers: [cashier], next: null });
  for (const page of [null, {}, { cashiers: [], next: 'cualquier-url' }, { cashiers: [{ ...cashier, active: 'true' }], next: null },
    { cashiers: Array.from({ length: 101 }, () => cashier), next: null }]) assert.equal(parseCashierPage(page), null);
});
