import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { retryAfterTime } from '../src/payments/orders-provider.ts';
import { PaymentPolling } from '../src/payments/polling.ts';
import { PaymentCommands } from '../src/payments/commands.ts';
test('Retry-After delta/date are bounded by scheduling, never truncated into an early retry', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(retryAfterTime('20',now),now+20000);
  assert.equal(retryAfterTime('Thu, 01 Jan 2026 00:05:00 GMT',now),now+300000);
  for (const x of ['-1','1.5','1, 2','secret','', 'Wed, 31 Dec 2025 23:59:59 GMT', undefined]) assert.equal(retryAfterTime(x,now),undefined);
  for (const x of [null,1,{},['20']]) assert.equal(retryAfterTime(x as unknown as string,now),undefined);
});
test('no default worker or command can operate without local scope, regardless of environment options', async () => {
  const p = {query(){assert.fail('Must reject before DB');}} as unknown as Pool;
  await assert.rejects(new PaymentPolling(p).tick(async()=>assert.fail()),{code:'FORBIDDEN'});
  await assert.rejects(new PaymentPolling(p).recover(undefined!,'',undefined!),{code:'FORBIDDEN'});
  for(const kind of ['CREATE','REPLAY','QUERY','CANCEL'] as const)
    await assert.rejects(new PaymentCommands(p).execute('',kind,undefined!),{code:'FORBIDDEN'});
});
