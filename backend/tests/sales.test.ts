import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import type { Principal } from '../src/auth/identity.ts';
import { fixSaleForCollection, saleItems } from '../src/sales/service.ts';

const id = 'abcdef00-0000-0000-0000-000000000001';
test('cantidades acumuladas por identidad, sin aceptar dinero, responsables ni fracciones del cliente', () => {
  assert.deepEqual(saleItems([{ productId: id, quantity: 2 }, { productId: id.toUpperCase(), quantity: 3 }]), [{ productId: id, quantity: 5 }]);
  for (const value of [null, [], {}, [{ productId: id, quantity: 1, price: '1.00' }], [{ productId: 'otro', quantity: 1 }],
    ...[0, -1, 0.5, '1', NaN, Infinity, 2147483648].map(quantity => [{ productId: id, quantity }]),
    [{ productId: id, quantity: 2147483647 }, { productId: id, quantity: 1 }]]) assert.throws(() => saleItems(value), { code: 'INVALID_INPUT' });
});
test('la fijación interna exige Web y aceptación explícita de una revisión identificada antes de acceder a SQL', async () => {
  const client = { query() { throw new Error('No debe acceder a SQL'); } } as unknown as PoolClient;
  const principal: Principal = { userId: id, username: 'admin', displayName: 'Admin', role: 'ADMINISTRADOR', channel: 'WEB', expiresAt: new Date() };
  for (const body of [{ revisionId: id }, { revisionId: id, accepted: false }, { revisionId: 'otro', accepted: true },
    { revisionId: id, accepted: true, total: '0.01' }]) await assert.rejects(fixSaleForCollection(client, principal, id, body), { code: 'INVALID_INPUT' });
  await assert.rejects(fixSaleForCollection(client, { ...principal, channel: 'MOBILE' }, id, { revisionId: id, accepted: true }), { code: 'FORBIDDEN' });
});
