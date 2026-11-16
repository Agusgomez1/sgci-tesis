import assert from 'node:assert/strict';
import test from 'node:test';
import { saleCursor, saleFilter } from '../src/sales/query.ts';

test('consulta por registro: fechas reales inclusivas, estados y campos estrictos', () => {
  const valid = { from: '2026-11-10', through: '2026-11-10' };
  assert.deepEqual(saleFilter(valid), { ...valid, state: null, after: null });
  for (const state of ['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA']) assert.equal(saleFilter({ ...valid, state }).state, state);
  for (const query of [{}, { ...valid, from: '2026-02-30' }, { ...valid, through: '2026-11-09' },
    { ...valid, state: 'APROBADO' }, { ...valid, state: ['PENDIENTE'] }, { ...valid, from: ['2026-11-10'] },
    { ...valid, responsibleId: 'otro' }, { ...valid, limit: 1000 }]) assert.throws(() => saleFilter(query), { code: 'INVALID_INPUT' });
});
test('cursor acotado y ligado a período/estado; no es credencial ni permite alterar la consulta', () => {
  const query = { from: '2026-11-10', through: '2026-11-10', state: 'CONFIRMADA' };
  const filter = saleFilter(query); const id = '00000000-0000-0000-0000-000000000001';
  const cursor = saleCursor(filter, { id, created_at: new Date('2026-11-10T03:00:00.000Z') });
  assert.deepEqual(saleFilter({ ...query, after: cursor }).after, { id, createdAt: '2026-11-10T03:00:00.000Z' });
  const encoded = (values: unknown[]) => Buffer.from(JSON.stringify(values)).toString('base64url');
  for (const after of ['', 'a'.repeat(513), '====', cursor + '=', 'null', [cursor],
    encoded([query.from, query.through, query.state, '2026-11-10T02:59:59.999Z', id]),
    encoded([query.from, query.through, query.state, '2026-02-30T12:00:00.000Z', id]),
    encoded([query.from, query.through, query.state, '2026-11-10T12:00:00.000Z', 'sql']),
    encoded([query.from, query.through, query.state, '2026-11-10T12:00:00.000Z', id, 'extra'])]) {
    assert.throws(() => saleFilter({ ...query, after }), { code: 'INVALID_INPUT' });
  }
  for (const changed of [{ ...query, state: 'PENDIENTE' }, { ...query, from: '2026-11-09' }]) {
    assert.throws(() => saleFilter({ ...changed, after: cursor }), { code: 'INVALID_INPUT' });
  }
});
