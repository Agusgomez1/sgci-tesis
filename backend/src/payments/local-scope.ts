import type { Pool } from 'pg';
import { HttpError } from '../http/errors.ts';

/** No server/route/worker factory imports this test-only entry. No environment switch
 * registers an adapter. A future commercial composition requires a reviewed change. */
export interface LocalPaymentScope { readonly kind: 'isolated-local-payments' }
const scopes = new WeakMap<object, Pool>();

export async function openLocalPaymentScope(pool: Pool): Promise<LocalPaymentScope> {
  if (process.env.NODE_ENV !== 'test') throw new HttpError('FORBIDDEN');
  const { rows } = await pool.query<{ name: string; address: string }>(
    'SELECT current_database() name,host(inet_server_addr()) address');
  if (!/^sgci_[a-z0-9_]*test$/.test(rows[0]?.name ?? '') || rows[0]?.address !== '127.0.0.1') {
    throw new HttpError('FORBIDDEN');
  }
  const scope = Object.freeze({ kind: 'isolated-local-payments' as const });
  scopes.set(scope, pool);
  return scope;
}

export function assertLocalPaymentScope(scope: LocalPaymentScope | undefined, pool: Pool): void {
  if (process.env.NODE_ENV !== 'test' || !scope || scopes.get(scope) !== pool) throw new HttpError('FORBIDDEN');
}
