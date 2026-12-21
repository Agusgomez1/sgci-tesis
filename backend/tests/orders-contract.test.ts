import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { buildOrderBody, inspectOrder, ordersCapabilities, OrderContractError } from '../src/payments/orders-contract.ts';
import { ExternalPaymentService } from '../src/sales/external.ts';
import { operation, response } from './fixtures/orders.ts';
import type { Principal } from '../src/auth/identity.ts';

test('closed service rejects direct entry before DB or provider; no flag grants access', async () => {
  const pool = { query() { assert.fail('No DB access before the gate'); } } as unknown as Pool;
  const service = new ExternalPaymentService(pool);
  await assert.rejects(service.prepare({} as Principal, '', {}, operation()), { code: 'FORBIDDEN' });
  for (const action of ['dispatch', 'recover', 'refresh'] as const) {
    const provider = { resource: operation(), create: async () => assert.fail(), lookup: async () => assert.fail() };
    await assert.rejects(action === 'refresh' ? service.refresh('', provider) : service[action]({} as Principal, '', provider), { code: 'FORBIDDEN' });
  }
  const forged = new ExternalPaymentService(pool, { kind: 'isolated-local-payments' });
  await assert.rejects(forged.prepare({} as Principal, '', {}, operation()), { code: 'FORBIDDEN' });
  await assert.rejects(service.record('',undefined!),{code:'FORBIDDEN'});
});
for (const channel of ['POINT', 'QR'] as const) test(`${channel}: creation request and correlated response`, () => {
  const o = operation(channel), b = JSON.parse(buildOrderBody(o));
  assert.equal(b.total_amount, channel === 'QR' ? '100.00' : undefined);
  assert.equal(inspectOrder(o, response(o)).observation.outcome, 'PENDING');
  assert.equal(inspectOrder(o, response(o)).observation.resourceAvailable, false);
});
test('Point credit omits preconfigured installments; GET omission accepted only coherent created without paid evidence', () => {
  const o = { ...operation(), instrument: 'CREDITO' as const };
  assert.deepEqual(JSON.parse(buildOrderBody(o)).config.payment_method, { default_type: 'credit_card' });
  assert.equal(inspectOrder(o, response(o)).observation.outcome, 'PENDING');
  assert.equal(ordersCapabilities.POINT.creditSettlement, true);
  assert.equal(ordersCapabilities.POINT.cancellation, true);
  assert.equal(ordersCapabilities.refunds, false);
  assert.equal(ordersCapabilities.production, false);
});
const mutations: Record<string, (b: ReturnType<typeof response>) => void> = {
  nullDetail: b => b.transactions.payments[0].status_detail = null,
  typeDetail: b => b.transactions.payments[0].status_detail = 1,
  unknownDetail: b => b.transactions.payments[0].status_detail = 'unknown',
  qrDetailOnPoint: b => b.transactions.payments[0].status_detail = 'ready_to_process',
  orderDetailAbsent: b => delete b.status_detail,
  orderWrong: b => b.status = 'processed', paymentWrong: b => b.transactions.payments[0].status = 'processed',
  paid: b => b.transactions.payments[0].paid_amount = '100.00',
  nullPaid: b => b.transactions.payments[0].paid_amount = null,
  ambiguousPaid: b => b.total_paid_amount = {}, amount: b => b.transactions.payments[0].amount = '99',
  currency: b => b.currency = 'USD', country: b => b.country_code = 'MLA',
  account: b => b.user_id = '789', application: b => b.integration_data.application_id = '789',
  liveMode: b => b.live_mode = true, liveNull: b => b.live_mode = null,
  reference: b => b.external_reference = 'another', resource: b => b.config.point.terminal_id = 'another',
  refund: b => b.refunds = [{}], promotion: b => b.promotions = [{}],
  twoPayments: b => b.transactions.payments.push({ ...b.transactions.payments[0] }),
};
for (const [name, mutate] of Object.entries(mutations)) test(`rejects ${name} without leaking values`, () => {
  const o = operation(), b = response(o); mutate(b);
  assert.throws(() => inspectOrder(o, b), OrderContractError);
});
test('identity and transaction are immutable; absent QR detail is rejected', () => {
  const o = operation(), b = response(o);
  assert.throws(() => inspectOrder({ ...o, externalId: 'ORDother' }, b), OrderContractError);
  assert.throws(() => inspectOrder(o, b, 'PAYother'), OrderContractError);
  const q = operation('QR'), r = response(q); delete r.transactions.payments[0].status_detail;
  assert.throws(() => inspectOrder(q, r), OrderContractError);
});

test('only an unpaid hybrid expiry bound to the known order and transaction proves reuse', () => {
  const o = { ...operation('QR'), externalId: 'ORDlocal' };
  const b = response(o), p = b.transactions.payments[0];
  b.status = b.status_detail = p.status = p.status_detail = 'expired';
  assert.equal(inspectOrder(o, b, p.id).observation.resourceAvailable, true);
  assert.equal(inspectOrder(o, b).observation.resourceAvailable, false);
  assert.equal(inspectOrder({ ...o, externalId: null }, b, p.id).observation.resourceAvailable, false);
  assert.throws(() => inspectOrder(o, b, 'PAYother'), OrderContractError);
  for (const invalid of [
    {...b, total_paid_amount: null}, {...b, total_paid_amount: '0.01'},
    {...b, transactions: { payments: [{ ...p, paid_amount: '0.01' }] }},
    {...b, transactions: { payments: [{ ...p, status: 'created' }] }},
    {...b, config: { qr: { mode: 'hybrid', external_pos_id: 'other' } }},
    {...b, user_id: 789}, {...b, integration_data: { application_id: 789 }},
  ]) assert.throws(() => inspectOrder(o, invalid, p.id), OrderContractError);
});

test('large amounts require exact decimal strings, never rounded JSON numbers', () => {
  const o={...operation(),amount:'9007199254740993.17'}, b=response(o);
  b.transactions.payments[0].amount=o.amount;
  assert.equal(inspectOrder(o,b).observation.amount,o.amount);
  b.transactions.payments[0].amount=Number(o.amount);
  assert.throws(()=>inspectOrder(o,b),OrderContractError);
});
test('QR cancellation and Point debit / Visa single-installment approval accepted', () => {
  const o = operation('QR'), b = response(o); b.status = b.status_detail = b.transactions.payments[0].status = 'canceled';
  b.transactions.payments[0].status_detail = 'canceled_by_api';
  assert.equal(inspectOrder(o, b).observation.resourceAvailable, true);
  for (const instrument of ['DEBITO', 'CREDITO'] as const) {
    const p = { ...operation(), instrument }, r = response(p);
    r.status = r.status_detail = r.transactions.payments[0].status = 'processed';
    Object.assign(r.transactions.payments[0], { status_detail: 'accredited', paid_amount: '100.00',
      payment_method: { type: instrument === 'DEBITO' ? 'debit_card' : 'credit_card', id: instrument === 'DEBITO' ? 'debvisa' : 'visa', installments: 1 } });
    assert.equal(inspectOrder(p, r).observation.outcome, 'APPROVED');
    assert.equal(inspectOrder(p, r).observation.resourceAvailable, false);
  }
});

const credit = () => {
  const o = { ...operation(), instrument: 'CREDITO' as const }, b = response(o);
  b.status = b.transactions.payments[0].status = 'processed'; b.status_detail = 'accredited';
  Object.assign(b.transactions.payments[0], { status_detail: 'accredited', paid_amount: '100.00',
    payment_method: { type: 'credit_card', id: 'visa', installments: 1 } });
  return { o, b };
};
for (const installments of [undefined, null, 0, 2, '01', '1.0', true, {}, []]) test(`credit rejects installments ${JSON.stringify(installments)}`, () => {
  const { o, b } = credit(); b.transactions.payments[0].payment_method.installments = installments;
  assert.throws(() => inspectOrder(o, b), OrderContractError);
});
test('canonical string installment accepted; credit cannot masquerade as debit or another brand', () => {
  const { o, b } = credit(); b.transactions.payments[0].payment_method.installments = '1';
  assert.equal(inspectOrder(o, b).observation.outcome, 'APPROVED');
  assert.throws(() => inspectOrder({ ...o, instrument: 'DEBITO' }, b), OrderContractError);
  b.transactions.payments[0].payment_method.id = 'master';
  assert.throws(() => inspectOrder(o, b), OrderContractError);
});
// These three values already describe an approved payment; test the incompatible mutations.
for (const [name, mutate] of Object.entries(mutations).filter(([name]) => !['paid', 'orderWrong', 'paymentWrong'].includes(name))) test(`credited Point still rejects ${name}`, () => {
  const { o, b } = credit(); mutate(b); assert.throws(() => inspectOrder(o, b), OrderContractError);
});
test('Point at_terminal is pending, never approval, release or a QR state', () => {
  for (const detail of [undefined, 'at_terminal']) {
    const o = operation(), b = response(o);
    b.status = b.status_detail = b.transactions.payments[0].status = 'at_terminal';
    if (detail !== undefined) b.transactions.payments[0].status_detail = detail;
    const x = inspectOrder(o, b);
    assert.equal(x.atTerminal, true); assert.equal(x.observation.outcome, 'PENDING');
    assert.equal(x.observation.resourceAvailable, false);
    assert.throws(() => inspectOrder(operation('QR'), b), OrderContractError);
    for (const value of [null, 1, 'created', 'unknown']) {
      b.transactions.payments[0].status_detail = value;
      assert.throws(() => inspectOrder(o, b), OrderContractError);
    }
  }
});

for (const [state, detail, substate] of [
  ['action_required', 'check_on_terminal', 'CHECK_ON_TERMINAL'],
  ['failed', 'in_review', 'IN_REVIEW'],
] as const) test(`Point ${detail} is correlated review; incompatible observations fail closed`, () => {
  const o = {...operation(), externalId: 'ORDlocal'}, b = response(o), p = b.transactions.payments[0];
  b.status = b.status_detail = p.status = state;
  p.status_detail = detail;
  const checked = inspectOrder(o, b, p.id);
  assert.equal(checked.observation.outcome, 'REVIEW');
  assert.equal(checked.reviewDetail, substate);
  assert.equal(checked.observation.resourceAvailable, false);
  for (const invalid of [
    {...b, user_id: 999}, {...b, id: 'ORDother'}, {...b, live_mode: true},
    {...b, status_detail: detail}, {...b, total_paid_amount: '100.00'},
    {...b, transactions: { payments: [{...p, paid_amount: null}] }},
    {...b, transactions: { payments: [{...p, status_detail: 'unknown'}] }},
  ]) assert.throws(() => inspectOrder(o, invalid, p.id), OrderContractError);
  assert.throws(() => inspectOrder(o, b, 'PAYother'), OrderContractError);
  assert.throws(() => inspectOrder(o, b), OrderContractError);
  const qr = {...operation('QR'), externalId: o.externalId}, q = response(qr);
  Object.assign(q, {status: state, status_detail: state, transactions: b.transactions});
  assert.throws(() => inspectOrder(qr, q, p.id), OrderContractError);
});
for (const [name, mutate] of Object.entries({ paid: (b: ReturnType<typeof response>): void => { b.transactions.payments[0].paid_amount = '100'; },
  mixed: (b: ReturnType<typeof response>): void => { b.transactions.payments[0].status = 'created'; },
  detail: (b: ReturnType<typeof response>): void => { b.status_detail = 'created'; } })) test(`at_terminal rejects ${name}`, () => {
  const o = operation(), b = response(o); b.status = b.status_detail = b.transactions.payments[0].status = 'at_terminal';
  mutate(b); assert.throws(() => inspectOrder(o, b), OrderContractError);
});
test('Point debit cancellation is definitive but does not prove resource release; other paths remain blocked', () => {
  const o = operation(), b = response(o); b.status = b.status_detail = b.transactions.payments[0].status = 'canceled';
  b.transactions.payments[0].status_detail = 'canceled_by_api';
  const x = inspectOrder(o, b); assert.equal(x.observation.outcome, 'CANCELLED'); assert.equal(x.observation.resourceAvailable, false);
  b.transactions.payments[0].paid_amount = '1'; assert.throws(() => inspectOrder(o, b), OrderContractError);
  delete b.transactions.payments[0].paid_amount;
  for (const detail of [undefined, null, 'canceled', 'canceled_on_terminal', 'unknown']) {
    b.transactions.payments[0].status_detail = detail; assert.throws(() => inspectOrder(o, b), OrderContractError);
  }
  const c = { ...o, instrument: 'CREDITO' as const }, r = response(c);
  r.status = r.status_detail = r.transactions.payments[0].status = 'canceled'; r.transactions.payments[0].status_detail = 'canceled_by_api';
  assert.throws(() => inspectOrder(c, r), OrderContractError);
});
