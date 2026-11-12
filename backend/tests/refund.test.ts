import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import type { Principal } from '../src/auth/identity.ts';
import { RefundService, refundInput } from '../src/sales/refund.ts';

const id = 'abcdef00-0000-0000-0000-000000000001';
const valid = { paymentId: id, amount: '9007199254740993.99', refundedOn: '2024-02-29', reason: 'Devolución total',
  returned: true, receiptReference: null, missingReceiptReason: null };

test('devolución exige declaración literal, datos completos, fecha real e importe decimal exacto', () => {
  assert.equal(refundInput(valid).amount, valid.amount);
  assert.equal(refundInput({ ...valid, amount: '0.1' }).amount, '0.10');
  for (const key of Object.keys(valid)) {
    const missing: Record<string, unknown> = { ...valid }; delete missing[key];
    assert.throws(() => refundInput(missing), { code: 'INVALID_INPUT' });
  }
  for (const body of [null, {}, { ...valid, returned: false }, { ...valid, returned: 'true' },
    { ...valid, responsibleId: id }, { ...valid, method: 'EFECTIVO' }, { ...valid, receiptReference: '123', missingReceiptReason: 'No existe' },
    ...['', ' ', 'a'.repeat(501), 'motivo\nextra'].map(reason => ({ ...valid, reason })),
    ...[0, 0.1, '-1', '0', '0.001', 'NaN', '1e2', '9'.repeat(101)].map(amount => ({ ...valid, amount })),
    ...['2023-02-29', '2026-13-01', '0000-01-01', '2026-11-12T00:00:00Z'].map(refundedOn => ({ ...valid, refundedOn }))]) {
    assert.throws(() => refundInput(body), { code: 'INVALID_INPUT' });
  }
});

test('solo Administrador Web puede registrar; rol/canal inválidos no llegan a persistencia', async () => {
  const pool = { query() { throw new Error('No debe acceder a SQL'); } } as unknown as Pool;
  const service = new RefundService(pool);
  const principal: Principal = { userId: id, username: 'admin', displayName: 'Admin', role: 'ADMINISTRADOR', channel: 'WEB', expiresAt: new Date() };
  for (const denied of [{ ...principal, role: 'CAJERO' as const }, { ...principal, channel: 'MOBILE' as const }]) {
    await assert.rejects(service.record(denied, id, valid), { code: 'FORBIDDEN' });
  }
});
