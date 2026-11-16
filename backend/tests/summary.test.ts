import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import type { Principal } from '../src/auth/identity.ts';
import { summaryPeriod, SummaryService } from '../src/summary/service.ts';

test('resumen exige dos fechas reales inclusivas, sin filtros ni límites ajenos al contrato', () => {
  const valid = { from: '2024-02-29', through: '2024-02-29' };
  assert.deepEqual(summaryPeriod(valid), valid);
  assert.deepEqual(summaryPeriod({ from: '0001-01-01', through: '9999-12-31' }), { from: '0001-01-01', through: '9999-12-31' });
  for (const query of [{}, { from: valid.from }, { ...valid, from: '2023-02-29' }, { ...valid, from: '2024-03-01' },
    { ...valid, through: '0000-01-01' }, { ...valid, from: [valid.from] }, { ...valid, through: valid.through + 'T23:59:59Z' },
    { ...valid, state: 'PENDIENTE' }, { ...valid, role: 'ADMINISTRADOR' }, { ...valid, timeZone: 'UTC' },
    { ...valid, after: 'cursor' }, { ...valid, limit: 100 }]) assert.throws(() => summaryPeriod(query), { code: 'INVALID_INPUT' });
});

test('resumen deniega Cajero y canales desconocidos antes de consultar datos', async () => {
  const service = new SummaryService({ query: () => { assert.fail('No debe acceder a SQL'); } } as unknown as Pool);
  const principal: Principal = { userId: '00000000-0000-0000-0000-000000000001', username: 'caja.test', displayName: 'Caja',
    role: 'CAJERO', channel: 'WEB', expiresAt: new Date('2099-01-01') };
  for (const identity of [principal, { ...principal, channel: 'MOBILE' as const }, { ...principal, role: 'ADMINISTRADOR', channel: 'UNKNOWN' }]) {
    await assert.rejects(service.get(identity as Principal, { from: '2024-01-01', through: '2024-01-31' }), { code: 'FORBIDDEN' });
  }
});
