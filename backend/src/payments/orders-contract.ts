import { parseArs } from '../shared/money.ts';
import type { ExternalOperation, ProviderObservation } from '../sales/provider.ts';

export class OrderContractError extends Error {
  constructor() { super('Contrato de orden no acreditado o respuesta incompatible.'); }
}
type ObjectValue = Record<string, unknown>;
const object = (v: unknown): ObjectValue => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as ObjectValue : {};
function fail(): never { throw new OrderContractError(); }
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const numericId = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
function amount(v: unknown): bigint | undefined {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  // Large JSON numbers already lost precision before this inspector. Exact strings remain supported.
  if (typeof v === 'number' && (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER / 100)) return undefined;
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/.test(String(v))) return undefined;
  try { const parsed = parseArs(String(v)); return parsed < 0n ? undefined : parsed; } catch { return undefined; }
}
const zeroOrAbsent = (v: unknown) => v === undefined || amount(v) === 0n;
const emptyOrAbsent = (v: unknown) => v === undefined || Array.isArray(v) && v.length === 0;

/** Evidence, not operational flags. Point cancellation is restricted to created debit. */
export const ordersCapabilities = Object.freeze({
  POINT: Object.freeze({ creation: true, debitSettlement: true, creditSettlement: true, cancellation: true }),
  QR: Object.freeze({ creation: true, accountMoneySettlement: true, cancellation: true }),
  webhooks: false, refunds: false, production: false,
});

function assertOperation(o: Readonly<ExternalOperation>) {
  if (o.provider !== 'MERCADO_PAGO' || !['QR', 'POINT'].includes(o.channel) || o.environment !== 'test' ||
      !/^[1-9][0-9]{0,19}$/.test(o.accountId) || !/^[1-9][0-9]{0,19}$/.test(o.applicationId) || !id(o.resourceId) ||
      !id(o.reference) || !id(o.idempotencyKey) || o.currency !== 'ARS' ||
      !/^(0|[1-9][0-9]*)\.[0-9]{2}$/.test(o.amount) || !(amount(o.amount)! > 0n) ||
      (o.channel === 'QR' ? o.instrument !== null : !['DEBITO', 'CREDITO'].includes(o.instrument ?? ''))) fail();
}

/** Mirrors the immutable core intent. Never silently transforms a persisted replay. */
export function buildOrderBody(o: Readonly<ExternalOperation>): string {
  assertOperation(o);
  return JSON.stringify({ type: o.channel.toLowerCase(), external_reference: o.reference, expiration_time: 'PT15M',
    ...(o.channel === 'QR' ? { total_amount: o.amount } : {}),
    transactions: { payments: [{ amount: o.amount }] },
    config: o.channel === 'QR' ? { qr: { external_pos_id: o.resourceId, mode: 'hybrid' } } :
      { point: { terminal_id: o.resourceId, print_on_terminal: 'no_ticket' },
        payment_method: { default_type: o.instrument === 'DEBITO' ? 'debit_card' : 'credit_card' } } });
}

export interface CheckedOrder { createdAt: number; paymentId: string; atTerminal: boolean; reviewDetail?: 'CHECK_ON_TERMINAL' | 'IN_REVIEW'; observation: ProviderObservation; qrData?: string }
/** Orders API only. Absence of live_mode in this response is not the Webhook rule.
 * The caller must separately authenticate the transport and the configured test identity. */
function inspectIdentity(o: Readonly<ExternalOperation>, input: unknown, knownPaymentId?: string) {
  assertOperation(o);
  const b = object(input), transactions = object(b.transactions);
  const payments = transactions.payments;
  if (!Array.isArray(payments) || payments.length !== 1) fail();
  const p = object(payments[0]), config = object(b.config), point = object(config.point), qr = object(config.qr);
  const method = object(p.payment_method), configured = object(config.payment_method);
  if (!id(b.id) || !(b.id as string).startsWith('ORD') || (o.externalId !== null && b.id !== o.externalId) || !id(p.id) ||
      (knownPaymentId !== undefined && p.id !== knownPaymentId) || b.type !== o.channel.toLowerCase() ||
      numericId(b.user_id) !== o.accountId || numericId(object(b.integration_data).application_id) !== o.applicationId ||
      (typeof b.country_code !== 'string' || !['AR', 'ARG'].includes(b.country_code)) || b.currency !== 'ARS' || b.external_reference !== o.reference ||
      amount(p.amount) !== amount(o.amount) || (b.total_amount !== undefined && amount(b.total_amount) !== amount(o.amount)) ||
      (o.channel === 'QR' && amount(b.total_amount) !== amount(o.amount)) ||
      (b.live_mode !== undefined && b.live_mode !== false) || b.expiration_time !== 'PT15M' ||
      typeof b.created_date !== 'string' || !Number.isFinite(Date.parse(b.created_date))) fail();
  if (o.channel === 'QR' ? qr.external_pos_id !== o.resourceId || qr.mode !== 'hybrid' :
    point.terminal_id !== o.resourceId || configured.default_type !== (o.instrument === 'DEBITO' ? 'debit_card' : 'credit_card') ||
    (configured.default_installments !== undefined && configured.default_installments !== 1) ||
    (configured.installments_cost !== undefined && configured.installments_cost !== 'seller')) fail();
  return { b, p, method, transactions };
}
const settledMethod = (o: Readonly<ExternalOperation>, method: ObjectValue) => o.channel === 'QR' ?
  method.type === 'account_money' && method.id === 'account_money' : o.instrument === 'DEBITO' ?
    method.type === 'debit_card' && method.id === 'debvisa' : method.type === 'credit_card' && method.id === 'visa' && (method.installments === 1 || method.installments === '1');

export interface CheckedRefund { refundState: 'PENDING' | 'PROCESSED'; createdAt: number; paymentId: string; refundId: string; amount: string; currency: 'ARS' }
/** A correlated observation is not necessarily proof of a completed refund. */
export function inspectRefund(o: Readonly<ExternalOperation>, input: unknown, knownPaymentId: string): CheckedRefund {
  // The accredited Point refund observation is virtual Visa credit, not debit/hardware.
  if (!o.externalId || !knownPaymentId || o.channel==='POINT' && o.instrument!=='CREDITO') fail();
  const { b,p,method,transactions }=inspectIdentity(o,input,knownPaymentId);
  if (amount(p.paid_amount)!==amount(o.amount) || amount(b.total_paid_amount)!==amount(o.amount) || !settledMethod(o,method) ||
      !Array.isArray(transactions.refunds) || transactions.refunds.length!==1) fail();
  const refund=object(transactions.refunds[0]);
  if (!id(refund.id) || refund.transaction_id!==knownPaymentId || amount(refund.amount)!==amount(o.amount)) fail();
  // Only the QR transition actually observed. Do not extrapolate it to Point.
  const pending=o.channel==='QR' && b.status==='processed' && b.status_detail==='accredited' &&
    p.status==='processed' && p.status_detail==='accredited' && refund.status==='processing';
  const processed=b.status==='refunded' && b.status_detail==='refunded' && p.status==='refunded' && p.status_detail==='refunded' &&
    refund.status==='processed' && amount(p.refunded_amount)===amount(o.amount);
  if (!pending && !processed) fail();
  const validRefunded=(v:unknown)=>pending?zeroOrAbsent(v):v===undefined || amount(v)===amount(o.amount);
  for (const x of [b,p]) {
    if (!validRefunded(x.total_refunded_amount) || !validRefunded(x.refunded_amount) ||
        !zeroOrAbsent(x.discount_amount) || !emptyOrAbsent(x.refunds) || !emptyOrAbsent(x.discounts) || !emptyOrAbsent(x.promotions)) fail();
  }
  return {refundState:pending?'PENDING':'PROCESSED',createdAt:Date.parse(b.created_date as string),paymentId:knownPaymentId,refundId:refund.id as string,amount:o.amount,currency:'ARS'};
}

/** STATUS may encounter a refund, but only while reviewing an existing incident. */
export function inspectIncidentOrder(o: Readonly<ExternalOperation>, input: unknown, knownPaymentId: string): CheckedOrder | CheckedRefund {
  const b=object(input),refunds=object(b.transactions).refunds;
  return b.status==='refunded' || !emptyOrAbsent(refunds) ? inspectRefund(o,input,knownPaymentId) : inspectOrder(o,input,knownPaymentId);
}

export function inspectOrder(o: Readonly<ExternalOperation>, input: unknown, knownPaymentId?: string): CheckedOrder {
  const { b,p,method,transactions }=inspectIdentity(o,input,knownPaymentId);
  if (!emptyOrAbsent(transactions.refunds)) fail();
  for (const x of [b, p]) {
    if (!zeroOrAbsent(x.refunded_amount) || !zeroOrAbsent(x.total_refunded_amount) || !zeroOrAbsent(x.discount_amount) ||
        !emptyOrAbsent(x.refunds) || !emptyOrAbsent(x.discounts) || !emptyOrAbsent(x.promotions)) fail();
  }
  const unpaid = zeroOrAbsent(b.total_paid_amount) && zeroOrAbsent(p.paid_amount);
  const atTerminal = o.channel === 'POINT' && b.status === 'at_terminal' && b.status_detail === 'at_terminal' &&
    p.status === 'at_terminal' && (p.status_detail === 'at_terminal' || !Object.hasOwn(p, 'status_detail')) && unpaid;
  const bound = o.externalId === b.id && knownPaymentId === p.id;
  let reviewDetail: CheckedOrder['reviewDetail'];
  if (o.channel === 'POINT' && bound && unpaid && b.status === b.status_detail && b.status === p.status) {
    if (b.status === 'action_required' && p.status_detail === 'check_on_terminal') reviewDetail = 'CHECK_ON_TERMINAL';
    if (b.status === 'failed' && p.status_detail === 'in_review') reviewDetail = 'IN_REVIEW';
  }
  let outcome: ProviderObservation['outcome'];
  if (b.status === 'created' && b.status_detail === 'created' && p.status === 'created' && unpaid &&
      (p.status_detail === 'created' || o.channel === 'POINT' && !Object.hasOwn(p, 'status_detail') ||
        o.channel === 'QR' && p.status_detail === 'ready_to_process')) outcome = 'PENDING';
  else if (atTerminal) outcome = 'PENDING';
  else if (reviewDetail) outcome = 'REVIEW';
  else if (o.channel === 'POINT' && bound && unpaid && b.status === 'at_terminal' && b.status_detail === 'at_terminal' &&
      p.status === 'at_terminal' && p.status_detail === 'cancellation_requested') outcome = 'CANCEL_REQUESTED';
  else if (b.status === 'expired' && b.status_detail === 'expired' && p.status === 'expired' && p.status_detail === 'expired' && unpaid) outcome = 'EXPIRED';
  else if ((o.channel === 'QR' || o.instrument === 'DEBITO') && b.status === 'canceled' && b.status_detail === 'canceled' && p.status === 'canceled' &&
      (p.status_detail === 'canceled_by_api' || o.channel === 'QR' && p.status_detail === 'canceled') && unpaid) outcome = 'CANCELLED';
  else if (b.status === 'processed' && (b.status_detail === 'processed' || b.status_detail === 'accredited') && p.status === 'processed' &&
      p.status_detail === 'accredited' && amount(p.paid_amount) === amount(o.amount) &&
      (b.total_paid_amount === undefined || amount(b.total_paid_amount) === amount(o.amount)) &&
      settledMethod(o,method)) outcome = 'APPROVED';
  else fail();
  const resourceAvailable = o.channel === 'QR'
    ? outcome === 'CANCELLED' || outcome === 'APPROVED' || (bound && outcome === 'EXPIRED')
    : bound && o.instrument === 'CREDITO' && (outcome === 'EXPIRED' || outcome === 'APPROVED');
  return { createdAt: Date.parse(b.created_date as string), paymentId: p.id as string, atTerminal, ...(reviewDetail && { reviewDetail }), observation: { authentication: 'AUTHENTICATED_QUERY', provider: o.provider,
    channel: o.channel, accountId: o.accountId, applicationId: o.applicationId, environment: o.environment,
    resourceId: o.resourceId, externalId: b.id as string, reference: o.reference, amount: o.amount, currency: 'ARS',
    instrument: o.instrument, outcome, resourceAvailable } };
}
