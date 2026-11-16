import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { validateDate } from '../shared/dates.ts';
import { formatArs, parseArs } from '../shared/money.ts';
import { SaleService, saleDomain, saleFields } from './service.ts';

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit ||
      [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw new HttpError('INVALID_INPUT');
  }
  return value.trim();
}
export function refundInput(value: unknown) {
  const input = saleFields(value, ['paymentId', 'amount', 'refundedOn', 'reason', 'returned', 'receiptReference', 'missingReceiptReason']);
  if (input.returned !== true) throw new HttpError('INVALID_INPUT');
  let amount: string;
  try {
    if (typeof input.amount !== 'string' || input.amount.length > 100 || parseArs(input.amount) <= 0n) throw new Error();
    amount = formatArs(parseArs(input.amount));
    validateDate(input.refundedOn);
  } catch { throw new HttpError('INVALID_INPUT'); }
  const reference = input.receiptReference === null ? null : text(input.receiptReference, 200);
  const missing = input.missingReceiptReason === null ? null : text(input.missingReceiptReason, 500);
  if (reference !== null && missing !== null) throw new HttpError('INVALID_INPUT');
  return { paymentId: productId(input.paymentId), amount, refundedOn: input.refundedOn,
    reason: text(input.reason, 500), receiptReference: reference, missingReceiptReason: missing };
}

export class RefundService {
  private pool: Pool;
  private sales: SaleService;
  constructor(pool: Pool) { this.pool = pool; this.sales = new SaleService(pool); }
  async record(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'refunds.record');
    const id = productId(value); const input = refundInput(body);
    await saleDomain(() => this.pool.query('SELECT sgci.record_refund($1,$2,$3,$4,$5,$6,true,$7,$8)',
      [principal.userId, id, input.paymentId, input.amount, input.refundedOn, input.reason, input.receiptReference, input.missingReceiptReason]));
    return this.sales.get(principal, id);
  }
}
