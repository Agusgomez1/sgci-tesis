import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import type { Principal } from '../src/auth/identity.ts';
import { CashService, cashReceipt } from '../src/sales/cash.ts';
import { SaleService } from '../src/sales/service.ts';

const id = '00000000-0000-0000-0000-000000000001';

test('UT-EFE-01: devuelve el identificador con declaración literal de recepción', () => {
  assert.equal(cashReceipt({ paymentId: id, received: true }), id);
});

const invalidCases: Array<[string, unknown]> = [
  ['UT-EFE-02: rechaza entrada null', null],
  ['UT-EFE-03: rechaza objeto vacío', {}],
  ['UT-EFE-04: rechaza declaración received ausente', { paymentId: id }],
  ['UT-EFE-05: rechaza received false', { paymentId: id, received: false }],
  ['UT-EFE-06: rechaza received como texto true', { paymentId: id, received: 'true' }],
  ['UT-EFE-07: rechaza identificador de pago inválido', { paymentId: 'otro', received: true }],
  ['UT-EFE-08: rechaza campo amount adicional', { paymentId: id, received: true, amount: '1.00' }],
  ['UT-EFE-09: rechaza campo responsibleId adicional', { paymentId: id, received: true, responsibleId: id }],
];

for (const [name, body] of invalidCases) {
  test(name, () => {
    assert.throws(() => cashReceipt(body), { code: 'INVALID_INPUT' });
  });
}

const actor: Principal = {
  userId: '00000000-0000-0000-0000-000000000010',
  username: 'cajero',
  displayName: 'Cajero de prueba',
  role: 'CAJERO',
  channel: 'WEB',
  expiresAt: new Date('2099-01-01T00:00:00Z'),
};
const saleId = '00000000-0000-0000-0000-000000000011';
const revisionId = '00000000-0000-0000-0000-000000000012';
const paymentId = '00000000-0000-0000-0000-000000000013';
const accepted = { revisionId, accepted: true };
const received = { paymentId, received: true };

// Only fields used by the coordinator or asserted by these tests are needed.
type SaleDetail = Awaited<ReturnType<SaleService['get']>>;
const pending = { id: saleId, responsible: { id: actor.userId }, state: 'PENDIENTE' } as SaleDetail;
const confirmed = { ...pending, state: 'CONFIRMADA' } satisfies SaleDetail;
const blocked = {
  ...pending,
  consolidation: { requiresAdministrator: true, reason: 'CONSOLIDATION_FAILED', blockedAt: new Date(0) },
} satisfies SaleDetail;

type Call = [method: string, ...args: unknown[]];
type Step = { call: Call; result?: SaleDetail; error?: Error };

function cashWithSteps(t: TestContext, steps: Step[]) {
  const calls: Call[] = [];
  function next(call: Call) {
    const step = steps[calls.length];
    calls.push(call);
    assert.ok(step, 'llamada inesperada');
    assert.deepEqual(call, step.call);
    if (step.error) throw step.error;
    return step.result;
  }

  const getOwn = t.mock.method(SaleService.prototype, 'getOwn', async (...args: Parameters<SaleService['getOwn']>) =>
    next(['getOwn', ...args]));
  const get = t.mock.method(SaleService.prototype, 'get', async (...args: Parameters<SaleService['get']>) =>
    next(['get', ...args]));
  const pool = { async query(...args: unknown[]) { next(['query', ...args]); return { rows: [] }; } } as unknown as Pool;
  t.after(() => {
    getOwn.mock.restore();
    get.mock.restore();
    // Detect unexpected calls even if CashService catches the query rejection.
    assert.deepEqual(calls, steps.map(step => step.call));
  });
  return new CashService(pool);
}

const ownership: Step = { call: ['getOwn', actor, saleId], result: pending };
const startPayment: Step = {
  call: ['query', 'SELECT sgci.start_cash_payment($1,$2,$3)', [actor.userId, saleId, revisionId]],
};
const receivePayment: Step = {
  call: ['query', 'SELECT sgci.receive_cash_payment($1,$2,$3,true)', [actor.userId, saleId, paymentId]],
};
const consolidate: Step = {
  call: ['query', 'SELECT sgci.consolidate_cash_sale($1,$2)', [actor.userId, saleId]],
};
const recordBlocker: Step = {
  call: ['query', 'SELECT sgci.record_cash_consolidation_failure($1,$2,$3)', [actor.userId, saleId, paymentId]],
};
const readFinal: Step = { call: ['get', actor, saleId], result: confirmed };

test('UT-SER-01: inicia el pago con actor, venta y revisión y devuelve la lectura final', async t => {
  const final = { ...pending, revisionId };
  const cash = cashWithSteps(t, [ownership, startPayment, { ...readFinal, result: final }]);
  assert.strictEqual(await cash.start(actor, saleId, accepted), final);
});

test('UT-SER-02: rechaza accepted=false antes de consultar o iniciar el pago', async t => {
  const cash = cashWithSteps(t, []);
  await assert.rejects(cash.start(actor, saleId, { ...accepted, accepted: false }), { code: 'INVALID_INPUT' });
});

test('UT-SER-03: propaga el rechazo de propiedad y detiene el inicio', async t => {
  const error = new Error('consulta de propiedad rechazada');
  const cash = cashWithSteps(t, [{ ...ownership, error }]);
  await assert.rejects(cash.start(actor, saleId, accepted), actual => actual === error);
});

test('UT-SER-04: traduce P2002 a SALE_CHANGED y omite la lectura final', async t => {
  const error = Object.assign(new Error('revisión desplazada'), { code: 'P2002' });
  const cash = cashWithSteps(t, [ownership, { ...startPayment, error }]);
  await assert.rejects(cash.start(actor, saleId, accepted), { code: 'SALE_CHANGED' });
});

test('UT-SER-05: recibe antes de consolidar y devuelve la lectura final', async t => {
  const cash = cashWithSteps(t, [ownership, receivePayment, consolidate, readFinal]);
  assert.strictEqual(await cash.receive(actor, saleId, received), confirmed);
});

test('UT-SER-06: propaga el rechazo de recepción y detiene la consolidación', async t => {
  const error = new Error('recepción rechazada');
  const cash = cashWithSteps(t, [ownership, { ...receivePayment, error }]);
  await assert.rejects(cash.receive(actor, saleId, received), actual => actual === error);
});

test('UT-SER-07: registra el impedimento de consolidación y devuelve la lectura final', async t => {
  const error = new Error('consolidación rechazada');
  const cash = cashWithSteps(t, [
    ownership, receivePayment, { ...consolidate, error }, recordBlocker, { ...readFinal, result: blocked },
  ]);
  assert.strictEqual(await cash.receive(actor, saleId, received), blocked);
});

test('UT-SER-08: propaga el fallo del registro del impedimento y omite la lectura final', async t => {
  const error = new Error('registro del impedimento rechazado');
  const cash = cashWithSteps(t, [
    ownership, receivePayment, { ...consolidate, error: new Error('consolidación rechazada') }, { ...recordBlocker, error },
  ]);
  await assert.rejects(cash.receive(actor, saleId, received), actual => actual === error);
});

test('UT-SER-09: propaga el fallo de la lectura final después de consolidar', async t => {
  const error = new Error('lectura final rechazada');
  const cash = cashWithSteps(t, [ownership, receivePayment, consolidate, { ...readFinal, error }]);
  await assert.rejects(cash.receive(actor, saleId, received), actual => actual === error);
});
