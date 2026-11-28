import type { PoolClient } from 'pg';
import type { ExternalOperation } from '../sales/provider.ts';
import type { CommandResult } from './commands.ts';

export const reconciliationOffsets = Object.freeze([60000,300000,900000,3600000,21600000,86100000]);
export type QueryBudget = 'ACTIVE' | 'RECONCILIATION' | 'EXTRAORDINARY';
export type QueryIntent = { purpose: 'STATUS' | 'REFUND'; requestId: string };
const protectedReasons = ['INVALID','RETRY_AFTER','NO_ID','CONTRADICTION'];

/** Same transaction as the core evidence. First evidence/horizon never reset. */
export async function beginReconciliation(c: PoolClient, id: string, check: string, now: number) {
  await c.query(`INSERT INTO sgci.external_reconciliation(order_id,first_check_id,started_at,deadline,next_at)
    SELECT $1,id,$3,$3::timestamptz+interval '24 hours',$3::timestamptz+interval '1 minute'
    FROM sgci.external_checks WHERE id=$2 AND order_id=$1 AND outcome IN ('CANCELLED','EXPIRED') ON CONFLICT DO NOTHING`,[id,check,new Date(now)]);
}

export async function reserveReconciliation(c: PoolClient, o: ExternalOperation, now: number, intent?: QueryIntent): Promise<QueryBudget | false> {
  const account=(await c.query('SELECT * FROM sgci.external_poll_accounts WHERE account_id=$1 AND environment=$2 FOR UPDATE',[o.accountId,o.environment])).rows[0]!;
  const active=(await c.query('SELECT * FROM sgci.external_poll_schedule WHERE order_id=$1 FOR UPDATE',[o.id])).rows[0]!;
  const r=(await c.query('SELECT * FROM sgci.external_reconciliation WHERE order_id=$1 FOR UPDATE',[o.id])).rows[0];
  if (!r || now<r.started_at.getTime() || account.blocked || account.next_at.getTime()>now || protectedReasons.includes(active.reason) || protectedReasons.includes(r.reason) || r.state==='FINISHED') return false;
  const incident=(await c.query('SELECT order_id FROM sgci.external_incidents WHERE order_id=$1',[o.id])).rowCount;
  if (intent?.purpose==='REFUND' && !incident) return false;
  if (intent && (await c.query('SELECT id FROM sgci.external_command_attempts WHERE request_id=$1',[intent.requestId])).rowCount) return false;
  const exhausted=r.attempts>=6 || now>=r.deadline.getTime();
  if (!intent && incident) {
    await c.query("UPDATE sgci.external_reconciliation SET state='SUSPENDED',reason='LATE_APPROVAL' WHERE order_id=$1",[o.id]); return false;
  }
  if (!intent && r.state!=='READY') return false;
  if (!intent && exhausted) {
    await c.query("UPDATE sgci.external_reconciliation SET state='SUSPENDED',reason=$2 WHERE order_id=$1",[o.id,now>=r.deadline.getTime()?'HORIZON':'BUDGET']); return false;
  }
  // Extraordinary requests are one GET per explicit administrative intent; never a new cycle.
  if (intent && !exhausted && !incident && now<r.next_at.getTime()) return false;
  if (!intent && now<r.next_at.getTime()) return false;
  const budget=exhausted?'EXTRAORDINARY':'RECONCILIATION';
  const next=Math.max(r.next_at.getTime(),r.started_at.getTime()+(reconciliationOffsets.find(offset=>r.started_at.getTime()+offset>now)??86400000));
  // Reserve the next slot before I/O too: a killed executor cannot replay a missed interval.
  await c.query(`UPDATE sgci.external_reconciliation SET ${exhausted?'extraordinary_attempts=extraordinary_attempts+1':'attempts=attempts+1'},next_at=$2 WHERE order_id=$1`,[o.id,new Date(next)]);
  await c.query('UPDATE sgci.external_poll_accounts SET next_at=$3 WHERE account_id=$1 AND environment=$2',[o.accountId,o.environment,new Date(now+1000)]);
  return budget;
}

export async function finishReconciliation(c: PoolClient, o: ExternalOperation, result: CommandResult, now: number) {
  const r=(await c.query('SELECT * FROM sgci.external_reconciliation WHERE order_id=$1 FOR UPDATE',[o.id])).rows[0]!;
  if (protectedReasons.includes(r.reason) || r.state==='FINISHED') return;
  const incident=(await c.query('SELECT order_id FROM sgci.external_incidents WHERE order_id=$1',[o.id])).rowCount;
  const resolved=(await c.query('SELECT order_id FROM sgci.external_incident_resolutions WHERE order_id=$1',[o.id])).rowCount;
  // Skip missed slots, rather than issuing catch-up bursts. Clock rollback never moves a due date back.
  let next=Math.max(r.next_at.getTime(),r.started_at.getTime()+(reconciliationOffsets.find(offset=>r.started_at.getTime()+offset>now)??86400000));
  if (result.status==='RATE_LIMITED' && result.retryAt!==undefined) {
    next=Math.max(next,result.retryAt);
    await c.query('UPDATE sgci.external_poll_accounts SET next_at=GREATEST(next_at,$3) WHERE account_id=$1 AND environment=$2',[o.accountId,o.environment,new Date(result.retryAt)]);
  }
  const reason=result.status==='INVALID'?'INVALID':result.status==='RATE_LIMITED' && result.retryAt===undefined?'RETRY_AFTER':
    resolved?'RESOLVED':incident?'LATE_APPROVAL':now>=r.deadline.getTime()?'HORIZON':r.attempts>=6?'BUDGET':null;
  await c.query('UPDATE sgci.external_reconciliation SET next_at=$2,state=$3,reason=$4 WHERE order_id=$1',[o.id,new Date(next),resolved?'FINISHED':reason?'SUSPENDED':'READY',reason]);
}
