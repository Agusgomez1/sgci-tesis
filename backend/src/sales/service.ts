import type { Pool, PoolClient } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { withTransaction } from '../db/transaction.ts';
import { businessDayBounds } from '../db/dates.ts';
import { HttpError } from '../http/errors.ts';
import { productId } from '../products/service.ts';
import { formatArs, parseArs } from '../shared/money.ts';
import { saleCursor, saleFilter } from './query.ts';
import type { SaleState } from './query.ts';

interface Item { productId: string; quantity: number }
interface Line extends Item { code: string; name: string; description: string; unitPrice: string; subtotal: string }
interface Sale {
  id: string; responsible_id: string; username: string; display_name: string; state: SaleState; currency: 'ARS';
  created_at: Date; fixed_at: Date | null; current_revision_id: string; reviewed_at: Date; total: string;
  item_count: number; lines: Line[];
  confirmed_at: Date | null; consolidation_blocker: 'PRODUCT_INACTIVE' | 'INSUFFICIENT_STOCK' | 'CONSOLIDATION_FAILED' | null;
  blocked_at: Date | null; fiscal_obligation: 'PENDIENTE' | null;
  payment_id: string | null; payment_state: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'CANCELADO'; payment_amount: string;
  payment_created_at: Date; received_at: Date | null; payment_username: string; payment_display_name: string;
  owner_active: boolean; owner_role: string;
  resolution_kind: 'CANCELACION' | 'CONFIRMACION' | null; resolved_by: string | null; resolved_username: string | null;
  resolved_display_name: string | null; resolved_at: Date | null; resolved_blocker: Sale['consolidation_blocker'];
  resolved_blocked_at: Date | null; cash_not_received: boolean | null; resolution_refund_id: string | null;
  refund_id: string | null; refund_payment_id: string; refund_method: string; refund_amount: string;
  refunded_on: string; refund_reason: string; refund_responsible_id: string; refund_username: string;
  refund_display_name: string; refund_registered_at: Date; refund_returned: boolean;
  receipt_reference: string | null; missing_receipt_reason: string | null;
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
        P2101: 'CASH_NOT_RECEIVED', P2102: 'PAYMENT_CONFLICT', P2201: 'REFUND_CONFLICT', P2202: 'SALE_REFUNDED' } as const;
      const code = codes[error.code as keyof typeof codes];
      if (code) throw new HttpError(code);
    }
    throw error;
  }
}
const money = (value: string) => formatArs(parseArs(value));
const summaryColumns = `s.*,r.reviewed_at,r.total,
  pay.id payment_id,pay.state payment_state,pay.amount::text payment_amount,pay.created_at payment_created_at,pay.received_at,
  pay.username payment_username,pay.display_name payment_display_name,u.active owner_active,u.role owner_role,
  refund.id refund_id,refund.payment_id refund_payment_id,refund.method refund_method,refund.amount::text refund_amount,
  refund.refunded_on,refund.reason refund_reason,refund.responsible_id refund_responsible_id,refund.username refund_username,
  refund.display_name refund_display_name,refund.registered_at refund_registered_at,refund.returned refund_returned,
  refund.receipt_reference,refund.missing_receipt_reason`;
const summaryTables = `sgci.sales s JOIN sgci.users u ON u.id=s.responsible_id JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
  LEFT JOIN sgci.payments pay ON pay.sale_id=s.id LEFT JOIN sgci.refunds refund ON refund.sale_id=s.id`;
function presentSummary(row: Omit<Sale, 'item_count' | 'lines'>, principal: Principal) {
  const web = principal.channel === 'WEB'; const admin = principal.role === 'ADMINISTRADOR';
  return { id: row.id, responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
    state: row.state, currency: row.currency, createdAt: row.created_at, fixedAt: row.fixed_at,
    revisionId: row.current_revision_id, reviewedAt: row.reviewed_at, total: money(row.total),
    confirmedAt: row.confirmed_at, fiscalObligation: row.fiscal_obligation, invoice: null,
    consolidation: { requiresAdministrator: row.consolidation_blocker !== null, reason: row.consolidation_blocker, blockedAt: row.blocked_at },
    actions: { cancel: web && row.state === 'PENDIENTE' && row.consolidation_blocker === null && row.payment_state !== 'APROBADO' &&
      (row.responsible_id === principal.userId || (admin && !row.owner_active && row.owner_role === 'CAJERO')),
    confirm: web && admin && row.state === 'PENDIENTE' && row.payment_state === 'APROBADO' && row.refund_id === null,
    recordRefund: web && admin && ['PENDIENTE', 'CONFIRMADA'].includes(row.state) && row.payment_state === 'APROBADO' && row.refund_id === null,
    cancelRefunded: web && admin && row.state === 'PENDIENTE' && row.payment_state === 'APROBADO' && row.refund_id !== null },
    refund: row.refund_id === null ? null : { id: row.refund_id, paymentId: row.refund_payment_id,
      method: row.refund_method, amount: money(row.refund_amount), currency: row.currency, refundedOn: row.refunded_on,
      reason: row.refund_reason, registeredAt: row.refund_registered_at, returned: row.refund_returned,
      responsible: { id: row.refund_responsible_id, username: row.refund_username, displayName: row.refund_display_name },
      receiptReference: row.receipt_reference, missingReceiptReason: row.missing_receipt_reason },
    resolution: row.resolution_kind === null ? null : { kind: row.resolution_kind, at: row.resolved_at,
      responsible: { id: row.resolved_by, username: row.resolved_username, displayName: row.resolved_display_name },
      previousBlocker: row.resolved_blocker, previousBlockedAt: row.resolved_blocked_at, noCashReceived: row.cash_not_received, refundId: row.resolution_refund_id },
    payment: row.payment_id === null ? null : { id: row.payment_id, method: 'EFECTIVO' as const, state: row.payment_state,
      amount: money(row.payment_amount), currency: row.currency, createdAt: row.payment_created_at, receivedAt: row.received_at,
      responsible: { id: row.responsible_id, username: row.payment_username, displayName: row.payment_display_name } } };
}
async function read(db: Pool | PoolClient, principal: Principal, owner: string | null, id: string, after: string | null = null, revision?: string) {
  // One statement sees one current revision; its immutable lines keep pagination coherent.
  const { rows } = await db.query<Sale>(`SELECT ${summaryColumns},
    (SELECT count(*)::integer FROM sgci.sale_lines WHERE revision_id=r.id) item_count,
    COALESCE((SELECT jsonb_agg(page ORDER BY "productId") FROM
      (SELECT product_id AS "productId",product_code code,product_name name,product_description description,
        quantity,unit_price::text AS "unitPrice",subtotal::text subtotal FROM sgci.sale_lines
        WHERE revision_id=r.id AND ($3::uuid IS NULL OR product_id>$3) ORDER BY product_id LIMIT 101) page),'[]'::jsonb) lines
    FROM ${summaryTables}
    WHERE s.id=$1 AND ($2::uuid IS NULL OR s.responsible_id=$2)`, [id, owner, after]);
  const row = rows[0];
  if (!row) throw new HttpError('NOT_FOUND');
  if (revision && revision.toLowerCase() !== row.current_revision_id) throw new HttpError('SALE_CHANGED');
  const items = row.lines.slice(0, 100).map(line => ({ ...line, unitPrice: money(line.unitPrice), subtotal: money(line.subtotal) }));
  return { ...presentSummary(row, principal), itemCount: row.item_count, items, next: row.lines.length > 100 ? items.at(-1)!.productId : null };
}

export class SaleService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async list(principal: Principal, query: Record<string, unknown>) {
    authorize(principal, 'sales.read');
    const filter = saleFilter(query);
    const bounds = await businessDayBounds(this.pool, filter.from, filter.through);
    const { rows } = await this.pool.query<Omit<Sale, 'item_count' | 'lines'>>(`SELECT ${summaryColumns}
      FROM ${summaryTables} WHERE s.created_at >= $1 AND s.created_at < $2
      AND ($3::text IS NULL OR s.state=$3)
      AND ($4::timestamptz IS NULL OR (s.created_at,s.id)<($4,$5::uuid))
      ORDER BY s.created_at DESC,s.id DESC LIMIT 101`, [bounds.start, bounds.endExclusive, filter.state, filter.after?.createdAt ?? null, filter.after?.id ?? null]);
    const page = rows.slice(0, 100);
    return { sales: page.map(row => presentSummary(row, principal)), next: rows.length > 100 ? saleCursor(filter, page.at(-1)!) : null };
  }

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
      return read(client, principal, principal.userId, id);
    }));
  }
  async get(principal: Principal, value: unknown, query: Record<string, unknown> = {}) {
    authorize(principal, 'sales.read');
    if (Object.keys(query).some(key => !['after', 'revisionId'].includes(key)) ||
        (query.after !== undefined && query.revisionId === undefined)) throw new HttpError('INVALID_INPUT');
    return read(this.pool, principal, null, productId(value), query.after === undefined ? null : productId(query.after),
      query.revisionId === undefined ? undefined : productId(query.revisionId));
  }
  async getOwn(principal: Principal, value: unknown) {
    authorize(principal, 'sales.create');
    return read(this.pool, principal, principal.userId, productId(value));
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
    return read(client, principal, principal.userId, id);
  });
}
