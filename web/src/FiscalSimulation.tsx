import {validDocuments,validLines} from '../../backend/src/shared/fiscal-history.ts';
import {salesUrl} from './api/sales.ts';
import {FiscalPage} from './FiscalPage.tsx';
import { useState } from 'react';
import type { FiscalHistory } from '../../backend/src/shared/fiscal-history.ts';

interface Props {
  saleId:string; history: FiscalHistory; admin: boolean; own: boolean; confirmed: boolean; refunded: boolean; busy: boolean;
  command(action: string, body: object): void;
}
export function FiscalSimulation({saleId,history,admin,own,confirmed,refunded,busy,command}: Props) {
  const [name,setName]=useState('Comprador de ensayo');
  const [identity,setIdentity]=useState('ENS-COMPRADOR');
  const [condition,setCondition]=useState('CF');
  const [issuer,setIssuer]=useState(history.issuer);
  const [consent,setConsent]=useState(false);
  const invoice=history.latest.filter(d=>d.kind==='FACTURA').at(-1);
  const credit=history.latest.filter(d=>d.kind==='NC').at(-1);
  const url=salesUrl('/'+saleId+'/fiscal/documents');
  const [opened,setOpened]=useState<string[]>([]);
  const recipient={name,identity,condition};
  return <section className="product-panel fiscal-simulation" aria-label="Circuito fiscal de ensayo">
    <h3>{history.label}</h3>
    <FiscalPage key={JSON.stringify(history.latest)} url={url} valid={validDocuments}>{page=><>
    {page.documents.length===0 && <p>Sin gestiones fiscales de ensayo.</p>}
    {page.documents.map(d=><details key={d.id} onToggle={e=>{
      if(e.currentTarget.open) setOpened(ids=>ids.includes(d.id)?ids:[...ids,d.id]);
    }}><summary>{d.kind==='NC'?'Nota de crédito':'Factura'} {d.class} · Ensayo {d.number} · {d.state}</summary>
      <p>{d.provenance}. Gestión {d.id}. Punto {d.snapshot.point}.</p>
      <p>Emisor: {d.snapshot.issuer.name} ({d.snapshot.issuer.identity}). Receptor: {d.snapshot.recipient.name} ({d.snapshot.recipient.identity}, {d.snapshot.recipient.condition}).</p>
      <p>Base ARS {d.snapshot.amounts.base} · IVA 21% ARS {d.snapshot.amounts.vat} · Total ARS {d.snapshot.amounts.gross}</p>
      {opened.includes(d.id) && <FiscalPage url={url+'/'+d.id+'/lines'} valid={validLines}>{p=><ul>{p.lines.map(l=><li key={l.product}>{l.quantity} × {l.name} ({l.code}) · base {l.base} · IVA {l.vat} · total {l.gross}</li>)}</ul>}</FiscalPage>}
      <p>Solicitada {new Date(d.createdAt).toLocaleString()}{d.resultAt && ' · Resultado '+new Date(d.resultAt).toLocaleString()}.</p>
      {d.originalId && <p>Factura original: {d.originalId}</p>}{d.previousId && <p>Gestión rechazada anterior: {d.previousId}</p>}
      {d.state==='RECHAZADO' && <p>Rechazo del proveedor de ensayo. Se conserva la solicitud.</p>}
      {admin && d.state==='PENDIENTE' && <button disabled={busy} onClick={()=>command('recover',{documentId:d.id})}>Consultar esta gestión</button>}
    </details>)}
    </>}</FiscalPage>
    {admin && <details><summary>Emisor de ensayo</summary><fieldset disabled={busy}>
      <label>Nombre del emisor<input value={issuer.name} maxLength={100} onChange={e=>setIssuer({...issuer,name:e.target.value})}/></label>
      <label>Identificador sintético del emisor<input value={issuer.identity} onChange={e=>setIssuer({...issuer,identity:e.target.value})}/></label>
      <button onClick={()=>command('issuer',issuer)}>Guardar emisor para futuras solicitudes</button>
    </fieldset></details>}
    {confirmed && ((!invoice && (admin||own)) || (invoice?.state==='RECHAZADO' && admin)) && <fieldset disabled={busy}><legend>Receptor de esta factura</legend>
      <label>Nombre de ensayo<input value={name} maxLength={100} onChange={e=>setName(e.target.value)}/></label>
      <label>Identificador sintético (ENS-…)<input value={identity} onChange={e=>setIdentity(e.target.value)}/></label>
      <label>Condición de ensayo<select value={condition} onChange={e=>setCondition(e.target.value)}><option value="CF">Consumidor final · B</option><option value="RI">Responsable inscripto · A</option></select></label>
      <button disabled={!name.trim() || !/^ENS-[A-Z0-9]{1,24}$/.test(identity)} onClick={()=>invoice?command('correct',{kind:'FACTURA',previousId:invoice.id,recipient}):command('invoice',{recipient})}>{invoice?'Corregir factura rechazada':'Solicitar factura simulada'}</button>
    </fieldset>}
    {confirmed && admin && invoice?.state==='AUTORIZADO' && (!credit || credit.state==='RECHAZADO') &&
      <button disabled={busy} onClick={()=>credit?command('correct',{kind:'NC',previousId:credit.id}):command('credit',{})}>{credit?'Tramitar nuevamente NC rechazada':'Solicitar NC total simulada'}</button>}
    {confirmed && admin && credit?.state==='AUTORIZADO' && <fieldset disabled={busy || !refunded}><legend>Cierre de anulación</legend>
      {!refunded && <p>Falta registrar la devolución total realizada fuera de SGCI.</p>}
      <label className="sale-check"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>Confirmo el cierre y la restitución de las cantidades históricas al stock.</label>
      <button className="danger" disabled={!consent} onClick={()=>command('annul',{confirmed:true})}>Anular venta de ensayo</button>
    </fieldset>}
    {history.closure && <p>Venta anulada y stock restituido el {new Date(history.closure.recordedAt).toLocaleString()}. Devolución vinculada: {history.closure.refundId}.</p>}
  </section>;
}
