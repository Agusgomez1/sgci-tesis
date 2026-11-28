import type { PoolClient } from 'pg';
import type { ExternalOperation } from '../sales/provider.ts';
import type { CommandResult } from './commands.ts';

// Local engineering limits, NOT claimed provider quotas. One shared budget for automatic/manual GET.
export async function registerQueryBudget(c: PoolClient, o: ExternalOperation, now: number) {
  await c.query(`INSERT INTO sgci.external_poll_schedule(order_id,cycle_started_at,deadline,next_at)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [o.id,new Date(now),new Date(now+30000),new Date(now+2000)]);
  await c.query(`INSERT INTO sgci.external_poll_accounts(account_id,environment,next_at) VALUES($1,$2,$3)
    ON CONFLICT DO NOTHING`, [o.accountId,o.environment,new Date(now)]);
}
export async function reserveQueryBudget(c: PoolClient, o: ExternalOperation, manual: boolean, now: number) {
  const account = (await c.query('SELECT * FROM sgci.external_poll_accounts WHERE account_id=$1 AND environment=$2 FOR UPDATE', [o.accountId,o.environment])).rows[0]!;
  const s = (await c.query('SELECT * FROM sgci.external_poll_schedule WHERE order_id=$1 FOR UPDATE', [o.id])).rows[0]!;
  // A deadline cannot turn a protected suspension/final result into a resumable budget pause.
  if (s.state !== 'READY') return false;
  if (s.attempts >= 6 || s.total_attempts >= 18 || now >= s.deadline.getTime()) {
    await c.query("UPDATE sgci.external_poll_schedule SET state='SUSPENDED',reason='BUDGET' WHERE order_id=$1", [o.id]); return false;
  }
  if (account.blocked || account.next_at.getTime() > now || !manual && s.next_at.getTime() > now) return false;
  await c.query('UPDATE sgci.external_poll_accounts SET next_at=$3 WHERE account_id=$1 AND environment=$2', [o.accountId,o.environment,new Date(now+1000)]);
  await c.query('UPDATE sgci.external_poll_schedule SET attempts=attempts+1,total_attempts=total_attempts+1 WHERE order_id=$1', [o.id]);
  return true;
}
export async function finishQueryBudget(c: PoolClient, o: ExternalOperation, result: CommandResult, now: number, authenticationFailure: boolean) {
  if (authenticationFailure) await c.query('UPDATE sgci.external_poll_accounts SET blocked=true WHERE account_id=$1 AND environment=$2', [o.accountId,o.environment]);
  const s = (await c.query(`SELECT s.*,a.last_outcome FROM sgci.external_poll_schedule s
    JOIN sgci.external_adapter_state a USING(order_id) WHERE s.order_id=$1 FOR UPDATE OF s`, [o.id])).rows[0]!;
  // Duplicate/stale completions also preserve the original cause and final state.
  if (s.state !== 'READY') return;
  let next = now + Math.min(8000, 2000 * 2 ** Math.max(0, s.attempts-1));
  let state = 'READY', reason: string | null = null;
  if (result.status === 'RATE_LIMITED') {
    if (result.retryAt !== undefined) {
      next = Math.max(next, result.retryAt);
      await c.query('UPDATE sgci.external_poll_accounts SET next_at=GREATEST(next_at,$3) WHERE account_id=$1 AND environment=$2', [o.accountId,o.environment,new Date(next)]);
    }
  }
  // Specific safety/identity/result causes outrank exhaustion; only exhaustion alone is resumable.
  if (authenticationFailure || result.status === 'INVALID') { state = 'SUSPENDED'; reason = 'INVALID'; }
  else if (result.status === 'VERIFIED' && s.last_outcome === 'APPROVED') { state = 'FINISHED'; reason = 'APPROVED'; }
  else if (result.status === 'VERIFIED' && ['CANCELLED','EXPIRED','REJECTED','REVIEW'].includes(s.last_outcome)) { state = 'SUSPENDED'; reason = 'RECONCILIATION'; }
  else if (o.externalId === null) { state = 'SUSPENDED'; reason = 'NO_ID'; }
  else if (result.status === 'RATE_LIMITED' && result.retryAt === undefined) { state = 'SUSPENDED'; reason = 'RETRY_AFTER'; }
  else if (s.attempts >= 6 || s.total_attempts >= 18 || next >= s.deadline.getTime()) { state = 'SUSPENDED'; reason = 'BUDGET'; }
  await c.query('UPDATE sgci.external_poll_schedule SET next_at=$2,state=$3,reason=$4 WHERE order_id=$1', [o.id,new Date(next),state,reason]);
}
