import { demoState } from '../payments/demo-state.ts';
import { withTransaction } from '../db/transaction.ts';
import type { Pool, PoolClient } from 'pg';
import { Router } from 'express';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import type { AuthService } from '../auth/service.ts';
import { requireSession } from '../auth/http.ts';
import { saleDomain } from '../sales/service.ts';
import { HttpError } from '../http/errors.ts';

import { fiscalLabel } from '../shared/fiscal-history.ts';
import { SaleService } from '../sales/service.ts';
const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);

export interface FiscalTransport {
  submit(id: string): Promise<unknown>;
  consult(id: string): Promise<unknown>;
}
export function localFiscalTransport(pool: Pool): FiscalTransport {
  return {
    async submit(id) { return (await pool.query('SELECT sgci.fiscal_simulate($1) evidence',[id])).rows[0].evidence; },
    async consult(id) { return (await pool.query('SELECT evidence FROM sgci.fiscal_simulated_results WHERE document_id=$1',[id])).rows[0]?.evidence; },
  };
}

export class FiscalLocal {
  readonly pool: Pool;
  readonly transport: FiscalTransport;
  readonly unified:boolean;
  constructor(pool: Pool, transport = localFiscalTransport(pool), unified=false) {
    this.unified=unified;
    this.pool = pool;
    this.transport = transport;
  }
  async readSale(principal: Principal,id: string,query: Record<string,unknown>={}) {
    return withTransaction(this.pool,async client=>{
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const sale=await new SaleService(this.pool).get(principal,id,query,client);
      return {...sale,fiscalSimulation:await this.summary(sale.id,client)};
    });
  }
  async summary(id: string,reader: Pool | PoolClient=this.pool) {
    const latest=await reader.query(`SELECT DISTINCT ON (kind) id,kind,state FROM sgci.fiscal_documents
      WHERE sale_id=$1 ORDER BY kind,number DESC`,[id]);
    const issuer=(await reader.query('SELECT name,identity FROM sgci.fiscal_issuer')).rows[0];
    const closure=(await reader.query('SELECT invoice_id AS "invoiceId",credit_id AS "creditId",refund_id AS "refundId",actor,recorded_at AS "recordedAt",provenance FROM sgci.fiscal_annulments WHERE sale_id=$1',[id])).rows[0] ?? null;
    const active=this.unified && await demoState(reader,id);
    const demo=this.unified?{environment:'DEMOSTRACION_SINTETICA',qrData:active?.qr??null,retry:active?.retry??null}:undefined;
    return {label:fiscalLabel,issuer,closure,latest:latest.rows,...(demo && {demo})};
  }
  async history(id: string,after='0') {
    const result=await this.pool.query(`SELECT id,kind,class,number::text AS number,state,snapshot #- '{amounts,lines}' AS snapshot,
      original_id AS "originalId",previous_id AS "previousId",created_at AS "createdAt",
      result_at AS "resultAt",actor,provenance FROM sgci.fiscal_documents
      WHERE sale_id=$1 AND number>$2::bigint ORDER BY sgci.fiscal_documents.number LIMIT 101`,[id,after]);
    const documents=result.rows.slice(0,100);
    return {documents,next:result.rows.length>100?documents[99].number:null};
  }
  async lines(id: string,document: string,after=0) {
    const result=await this.pool.query(`SELECT jsonb_array_length(lines) AS count,
        ARRAY(SELECT lines->i FROM generate_series($3::int, least(jsonb_array_length(lines)-1,$3::bigint+99)::int) i) AS items
      FROM (SELECT snapshot#>'{amounts,lines}' AS lines FROM sgci.fiscal_documents WHERE sale_id=$1 AND id=$2) d`,[id,document,after]);
    if (!result.rowCount) throw new HttpError('NOT_FOUND');
    const {count,items}=result.rows[0];
    return {lines:items,next:after+items.length<count?String(after+items.length):null};
  }
  async observe(id: string, submit: boolean) {
    let evidence;
    try { evidence = submit ? await this.transport.submit(id) : await this.transport.consult(id); }
    catch { return; } // The reserved attempt survives a lost response; recovery only consults.
    if (evidence) await this.pool.query('SELECT sgci.apply_fiscal_result($1,$2)',[id,JSON.stringify(evidence)]);
  }
  async command(principal: Principal, saleId: string, action: string, body: Record<string,unknown>) {
    if (!uuid(saleId) || !body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError('INVALID_INPUT');
    const adminAction = action !== 'invoice';
    if (adminAction) authorize(principal,'fiscal.manage');
    const sale=(await this.pool.query('SELECT responsible_id FROM sgci.sales WHERE id=$1',[saleId])).rows[0];
    if (!sale) throw new HttpError('NOT_FOUND');
    if (!adminAction) authorize(principal,'invoices.request',sale.responsible_id);
    if (action==='recover') {
      if (!uuid(body.documentId)) throw new HttpError('INVALID_INPUT');
      const doc=(await this.pool.query('SELECT state FROM sgci.fiscal_documents WHERE id=$1 AND sale_id=$2',[body.documentId,saleId])).rows[0];
      if (!doc) throw new HttpError('NOT_FOUND');
      if (doc.state==='PENDIENTE') await this.observe(body.documentId,false);
    } else if (action==='annul') {
      if (body.confirmed!==true) throw new HttpError('INVALID_INPUT');
      await this.pool.query('SELECT sgci.annul_fiscal_sale($1,$2)',[principal.userId,saleId]);
    } else if (action==='issuer') {
      if (typeof body.name!=='string' || !body.name.trim() || body.name.trim().length>100 ||
          typeof body.identity!=='string' || !/^ENS-[A-Z0-9]{1,24}$/.test(body.identity)) throw new HttpError('INVALID_INPUT');
      await this.pool.query('SELECT sgci.set_fiscal_issuer($1,$2,$3)',[principal.userId,body.name.trim(),body.identity]);
    } else if (action==='invoice' || action==='credit' || action==='correct') {
      const correcting=action==='correct';
      if (correcting && (!uuid(body.previousId) || !['FACTURA','NC'].includes(String(body.kind)))) throw new HttpError('INVALID_INPUT');
      const kind=correcting?body.kind:action==='credit'?'NC':'FACTURA';
      const reserved=await this.pool.query('SELECT * FROM sgci.reserve_fiscal_document($1,$2,$3,$4,$5)',
        [principal.userId,saleId,kind,JSON.stringify(body.recipient??null),correcting?body.previousId:null]);
      const {document_id,dispatch}=reserved.rows[0];
      if (dispatch) await this.observe(document_id,true);
    } else throw new HttpError('NOT_FOUND');
    return this.history(saleId);
  }
}

export function fiscalRoutes(auth: AuthService, fiscal: FiscalLocal) {
  const router=Router();
  router.get(['/sales/:id/fiscal/documents','/sales/:id/fiscal/documents/:document/lines'],requireSession(auth),async (req,res)=>{
    authorize(res.locals.principal,'sales.read');
    const {id,document}=req.params;
    const after=req.query.after ?? '0';
    if (!uuid(id) || (document!==undefined && !uuid(document)) || Object.keys(req.query).some(k=>k!=='after') ||
        typeof after!=='string' || !/^(0|[1-9]\d{0,18})$/.test(after) ||
        BigInt(after)>(document ? 2147483647n : 9223372036854775807n)) throw new HttpError('INVALID_INPUT');
    res.json(document ? await fiscal.lines(id,document,Number(after)) : await fiscal.history(id,after));
  });
  router.post('/sales/:id/fiscal/:action',requireSession(auth),async (req,res)=>{
    if (!req.is('application/json') || Object.keys(req.query).length) throw new HttpError('INVALID_INPUT');
    await saleDomain(()=>fiscal.command(res.locals.principal,String(req.params.id),String(req.params.action),req.body));
    res.json({sale:await fiscal.readSale(res.locals.principal,String(req.params.id))});
  });
  return router;
}
