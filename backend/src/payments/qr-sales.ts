import { Router } from 'express';
import type { AuthService } from '../auth/service.ts';
import type { Principal } from '../auth/identity.ts';
import { authorize } from '../auth/identity.ts';
import { requireSession } from '../auth/http.ts';
import type { assistedSaleReader } from '../fiscal/assisted.ts';
import { SaleService, saleFields } from '../sales/service.ts';
import { ExternalPaymentService } from '../sales/external.ts';
import { PaymentCommands } from './commands.ts';
import { PaymentPolling } from './polling.ts';
import { OrdersProvider } from './orders-provider.ts';
import { openLocalPaymentScope } from './local-scope.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { checkQrAuthorization, verifyStoredQrGrant } from './qr-sandbox.ts';
import type { openQrSandbox } from './qr-sandbox.ts';

export async function createQrSales(auth: AuthService, sandbox: Awaited<ReturnType<typeof openQrSandbox>>, now = Date.now, simulated = false,
  fiscal?: ReturnType<typeof assistedSaleReader>) {
  const { pool } = auth;
  const scope = await openLocalPaymentScope(pool);
  const { resource, grant, transport } = sandbox;
  await verifyStoredQrGrant(pool,grant,now());
  const provider = new OrdersProvider(pool, scope, resource, transport, now);
  const sales = new SaleService(pool);
  const core = new ExternalPaymentService(pool, scope);
  const commands = new PaymentCommands(pool, scope, now);
  const polling = new PaymentPolling(pool, scope, now);
  const router = Router();
  const path = '/sales/:id/qr';
  router.use(path, requireSession(auth, undefined, undefined, true), (req, res, next) => {
    if (res.locals.principal.channel !== 'WEB') throw new HttpError('NOT_FOUND');
    checkQrAuthorization(grant, now());
    if (Object.keys(req.query).length || req.method === 'POST' && !req.is('application/json')) throw new HttpError('INVALID_INPUT');
    next();
  });
  const read = async (actor: Principal, id: unknown) => {
    const key = productId(id);
    const sale = fiscal ? await fiscal.readSale(actor, key) : await sales.get(actor, key);
    authorize(actor, 'sales.recover', sale.responsible.id);
    return sale;
  };
  const state = async (id: string) => (await pool.query(`SELECT m.campaign_id=$6 current_campaign, o.id, o.external_id, a.remote_created_at,
    CASE WHEN x.order_id IS NOT NULL AND p.state='PENDIENTE' AND a.remote_created_at + interval '15 minutes' > $2
         AND COALESCE(a.last_outcome,'PENDING')='PENDING'
         THEN a.qr_data END qr_data,
    (x.order_id IS NOT NULL AND a.remote_created_at + interval '15 minutes' > $2 AND p.state='PENDIENTE') payable,
    first.started_at,first.result, COALESCE(s.reason,'') suspension,
    (SELECT result FROM sgci.external_command_attempts WHERE order_id=o.id ORDER BY started_at DESC LIMIT 1) last_result,
    EXISTS(SELECT 1 FROM sgci.external_command_attempts WHERE order_id=o.id AND kind='CANCEL') cancel_requested,
    EXISTS(SELECT 1 FROM sgci.external_command_attempts WHERE order_id=o.id AND kind='REPLAY') replayed,
    EXISTS(SELECT 1 FROM sgci.external_incident_resolutions WHERE order_id=o.id) resolved,
    (SELECT id FROM sgci.external_refund_evidence WHERE order_id=o.id LIMIT 1) refund_evidence
    FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id
    LEFT JOIN sgci.qr_campaign_orders m ON m.order_id=o.id
    LEFT JOIN sgci.external_occupancy x ON x.order_id=o.id LEFT JOIN sgci.external_adapter_state a ON a.order_id=o.id
    LEFT JOIN sgci.external_command_attempts first ON first.order_id=o.id AND first.kind='CREATE'
    LEFT JOIN sgci.external_poll_schedule s ON s.order_id=o.id
    WHERE p.sale_id=$1 AND o.channel='QR' AND o.environment='test' AND o.account_id=$3 AND o.application_id=$4 AND o.resource_id=$5`,
    [id,new Date(now()),resource.accountId,resource.applicationId,resource.resourceId,grant.campaignId])).rows[0];
  router.get(path, async (req,res) => {
    const actor: Principal = res.locals.principal;
    const sale = await read(actor,req.params.id);
    const row = await state(sale.id);
    const budget = sale.payment ? undefined : (await pool.query(`SELECT count(*) < $2::int AND
      coalesce(sum(amount),0) + $3::numeric <= $4::numeric AS available
      FROM sgci.qr_campaign_orders WHERE campaign_id=$1`,[grant.campaignId,grant.maxOrders,sale.total,grant.maxTotalAmount])).rows[0];
    res.json({ sale, qr: { enabled: true, simulated, canStart: budget?.available === true, recoveryOnly: !!row && !row.current_campaign,
      data: !row?.current_campaign || row.cancel_requested || row.suspension === 'INVALID' ? null : row?.qr_data ?? null,
      created: !!row?.external_id, canPresent: !!row?.current_campaign && !!row?.payable && !row.cancel_requested && row.suspension !== 'INVALID',
      cancelRequested: !!row?.cancel_requested, canCancel: !!row?.current_campaign && grant.allowCancellation === true && !row?.cancel_requested,
      lastResult: row?.last_result ?? null, canDispatch: !!row?.current_campaign && !row.started_at,
      canReplay: !!row?.current_campaign && grant.allowReplay === true && !!row?.started_at && !row.external_id && !row.replayed && (!row.result || row.result === 'UNCERTAIN') &&
        now() - row.started_at.getTime() <= 9000, canResume: row?.suspension === 'BUDGET',
      canInspect: grant.allowAdministrativeQuery === true && actor.role === 'ADMINISTRADOR' && !row?.resolved &&
        (sale.payment?.state === 'CANCELADO' || !!sale.payment?.external?.requiresAdministrator),
      canResolve: grant.allowAdministrativeQuery === true && actor.role === 'ADMINISTRADOR' && !!row?.refund_evidence && !row.resolved } });
  });
  router.post(path + '/start', async (req,res) => {
    const sale = await read(res.locals.principal,req.params.id);
    const id = await core.prepare(res.locals.principal, sale.id, { ...saleFields(req.body,['revisionId','accepted']), instrument: null }, resource,grant.campaignId);
    await commands.execute(id,'CREATE',provider,res.locals.principal);
    res.json({ sale: await read(res.locals.principal,sale.id) });
  });
  router.post(path + '/:action', async (req,res) => {
    const actor: Principal = res.locals.principal;
    const sale = await read(actor,req.params.id);
    const row = await state(sale.id);
    if (!row || sale.payment?.channel !== 'QR') throw new HttpError('PAYMENT_CONFLICT');
    const action = req.params.action;
    if (typeof action !== 'string') throw new HttpError('INVALID_INPUT');
    if (!row.current_campaign && ['cancel','dispatch','replay'].includes(action)) throw new HttpError('FORBIDDEN');
    if (action === 'cancel' && !grant.allowCancellation || action === 'replay' && !grant.allowReplay ||
        ['verify-refund','inspect-incident','resolve-incident'].includes(action) && !grant.allowAdministrativeQuery) {
      throw new HttpError('FORBIDDEN');
    }
    if (action === 'verify-refund' || action === 'inspect-incident') {
      const { requestId } = saleFields(req.body, ['requestId']);
      if (typeof requestId !== 'string' || (action === 'verify-refund' || sale.payment.state !== 'CANCELADO') &&
          !sale.payment.external?.requiresAdministrator) throw new HttpError('INVALID_INPUT');
      await polling.administrativeQuery(actor,row.id,provider,{purpose:action === 'verify-refund' ? 'REFUND' : 'STATUS',requestId});
    } else {
      saleFields(req.body, []);
      switch (action) {
        case 'recover':
        case 'resume':
          await polling.recover(actor,row.id,provider,action === 'resume');
          break;
        case 'replay':
        case 'dispatch':
        case 'cancel':
          await commands.execute(row.id,action === 'replay' ? 'REPLAY' : action === 'dispatch' ? 'CREATE' : 'CANCEL',provider,actor);
          break;
        case 'resolve-incident':
          if (!row.refund_evidence) throw new HttpError('PAYMENT_CONFLICT');
          await polling.resolveLateApproval(actor,row.id,row.refund_evidence);
          break;
        default: throw new HttpError('NOT_FOUND');
      }
    }
    res.json({ sale: await read(actor,req.params.id) });
  });
  return { router, tick: async () => {
    checkQrAuthorization(grant,now());
    return polling.tick(async () => provider,1,resource);
  }, until: Date.parse(grant.authorizedUntil) };
}
