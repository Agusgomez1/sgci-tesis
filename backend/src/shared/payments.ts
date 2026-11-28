/** Public read model. Never contains account IDs, credentials or provider response bodies. */
export type PaymentMethod = 'EFECTIVO' | 'MERCADO_PAGO' | 'POS';
export type ExternalStatus = 'PREPARED' | 'UNCERTAIN' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'REVIEW' | 'CANCEL_REQUESTED';
export interface PaymentMetadata {
  method: PaymentMethod;
  // Optional only for historical cash payloads produced before the additive contract.
  provider?: 'MERCADO_PAGO' | null; channel?: 'QR' | 'POINT' | null; instrument?: 'DEBITO' | 'CREDITO' | null;
  external?: { status: ExternalStatus; lastCheckedAt: string | null; resourceOccupied: boolean;
    requiresAdministrator: boolean; incident: 'LATE_APPROVAL' | null;
    monitoring?: 'READY' | 'SUSPENDED' | 'FINISHED' | null } | null;
}
const instant = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
export function validPaymentMetadata(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const p = value as PaymentMetadata & { state?: unknown };
  if (p.method === 'EFECTIVO') return [p.provider,p.channel,p.instrument,p.external].every(v => v == null);
  if (p.provider !== 'MERCADO_PAGO' || !(p.method === 'MERCADO_PAGO' ? p.channel === 'QR' && p.instrument === null :
    p.method === 'POS' && p.channel === 'POINT' && ['DEBITO','CREDITO'].includes(p.instrument ?? ''))) return false;
  const e = p.external;
  return !!e && typeof e === 'object' && ['PREPARED','UNCERTAIN','PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','REVIEW','CANCEL_REQUESTED'].includes(e.status) &&
    (e.lastCheckedAt === null ? ['PREPARED','UNCERTAIN'].includes(e.status) : !['PREPARED','UNCERTAIN'].includes(e.status) && instant(e.lastCheckedAt)) &&
    (e.status === 'APPROVED' ? p.state === 'APROBADO' : e.status === 'REJECTED' ? p.state === 'RECHAZADO' :
      ['CANCELLED','EXPIRED'].includes(e.status) ? p.state === 'CANCELADO' : p.state === 'PENDIENTE') &&
    (e.monitoring == null || ['READY','SUSPENDED','FINISHED'].includes(e.monitoring)) &&
    typeof e.resourceOccupied === 'boolean' && typeof e.requiresAdministrator === 'boolean' &&
    (e.incident === null ? e.requiresAdministrator === false : e.incident === 'LATE_APPROVAL' && e.requiresAdministrator === true);
}
export function validRefundEvidence(method: PaymentMethod, reference: unknown, missing: unknown): boolean {
  const text = (v: unknown) => typeof v === 'string' && !!v.trim();
  return method === 'EFECTIVO' ? missing === null && (reference === null || text(reference)) :
    ((text(reference) && missing === null) || (reference === null && text(missing)));
}
export function paymentLabel(payment: Pick<PaymentMetadata,'method' | 'instrument'>): string {
  return payment.method === 'EFECTIVO' ? 'Efectivo' : payment.method === 'MERCADO_PAGO' ? 'Mercado Pago · QR' :
    `Mercado Pago · Point · ${payment.instrument === 'CREDITO' ? 'Crédito' : 'Débito'}`;
}
export function externalStatusLabel(status: ExternalStatus): string {
  const labels = { PREPARED:'Preparado, sin envío', UNCERTAIN:'Resultado incierto', PENDING:'Pendiente en el proveedor',
    APPROVED:'Aprobación verificada', REJECTED:'Rechazo definitivo', CANCELLED:'Cancelación verificada', EXPIRED:'Vencimiento verificado',
    REVIEW:'Requiere revisión de terminal', CANCEL_REQUESTED:'Cancelación solicitada, sin confirmar' };
  return labels[status];
}
export function monitoringLabel(state: NonNullable<PaymentMetadata['external']>['monitoring']): string {
  return state === 'READY' ? 'Consulta de estado programada.' : state === 'SUSPENDED' ?
    'Consultas en pausa. Se conserva la operación; no vuelvas a cobrar.' : state === 'FINISHED' ?
      'Consulta finalizada. La confirmación de la venta se informa por separado.' : '';
}
