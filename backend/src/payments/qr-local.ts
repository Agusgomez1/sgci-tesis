import {simulatedOrder} from './simulated-order.ts';
import type { Pool } from 'pg';
import { HttpError } from '../http/errors.ts';
import type { ExternalResource } from '../sales/external.ts';
import { privateJson, qrOrdersTransport, verifyStoredQrGrant } from './qr-sandbox.ts';
import type { QrAuthorization } from './qr-sandbox.ts';

// Standalone substitute provider with its own PostgreSQL records, available only in the rehearsal database.
export async function openQrLocal(pool: Pool, grantPath: string) {
  const db = (await pool.query('SELECT current_database() db,current_user AS role,host(inet_server_addr()) address')).rows[0];
  if (process.env.NODE_ENV !== 'test' || db.db !== 'sgci_qr_local_test' || db.role !== 'sgci_qr_runtime' ||
      db.address !== '127.0.0.1') throw new HttpError('FORBIDDEN');
  const grant: QrAuthorization = Object.freeze(await privateJson(grantPath));
  await verifyStoredQrGrant(pool,grant);
  const resource: ExternalResource = {channel:'QR', environment:'test', accountId:grant.accountId,
    applicationId:grant.applicationId, resourceId:grant.resourceId};
  const transport = qrOrdersTransport(pool,grant,async q => {
    const create = q.method === 'POST' && q.path === '/v1/orders';
    const id = create ? 'ORD'+q.key : q.path.split('/')[3];
    if (create) {
      await pool.query('INSERT INTO rehearsal.orders(id,body) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,q.body]);
    } else if (q.method === 'POST') {
      const canceled = await pool.query(`UPDATE rehearsal.orders SET canceled=true WHERE id=$1
        AND clock_timestamp()<created_at+interval '12 seconds' RETURNING id`,[id]);
      return {authenticated:true,status:canceled.rowCount ? 200 : 409};
    }
    const row = (await pool.query(`SELECT body,created_at,canceled,
      clock_timestamp()>=created_at+interval '12 seconds' approved FROM rehearsal.orders WHERE id=$1`,[id])).rows[0];
    if (!row || create && row.body !== q.body) return {authenticated:true,status:409};
    const status = row.canceled ? 'canceled' : row.approved && !create ? 'processed' : 'created';
    return {authenticated:true,status:create?201:200,body:simulatedOrder(row.body,id!,row.created_at,status,resource)};
  });
  return {resource,grant,transport};
}
