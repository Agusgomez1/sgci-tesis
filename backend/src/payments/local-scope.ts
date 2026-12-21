import type { Pool } from 'pg';
import { verifyPoolTls } from '../db/tls.ts';
import { HttpError } from '../http/errors.ts';

import type { AuthService } from '../auth/service.ts';
import { academicMode, academicTarget, verifyAcademicDatabase, verifyRuntimeRole, type AcademicMode } from '../remote-config.ts';

/** Local payment execution is confined to a test database on loopback. The QR acceptance
 * entry point additionally binds an authorized seller, application, resource and campaign budget. */
export interface LocalPaymentScope { readonly kind: 'isolated-local-payments' | 'academic-simulator' }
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
  if (scope && academicScopes.get(scope)===pool) return;
  if (process.env.NODE_ENV !== 'test' || !scope || scopes.get(scope) !== pool) throw new HttpError('FORBIDDEN');
}

// Never return this capability to a caller. Only the in-process simulator receives it.
const academicScopes = new WeakMap<object, Pool>();
export async function academicPayments(auth: AuthService, endpoint: string, mode: Exclude<AcademicMode,'cash'>) {
  const pool = auth.pool;
  if (mode!=='simulated' && mode!=='recovery') throw new HttpError('FORBIDDEN');
  if (process.env.NODE_ENV==='production') {
    if (process.argv[2]!=='--academico-remoto' || academicMode(process.env)!==mode ||
        academicTarget(process.env,'sgci_app')!==endpoint || pool.options.host!==process.env.PGHOST || !pool.options.ssl)
      throw new HttpError('FORBIDDEN');
    await verifyPoolTls(pool, process.env.PGHOST, endpoint);
  } else {
    // Isolated integration fixture only. No remote target, credentials or injectable transport.
    if (process.env.NODE_ENV!=='test' || endpoint!=='a'.repeat(64) || pool.options.host!=='127.0.0.1' ||
        !(await pool.query("SELECT inet_server_port()=55659 AND host(inet_server_addr())='127.0.0.1' ok")).rows[0]?.ok)
      throw new HttpError('FORBIDDEN');
  }
  await verifyRuntimeRole(pool);
  await verifyAcademicDatabase(pool,endpoint,mode);
  const scope = Object.freeze({kind:'academic-simulator' as const});
  academicScopes.set(scope,pool);
  const {composeAcademicDemo} = await import('./demo-unified.ts');
  const {assistedSaleReader} = await import('../fiscal/assisted.ts');
  return composeAcademicDemo(auth,assistedSaleReader(pool,mode),scope,mode);
}
