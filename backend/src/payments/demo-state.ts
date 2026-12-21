import type { Pool, PoolClient } from 'pg';

export async function demoState(reader: Pool | PoolClient,id: string) {
  return (await reader.query(`SELECT CASE WHEN o.channel='QR' AND
      a.remote_created_at+interval '15 minutes'>clock_timestamp() THEN a.qr_data END qr,
      CASE WHEN o.external_id IS NULL AND c.id IS NULL THEN 'dispatch'
           WHEN o.external_id IS NULL AND (c.result='UNCERTAIN' OR c.result IS NULL)
             AND c.started_at+CASE WHEN o.channel='POINT' THEN interval '8 seconds' ELSE interval '9 seconds' END>=clock_timestamp()
             AND NOT EXISTS(SELECT FROM sgci.external_command_attempts WHERE order_id=o.id AND kind='REPLAY') THEN 'replay' END retry
      FROM sgci.external_orders o JOIN sgci.external_occupancy x ON x.order_id=o.id JOIN sgci.payments p ON p.id=o.payment_id
      LEFT JOIN sgci.external_adapter_state a ON a.order_id=o.id
      LEFT JOIN sgci.external_command_attempts c ON c.order_id=o.id AND c.kind='CREATE'
      WHERE p.sale_id=$1 AND p.state='PENDIENTE'`,[id])).rows[0];
}
