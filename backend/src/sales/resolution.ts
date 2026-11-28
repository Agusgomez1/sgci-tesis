import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { SaleService, saleDomain, saleFields } from './service.ts';

export class SaleResolutionService {
  private pool: Pool;
  private sales: SaleService;
  constructor(pool: Pool) { this.pool = pool; this.sales = new SaleService(pool); }

  async cancel(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'sales.create'); // Web capability; ownership/activity is rechecked under SQL locks.
    const id = productId(value);
    const input = saleFields(body, ['revisionId', 'paymentId', 'confirmed', 'noCashReceived']);
    if (input.confirmed !== true || input.noCashReceived !== true) throw new HttpError('INVALID_INPUT');
    const revision = productId(input.revisionId);
    const payment = input.paymentId === null ? null : productId(input.paymentId);
    await saleDomain(() => this.pool.query('SELECT sgci.cancel_sale($1,$2,$3,$4,true)', [principal.userId, id, revision, payment]), principal.role === 'ADMINISTRADOR');
    return this.sales.get(principal, id);
  }
  async confirm(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'sales.resolve');
    const id = productId(value); const input = saleFields(body, ['paymentId', 'confirmed']);
    if (input.confirmed !== true) throw new HttpError('INVALID_INPUT');
    const payment = productId(input.paymentId);
    await saleDomain(() => this.pool.query('SELECT sgci.resolve_cash_sale($1,$2,$3)', [principal.userId, id, payment]), principal.role === 'ADMINISTRADOR');
    return this.sales.get(principal, id);
  }
  async cancelRefunded(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'sales.resolve');
    const id = productId(value); const input = saleFields(body, ['revisionId', 'paymentId', 'refundId', 'confirmed']);
    if (input.confirmed !== true) throw new HttpError('INVALID_INPUT');
    const revision = productId(input.revisionId); const payment = productId(input.paymentId); const refund = productId(input.refundId);
    await saleDomain(() => this.pool.query('SELECT sgci.cancel_refunded_sale($1,$2,$3,$4,$5,true)',
      [principal.userId, id, revision, payment, refund]), principal.role === 'ADMINISTRADOR');
    return this.sales.get(principal, id);
  }
}
