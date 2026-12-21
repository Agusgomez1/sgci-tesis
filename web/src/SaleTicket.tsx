import { paymentLabel } from '../../backend/src/shared/payments.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { requestCompleteSale } from './api/sales.ts';
import type { Sale } from './api/sales.ts';
import { displayPrice } from './api/products.ts';
import { displayStockTime } from './api/stock.ts';
import type { SessionStore } from './session.ts';

export function SaleTicket({ id, store, disabled, preview }: { preview: Sale | null; id: string; store: SessionStore; disabled: boolean }) {
  const [ticket, setTicket] = useState<Sale | null>(null); const [loading, setLoading] = useState(false); const [error, setError] = useState('');
  const [complete, setComplete] = useState<{ source: Sale; ticket: Sale } | null>(null);
  useEffect(() => {
    if (!preview) return;
    const controller = new AbortController();
    void requestCompleteSale(id, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.kind === 'data' && result.value.id === id && result.value.state === 'CONFIRMADA') setComplete({ source: preview, ticket: result.value });
      else if (result.kind === 'http-error' && [401,403].includes(result.status)) store.suspend();
      else setError('No pudimos preparar el ticket completo. Reintentá la consulta.');
    }).catch(() => { if (!controller.signal.aborted) setError('No pudimos consultar el ticket completo.'); });
    return () => controller.abort();
  }, [id, preview, store]);
  const visible = complete?.source === preview ? complete.ticket : null;
  const request = useRef<AbortController | null>(null); const lock = useRef(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => request.current?.abort(), [id]);
  const close = useCallback(() => setTicket(null), []);
  async function prepare() {
    if (lock.current || disabled) return;
    lock.current = true; setLoading(true); setError(''); setTicket(null);
    const controller = new AbortController(); request.current = controller;
    const result = await requestCompleteSale(id,controller.signal).catch(()=>({kind:'offline' as const}));
    if (controller.signal.aborted) return;
    lock.current = false; setLoading(false);
    if (result.kind === 'http-error' && [401,403].includes(result.status)) { store.suspend(); return; }
    if (result.kind !== 'data') { setError('No pudimos preparar el ticket completo. Reintentá la consulta; no se imprimió un detalle parcial.'); return; }
    if (result.value.state !== 'CONFIRMADA') { setError('La venta ya no está confirmada. Consultá su estado antes de preparar un ticket.'); return; }
    setTicket(result.value);
  }
  return <div className="sale-collection">
    {visible && !ticket && !disabled && !visible.next && visible.items.length === visible.itemCount &&
      <div className="ticket-preview"><Receipt sale={visible} /></div>}
    <button aria-label="Imprimir ticket" ref={trigger} className="secondary" disabled={disabled || loading} onClick={()=>void prepare()}>{preview ? 'Imprimir' : 'Imprimir ticket'}</button>
    {loading && <p role="status">Preparando todos los renglones del ticket…</p>}
    {error && <p role="alert" className="session-message">{error}</p>}
    {ticket && createPortal(<TicketDialog verifying={store.isVerifying()} sale={ticket} onClose={close} returnFocus={trigger.current} />,document.body)}
  </div>;
}
function TicketDialog({ sale, onClose, returnFocus, verifying }: { verifying: boolean; sale: Sale; onClose: () => void; returnFocus: HTMLButtonElement | null }) {
  const dialog = useRef<HTMLDialogElement | null>(null); const [error,setError] = useState('');
  useEffect(()=>{
    const element = dialog.current!;
    document.body.classList.add('ticket-open'); element.showModal();
    return ()=>{ element.close(); document.body.classList.remove('ticket-open'); if (returnFocus?.isConnected) returnFocus.focus(); };
  },[returnFocus]);
  return <dialog inert={verifying} ref={dialog} className="sale-ticket-dialog" aria-labelledby="ticket-title" onCancel={event=>{event.preventDefault();if (!verifying) onClose();}}>
    <div className="ticket-controls"><h2 id="ticket-title">Vista del ticket</h2>
      <p>Diseño de 80 mm. Elegí el papel y la impresora en el diálogo del navegador. Cancelar o repetir no cambia la venta.</p>
      <div className="product-toolbar"><button type="button" onClick={()=>{
        setError(''); try { window.print(); } catch { setError('No se pudo abrir la impresión. Podés reintentar o cerrar; la venta conserva su estado.'); }
      }}>Abrir impresión</button><button type="button" className="secondary" onClick={onClose}>Cerrar ticket</button></div>
      {error && <p role="alert" className="session-message">{error}</p>}
    </div>
    <Receipt sale={sale} />
  </dialog>;
}
function Receipt({ sale }: { sale: Sale }) {
  return <article className="sale-ticket-sheet" aria-label="Ticket comercial no fiscal">
      <h2>SGCI</h2>{sale.assistedFiscal?.training && <p>Ensayo sintético sin validez fiscal</p>}{sale.fiscalSimulation?.demo && <p>DEMOSTRACIÓN · Datos y pago sintéticos · Sin validez fiscal</p>}<p className="ticket-nonfiscal">Comprobante no fiscal</p>
      <p>Estado de venta: CONFIRMADA</p><p>Referencia: {sale.id}</p>
      <p>Registro: {displayStockTime(sale.createdAt)}<br />Confirmación: {displayStockTime(sale.confirmedAt!)}<br />Zona: Buenos Aires</p>
      <p>Responsable: {sale.responsible.displayName} ({sale.responsible.username})</p>
      <table><thead><tr><th>Producto / Cant. × precio</th><th>Subtotal</th></tr></thead>
        <tbody>{sale.items.map(line=><tr key={line.productId}><td>{line.code} · {line.name}<br />{line.quantity} × {displayPrice(line.unitPrice)}</td><td>{displayPrice(line.subtotal)}</td></tr>)}</tbody>
      </table>
      <p className="ticket-total">Total: {displayPrice(sale.total)}</p>
      <p>Pago: {paymentLabel(sale.payment!)} · {sale.payment!.state}<br />Importe: {displayPrice(sale.payment!.amount)}<br />{sale.payment!.method === 'EFECTIVO' ? 'Recepción' : 'Aprobación verificada'}: {displayStockTime(sale.payment!.receivedAt!)} (Buenos Aires)</p>
      <p>{sale.payment!.method === 'EFECTIVO' ? 'Recibido por' : 'Cobro iniciado por'}: {sale.payment!.responsible.displayName} ({sale.payment!.responsible.username})</p>
      {sale.refund && <p>Devolución total registrada: {displayPrice(sale.refund.amount)} · {sale.refund.refundedOn.split('-').reverse().join('/')}. La venta conserva su estado comercial.</p>}
      <p>Obligación fiscal: {sale.fiscalObligation}. La venta debe facturarse.</p>
      <p>No reemplaza una factura autorizada ni un comprobante del proveedor de pagos.</p>
    </article>;
}
