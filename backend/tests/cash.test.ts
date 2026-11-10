import assert from 'node:assert/strict';
import test from 'node:test';
import { cashReceipt } from '../src/sales/cash.ts';

test('el efectivo exige declaración literal y referencia del único pago, sin importes ni identidades del cliente', () => {
  const id = '00000000-0000-0000-0000-000000000001';
  assert.equal(cashReceipt({ paymentId: id, received: true }), id);
  for (const body of [null, {}, { paymentId: id }, { paymentId: id, received: false }, { paymentId: id, received: 'true' },
    { paymentId: 'otro', received: true }, { paymentId: id, received: true, amount: '1.00' },
    { paymentId: id, received: true, responsibleId: id }]) assert.throws(() => cashReceipt(body), { code: 'INVALID_INPUT' });
});
