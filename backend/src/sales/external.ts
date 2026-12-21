import type { Pool } from 'pg';
import { formatArs, parseArs } from '../shared/money.ts';
import { assertLocalPaymentScope } from '../payments/local-scope.ts';
import type { LocalPaymentScope } from '../payments/local-scope.ts';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { SaleService, saleDomain, saleFields } from './service.ts';
import type { ExternalOperation, ExternalProvider, ProviderObservation } from './provider.ts';

/** Server configuration only. Never populated from a sale request or browser. */
export interface ExternalResource {
  channel: 'QR' | 'POINT'; accountId: string; applicationId: string;
  environment: 'test' | 'production'; resourceId: string;
}

/** Deliberately not registered in HTTP: adapters must first pass their official gates. */
export class ExternalPaymentService {
  private pool: Pool;
  private sales: SaleService;
  private scope: LocalPaymentScope | undefined;
  constructor(pool: Pool, scope?: LocalPaymentScope) { this.pool = pool; this.sales = new SaleService(pool); this.scope = scope; }

  async prepare(principal: Principal, value: unknown, body: unknown, resource: ExternalResource, qrCampaignId?: string) {
    assertLocalPaymentScope(this.scope, this.pool);
    const id = productId(value);
    const input = saleFields(body, ['revisionId', 'accepted', 'instrument']);
    if (input.accepted !== true || (resource.channel === 'QR' ? input.instrument !== null :
      (input.instrument !== 'DEBITO' && input.instrument !== 'CREDITO'))) throw new HttpError('INVALID_INPUT');
    const sale = await this.sales.getOwn(principal, id);
    authorize(principal, 'sales.collect', sale.responsible.id);
    const revision = productId(input.revisionId);
    const result = await saleDomain(() => this.pool.query<{ id: string }>(
      qrCampaignId !== undefined ? 'SELECT sgci.start_qr_campaign_payment($1,$2,$3,$4) id' : 'SELECT sgci.start_external_payment($1,$2,$3,$4,$5,$6,$7,$8,$9) id',
      qrCampaignId !== undefined ? [principal.userId,id,revision,qrCampaignId] : [principal.userId, id, revision, resource.channel, resource.accountId, resource.applicationId,
        resource.environment, resource.resourceId, input.instrument]), principal.role === 'ADMINISTRADOR');
    return result.rows[0]!.id;
  }

  async operation(value: unknown, provider: ExternalProvider): Promise<Readonly<ExternalOperation>> {
    assertLocalPaymentScope(this.scope, this.pool);
    const id = productId(value);
    const { rows } = await this.pool.query<ExternalOperation>(`SELECT o.id,o.payment_id "paymentId",p.sale_id "saleId",
      p.responsible_id "responsibleId",o.provider,o.channel,o.account_id "accountId",o.application_id "applicationId",
      o.environment,o.resource_id "resourceId",p.instrument,p.amount::text,p.currency,o.external_reference::text reference,
      o.idempotency_key::text "idempotencyKey",o.creation_body "creationBody",o.external_id "externalId",d.attempted_at "attemptedAt"
      FROM sgci.external_orders o JOIN sgci.payments p ON p.id=o.payment_id JOIN sgci.external_dispatch d ON d.order_id=o.id WHERE o.id=$1`, [id]);
    const order = rows[0]; if (!order) throw new HttpError('NOT_FOUND');
    for (const field of ['channel','accountId','applicationId','environment','resourceId'] as const) {
      if (order[field] !== provider.resource[field]) throw new HttpError('PAYMENT_CONFLICT');
    }
    return Object.freeze({ ...order, amount: formatArs(parseArs(order.amount)) });
  }

  async dispatch(principal: Principal, value: unknown, provider: ExternalProvider) {
    this.assertCoreDoubleProvider(provider);
    const order = await this.operation(value, provider);
    authorize(principal, 'sales.collect', order.responsibleId);
    // Autocommit BEFORE network. A lost response (including this claim's response) never retries creation.
    const claim = await saleDomain(() => this.pool.query('SELECT sgci.claim_external_dispatch($1,$2) attempt', [principal.userId,order.id]));
    if (!claim.rows[0].attempt) return { status: 'UNCERTAIN' as const };
    let identity: string;
    try { identity = (await provider.create(order)).externalId; }
    catch { return { status: 'UNCERTAIN' as const }; }
    if (typeof identity !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(identity)) return { status: 'UNCERTAIN' as const };
    await saleDomain(() => this.pool.query('SELECT sgci.remember_external_identity($1,$2)', [order.id,identity]));
    return this.refresh(order.id, provider);
  }

  async recover(principal: Principal, value: unknown, provider: ExternalProvider) {
    this.assertCoreDoubleProvider(provider);
    const order = await this.operation(value, provider);
    authorize(principal, 'sales.recover', order.responsibleId);
    const active = await this.pool.query(`SELECT id FROM sgci.users WHERE id=$1 AND active AND (id=$2 OR role='ADMINISTRADOR')`, [principal.userId,order.responsibleId]);
    if (!active.rowCount) throw new HttpError('FORBIDDEN');
    // An already committed approval can finish even if a later provider query is unavailable.
    await this.pool.query('SELECT sgci.consolidate_external_sale($1)', [order.id]);
    return this.refresh(order.id, provider);
  }

  /** Internal event/recovery entry, NOT an HTTP endpoint. A Webhook is only a hint to query.
   * Its adapter must authenticate before scheduling this call; raw event data never approves a payment.
   * Accepted facts may arrive after logout/deactivation, without authorizing another creation.
   */
  async refresh(value: unknown, provider: ExternalProvider) {
    this.assertCoreDoubleProvider(provider);
    const order = await this.operation(value, provider);
    let observation;
    try { observation = await provider.lookup(order); }
    catch { return { status: 'UNCERTAIN' as const }; }
    if (observation === null) return { status: 'UNCERTAIN' as const };
    return this.record(order.id, observation);
  }

  private assertCoreDoubleProvider(provider: ExternalProvider) {
    assertLocalPaymentScope(this.scope, this.pool);
    if (provider.execution === 'DURABLE_COMMANDS') throw new HttpError('FORBIDDEN');
  }

  /** Internal checked-query boundary shared with the local command/polling preparation. */
  async record(value: unknown, observation: ProviderObservation) {
    assertLocalPaymentScope(this.scope, this.pool);
    const order = { id: productId(value) };
    // Separate commits are intentional: approval/evidence survive a consolidation crash.
    const result = await saleDomain(() => this.pool.query<{ receipt: string }>(
      'SELECT sgci.record_external_check($1,$2::jsonb) receipt', [order.id,JSON.stringify(observation)]));
    await this.pool.query('SELECT sgci.consolidate_external_sale($1)', [order.id]);
    return { status: 'VERIFIED' as const, receipt: result.rows[0]!.receipt };
  }
}
