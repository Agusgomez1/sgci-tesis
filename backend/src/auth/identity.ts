import { HttpError } from '../http/errors.ts';

export type Role = 'ADMINISTRADOR' | 'CAJERO';
export type Channel = 'WEB' | 'MOBILE';
export interface Principal {
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: Role;
  readonly channel: Channel;
  readonly expiresAt: Date;
}

export function normalizeUsername(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/.test(value)) {
    throw new HttpError('INVALID_INPUT');
  }
  return value.toLowerCase();
}

// Capabilities only: each domain must also validate its states and load ownership from PostgreSQL.
const rules = {
  'products.read': 'read', 'sales.read': 'read',
  'products.lookupBarcode': 'web',
  'products.readInactive': 'adminRead', 'stock.low': 'adminRead',
  'expenses.read': 'adminRead', 'summary.read': 'adminRead',
  'users.manage': 'adminWrite', 'products.manage': 'adminWrite',
  'stock.adjust': 'adminWrite', 'stock.history': 'adminWrite',
  'sales.resolve': 'adminWrite', 'refunds.record': 'adminWrite',
  'sales.annul': 'adminWrite', 'issuer.manage': 'adminWrite',
  'fiscal.manage': 'adminWrite', 'expenses.manage': 'adminWrite',
  'sales.create': 'web', 'sales.collect': 'owner', 'sales.cancel': 'owner',
  'sales.recover': 'ownerOrAdmin', 'invoices.request': 'ownerOrAdmin',
} as const;
export type Permission = keyof typeof rules;

export function authorize(principal: Principal, permission: Permission, persistedOwnerId?: string): void {
  const rule = rules[permission];
  const admin = principal.role === 'ADMINISTRADOR';
  if (!rule || !['ADMINISTRADOR', 'CAJERO'].includes(principal.role) ||
      !['WEB', 'MOBILE'].includes(principal.channel)) throw new HttpError('FORBIDDEN');
  if (rule === 'read') return;
  if (rule === 'adminRead' && admin) return;
  if (principal.channel === 'WEB') {
    if (rule === 'web' || (rule === 'adminWrite' && admin)) return;
    if ((rule === 'owner' || rule === 'ownerOrAdmin') && persistedOwnerId &&
        (persistedOwnerId === principal.userId || (rule === 'ownerOrAdmin' && admin))) return;
  }
  throw new HttpError('FORBIDDEN');
}
