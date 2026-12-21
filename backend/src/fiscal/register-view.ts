import { Router } from 'express';
import ExcelJS from 'exceljs';
import { requireSession } from '../auth/http.ts';
import type { AuthService } from '../auth/service.ts';
import { HttpError } from '../http/errors.ts';
import { validateDateRange } from '../shared/dates.ts';
import { businessDayBounds } from '../db/dates.ts';
import { withTransaction } from '../db/transaction.ts';

const baseRows = `FROM sgci.sales s JOIN sgci.sale_revisions r ON r.id=s.current_revision_id
 LEFT JOIN sgci.assisted_sales a ON a.sale_id=s.id
 LEFT JOIN LATERAL (SELECT d.* FROM sgci.assisted_documents d WHERE d.sale_id=s.id AND kind='FACTURA' ORDER BY seq DESC LIMIT 1) f ON true
 LEFT JOIN LATERAL (SELECT d.* FROM sgci.assisted_documents d WHERE d.sale_id=s.id AND kind='NC' ORDER BY seq DESC LIMIT 1) n ON true
 LEFT JOIN sgci.refunds refund ON refund.sale_id=s.id CROSS JOIN sgci.assisted_installation i
 WHERE s.confirmed_at >= $1 AND s.confirmed_at < $2`;
const pendingCredit = 'refund.id IS NOT NULL AND n.id IS NULL';
const status = `CASE WHEN n.id IS NOT NULL THEN 'NC_REGISTRADA' WHEN ${pendingCredit} THEN 'NC_PENDIENTE'
 WHEN f.id IS NOT NULL THEN 'FACTURADA' ELSE 'POR_FACTURAR' END`;
const fields = `s.id,s.confirmed_at AS "confirmedAt",s.state,round(r.total,2)::text AS total,${status} AS status,i.training`;
function period(q: Record<string, unknown>) {
  try {
    validateDateRange(q.from, q.through);
  } catch {
    throw new HttpError('INVALID_INPUT');
  }
  return [String(q.from), String(q.through)] as const;
}
export function journalRoutes(auth: AuthService) {
  const router = Router(),
    admin = requireSession(auth, 'fiscal.manage');
  router.get('/fiscal', admin, async (req, res) => {
    const dates = period(req.query),
      size = Number(req.query.size ?? 25),
      page = Number(req.query.page ?? 1),
      search = req.query.search ?? '',
      filter = req.query.status ?? '';
    if (
      ![10, 25, 50, 100].includes(size) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 21474836 ||
      typeof search !== 'string' ||
      search.length > 120 ||
      !['', 'POR_FACTURAR', 'FACTURADA', 'NC_PENDIENTE', 'NC_REGISTRADA'].includes(String(filter))
    )
      throw new HttpError('INVALID_INPUT');
    const result = await withTransaction(auth.pool, async (c) => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { start, endExclusive } = await businessDayBounds(c, ...dates),
        range = [start, endExclusive];
      const match =
        baseRows +
        ` AND (strpos(s.id::text,lower($3))>0 OR strpos(f.number::text,$3)>0 OR strpos(n.number::text,$3)>0)
       AND ($4='' OR ($4='POR_FACTURAR' AND f.id IS NULL) OR ($4='FACTURADA' AND f.id IS NOT NULL)
         OR ($4='NC_PENDIENTE' AND ${pendingCredit}) OR ($4='NC_REGISTRADA' AND n.id IS NOT NULL))`;
      const args = [...range, search.trim(), filter];
      const indicators = (
        await c.query(
          `SELECT count(*) FILTER (WHERE f.id IS NULL)::int AS pending,
       count(f.id)::int AS invoices,count(*) FILTER (WHERE ${pendingCredit})::int AS credits ` + baseRows,
          range,
        )
      ).rows[0];
      // Las NC pendientes ya están incluidas en la partición con/sin factura.
      const total =
        !search.trim() && filter === ''
          ? indicators.pending + indicators.invoices
          : (await c.query('SELECT count(*)::int AS total ' + match, args)).rows[0].total;
      const rows = await c.query(
        'SELECT ' + fields + ' ' + match + ' ORDER BY s.confirmed_at DESC,s.id LIMIT $5 OFFSET $6',
        [...args, size, (page - 1) * size],
      );
      const settings = (
        await c.query(
          'SELECT training,(SELECT row_to_json(p) FROM (SELECT name,identity FROM sgci.assisted_issuer) p) AS issuer FROM sgci.assisted_installation',
        )
      ).rows[0];
      return { indicators, total, rows: rows.rows, ...settings };
    });
    res.json(result);
  });
  router.get('/fiscal/export', admin, async (req, res) => {
    const dates = period(req.query);
    await withTransaction(auth.pool, async (c) => {
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { start, endExclusive } = await businessDayBounds(c, ...dates);
      await c.query(
        `DECLARE fiscal_export NO SCROLL CURSOR FOR SELECT ${fields},a.issuer,a.recipient,
       coalesce(f.snapshot->'amounts',sgci.fiscal_amounts(s.current_revision_id)) - 'lines' AS amounts,
       to_jsonb(f)-'snapshot' AS invoice,to_jsonb(n)-'snapshot' AS credit,
       (SELECT display_name FROM sgci.users WHERE id=f.actor) AS invoice_actor,
       (SELECT display_name FROM sgci.users WHERE id=n.actor) AS credit_actor ${baseRows}
       ORDER BY s.confirmed_at,s.id`,
        [start, endExclusive],
      );
      res
        .attachment('Fiscal-' + dates.join('_') + '.xlsx')
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res });
      const sales = book.addWorksheet('Ventas'),
        docs = book.addWorksheet('Comprobantes vigentes');
      sales
        .addRow([
          'Venta',
          'Confirmación',
          'Estado comercial',
          'Situación fiscal',
          'Emisor',
          'CUIT emisor',
          'Receptor',
          'Identificación',
          'Condición',
          'Base ARS',
          'IVA 21 %',
          'Total ARS',
          'Procedencia',
          'Factura pendiente',
          'NC pendiente',
        ])
        .commit();
      docs
        .addRow([
          'Venta',
          'Identidad del registro',
          'Documento',
          'Clase',
          'Punto de venta',
          'Número',
          'Emisión',
          'CAE transcrito',
          'Importe ARS',
          'Factura original',
          'Registrado por',
          'Registro',
          'Procedencia',
        ])
        .commit();
      for (;;) {
        const batch = await c.query('FETCH FORWARD 250 FROM fiscal_export');
        for (const row of batch.rows) {
          const origin = row.training ? 'Ensayo sintético sin validez fiscal' : 'Gestión fiscal asistida';
          sales
            .addRow([
              row.id,
              row.confirmedAt,
              row.state,
              row.status,
              row.issuer?.name,
              row.issuer?.identity,
              row.recipient?.name,
              row.recipient?.identity,
              row.recipient?.condition,
              excelMoney(row.amounts.base),
              excelMoney(row.amounts.vat),
              excelMoney(row.total),
              origin,
              row.invoice ? 'No' : 'Sí',
              row.status === 'NC_PENDIENTE' ? 'Sí' : 'No',
            ])
            .commit();
          for (const [d, actor] of [
            [row.invoice, row.invoice_actor],
            [row.credit, row.credit_actor],
          ]) {
            if (d)
              docs
                .addRow([
                  row.id,
                  d.id,
                  d.kind,
                  d.class,
                  d.point,
                  d.number,
                  d.issued_on,
                  d.cae,
                  excelMoney(row.total),
                  d.original_id,
                  actor,
                  d.registered_at,
                  row.training ? origin : 'Comprobante externo registrado por el Administrador',
                ])
                .commit();
          }
        }
        if (batch.rows.length < 250) break;
      }
      await book.commit();
    });
  });
  return router;
}
// Excel preserves 15 significant digits. Keep larger amounts as exact decimal text.
function excelMoney(value: string) {
  return value.replace(/\D/g, '').length <= 15 ? Number(value) : value;
}
