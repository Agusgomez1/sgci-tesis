import { registerQueryBudget, reserveQueryBudget, finishQueryBudget } from './query-budget.ts';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Principal } from '../auth/identity.ts';
import { authorize } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { ExternalPaymentService } from '../sales/external.ts';
import type { ExternalOperation } from '../sales/provider.ts';
import { assertLocalPaymentScope } from './local-scope.ts';
import type { LocalPaymentScope } from './local-scope.ts';
import { OrdersTransportError } from './orders-provider.ts';
import type { OrdersProvider } from './orders-provider.ts';
import { OrderContractError } from './orders-contract.ts';
import { beginReconciliation, reserveReconciliation, finishReconciliation } from './reconciliation.ts';
import type { QueryBudget, QueryIntent } from './reconciliation.ts';

export type CommandKind = 'CREATE' | 'REPLAY' | 'QUERY' | 'CANCEL';
class PointCancellationAwaitingConfirmation extends Error {}
export type CommandResult = { status: 'VERIFIED' | 'ACCEPTED' | 'UNCERTAIN' | 'BUSY' | 'RATE_LIMITED' | 'INVALID'; retryAt?: number; refundState?: 'PENDING' | 'PROCESSED' };
/** Persisted intent and a fenced lease; calls occur after commit, outside DB locks.
 * Default construction cannot execute any command. */
export class PaymentCommands {
  private pool: Pool; private scope: LocalPaymentScope | undefined; private now: () => number;
  private core: ExternalPaymentService;
  constructor(pool: Pool, scope?: LocalPaymentScope, now: () => number = Date.now) {
    this.pool = pool; this.scope = scope; this.now = now; this.core = new ExternalPaymentService(pool, scope);
  }
  async execute(id: string, kind: CommandKind, provider: OrdersProvider, actor?: Principal, deadline = this.now() + 5000, intent?: QueryIntent): Promise<CommandResult> {
    assertLocalPaymentScope(this.scope, this.pool);
    const o = await this.core.operation(id, provider);
    if (actor) authorize(actor, kind === 'CREATE' ? 'sales.collect' : 'sales.recover', o.responsibleId);
    else if (kind !== 'QUERY') throw new HttpError('FORBIDDEN');
    if (intent) {
      if (kind!=='QUERY' || !actor || !['STATUS','REFUND'].includes(intent.purpose) || !/^[a-f0-9-]{36}$/i.test(intent.requestId)) throw new HttpError('INVALID_INPUT');
      authorize(actor,'sales.resolve');
    }
    if (kind === 'CANCEL' && o.channel === 'POINT' && o.instrument !== 'DEBITO') throw new OrderContractError();
    const claim = await this.claim(o, kind, actor, deadline, intent);
    if (!claim) return { status: 'BUSY' };
    let result: CommandResult = { status: 'UNCERTAIN' };
    let completionError: unknown;
    let authenticationFailure = false;
    let pointCancelSaw202: boolean | null = null;
    try {
      const query = kind==='QUERY' ? intent?.purpose==='REFUND' ? await provider.queryRefundChecked(o,claim.deadline,claim.paymentId ?? '') :
        await provider.queryChecked(o,claim.deadline,claim.paymentId ?? undefined,claim.incident) : null;
      const refund = query && 'refundState' in query ? query : null;
      const checked = kind === 'CREATE' || kind === 'REPLAY' ? await provider.createChecked(o, claim.deadline) :
        query && 'observation' in query ? query : null;
      if (refund) {
        const client=await this.pool.connect();
        try {
          await client.query('BEGIN');
          const owned=await client.query('SELECT order_id,last_outcome FROM sgci.external_adapter_state WHERE order_id=$1 AND lease_token=$2 AND lease_until>$3 AND remote_created_at=$4 FOR UPDATE',[o.id,claim.token,new Date(this.now()),new Date(refund.createdAt)]);
          if (!owned.rowCount) throw new OrderContractError();
          if (refund.refundState==='PENDING' && owned.rows[0].last_outcome==='REFUND_PROCESSED') throw new OrderContractError();
          await client.query('UPDATE sgci.external_adapter_state SET last_outcome=$2,last_verified_at=$3 WHERE order_id=$1',[o.id,'REFUND_'+refund.refundState,new Date(this.now())]);
          if (refund.refundState==='PROCESSED' && intent?.purpose==='REFUND') {
            await client.query(`INSERT INTO sgci.external_refund_evidence(order_id,incident_check_id,command_id,remote_payment_id,refund_id,amount,currency,checked_at)
              SELECT order_id,check_id,$2,$3,$4,$5,$6,$7 FROM sgci.external_incidents WHERE order_id=$1 ON CONFLICT(order_id,refund_id) DO NOTHING`,
            [o.id,claim.token,refund.paymentId,refund.refundId,refund.amount,refund.currency,new Date(this.now())]);
          }
          await client.query("UPDATE sgci.external_command_attempts SET finished_at=$2,result='VERIFIED' WHERE id=$1",[claim.token,new Date(this.now())]);
          await client.query('COMMIT'); result={status:'VERIFIED',refundState:refund.refundState};
        } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      }
      else if (kind === 'CANCEL') {
        pointCancelSaw202 = await provider.cancel(o, claim.cancelKey, claim.deadline) === 'POINT_ASYNC_202';
        result = { status: pointCancelSaw202 ? 'UNCERTAIN' : 'ACCEPTED' };
      }
      else if (checked) {
        const client=await this.pool.connect();
        try {
          await client.query('BEGIN');
          // Fence and remember transaction identity before any commercial consequence.
          const substate = checked.reviewDetail ?? (checked.atTerminal ? 'AT_TERMINAL' : checked.observation.outcome);
          const pointCreated = o.channel === 'POINT' && substate === 'PENDING';
          const updated = await client.query(`UPDATE sgci.external_adapter_state SET remote_payment_id=$3,remote_created_at=$7,
            last_verified_at=CASE WHEN $4 THEN $5 ELSE last_verified_at END,last_outcome=CASE WHEN $4 THEN $6 ELSE last_outcome END
            WHERE order_id=$1 AND lease_token=$2 AND lease_until>$5 AND (remote_payment_id IS NULL OR remote_payment_id=$3) AND (remote_created_at IS NULL OR remote_created_at=$7)
              AND (NOT $8 OR COALESCE(last_outcome,'') NOT IN ('AT_TERMINAL','CHECK_ON_TERMINAL','IN_REVIEW','CANCEL_REQUESTED')) RETURNING order_id`,
          // A stale created response must never restore the right to cancel after terminal processing.
          [o.id, claim.token, checked.paymentId, kind === 'QUERY', new Date(this.now()), substate, new Date(checked.createdAt), pointCreated]);
          if (!updated.rowCount) throw new OrderContractError();
          if (kind === 'QUERY') {
            // Same core function, now atomic with the first negative evidence/horizon and lease fence.
            const observation = checked.observation;
            if (o.channel === 'POINT' && observation.outcome === 'CANCELLED') {
              // A verified async terminal request needs its separate final confirmation.
              const deferred = await client.query(`SELECT 1 FROM sgci.external_checks
                WHERE order_id=$1 AND outcome='CANCEL_REQUESTED'
                UNION ALL SELECT 1 FROM sgci.external_command_attempts
                WHERE order_id=$1 AND kind='CANCEL' AND (point_cancel_saw_202 IS TRUE OR
                  (point_cancel_saw_202 IS NULL AND COALESCE(result,'') NOT IN ('ACCEPTED','RATE_LIMITED'))) LIMIT 1`, [o.id]);
              if (deferred.rowCount) throw new PointCancellationAwaitingConfirmation();
            }
            // Late evidence on Point can never release a terminal retained at the original close.
            if (claim.budget !== 'ACTIVE' && (observation.channel === 'POINT' || observation.outcome === 'APPROVED')) {
              observation.resourceAvailable = false;
            }
            const receipt=(await client.query('SELECT sgci.record_external_check($1,$2::jsonb) id',[o.id,JSON.stringify(observation)])).rows[0].id;
            await beginReconciliation(client,o.id,receipt,this.now());
            if (claim.budget!=='ACTIVE' && !['APPROVED','CANCELLED','EXPIRED'].includes(checked.observation.outcome)) {
              await client.query("UPDATE sgci.external_reconciliation SET state='SUSPENDED',reason='CONTRADICTION' WHERE order_id=$1",[o.id]);
            }
          } else {
            await client.query('SELECT sgci.remember_external_identity($1,$2)', [o.id, checked.observation.externalId]);
            if (checked.qrData) {
              await client.query('UPDATE sgci.external_adapter_state SET qr_data=$2 WHERE order_id=$1 AND qr_data IS NULL', [o.id, checked.qrData]);
            }
          }
          await client.query('COMMIT');
        } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        if (kind==='QUERY') await this.pool.query('SELECT sgci.consolidate_external_sale($1)',[o.id]);
        result = { status: 'VERIFIED' };
      }
    } catch (error) {
      if (kind === 'CANCEL' && o.channel === 'POINT' && error instanceof OrdersTransportError && error.receivedStatus !== null) {
        pointCancelSaw202 = error.receivedStatus === 202;
      }
      authenticationFailure = error instanceof OrdersTransportError && error.category === 'AUTHENTICATION';
      result = error instanceof OrdersTransportError && error.category === 'RATE_LIMITED' ?
        { status: 'RATE_LIMITED', ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }) } :
        { status: error instanceof OrderContractError || error instanceof OrdersTransportError && error.category === 'AUTHENTICATION' ? 'INVALID' : 'UNCERTAIN' };
    } finally {
      // Lost writes stay visible; a later process can QUERY, never repeat CREATE/CANCEL automatically.
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const ended = await client.query('UPDATE sgci.external_adapter_state SET lease_token=NULL,lease_until=NULL WHERE order_id=$1 AND lease_token=$2 RETURNING order_id', [o.id, claim.token]);
        if (ended.rowCount) {
          await client.query('UPDATE sgci.external_command_attempts SET finished_at=$2,result=$3,point_cancel_saw_202=$4 WHERE id=$1',
            [claim.token,new Date(this.now()),result.status,o.channel === 'POINT' ? pointCancelSaw202 : null]);
          if (authenticationFailure) await client.query('UPDATE sgci.external_poll_accounts SET blocked=true WHERE account_id=$1 AND environment=$2', [o.accountId,o.environment]);
          if (kind === 'QUERY') {
            if (claim.budget==='ACTIVE') await finishQueryBudget(client,o,result,this.now(),authenticationFailure);
            else await finishReconciliation(client,o,result,this.now());
          }
          else if ((kind === 'CREATE' || kind === 'REPLAY') && result.status === 'VERIFIED') {
            await client.query("UPDATE sgci.external_poll_schedule SET state='READY',reason=NULL,next_at=$2 WHERE order_id=$1 AND reason='NO_ID'", [o.id,new Date(this.now()+2000)]);
          }
        }
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); completionError = error; } finally { client.release(); }
    }
    if (completionError) throw new HttpError('INTERNAL_ERROR');
    return result;
  }
  private async claim(o: Readonly<ExternalOperation>, kind: CommandKind, actor: Principal | undefined, deadline: number, intent?: QueryIntent) {
    const now = this.now();
    if (!Number.isFinite(now) || !Number.isFinite(deadline) || deadline <= now || deadline > now + 5000) throw new HttpError('INVALID_INPUT');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (actor) {
        const active = await client.query("SELECT id FROM sgci.users WHERE id=$1 AND active AND (id=$2 OR role='ADMINISTRADOR') AND (NOT $3 OR role='ADMINISTRADOR') FOR SHARE", [actor.userId,o.responsibleId,!!intent]);
        if (!active.rowCount) throw new HttpError('FORBIDDEN');
      }
      await client.query('INSERT INTO sgci.external_adapter_state(order_id) VALUES($1) ON CONFLICT DO NOTHING', [o.id]);
      const state = (await client.query('SELECT * FROM sgci.external_adapter_state WHERE order_id=$1 FOR UPDATE', [o.id])).rows[0]!;
      if (state.lease_until && state.lease_until.getTime() > now) { await client.query('COMMIT'); return null; }
      await registerQueryBudget(client,o,now);
      const account = (await client.query('SELECT blocked FROM sgci.external_poll_accounts WHERE account_id=$1 AND environment=$2', [o.accountId,o.environment])).rows[0]!;
      if (account.blocked) throw new HttpError('FORBIDDEN');
      let budget: QueryBudget = 'ACTIVE';
      if (kind==='QUERY') {
        const reconciliation=(await client.query('SELECT order_id FROM sgci.external_reconciliation WHERE order_id=$1',[o.id])).rowCount;
        if (intent || reconciliation) {
          const reserved=await reserveReconciliation(client,o,now,intent);
          if (!reserved) { await client.query('COMMIT'); return null; }
          budget=reserved;
        } else if (!await reserveQueryBudget(client,o,actor!==undefined,now)) { await client.query('COMMIT'); return null; }
      }
      if (kind !== 'QUERY') {
        const unpaid = await client.query(`SELECT o.id FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id
          JOIN sgci.sales s ON s.id=p.sale_id JOIN sgci.external_occupancy x ON x.order_id=o.id
          WHERE o.id=$1 AND p.state='PENDIENTE' AND s.state='PENDIENTE'`, [o.id]);
        if (!unpaid.rowCount) throw new HttpError('PAYMENT_CONFLICT');
        const attempts = (await client.query('SELECT kind,started_at,result FROM sgci.external_command_attempts WHERE order_id=$1', [o.id])).rows;
        if (attempts.some(a => a.kind === kind)) throw new HttpError('PAYMENT_CONFLICT');
        if (kind === 'CREATE') {
          const claimed = await client.query('SELECT sgci.claim_external_dispatch($1,$2) id', [actor!.userId,o.id]);
          if (!claimed.rows[0].id) throw new HttpError('PAYMENT_CONFLICT');
        } else if (kind === 'REPLAY') {
          const first = attempts.find(a => a.kind === 'CREATE');
          // Conservative local limits within the observed Point/QR intervals, not a provider guarantee.
          if (o.externalId !== null || !first || (first.result !== null && first.result !== 'UNCERTAIN') || now < first.started_at.getTime() || now - first.started_at.getTime() > (o.channel === 'POINT' ? 8000 : 9000) || state.remote_payment_id) throw new HttpError('PAYMENT_CONFLICT');
        } else {
          const tracking = (await client.query('SELECT state FROM sgci.external_poll_schedule WHERE order_id=$1', [o.id])).rows[0]!;
          // A previous created observation cannot override a later invalid/suspended query.
          if (tracking.state !== 'READY' || !o.externalId || !state.remote_created_at || state.remote_created_at.getTime()+900000<=now ||
            state.last_outcome !== 'PENDING' || !state.last_verified_at || now < state.last_verified_at.getTime() ||
            now - state.last_verified_at.getTime() > 30000) throw new HttpError('PAYMENT_CONFLICT');
        }
      }
      if (kind === 'QUERY' && budget!=='EXTRAORDINARY') deadline = Math.min(deadline, (await client.query(`SELECT deadline FROM sgci.${budget==='ACTIVE'?'external_poll_schedule':'external_reconciliation'} WHERE order_id=$1`, [o.id])).rows[0].deadline.getTime());
      const token = randomUUID();
      await client.query(`INSERT INTO sgci.external_command_attempts(id,order_id,kind,started_at,query_budget,query_purpose,request_id,actor_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [token,o.id,kind,new Date(now),kind==='QUERY'?budget:null,kind==='QUERY'?intent?.purpose??'STATUS':null,intent?.requestId??null,actor?.userId??null]);
      await client.query('UPDATE sgci.external_adapter_state SET lease_token=$2,lease_until=$3 WHERE order_id=$1', [o.id,token,new Date(deadline)]);
      const incident=!!intent && !!(await client.query('SELECT order_id FROM sgci.external_incidents WHERE order_id=$1',[o.id])).rowCount;
      await client.query('COMMIT');
      return { token, deadline, budget, incident, paymentId: state.remote_payment_id as string | null, cancelKey: state.cancel_key as string };
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
