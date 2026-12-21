import { isDeepStrictEqual } from 'node:util';
import type { Pool } from 'pg';
import { assertLocalPaymentScope } from './local-scope.ts';
import type { LocalPaymentScope } from './local-scope.ts';
import { buildOrderBody, inspectOrder, inspectRefund, inspectIncidentOrder, OrderContractError } from './orders-contract.ts';
import type { CheckedOrder, CheckedRefund } from './orders-contract.ts';
import type { ExternalResource } from '../sales/external.ts';
import type { ExternalOperation, ExternalProvider } from '../sales/provider.ts';
import type { ProviderObservation } from '../sales/provider.ts';
import { HttpError } from '../http/errors.ts';

/** Injected transport only: no URL, token, credential loader, SDK or network implementation. */
export interface OrdersRequest { method: 'POST' | 'GET'; path: string; body?: string; key?: string; signal: AbortSignal }
export interface OrdersResponse { authenticated: boolean; status: number; body?: unknown; retryAfter?: string }
export interface OrdersTransport { send(request: OrdersRequest): Promise<OrdersResponse> }
export class OrdersTransportError extends Error {
  readonly category: 'UNAVAILABLE' | 'AUTHENTICATION' | 'HTTP' | 'RATE_LIMITED';
  readonly retryAt: number | undefined;
  readonly receivedStatus: number | null;
  constructor(category: OrdersTransportError['category'], retryAt?: number, receivedStatus: number | null = null) {
    super(category); this.category = category; this.retryAt = retryAt; this.receivedStatus = receivedStatus;
  }
}
export function retryAfterTime(value: string | undefined, now: number): number | undefined {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  const delta = /^(0|[1-9][0-9]{0,5})$/.test(value) ? Number(value) * 1000 : undefined;
  const date = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value) ? Date.parse(value) : NaN;
  const result = delta === undefined ? date : now + delta;
  return Number.isFinite(result) && result >= now ? Math.max(now + 1000, result) : undefined;
}

export class OrdersProvider implements ExternalProvider {
  get execution(): 'DURABLE_COMMANDS' { return 'DURABLE_COMMANDS'; }
  readonly resource: Readonly<ExternalResource>;
  private pool: Pool; private scope: LocalPaymentScope; private transport: OrdersTransport;
  private now: () => number;
  constructor(pool: Pool, scope: LocalPaymentScope, resource: ExternalResource, transport: OrdersTransport, now: () => number) {
    assertLocalPaymentScope(scope, pool);
    if (resource.environment !== 'test') throw new OrderContractError();
    this.pool = pool; this.scope = scope; this.resource = Object.freeze({ ...resource }); this.transport = transport; this.now = now;
  }
  private correlate(o: Readonly<ExternalOperation>) {
    assertLocalPaymentScope(this.scope, this.pool);
    for (const key of ['channel','accountId','applicationId','environment','resourceId'] as const) {
      if (o[key] !== this.resource[key]) throw new OrderContractError();
    }
  }
  private async request(q: Omit<OrdersRequest, 'signal'>, expected: readonly number[], deadline: number) {
    assertLocalPaymentScope(this.scope, this.pool);
    const wait = Math.min(5000, deadline - this.now());
    if (wait <= 0) throw new OrdersTransportError('UNAVAILABLE');
    const abort = new AbortController(); let timer: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([this.transport.send({ ...q, signal: abort.signal }), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { abort.abort(); reject(new OrdersTransportError('UNAVAILABLE')); }, wait);
      })]);
      const status = response.authenticated === true && Number.isInteger(response.status) &&
        response.status >= 200 && response.status <= 599 ? response.status : null;
      if (this.now() >= deadline) throw new OrdersTransportError('UNAVAILABLE', undefined, status);
      if (response.authenticated !== true || [401,403].includes(response.status)) throw new OrdersTransportError('AUTHENTICATION', undefined, status);
      if (response.status === 429) throw new OrdersTransportError('RATE_LIMITED', retryAfterTime(response.retryAfter, this.now()), status);
      if (!expected.includes(response.status)) throw new OrdersTransportError('HTTP', undefined, status);
      return response;
    } catch (error) {
      if (error instanceof OrdersTransportError) throw error;
      throw new OrdersTransportError('UNAVAILABLE');
    } finally { clearTimeout(timer); abort.abort(); }
  }
  async createChecked(o: Readonly<ExternalOperation>, deadline: number): Promise<CheckedOrder> {
    this.correlate(o);
    let stored: unknown;
    try { stored = JSON.parse(o.creationBody); } catch { throw new OrderContractError(); }
    if (!isDeepStrictEqual(stored, JSON.parse(buildOrderBody(o)))) throw new OrderContractError();
    const r = await this.request({ method: 'POST', path: '/v1/orders', body: o.creationBody, key: o.idempotencyKey }, [201], deadline);
    const checked = inspectOrder(o, r.body);
    if (checked.observation.outcome !== 'PENDING' || checked.atTerminal) throw new OrderContractError();
    if (o.channel === 'QR') {
      const value = (r.body as { type_response?: { qr_data?: unknown } }).type_response?.qr_data;
      // An optional unusable dynamic code must never cause a second creation.
      if (typeof value === 'string' && /^000201[ -~]{1,2042}$/.test(value)) checked.qrData = value;
    }
    return checked;
  }
  async queryChecked(o: Readonly<ExternalOperation>, deadline: number, paymentId?: string, incident = false): Promise<CheckedOrder | CheckedRefund | null> {
    this.correlate(o);
    if (o.externalId === null) return null;
    if (!/^ORD[A-Za-z0-9_-]{1,125}$/.test(o.externalId)) throw new OrderContractError();
    const r = await this.request({ method: 'GET', path: `/v1/orders/${o.externalId}` }, [200], deadline);
    return incident ? inspectIncidentOrder(o,r.body,paymentId??'') : inspectOrder(o, r.body, paymentId);
  }
  async cancel(o: Readonly<ExternalOperation>, key: string, deadline: number): Promise<'ACCEPTED' | 'POINT_ASYNC_202'> {
    this.correlate(o);
    // Only the accredited created/debit Point path. No at_terminal override header.
    if ((o.channel !== 'QR' && o.instrument !== 'DEBITO') || !/^ORD[A-Za-z0-9_-]{1,125}$/.test(o.externalId ?? '')) throw new OrderContractError();
    const response = await this.request({ method: 'POST', path: `/v1/orders/${o.externalId}/cancel`, key }, [200,202], deadline);
    return o.channel === 'POINT' && response.status === 202 ? 'POINT_ASYNC_202' : 'ACCEPTED';
  }
  async queryRefundChecked(o: Readonly<ExternalOperation>, deadline: number, paymentId: string) {
    this.correlate(o);
    if (!/^ORD[A-Za-z0-9_-]{1,125}$/.test(o.externalId ?? '')) throw new OrderContractError();
    const r=await this.request({method:'GET',path:`/v1/orders/${o.externalId}`},[200],deadline);
    return inspectRefund(o,r.body,paymentId);
  }
  // These interface entries are intentionally closed, even when invoked directly or wrapped.
  // PaymentCommands owns creation/query/cancel, after persisting its intent, lease and budget.
  async create(_o: Readonly<ExternalOperation>): Promise<{ externalId: string }> {
    throw new HttpError('FORBIDDEN');
  }
  async lookup(_o: Readonly<ExternalOperation>): Promise<ProviderObservation | null> {
    throw new HttpError('FORBIDDEN');
  }
}
