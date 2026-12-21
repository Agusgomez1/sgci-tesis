import { paymentLabel } from '../../backend/src/shared/payments.ts';
import { useState } from 'react';
import { displayPrice } from './api/products.ts';
import type { SaleSummary } from './api/sales.ts';
import { displayStockTime, todayInBuenosAires } from './api/stock.ts';

const day = (value: string) => value.split('-').reverse().join('/');
export function RefundFacts({ sale }: { sale: SaleSummary }) {
  const training = sale.assistedFiscal?.training || sale.fiscalSimulation?.demo || !!sale.paymentDemo;
  const refund = sale.refund;
  if (!refund) return null;
  return <section className="note"><h3>Devolución registrada</h3>
    <dl className="product-details"><dt>Referencia</dt><dd className="sale-reference">{refund.id}</dd>
      <dt>Pago de origen</dt><dd className="sale-reference">{refund.paymentId}</dd>
      <dt>Importe devuelto</dt><dd>{displayPrice(refund.amount)} · {paymentLabel(sale.payment!)} · Total</dd>
      <dt>Fecha de devolución</dt><dd>{day(refund.refundedOn)}</dd><dt>Motivo</dt><dd>{refund.reason}</dd>
      <dt>Registrada por</dt><dd>{refund.responsible.displayName} ({refund.responsible.username})</dd>
      <dt>Registro en SGCI</dt><dd>{displayStockTime(refund.registeredAt)} (Buenos Aires)</dd>
      <dt>Constancia</dt><dd>{refund.receiptReference ?? refund.missingReceiptReason ?? 'Sin referencia adicional; se conserva la declaración administrativa.'}</dd></dl>
    <p>Declaración conservada: el total {training ? 'se devolvió en el ensayo, sin dinero real,' : 'ya fue devuelto fuera de SGCI'} por el medio de origen. El pago conserva su aprobación histórica.</p>
    {sale.state === 'PENDIENTE' && <p role="status">Pendiente devuelta: ya no puede confirmarse. Su cierre como CANCELADA requiere otra confirmación del Administrador; no se mueve stock.</p>}
    {sale.state === 'CONFIRMADA' && <p role="status">Confirmada devuelta: continúa CONFIRMADA, con anulación pendiente. No se restituyó stock. {sale.assistedFiscal ? 'El Administrador puede completar la regularización en Fiscal.' : 'La anulación requiere factura original y nota de crédito.'}</p>}
  </section>;
}

export function RefundForm({ sale, closing, busy, complete, onSubmit, onDismiss }: {
  sale: SaleSummary; closing: boolean; busy: boolean; complete: boolean;
  onSubmit: (body: unknown) => void; onDismiss: () => void;
}) {
  const training = sale.assistedFiscal?.training || sale.fiscalSimulation?.demo || !!sale.paymentDemo;
  const [refundedOn, setDay] = useState(todayInBuenosAires()); const [reason, setReason] = useState('');
  const [reference, setReference] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const [missing, setMissing] = useState(''); const external = sale.payment!.method !== 'EFECTIVO';
  const evidenceReady = !external || (!!reference.trim() !== !!missing.trim());
  return <form onSubmit={event => {
    event.preventDefault(); if (!confirmed || busy || !complete || (!closing && !evidenceReady)) return;
    setConfirmed(false);
    onSubmit(closing ? { revisionId: sale.revisionId, paymentId: sale.payment!.id, refundId: sale.refund!.id, confirmed: true }
      : { paymentId: sale.payment!.id, amount: sale.payment!.amount, refundedOn, reason: reason.trim(), returned: true,
        receiptReference: reference.trim() || null, missingReceiptReason: external ? missing.trim() || null : null });
  }}><fieldset disabled={busy}><legend>{closing ? 'Cierre de pendiente devuelta' : 'Declaración de devolución realizada'}</legend>
    <p className="sale-reference">Venta {sale.id} · Pago {sale.payment!.id}</p>
    <p>Responsable original: {sale.responsible.displayName} · Total: <strong>{displayPrice(sale.total)}</strong> · Medio de origen: {paymentLabel(sale.payment!)}.</p>
    {closing ? <>
      <p className="sale-reference">Devolución registrada: {sale.refund!.id}, por {displayPrice(sale.refund!.amount)}, realizada el {day(sale.refund!.refundedOn)}.</p>
      <p>La venta nunca se confirmó y quedará CANCELADA. Se conservarán el cobro aprobado, la devolución y su historia. No se devolverá dinero ni se restituirá stock con esta acción.</p>
    </> : <>
      <p className="refund-warning">{training ? 'Ensayo sin dinero real. Registrá la devolución simulada por el medio original.' : 'Registrá únicamente una devolución total ya realizada fuera de SGCI, por el medio de origen.'} Esta declaración no entrega dinero, no cancela ni anula la venta y no mueve stock.</p>
      <div className="product-form">
        <label htmlFor="refund-day">Fecha de devolución</label><input id="refund-day" type="date" required max={todayInBuenosAires()} value={refundedOn} onChange={e => { setDay(e.target.value); setConfirmed(false); }} />
        <label htmlFor="refund-reason">Motivo de devolución</label><input id="refund-reason" required maxLength={500} value={reason} onChange={e => { setReason(e.target.value); setConfirmed(false); }} />
        <label htmlFor="refund-reference">{external ? 'Referencia de constancia' : 'Referencia de constancia (opcional)'}</label><input id="refund-reference" maxLength={200} value={reference} onChange={e => { setReference(e.target.value); setMissing(''); setConfirmed(false); }} />
        {external && <><label htmlFor="refund-missing">Justificación si no hay constancia</label><input id="refund-missing" maxLength={500} value={missing} onChange={e => { setMissing(e.target.value); setReference(''); setConfirmed(false); }} /></>}
      </div><p>{external ? 'Ingresá la referencia de constancia o justificá su ausencia. No incluyas números de tarjeta ni secretos.' : 'En efectivo basta la declaración del Administrador. Agregá una referencia solamente si existe.'}</p>
    </>}
    <label className="sale-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
      {closing ? 'Confirmo cerrar esta pendiente devuelta como CANCELADA, conservando su historia.' : `Declaro que el total de ${displayPrice(sale.total)} ${training ? 'se devolvió en el ensayo, sin dinero real,' : 'ya fue devuelto fuera de SGCI'} ${external ? 'por el medio de origen' : 'en efectivo'} y confirmo registrar estos datos.`}</label>
    <div className="product-toolbar"><button type="submit" className={closing ? 'danger' : 'positive'} disabled={!confirmed || !complete || (!closing && (!reason.trim() || !evidenceReady))}>
      {closing ? 'Confirmar cierre por devolución' : 'Registrar devolución realizada'}</button>
      <button type="button" className="danger" onClick={onDismiss}>{closing ? 'Desistir del cierre' : 'Desistir de registrar'}</button></div>
  </fieldset></form>;
}
