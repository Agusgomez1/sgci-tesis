import { demoState } from '../payments/demo-state.ts';
import type { AcademicMode } from '../remote-config.ts';
import { journalRoutes } from './register-view.ts';
import { Router } from 'express';
import type { Pool, PoolClient } from 'pg';
import { requireSession } from '../auth/http.ts';
import { authorize, type Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { productId } from '../products/service.ts';
import { HttpError } from '../http/errors.ts';
import { validateDate } from '../shared/dates.ts';
import { saleDomain, saleFields, SaleService } from '../sales/service.ts';
import { withTransaction } from '../db/transaction.ts';

const invalid = (): never => {
  throw new HttpError('INVALID_INPUT');
};
function text(v: unknown, max: number) {
  if (
    typeof v !== 'string' ||
    !v.trim() ||
    v.length > max ||
    Array.from(v).some((char) => char.charCodeAt(0) < 32)
  )
    return invalid();
  return v.trim();
}
export function partyInput(value: unknown) {
  const p = saleFields(value, ['name', 'identity', 'condition']);
  const name = text(p.name, 100),
    identity = text(p.identity, 11);
  if (
    !(
      (p.condition === 'RI' && /^\d{11}$/.test(identity)) ||
      (p.condition === 'CF' && /^(\d{7,8}|\d{11})$/.test(identity))
    )
  )
    return invalid();
  return { name, identity, condition: p.condition };
}
export function documentInput(value: unknown) {
  const b = saleFields(value, [
    'kind',
    'class',
    'point',
    'number',
    'date',
    'cae',
    'currency',
    'amount',
    'issuer',
    'recipient',
    'revision',
    'original',
    'previous',
    'reason',
    'confirmed',
  ]);
  if (
    b.currency !== 'ARS' ||
    b.confirmed !== true ||
    !['FACTURA', 'NC'].includes(String(b.kind)) ||
    !['A', 'B'].includes(String(b.class)) ||
    !Number.isInteger(b.point) ||
    Number(b.point) < 1 ||
    Number(b.point) > 99999 ||
    !Number.isInteger(b.number) ||
    Number(b.number) < 1 ||
    Number(b.number) > 99999999 ||
    typeof b.amount !== 'string' ||
    !/^(0|[1-9]\d{0,15})\.\d{2}$/.test(b.amount) ||
    (b.cae !== null && (typeof b.cae !== 'string' || !/^\d{14}$/.test(b.cae)))
  )
    return invalid();
  try {
    validateDate(b.date);
  } catch {
    return invalid();
  }
  return [
    b.kind,
    b.class,
    b.point,
    b.number,
    b.date,
    b.cae,
    b.amount,
    text(b.issuer, 11),
    text(b.recipient, 11),
    productId(b.revision),
    b.original === null ? null : productId(b.original),
    b.previous === null ? null : productId(b.previous),
    b.reason === null ? null : text(b.reason, 300),
  ];
}

export const docFields = `d.id,d.kind,d.class,d.point,d.number,d.issued_on::text AS date,d.cae,d.amount::text AS amount,
  d.original_id AS original,d.previous_id AS previous,d.reason,u.display_name AS actor,d.registered_at AS "registeredAt",
  d.training,d.snapshot->'issuer' AS issuer,d.snapshot->'recipient' AS recipient`;
export async function readAssisted(client: Pool | PoolClient, id: string, offset: number) {
  const row = (
    await client.query(
      `SELECT s.id,s.state,s.current_revision_id AS revision,round(r.total,2)::text AS total,
    a.issuer,a.recipient,i.training,EXISTS(SELECT FROM sgci.refunds WHERE sale_id=s.id) AS refunded,
    COALESCE((SELECT jsonb_agg(to_jsonb(v) ORDER BY kind) FROM (SELECT DISTINCT ON (d.kind) ` +
        docFields +
        `
      FROM sgci.assisted_documents d JOIN sgci.users u ON u.id=d.actor WHERE d.sale_id=s.id ORDER BY d.kind,d.seq DESC) v),'[]') AS documents,
    m.amounts - 'lines' AS amounts,jsonb_array_length(m.amounts->'lines') AS count,
    ARRAY(SELECT m.amounts->'lines'->n FROM generate_series($2::int,least($2::bigint+99,jsonb_array_length(m.amounts->'lines')-1)::int) n) AS lines
    FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
    LEFT JOIN sgci.assisted_sales a ON a.sale_id=s.id CROSS JOIN sgci.assisted_installation i
    CROSS JOIN LATERAL (SELECT sgci.fiscal_amounts(s.current_revision_id) amounts) m
    WHERE s.id=$1 AND s.confirmed_at IS NOT NULL`,
      [id, offset],
    )
  ).rows[0];
  if (!row) throw new HttpError('NOT_FOUND');
  return { ...row, next: offset + row.lines.length < row.count ? String(offset + row.lines.length) : null };
}
function offsetValue(v: unknown) {
  if (v === undefined) return 0;
  if (typeof v !== 'string' || !/^\d{1,9}$/.test(v)) return invalid();
  return Number(v);
}
export function assistedSaleReader(pool: Pool,mode: AcademicMode='cash') {
  const sales = new SaleService(pool);
  return {
    readSale: (actor: Principal, id: string, query: Record<string, unknown> = {}) =>
      withTransaction(pool, async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const sale = await sales.get(actor, id, query, c);
        const simulated = mode!=='cash' && actor.channel==='WEB';
        const active = simulated && await demoState(c,id);
        const detail = { ...sale, ...(simulated && {paymentDemo:{
          accepting:mode==='simulated',qrData:active?.qr?'SGCI-ENSAYO-SIN-VALOR:'+id:null,retry:active?.retry??null
        }}) };
        if (!detail.confirmedAt) return detail;
        const fiscal = (
          await c.query(
            "SELECT EXISTS(SELECT FROM sgci.assisted_documents WHERE sale_id=$1 AND kind='FACTURA') AS registered,training FROM sgci.assisted_installation",
            [id],
          )
        ).rows[0];
        return { ...detail, assistedFiscal: fiscal };
      }),
  };
}
export function assistedRoutes(auth: AuthService) {
  const router = Router(),
    pool = auth.pool,
    sales = new SaleService(pool);
  router.use(journalRoutes(auth));
  router.get('/fiscal/sales/:id', requireSession(auth, 'sales.read'), async (req, res) => {
    res.json(await readAssisted(pool, productId(req.params.id), offsetValue(req.query.after)));
  });
  router.get('/fiscal/sales/:id/history', requireSession(auth, 'sales.read'), async (req, res) => {
    const after = req.query.after ?? '0';
    if (typeof after !== 'string' || !/^\d{1,18}$/.test(after)) return invalid();
    const result = await pool.query(
      `SELECT ` +
        docFields +
        `,d.seq::text AS cursor FROM sgci.assisted_documents d
      JOIN sgci.users u ON u.id=d.actor WHERE d.sale_id=$1 AND d.seq>$2 ORDER BY d.seq LIMIT 101`,
      [productId(req.params.id), after],
    );
    res.json({
      documents: result.rows.slice(0, 100),
      next: result.rows.length > 100 ? result.rows[99].cursor : null,
    });
  });
  router.post('/fiscal/issuer', requireSession(auth, 'issuer.manage'), async (req, res) => {
    const p = partyInput(req.body);
    if (p.condition !== 'RI') return invalid();
    await saleDomain(() =>
      pool.query('SELECT sgci.assisted_set_issuer($1,$2,$3)', [
        res.locals.principal.userId,
        p.name,
        p.identity,
      ]),
    );
    res.sendStatus(204);
  });
  router.post('/fiscal/sales/:id/recipient', requireSession(auth), async (req, res) => {
    const id = productId(req.params.id),
      actor = res.locals.principal;
    authorize(actor, 'invoices.request', await sales.responsibleId(actor, id));
    const p = partyInput(req.body);
    await saleDomain(() =>
      pool.query('SELECT sgci.assisted_set_recipient($1,$2,$3)', [actor.userId, id, JSON.stringify(p)]),
    );
    res.sendStatus(204);
  });
  router.post('/fiscal/sales/:id/documents', requireSession(auth, 'fiscal.manage'), async (req, res) => {
    const args = documentInput(req.body);
    const result = await saleDomain(() =>
      pool.query('SELECT sgci.assisted_register($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) id', [
        res.locals.principal.userId,
        productId(req.params.id),
        ...args,
      ]),
    );
    res.json(result.rows[0]);
  });
  router.post('/fiscal/sales/:id/annul', requireSession(auth, 'sales.annul'), async (req, res) => {
    if (saleFields(req.body, ['confirmed']).confirmed !== true) return invalid();
    await saleDomain(() =>
      pool.query('SELECT sgci.assisted_annul($1,$2)', [
        res.locals.principal.userId,
        productId(req.params.id),
      ]),
    );
    res.sendStatus(204);
  });
  return router;
}
