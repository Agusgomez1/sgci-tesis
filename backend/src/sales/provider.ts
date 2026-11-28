import type { ExternalResource } from './external.ts';

export interface ExternalOperation extends ExternalResource {
  id: string; paymentId: string; saleId: string; responsibleId: string;
  provider: 'MERCADO_PAGO'; instrument: 'DEBITO' | 'CREDITO' | null;
  amount: string; currency: 'ARS'; reference: string; idempotencyKey: string;
  creationBody: string; externalId: string | null; attemptedAt: Date | null;
}

export type ExternalOutcome = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'REVIEW' | 'CANCEL_REQUESTED';
export interface ProviderObservation extends ExternalResource {
  authentication: 'AUTHENTICATED_QUERY'; provider: 'MERCADO_PAGO';
  instrument: 'DEBITO' | 'CREDITO' | null; externalId: string; reference: string;
  amount: string; currency: 'ARS'; outcome: ExternalOutcome; resourceAvailable: boolean;
}

/** Trusted server implementation, never instantiated from request fields.
 * An official adapter must authenticate its own API and classify outcomes conservatively.
 * APPROVED means gross amount accredited, not an order merely created/processed without payment evidence.
 * Cancellation requested, terminal review and in_review are not final negative results.
 * resourceAvailable needs its own verified provider contract, not a local timeout.
 * Tests implement this interface with doubles; none of these types prove official compatibility.
 */
export interface ExternalProvider {
  readonly resource: Readonly<ExternalResource>;
  /** Adapters with durable commands cannot run via the historical core-double harness. */
  readonly execution?: 'DURABLE_COMMANDS';
  create(operation: Readonly<ExternalOperation>): Promise<{ externalId: string }>;
  /** Authenticated query only. Never creates/replays/cancels an order.
   * Without a known ID, return null unless a verified lookup mechanism exists.
   * A future replay requires an explicit, separately verified window using the exact durable key/body.
   */
  lookup(operation: Readonly<ExternalOperation>): Promise<ProviderObservation | null>;
}
