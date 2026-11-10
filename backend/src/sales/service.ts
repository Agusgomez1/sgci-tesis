import type { Pool, PoolClient } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { withTransaction } from '../db/transaction.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { formatArs, parseArs } from '../shared/money.ts';

interface Item { productId: string; quantity: number }
interface Line extends Item { code: string; name: string; description: string; unitPrice: string; subtotal: string }
interface Sale {
  id: string; responsible_id: string; username: string; display_name: string; state: 'PENDIENTE' | 'CONFIRMADA'; currency: 'ARS';
  created_at: Date; fixed_at: Date | null; current_revision_id: string; reviewed_at: Date; total: string;
  item_count: number; lines: Line[];
  confirmed_at: Date | null; consolidation_blocker: 'PRODUCT_INACTIVE' | 'INSUFFICIENT_STOCK' | 'CONSOLIDATION_FAILED' | null;
  blocked_at: Date | null; fiscal_obligation: 'PENDIENTE' | null;
  payment_id: string | null; payment_state: 'PENDIENTE' | 'APROBADO'; payment_amount: string;
  payment_created_at: Date; received_at: Date | null; payment_username: string; payment_display_name: string;
}
export function saleFields(body: unknown, keys: string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).sort().join(',') !== keys.sort().join(',')) throw new HttpError('INVALID_INPUT');
  return body as Record<string, unknown>;
}
export function saleItems(value: unknown): Item[] {
  if (!Array.isArray(value) || !value.length) throw new HttpError('INVALID_INPUT');
  const totals = new Map<string, number>();
  for (const row of value) {
    const item = saleFields(row, ['productId', 'quantity']);
    const id = productId(item.productId).toLowerCase();
    if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647) {
      throw new HttpError('INVALID_INPUT');
    }
    const quantity = (totals.get(id) ?? 0) + item.quantity;
    if (quantity > 2147483647) throw new HttpError('INVALID_INPUT');
    totals.set(id, quantity);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([productId, quantity]) => ({ productId, quantity }));
}
export async function saleDomain<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error) {
      const codes = { P2001: 'INVALID_INPUT', P2002: 'SALE_CHANGED', P2003: 'FORBIDDEN',
        P2004: 'NOT_FOUND', P2005: 'SALE_FIXED', P2006: 'SALE_UNAVAILABLE',
        P2101: 'CASH_NOT_RECEIVED', P2102: 'PAYMENT_CONFLICT' } as const;
      const code = codes[error.code as keyof typeof codes];
      if (code) throw new HttpError(code);
    }
    throw error;
  }
}
const money = (value: string) => formatArs(parseArs(value));
async function read(db: Pool | PoolClient, principal: Principal, id: string, after: string | null = null, revision?: string) {
  // One statement sees one current revision; its immutable lines keep pagination coherent.
  const { rows } = await db.query<Sale>(`SELECT s.*,r.reviewed_at,r.total,
    pay.id payment_id,pay.state payment_state,pay.amount::text payment_amount,pay.created_at payment_created_at,pay.received_at,
    pay.username payment_username,pay.display_name payment_display_name,
    (SELECT count(*)::integer FROM sgci.sale_lines WHERE revision_id=r.id) item_count,
    COALESCE((SELECT jsonb_agg(page ORDER BY "productId") FROM
      (SELECT product_id AS "productId",product_code code,product_name name,product_description description,
        quantity,unit_price::text AS "unitPrice",subtotal::text subtotal FROM sgci.sale_lines
        WHERE revision_id=r.id AND ($3::uuid IS NULL OR product_id>$3) ORDER BY product_id LIMIT 101) page),'[]'::jsonb) lines
    FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id LEFT JOIN sgci.payments pay ON pay.sale_id=s.id
    WHERE s.id=$1 AND s.responsible_id=$2`, [id, principal.userId, after]);
  const row = rows[0];
  if (!row) throw new HttpError('NOT_FOUND');
  if (revision && revision.toLowerCase() !== row.current_revision_id) throw new HttpError('SALE_CHANGED');
  const items = row.lines.slice(0, 100).map(line => ({ ...line, unitPrice: money(line.unitPrice), subtotal: money(line.subtotal) }));
  return { id: row.id, responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
    state: row.state, currency: row.currency, createdAt: row.created_at, fixedAt: row.fixed_at,
    revisionId: row.current_revision_id, reviewedAt: row.reviewed_at, total: money(row.total), itemCount: row.item_count,
    items, next: row.lines.length > 100 ? items.at(-1)!.productId : null,
    confirmedAt: row.confirmed_at, fiscalObligation: row.fiscal_obligation,
    consolidation: { requiresAdministrator: row.consolidation_blocker !== null, reason: row.consolidation_blocker, blockedAt: row.blocked_at },
    payment: row.payment_id === null ? null : { id: row.payment_id, method: 'EFECTIVO' as const, state: row.payment_state,
      amount: money(row.payment_amount), currency: row.currency, createdAt: row.payment_created_at, receivedAt: row.received_at,
      responsible: { id: row.responsible_id, username: row.payment_username, displayName: row.payment_display_name } } };
}

export class SaleService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async create(principal: Principal, body: unknown) {
    authorize(principal, 'sales.create');
    const input = saleFields(body, ['id', 'items']);
    return this.prepare(principal, productId(input.id), null, saleItems(input.items));
  }
  async edit(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'sales.create');
    const input = saleFields(body, ['expectedRevisionId', 'items']);
    return this.prepare(principal, productId(value), productId(input.expectedRevisionId), saleItems(input.items));
  }
  async review(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'sales.create');
    const input = saleFields(body, ['expectedRevisionId']);
    return this.prepare(principal, productId(value), productId(input.expectedRevisionId), null);
  }
  private async prepare(principal: Principal, id: string, expected: string | null, items: Item[] | null) {
    return saleDomain(() => withTransaction(this.pool, async client => {
      await client.query('SELECT sgci.prepare_sale($1,$2,$3,$4)', [principal.userId, id, expected, items === null ? null : JSON.stringify(items)]);
      return read(client, principal, id);
    }));
  }
  async get(principal: Principal, value: unknown, query: Record<string, unknown> = {}) {
    authorize(principal, 'sales.create');
    if (Object.keys(query).some(key => !['after', 'revisionId'].includes(key)) ||
        (query.after !== undefined && query.revisionId === undefined)) throw new HttpError('INVALID_INPUT');
    return read(this.pool, principal, productId(value), query.after === undefined ? null : productId(query.after),
      query.revisionId === undefined ? undefined : productId(query.revisionId));
  }
}

/** Acceptance boundary for a caller's transaction. Cash initiation uses the same SQL
 * function inside start_cash_payment so fixed detail and its payment commit together. */
export async function fixSaleForCollection(client: PoolClient, principal: Principal, value: unknown, body: unknown) {
  authorize(principal, 'sales.create');
  const input = saleFields(body, ['revisionId', 'accepted']);
  if (input.accepted !== true) throw new HttpError('INVALID_INPUT');
  const id = productId(value); const revision = productId(input.revisionId);
  return saleDomain(async () => {
    await client.query('SELECT sgci.fix_sale_for_collection($1,$2,$3)', [principal.userId, id, revision]);
    return read(client, principal, id);
  });
}
