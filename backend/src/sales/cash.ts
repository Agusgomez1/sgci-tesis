import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { SaleService, saleDomain, saleFields } from './service.ts';

export function cashReceipt(value: unknown) {
  const input = saleFields(value, ['paymentId', 'received']);
  if (input.received !== true) throw new HttpError('INVALID_INPUT');
  return productId(input.paymentId);
}

export class CashService {
  private pool: Pool;
  private sales: SaleService;
  constructor(pool: Pool) { this.pool = pool; this.sales = new SaleService(pool); }

  private async own(principal: Principal, id: string) {
    const sale = await this.sales.getOwn(principal, id);
    authorize(principal, 'sales.collect', sale.responsible.id);
  }
  async start(principal: Principal, value: unknown, body: unknown) {
    const id = productId(value);
    const input = saleFields(body, ['revisionId', 'accepted']);
    if (input.accepted !== true) throw new HttpError('INVALID_INPUT');
    const revision = productId(input.revisionId);
    await this.own(principal, id);
    await saleDomain(() => this.pool.query('SELECT sgci.start_cash_payment($1,$2,$3)', [principal.userId, id, revision]), principal.role === 'ADMINISTRADOR');
    return this.sales.get(principal, id);
  }
  async receive(principal: Principal, value: unknown, body: unknown) {
    const id = productId(value); const payment = cashReceipt(body);
    await this.own(principal, id);
    // AUTOCOMMIT is intentional: known cash must survive a later failed consolidation.
    await saleDomain(() => this.pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [principal.userId, id, payment]), principal.role === 'ADMINISTRADOR');
    try {
      await this.pool.query('SELECT sgci.consolidate_cash_sale($1,$2)', [principal.userId, id]);
    } catch {
      // If the database is unreachable this also fails: return an error, never a fictional result.
      await this.pool.query('SELECT sgci.record_cash_consolidation_failure($1,$2,$3)', [principal.userId, id, payment]);
    }
    return this.sales.get(principal, id);
  }
}
