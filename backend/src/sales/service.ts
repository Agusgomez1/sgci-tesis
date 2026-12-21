import type { Pool, PoolClient } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { withTransaction } from '../db/transaction.ts';
import { businessDayBounds } from '../db/dates.ts';
import { HttpError } from '../http/errors.ts';
import { exactFields as saleFields } from '../http/input.ts';
import { productId } from '../products/service.ts';
import { formatArs, parseArs } from '../shared/money.ts';
import { visibleSaleValidation } from '../shared/sale-validation.ts';
import { saleCursor, saleFilter } from './query.ts';
import type { SaleState } from './query.ts';
import type { PaymentMethod, ExternalStatus } from '../shared/payments.ts';

interface Item { productId: string; quantity: number }
interface Line extends Item { code: string; name: string; description: string; unitPrice: string; subtotal: string }
interface Sale {
  id: string; responsible_id: string; username: string; display_name: string; state: SaleState; currency: 'ARS';
  created_at: Date; fixed_at: Date | null; current_revision_id: string; reviewed_at: Date; total: string;
  item_count: number; lines: Line[];
  confirmed_at: Date | null; consolidation_blocker: 'PRODUCT_INACTIVE' | 'INSUFFICIENT_STOCK' | 'CONSOLIDATION_FAILED' | null;
  blocked_at: Date | null; fiscal_obligation: 'PENDIENTE' | null;
  consolidation_validation: unknown;
  payment_id: string | null; payment_state: 'PENDIENTE' | 'APROBADO' | 'RECHAZADO' | 'CANCELADO'; payment_amount: string;
  payment_created_at: Date; received_at: Date | null; payment_username: string; payment_display_name: string;
  academic_origin: string | null; payment_method: PaymentMethod; payment_provider: 'MERCADO_PAGO' | null; payment_channel: 'QR' | 'POINT' | null;
  payment_instrument: 'DEBITO' | 'CREDITO' | null; external_order: string | null; external_status: ExternalStatus;
  external_checked_at: Date | null; external_occupied: boolean; external_incident: 'LATE_APPROVAL' | null;
  external_monitoring: 'READY' | 'SUSPENDED' | 'FINISHED' | null;
  owner_active: boolean; owner_role: string;
  resolution_kind: 'CANCELACION' | 'CONFIRMACION' | null; resolved_by: string | null; resolved_username: string | null;
  resolved_display_name: string | null; resolved_at: Date | null; resolved_blocker: Sale['consolidation_blocker'];
  resolved_blocked_at: Date | null; cash_not_received: boolean | null; resolution_refund_id: string | null;
  refund_id: string | null; refund_payment_id: string; refund_method: string; refund_amount: string;
  refunded_on: string; refund_reason: string; refund_responsible_id: string; refund_username: string;
  refund_display_name: string; refund_registered_at: Date; refund_returned: boolean;
  receipt_reference: string | null; missing_receipt_reason: string | null;
}
export { saleFields };
export function saleItems(value: unknown): Item[] {
  if (!Array.isArray(value) || !value.length) throw new HttpError('INVALID_INPUT');
  const totals = new Map<string, number>();
  const invalid = new Set<string>();
  for (const row of value) {
    const item = saleFields(row, ['productId', 'quantity']);
    const id = productId(item.productId).toLowerCase();
    if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647) {
      invalid.add(id);
      continue;
    }
    const quantity = (totals.get(id) ?? 0) + item.quantity;
    if (quantity > 2147483647) invalid.add(id);
    totals.set(id, quantity);
  }
  if (invalid.size) throw new HttpError('INVALID_INPUT', { phase: 'INPUT', observedAt: new Date().toISOString(), revisionId: null,
    issues: [...invalid].map(productId => ({ reason: 'INVALID_QUANTITY', productId })) });
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([productId, quantity]) => ({ productId, quantity }));
}
export async function saleDomain<T>(work: () => Promise<T>, administrator = false): Promise<T> {
  try { return await work(); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error) {
      const codes = { P2001: 'INVALID_INPUT', P2002: 'SALE_CHANGED', P2003: 'FORBIDDEN',
        P2004: 'NOT_FOUND', P2005: 'SALE_FIXED', P2006: 'SALE_UNAVAILABLE',
        P2101: 'CASH_NOT_RECEIVED', P2102: 'PAYMENT_CONFLICT', P2201: 'REFUND_CONFLICT', P2202: 'SALE_REFUNDED' } as const;
      const code = codes[error.code as keyof typeof codes];
      if (code) {
        let validation;
        if (['INVALID_INPUT', 'SALE_CHANGED', 'SALE_FIXED', 'SALE_UNAVAILABLE', 'PAYMENT_CONFLICT'].includes(code) &&
            'detail' in error && typeof error.detail === 'string') {
          try { validation = visibleSaleValidation(JSON.parse(error.detail), administrator); }
          catch { /* A database error detail is untrusted and never becomes a user message. */ }
        }
        throw new HttpError(code, validation);
      }
    }
    throw error;
  }
}
const money = (value: string) => formatArs(parseArs(value));
const summaryColumns = `s.*,r.reviewed_at,r.total,
  pay.method payment_method,pay.provider payment_provider,pay.channel payment_channel,pay.instrument payment_instrument,
  to_jsonb(ext)->>'academic_origin' academic_origin, ext.id external_order,COALESCE(dispatch.last_outcome,CASE WHEN dispatch.attempted_at IS NULL THEN 'PREPARED' ELSE 'UNCERTAIN' END) external_status,
  dispatch.last_checked_at external_checked_at,occupancy.order_id IS NOT NULL external_occupied,incident.reason external_incident,poll.state external_monitoring,
  pay.id payment_id,pay.state payment_state,pay.amount::text payment_amount,pay.created_at payment_created_at,pay.received_at,
  pay.username payment_username,pay.display_name payment_display_name,u.active owner_active,u.role owner_role,
  refund.id refund_id,refund.payment_id refund_payment_id,refund.method refund_method,refund.amount::text refund_amount,
  refund.refunded_on,refund.reason refund_reason,refund.responsible_id refund_responsible_id,refund.username refund_username,
  refund.display_name refund_display_name,refund.registered_at refund_registered_at,refund.returned refund_returned,
  refund.receipt_reference,refund.missing_receipt_reason`;
const summaryTables = (sales: 'sgci.sales' | 'selected') => `${sales} s JOIN sgci.users u ON u.id=s.responsible_id JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
  LEFT JOIN sgci.payments pay ON pay.sale_id=s.id LEFT JOIN sgci.refunds refund ON refund.sale_id=s.id
  LEFT JOIN sgci.external_orders ext ON ext.payment_id=pay.id LEFT JOIN sgci.external_dispatch dispatch ON dispatch.order_id=ext.id
  LEFT JOIN sgci.external_occupancy occupancy ON occupancy.order_id=ext.id LEFT JOIN sgci.external_incidents incident ON incident.order_id=ext.id
  LEFT JOIN sgci.external_poll_schedule poll ON poll.order_id=ext.id`;
function presentSummary(row: Omit<Sale, 'item_count' | 'lines'>, principal: Principal) {
  const web = principal.channel === 'WEB'; const admin = principal.role === 'ADMINISTRADOR';
  const validation = row.consolidation_blocker === null ? undefined : visibleSaleValidation(row.consolidation_validation, admin);
  return { id: row.id, responsible: { id: row.responsible_id, username: row.username, displayName: row.display_name },
    state: row.state, currency: row.currency, createdAt: row.created_at, fixedAt: row.fixed_at,
    revisionId: row.current_revision_id, reviewedAt: row.reviewed_at, total: money(row.total),
    confirmedAt: row.confirmed_at, fiscalObligation: row.fiscal_obligation, invoice: null,
    consolidation: { requiresAdministrator: row.consolidation_blocker !== null, reason: row.consolidation_blocker, blockedAt: row.blocked_at,
      ...(validation ? { validation } : {}) },
    actions: { cancel: web && row.state === 'PENDIENTE' && row.consolidation_blocker === null && row.payment_state !== 'APROBADO' &&
      row.external_incident === null && !(row.external_order !== null && row.payment_state === 'PENDIENTE') &&
      (row.responsible_id === principal.userId || (admin && !row.owner_active && row.owner_role === 'CAJERO')),
    confirm: web && admin && row.state === 'PENDIENTE' && row.payment_state === 'APROBADO' && row.refund_id === null && row.external_incident === null,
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
    payment: row.payment_id === null ? null : { id: row.payment_id, method: row.payment_method, state: row.payment_state,
      ...(row.academic_origin==='ACADEMICA_SINTETICA' && {simulated:true as const}),
      provider: row.payment_provider, channel: row.payment_channel, instrument: row.payment_instrument,
      external: row.external_order === null ? null : { status: row.external_status, lastCheckedAt: row.external_checked_at,
        resourceOccupied: row.external_occupied, requiresAdministrator: row.external_incident !== null ||
          (row.payment_channel === 'POINT' && row.external_status === 'REVIEW'), incident: row.external_incident, monitoring: row.external_monitoring },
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
    FROM ${summaryTables('sgci.sales')}
    WHERE s.id=$1 AND ($2::uuid IS NULL OR s.responsible_id=$2)`, [id, owner, after]);
  const row = rows[0];
  if (!row) throw new HttpError('NOT_FOUND');
  if (revision && revision.toLowerCase() !== row.current_revision_id) throw new HttpError('SALE_CHANGED', {
    phase: 'PREPARE', observedAt: new Date().toISOString(), revisionId: row.current_revision_id, issues: [{ reason: 'REVISION_CHANGED' }],
  });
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
    // One statement/snapshot for the filtered total, position and historical rows.
    // The preview is bounded to three lines per page row, never the live catalog.
    type Row = Sale & { filtered_total: string; position: string; preview: Array<Item & { name: string }> };
    const { rows } = await this.pool.query<Row>(`WITH filtered AS MATERIALIZED (
      SELECT id,created_at FROM sgci.sales WHERE created_at >= $1 AND created_at < $2
        AND ($3::text IS NULL OR state=$3)
    ), meta AS (
      SELECT count(*)::text filtered_total,
        (count(*) FILTER (WHERE $4::timestamptz IS NOT NULL AND (created_at,id)>=($4,$5::uuid)))::text position FROM filtered
    ), page AS (
      SELECT id FROM filtered WHERE $4::timestamptz IS NULL OR (created_at,id)<($4,$5::uuid)
        ORDER BY created_at DESC,id DESC LIMIT $6
    ), selected AS MATERIALIZED (
      SELECT s.* FROM page JOIN sgci.sales s ON s.id=page.id
    ), details AS (
      SELECT ${summaryColumns},
        (SELECT count(*)::integer FROM sgci.sale_lines WHERE revision_id=r.id) item_count,
        COALESCE((SELECT jsonb_agg(line ORDER BY "productId") FROM (
          SELECT product_id AS "productId",product_name name,quantity FROM sgci.sale_lines
            WHERE revision_id=r.id ORDER BY product_id LIMIT 3
        ) line),'[]'::jsonb) preview
      FROM ${summaryTables('selected')}
    ) SELECT meta.*,details.* FROM meta LEFT JOIN details ON true
      ORDER BY details.created_at DESC,details.id DESC`,
    [bounds.start, bounds.endExclusive, filter.state, filter.after?.createdAt ?? null, filter.after?.id ?? null, filter.limit + 1]);
    const available = rows.filter(row => row.id !== null); const page = available.slice(0, filter.limit);
    return { sales: page.map(row => ({ ...presentSummary(row, principal), productSummary: { itemCount: row.item_count, items: row.preview } })),
      next: available.length > filter.limit ? saleCursor(filter, page.at(-1)!) : null,
      total: rows[0]!.filtered_total, offset: rows[0]!.position, limit: filter.limit };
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
    }), principal.role === 'ADMINISTRADOR');
  }
  async get(principal: Principal, value: unknown, query: Record<string, unknown> = {}, reader: Pool | PoolClient = this.pool) {
    authorize(principal, 'sales.read');
    if (Object.keys(query).some(key => !['after', 'revisionId'].includes(key)) ||
        (query.after !== undefined && query.revisionId === undefined)) throw new HttpError('INVALID_INPUT');
    return read(reader, principal, null, productId(value), query.after === undefined ? null : productId(query.after),
      query.revisionId === undefined ? undefined : productId(query.revisionId));
  }
  async responsibleId(principal: Principal, value: unknown) {
    authorize(principal, 'sales.read');
    const { rows } = await this.pool.query<{ responsible_id: string }>(`SELECT s.responsible_id
      FROM sgci.sales s JOIN sgci.users u ON u.id=s.responsible_id
      JOIN sgci.sale_revisions r ON r.id=s.current_revision_id WHERE s.id=$1`, [productId(value)]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return rows[0].responsible_id;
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
  }, principal.role === 'ADMINISTRADOR');
}
