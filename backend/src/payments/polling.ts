import type { Pool } from 'pg';
import type { Principal } from '../auth/identity.ts';
import { authorize } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import type { ExternalResource } from '../sales/external.ts';
import { ExternalPaymentService } from '../sales/external.ts';
import type { ExternalOperation } from '../sales/provider.ts';
import { assertLocalPaymentScope } from './local-scope.ts';
import type { LocalPaymentScope } from './local-scope.ts';
import type { OrdersProvider } from './orders-provider.ts';
import { PaymentCommands } from './commands.ts';
import type { QueryIntent } from './reconciliation.ts';

/** No interval, global worker or network registered at startup. Caller supplies a clock/transport.
 * Each bounded tick resumes durable jobs; manual recovery uses the identical budget and identity. */
export class PaymentPolling {
  private pool: Pool; private scope: LocalPaymentScope | undefined; private now: () => number;
  constructor(pool: Pool, scope?: LocalPaymentScope, now: () => number = Date.now) {
    this.pool = pool; this.scope = scope; this.now = now;
  }
  async tick(resolve: (id: string) => Promise<OrdersProvider>, limit = 4, qrResource?: ExternalResource) {
    assertLocalPaymentScope(this.scope, this.pool);
    if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw new HttpError('INVALID_INPUT');
    // Include overdue jobs once so the durable budget transitions to suspended, never silently releases.
    const rows = (await this.pool.query(`SELECT s.order_id FROM sgci.external_poll_schedule s
      LEFT JOIN sgci.external_reconciliation r USING(order_id)
      JOIN sgci.external_orders o ON o.id=s.order_id
      WHERE ${qrResource ? `o.channel=$6 AND o.environment='test' AND o.account_id=$3 AND o.application_id=$4 AND o.resource_id=$5 AND` : ''}
        ((r.order_id IS NULL AND s.state='READY' AND s.next_at<=$1) OR
         (r.state='READY' AND r.next_at<=$1 AND COALESCE(s.reason,'') NOT IN ('INVALID','RETRY_AFTER','NO_ID')))
      ORDER BY COALESCE(r.next_at,s.next_at),s.order_id LIMIT $2`, [new Date(this.now()),limit,...(qrResource ? [qrResource.accountId,qrResource.applicationId,qrResource.resourceId,qrResource.channel] : [])])).rows;
    const results = [];
    for (const row of rows) {
      const provider = await resolve(row.order_id as string);
      results.push(await new PaymentCommands(this.pool,this.scope,this.now).execute(row.order_id as string,'QUERY',provider));
    }
    return results;
  }
  /** One explicitly requested GET, never called by tick/history/Mobile. No budget reset. */
  async administrativeQuery(actor: Principal, id: string, provider: OrdersProvider, intent: QueryIntent) {
    assertLocalPaymentScope(this.scope,this.pool); authorize(actor,'sales.resolve');
    return new PaymentCommands(this.pool,this.scope,this.now).execute(id,'QUERY',provider,actor,this.now()+5000,intent);
  }
  async resolveLateApproval(actor: Principal, id: string, refundEvidenceId: string) {
    assertLocalPaymentScope(this.scope,this.pool); authorize(actor,'sales.resolve');
    await this.pool.query('SELECT sgci.resolve_late_approval($1,$2,$3)',[actor.userId,id,refundEvidenceId]);
  }
  async recover(actor: Principal, id: string, provider: OrdersProvider, resumeCycle = false) {
    assertLocalPaymentScope(this.scope, this.pool);
    const core = new ExternalPaymentService(this.pool,this.scope), o = await core.operation(id,provider);
    authorize(actor,'sales.recover',o.responsibleId);
    const active = await this.pool.query("SELECT id FROM sgci.users WHERE id=$1 AND active AND (id=$2 OR role='ADMINISTRADOR')", [actor.userId,o.responsibleId]);
    if (!active.rowCount) throw new HttpError('FORBIDDEN');
    // A durable approval can consolidate even when the provider is unavailable or the cycle exhausted.
    await this.pool.query('SELECT sgci.consolidate_external_sale($1)', [id]);
    if (resumeCycle) await this.resume(o);
    return new PaymentCommands(this.pool,this.scope,this.now).execute(id,'QUERY',provider,actor);
  }
  private async resume(o: ExternalOperation) {
    // Explicit new bounded cycle, never an implicit reset of total attempts or an invalid identity.
    const now = this.now();
    const result = await this.pool.query(`UPDATE sgci.external_poll_schedule SET attempts=0,cycle_started_at=$2,
      deadline=$3,next_at=$2,state='READY',reason=NULL WHERE order_id=$1 AND state='SUSPENDED'
      AND reason='BUDGET' AND total_attempts<18 AND cycle_started_at<=$2::timestamptz-interval '60 seconds'
      AND NOT EXISTS(SELECT 1 FROM sgci.external_reconciliation WHERE order_id=$1)
      AND NOT EXISTS(SELECT 1 FROM sgci.external_adapter_state WHERE order_id=$1 AND lease_until>$2) RETURNING order_id`,
    [o.id,new Date(now),new Date(now+30000)]);
    if (!result.rowCount) throw new HttpError('PAYMENT_CONFLICT');
  }
}
