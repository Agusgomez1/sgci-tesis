import { readSessionBase } from './api/session.ts';
import { parseSale } from './api/sales.ts';
import type { Sale } from './api/sales.ts';

export interface QrCheckout { recoveryOnly?: boolean; simulated?: boolean; canStart?: boolean; data: string | null; created: boolean; canPresent: boolean; canCancel: boolean; lastResult: string | null; cancelRequested: boolean; canDispatch: boolean; canReplay: boolean; canResume: boolean; canInspect: boolean; canResolve: boolean }
export async function readQrCheckout(id: string, signal: AbortSignal): Promise<{ sale: Sale; qr: QrCheckout } | 'signed-out' | null> {
  const base = readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin);
  const response = await fetch(base + '/sales/' + encodeURIComponent(id) + '/qr', { credentials: 'same-origin', cache: 'no-store', signal });
  if (response.status === 401) return 'signed-out';
  if (!response.ok) return null;
  const { sale: raw, qr } = await response.json();
  const sale = parseSale(raw);
  if (!sale || sale.id !== id || qr?.enabled !== true || !(qr.data === null || typeof qr.data === 'string' && /^000201[ -~]{1,2042}$/.test(qr.data)) ||
!(qr.lastResult === null || ['VERIFIED','UNCERTAIN','ACCEPTED','RATE_LIMITED','INVALID'].includes(qr.lastResult)) ||
      !['canCancel','created','canPresent','cancelRequested','canDispatch','canReplay','canResume','canInspect','canResolve'].every(key => typeof qr[key] === 'boolean')) return null;
  return { sale, qr };
}
