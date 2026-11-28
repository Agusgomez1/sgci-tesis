import type { ExternalOperation } from '../../src/sales/provider.ts';
import { buildOrderBody } from '../../src/payments/orders-contract.ts';
export const operation = (channel: 'POINT' | 'QR' = 'POINT'): ExternalOperation => ({
  id: 'synthetic', paymentId: 'synthetic-payment', saleId: 'synthetic-sale', responsibleId: 'synthetic-actor',
  provider: 'MERCADO_PAGO', channel, accountId: '123', applicationId: '456', environment: 'test',
  resourceId: 'LOCAL_RESOURCE', instrument: channel === 'QR' ? null : 'DEBITO', amount: '100.00', currency: 'ARS',
  reference: 'local-reference', idempotencyKey: 'local-key', creationBody: '', externalId: null, attemptedAt: null,
});
export function response(o: ExternalOperation) {
  return { ...JSON.parse(buildOrderBody(o)), id: 'ORDlocal', user_id: 123, integration_data: { application_id: 456 },
    country_code: 'ARG', currency: 'ARS', created_date: '2026-01-01T00:00:00Z', status: 'created', status_detail: 'created',
    transactions: { payments: [{ id: 'PAYlocal', amount: '100.00', status: 'created',
      ...(o.channel === 'QR' ? { status_detail: 'ready_to_process' } : {}) }] } };
}
