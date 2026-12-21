import { useDraft } from './useDraft.ts';
import {FiscalDetail} from './FiscalDetail.tsx';
import { paymentLabel, externalStatusLabel, monitoringLabel } from '../../backend/src/shared/payments.ts';
import { FiscalSimulation } from './FiscalSimulation.tsx';
import { RefundFacts, RefundForm } from './SaleRefund.tsx';
import { QRCodeSVG } from 'qrcode.react';
import { readQrCheckout } from './qr-checkout.ts';
import type { QrCheckout } from './qr-checkout.ts';
import { SaleScanner } from './SaleScanner.tsx';
import { SaleProductSelector } from './SaleProductSelector.tsx';
import { SaleTicket } from './SaleTicket.tsx';
import { ProductIssues, ValidationNotice } from './SaleValidation.tsx';
import { saleRejectionMessage } from './sale-validation.ts';
import type { SaleValidation } from '../../backend/src/shared/sale-validation.ts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { displayPrice } from './api/products.ts';
import { draftTotal, lineSubtotal } from './sale-draft.ts';
import type { SaleDraft } from './sale-draft.ts';
import { saleWorkspace } from './sale-workspace.ts';
import type { ProductResult } from './api/products.ts';
import { listSales, requestSale, requestCompleteSale, quantityInput } from './api/sales.ts';
import type { Sale, SaleFilter, SaleItem, SaleLine, SaleSummary } from './api/sales.ts';
import { displayStockTime, todayInBuenosAires, uuidPattern, validPeriod } from './api/stock.ts';
import type { SessionStore } from './session.ts';

const denied = (r: ProductResult<unknown>) => r.kind === 'http-error' && [401, 403].includes(r.status);
const unavailable = 'No pudimos consultar. Los datos anteriores no se muestran como actuales. Revisá la conexión y volvé a consultar.';
const saleLink = (id: string) => `#/ventas/${id}`;
function useRead<T>(load: (signal: AbortSignal) => Promise<ProductResult<T>>, store: SessionStore) {
  const [value, setValue] = useState<T | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setValue(null); setLoading(true); setError('');
    void load(controller.signal).catch(() => ({ kind: 'offline' as const })).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') setValue(result.value);
      else if (denied(result)) store.suspend();
      else setError(unavailable);
    });
    return () => controller.abort();
  }, [load, attempt, store]);
  return { value, loading, error, refresh: () => { setValue(null); setLoading(true); setAttempt(n => n + 1); } };
}
function Status({ busy, message }: { busy: boolean; message: string }) {
  return <>{busy && <p className="read-loading" role="status">Consultando…</p>}{message && <p className="session-message" role="alert">{message}</p>}</>;
}
export function Sales({ route, store, userId, qrEnabled }: { qrEnabled: boolean; route: string; store: SessionStore; userId: string }) {
  useEffect(() => {
    if (route === '#/ventas') window.location.replace(`#/ventas/nueva/${saleWorkspace(store).newId ?? crypto.randomUUID()}`);
  }, [route, store]);
  const history = route === '#/ventas/historial';
  const parts = route.split('/'); const isNew = parts[2] === 'nueva'; const id = history ? undefined : isNew ? parts[3] : parts[2];
  if (route === '#/ventas') return <p role="status">Abriendo Nueva venta…</p>;
  if (!history && (!id || !uuidPattern.test(id) || parts.length !== (isNew ? 4 : 3))) {
    return <section className="note"><h1>Página no encontrada</h1><a href="#/ventas">Volver a ventas</a></section>;
  }
  return <>
    <div className="page-heading sale-heading"><h1>{isNew ? 'Nueva venta' : 'Ventas'}</h1></div>
    <nav className="stock-tabs" aria-label="Ventas"><a href="#/ventas/historial" aria-current={history ? 'page' : undefined}>Historial de ventas</a><button className="secondary" onClick={() => {
      const target = `#/ventas/nueva/${saleWorkspace(store).newId ?? crypto.randomUUID()}`;
      if (window.location.hash === target) document.getElementById('sale-barcode')?.focus();
      else window.location.hash = target;
    }}>Nueva venta</button></nav>
    {id ? <SaleDetail qrEnabled={qrEnabled} id={id} isNew={isNew} store={store} userId={userId} /> : <SalesList store={store} />}
  </>;
}
function SalesList({ store }: { store: SessionStore }) {
  const [filter, setFilter] = useDraft<SaleFilter>(store, 'sales:filter', { from: todayInBuenosAires(), through: todayInBuenosAires(), state: '', limit: 100 });
  const [query, setQuery] = useDraft(store, 'sales:query', { filter, after: null as string | null }); const [message, setMessage] = useState('');
  const load = useCallback((signal: AbortSignal) => listSales(query.filter, query.after, signal), [query]);
  const { value: page, loading, error } = useRead(load, store);
  return <section className="product-panel"><h2>Historial de ventas</h2><p>Fecha de registro, días completos de Buenos Aires. Incluye ventas de todos los responsables.</p>
    <form className="stock-filters" onSubmit={e => {
      e.preventDefault(); if (!validPeriod(filter.from, filter.through)) { setMessage('Ingresá un período válido: desde no puede ser posterior a hasta.'); return; }
      setMessage(''); setQuery({ filter: { ...filter }, after: null });
    }}>
      <label>Desde<input type="date" value={filter.from} onChange={e => setFilter({ ...filter, from: e.target.value })} /></label>
      <label>Hasta<input type="date" value={filter.through} onChange={e => setFilter({ ...filter, through: e.target.value })} /></label>
      <div className="sale-filter"><label htmlFor="sale-state">Estado</label><select id="sale-state" value={filter.state} onChange={e => setFilter({ ...filter, state: e.target.value as SaleFilter['state'] })}>
        <option value="">Todos</option>{['PENDIENTE', 'CONFIRMADA', 'CANCELADA', 'ANULADA'].map(state => <option key={state}>{state}</option>)}</select></div>
      <button type="submit" disabled={loading}>Consultar ventas</button>
      <label>Registros por página<select value={filter.limit} onChange={e => {
        const limit = Number(e.target.value); setFilter({ ...filter, limit }); setQuery({ filter: { ...query.filter, limit }, after: null });
      }}>{[10,25,50,100].map(size => <option key={size} value={size}>{size}</option>)}</select></label>
    </form><Status busy={loading} message={message || error} />
    {page && <><p>Consulta aplicada: {query.filter.from} al {query.filter.through} · {query.filter.state || 'Todos los estados'}.</p>
      <p role="status">Mostrando {page.sales.length ? (BigInt(page.offset)+1n).toString() : '0'}–{page.sales.length ? (BigInt(page.offset)+BigInt(page.sales.length)).toString() : '0'} de {page.total}</p>
      {!page.sales.length ? <p>No hay ventas en esta página para el período y estado consultados.</p> : <div className="table-scroll"><table className="product-table sales-history">
        <thead><tr><th>Registro (Buenos Aires)</th><th>Responsable</th><th>Productos</th><th>Estado</th><th>Total</th><th>Pago</th><th>Detalle</th></tr></thead>
        <tbody>{page.sales.map(s => <tr key={s.id}><td>{displayStockTime(s.createdAt)}</td><td>{s.responsible.displayName}</td>
          <td><ul>{s.productSummary.items.map(item => <li key={item.productId}>{item.quantity} × {item.name}</li>)}</ul>
            {s.productSummary.itemCount > 3 && <p>y {s.productSummary.itemCount-3} renglones más</p>}</td>
          <td><span className={`sale-badge sale-state-${s.state.toLowerCase()}`}>{s.state}</span></td><td>{displayPrice(s.total)}</td>
          <td>{s.payment ? <>{paymentLabel(s.payment)} · <span className={`sale-badge payment-state-${s.payment.state.toLowerCase()}`}>{s.payment.state}</span></> : 'Sin cobro iniciado'}{s.payment?.state === 'APROBADO' && s.state === 'PENDIENTE' && <p>Venta aún pendiente</p>}{s.consolidation.requiresAdministrator && <p>Requiere Administrador</p>}{s.payment?.external && <><p>{externalStatusLabel(s.payment.external.status)}</p><p>Última comprobación: {s.payment.external.lastCheckedAt ? displayStockTime(s.payment.external.lastCheckedAt) : 'Sin comprobación acreditada'}</p>{s.payment.external.requiresAdministrator && <p>Requiere revisión administrativa</p>}</>}{s.refund && <p>Devolución total registrada</p>}</td><td><a className="button-link secondary" href={saleLink(s.id)} aria-label={`Ver venta ${s.id}`} title={s.id}>Ver venta</a></td></tr>)}</tbody>
      </table></div>}
      <div className="product-toolbar"><button className="secondary" disabled={loading || !query.after} onClick={() => setQuery({ ...query, after: null })}>Primera página</button><span>Hasta {page.limit} ventas por página</span>
        <button className="secondary" disabled={loading || !page.next} onClick={() => setQuery({ ...query, after: page.next })}>Siguiente página</button></div></>}
  </section>;
}
function SaleEditor({ store, draft, busy, onSave, onDismiss }: { store: SessionStore; draft: SaleDraft; busy: boolean; onSave: (items: SaleItem[], paymentReview: boolean) => void; onDismiss?: () => void }) {
  const { lines, pending, errors, barcode, quantityEdits, addition, validation } = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const codeInput = useRef<HTMLInputElement>(null); const focusAfterEdit = useRef(false);
  const returnToCode = useCallback(() => codeInput.current?.focus(), []);
  const editingQuantity = Object.keys(quantityEdits).length > 0;
  const canSave = !busy && draft.items() !== null;
  useEffect(() => {
    const unsubscribe = store.subscribe(() => { if (store.getSnapshot().kind !== 'authenticated') draft.cancelPending(); });
    return () => { unsubscribe(); draft.cancelPending(); };
  }, [draft, store]);
  useEffect(() => {
    if (focusAfterEdit.current && !editingQuantity) { focusAfterEdit.current = false; codeInput.current?.focus(); }
  }, [editingQuantity]);
  return <section className="product-panel sale-purchase" aria-label="Compra en preparación">
    <ValidationNotice validation={validation} visibleProducts={lines.map(line => line.productId)} />
    <fieldset className="sale-editor" disabled={busy}>
      <div className="sale-input-bar"><SaleScanner draft={draft} busy={busy || store.isVerifying()} codeInput={codeInput} />
        <SaleProductSelector store={store} busy={busy || editingQuantity} onAdd={(product, count) => draft.add(product, count)} returnToCode={returnToCode} /></div>
      <p className="sale-addition" role="status" aria-live="polite" aria-atomic="true">{addition ? `${addition.code} agregado · ${addition.quantity} ${addition.quantity === 1 ? 'unidad' : 'unidades'} en la compra.` : 'La compra está lista para recibir productos.'}</p>
      {pending > 0 && <p role="status">Lecturas pendientes: {pending}. Esperá los resultados antes de guardar o editar cantidades.</p>}
      {errors.length > 0 && <div className="session-message scan-error" role="alert"><p>Lecturas sin agregar: {errors.length}. Revisá los errores antes de continuar.</p>
        <ul>{errors.map(error => <li key={error.id}>{error.barcode && <><code>{error.barcode}</code>: </>}{error.message}</li>)}</ul>
        <button type="button" className="secondary" disabled={pending > 0} onClick={draft.acknowledgeErrors}>Revisé los errores; continuar</button>
      </div>}
      {lines.length > 0 ? <div className="table-scroll"><table className="product-table sale-cart"><thead><tr><th>Producto</th><th>Cantidad</th><th>Precio unitario</th><th>Subtotal</th><th>Quitar</th></tr></thead>
        <tbody>{lines.map(line => {
          const text = quantityEdits[line.productId]; const invalid = text !== undefined && quantityInput(text) === null;
          const affected = validation?.issues.some(issue => 'productId' in issue && issue.productId === line.productId);
          return <tr key={line.productId} className={`${affected ? 'sale-invalid-row' : ''} ${addition?.productId === line.productId ? `sale-added-${addition.sequence % 2}` : ''}`}>
            <td><strong>{line.name}</strong><span className="sale-item-code">{line.code}</span><ProductIssues validation={validation} productId={line.productId} id={`product-issue-${line.productId}`} /></td>
            <td><div className="sale-quantity-control">
              <button type="button" className="secondary" disabled={pending > 0 || editingQuantity || line.quantity === 1} aria-label={`Restar una unidad de ${line.code}`} onClick={() => draft.adjust(line.productId, -1)}>−</button>
              <input aria-label={`Cantidad de ${line.code}`} aria-invalid={invalid} aria-describedby={[...(text === undefined ? [] : [`quantity-help-${line.productId}`]), ...(affected ? [`product-issue-${line.productId}`] : [])].join(' ') || undefined} inputMode="numeric" value={text ?? String(line.quantity)} disabled={pending > 0}
                onChange={event => draft.editQuantity(line.productId, event.target.value)} onBlur={() => { if (!store.isVerifying()) draft.confirmQuantity(line.productId); }}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault(); event.stopPropagation(); if (event.repeat) return;
                  if (draft.confirmQuantity(line.productId) && !Object.keys(draft.getSnapshot().quantityEdits).length) { if (text !== undefined) focusAfterEdit.current = true; else codeInput.current?.focus(); }
                }} />
              <button type="button" className="secondary" disabled={pending > 0 || editingQuantity || line.quantity === 2147483647} aria-label={`Sumar una unidad de ${line.code}`} onClick={() => draft.adjust(line.productId, 1)}>+</button>
            </div>{text !== undefined && <p id={`quantity-help-${line.productId}`} className={invalid ? 'quantity-error' : 'quantity-hint'}>{invalid ? 'Ingresá un entero entre 1 y 2147483647.' : 'Enter o salir del campo aplica la cantidad.'}</p>}</td>
            <td>{displayPrice(line.unitPrice)}</td><td>{text === undefined ? displayPrice(lineSubtotal(line)) : 'Cantidad por resolver'}</td>
            <td><button type="button" className="danger" disabled={pending > 0} aria-label={`Quitar ${line.code}`} onClick={() => draft.remove(line.productId)}>Quitar</button></td>
          </tr>;
        })}</tbody></table></div> : <p className="sale-empty">Escaneá un código o buscá un producto para comenzar.</p>}
      {barcode !== '' && <p>Hay un código sin enviar. Presioná Enter o vaciá el campo antes de guardar.</p>}
      {editingQuantity && <p role="status">Resolvé las cantidades editadas antes de agregar productos, guardar o pagar.</p>}
      <div className="sale-checkout"><div><span>Total provisional</span><strong>{editingQuantity ? 'Revisá las cantidades' : displayPrice(draftTotal(lines))}</strong><p>ARS, IVA incluido. Se revalida antes de cobrar.</p></div>
        <div className="checkout-actions">
          <button type="button" className="secondary" disabled={!canSave} onClick={() => { const items = draft.items(); if (!busy && items) onSave(items, false); }}>Guardar y revisar</button>
          <button type="button" disabled={!canSave} onClick={() => { const items = draft.items(); if (!busy && items) onSave(items, true); }}>Ir a pagar</button>
        </div>
      </div>
      {onDismiss && <button type="button" className="danger" onClick={onDismiss}>Descartar</button>}
    </fieldset>
  </section>;
}
function SaleFacts({ sale: s }: { sale: SaleSummary }) {
  const reasons = { PRODUCT_INACTIVE: 'Producto inactivo.', INSUFFICIENT_STOCK: 'Stock insuficiente.', CONSOLIDATION_FAILED: 'No se pudo completar la confirmación comercial.' };
  return <><dl className="product-details"><dt>Estado comercial</dt><dd>{s.state}</dd><dt>Responsable original</dt><dd>{s.responsible.displayName} ({s.responsible.username})</dd>
    <dt>Registro</dt><dd>{displayStockTime(s.createdAt)} (Buenos Aires)</dd><dt>Revisión del detalle</dt><dd>{displayStockTime(s.reviewedAt)} (Buenos Aires)</dd>
    <dt>Importes fijados</dt><dd>{s.fixedAt ? `${displayStockTime(s.fixedAt)} (Buenos Aires)` : 'Todavía no se inició el cobro.'}</dd>
    <dt>Confirmación</dt><dd>{s.confirmedAt ? `${displayStockTime(s.confirmedAt)} (Buenos Aires)` : 'Sin confirmación comercial.'}</dd>
    <dt>Total final</dt><dd><strong>{displayPrice(s.total)}</strong></dd><dt>Pago</dt><dd>{s.payment ? `${paymentLabel(s.payment)} · ${s.payment.state} · ${displayPrice(s.payment.amount)}` : 'Sin cobro iniciado.'}</dd>
    {s.payment && <><dt>Inicio del pago</dt><dd>{displayStockTime(s.payment.createdAt)} (Buenos Aires)</dd><dt>{s.payment.method === 'EFECTIVO' ? 'Recepción declarada' : 'Aprobación verificada'}</dt><dd>{s.payment.receivedAt ? `${displayStockTime(s.payment.receivedAt)} (Buenos Aires) · ${s.payment.responsible.displayName} (${s.payment.responsible.username})` : 'Todavía no declarada.'}</dd></>}
    <dt>Obligación fiscal</dt><dd>{s.assistedFiscal?.registered ? 'Factura registrada.' : s.fiscalObligation === 'PENDIENTE' ? 'PENDIENTE: la venta debe facturarse.' : 'No generada: venta sin confirmación.'}</dd>
    <dt>Comprobante</dt><dd>{s.assistedFiscal?.registered ? (s.assistedFiscal.training?'Registro sintético de ensayo':'Comprobante externo registrado por el Administrador'):'Sin comprobante almacenado.'}</dd></dl>
    {s.payment?.external && <section className="note"><h3>Consulta del pago externo</h3>
      {s.payment.external.monitoring && <p>{monitoringLabel(s.payment.external.monitoring)}</p>}
      <p>{externalStatusLabel(s.payment.external.status)}. {s.payment.external.resourceOccupied ? 'Recurso ocupado por esta operación.' : 'Recurso liberado con evidencia.'}</p>
      <p>Última comprobación con el proveedor: {s.payment.external.lastCheckedAt ? `${displayStockTime(s.payment.external.lastCheckedAt)} (Buenos Aires)` : 'Sin comprobación acreditada.'}</p>
      <p>Consultar esta pantalla solo lee SGCI; no consulta al proveedor ni inicia otro cobro.</p>
      {s.payment.state === 'PENDIENTE' && <p>No cambies de medio ni vuelvas a cobrar mientras el resultado siga pendiente.</p>}
      {s.payment.external.requiresAdministrator && <p className="session-message warning" role="status">
        {s.payment.external.incident === 'LATE_APPROVAL'
          ? 'Requiere revisión administrativa: aprobación tardía contradictoria. Se conserva la evidencia sin reabrir la venta ni mover stock. No vuelvas a cobrar.'
          : 'Point requiere revisión administrativa. El pago sigue pendiente y la terminal permanece ocupada.'}
      </p>}
    </section>}
    {s.consolidation.requiresAdministrator && <p className="session-message warning" role="status">Pago aprobado, venta pendiente. {reasons[s.consolidation.reason!]} Requiere resolución del Administrador. No vuelvas a cobrar.
      {' '}Impedimento registrado el {displayStockTime(s.consolidation.blockedAt!)} (Buenos Aires).</p>}
    {s.state === 'PENDIENTE' && s.payment?.state === 'APROBADO' && !s.consolidation.requiresAdministrator && !s.refund &&
      <p className="session-message warning" role="status">Pago aprobado, venta pendiente de confirmación comercial. Consultá el resultado y recuperá esta misma operación. No vuelvas a cobrar.</p>}
    {s.state === 'CANCELADA' && <p className="session-message" role="status">Venta cancelada. Se conserva su historia; no se restituyó stock. Un nuevo intento requiere una venta nueva.</p>}
    <RefundFacts sale={s} />
    {s.resolution && <section className="note"><h3>Resolución registrada</h3><p>{s.resolution.kind === 'CANCELACION' ? 'Cancelación' : 'Confirmación administrativa'} por {s.resolution.responsible.displayName} ({s.resolution.responsible.username}), el {displayStockTime(s.resolution.at)} (Buenos Aires).</p>
      {s.resolution.refundId && <p>Cierre separado por devolución registrada. Se conserva el pago aprobado.</p>}
      {s.resolution.noCashReceived && <p>Declaración conservada: no se recibió dinero y no hay incertidumbre de cobro.</p>}
      {s.resolution.previousBlocker && <p>Impedimento anterior: {reasons[s.resolution.previousBlocker]} Registrado el {displayStockTime(s.resolution.previousBlockedAt!)} (Buenos Aires).</p>}</section>}
  </>;
}
function Lines({ items, validation }: { items: SaleLine[]; validation?: SaleValidation | null }) {
  return <div className="table-scroll"><table className="product-table"><thead><tr><th>Producto histórico</th><th>Cantidad</th><th>Precio final unitario</th><th>Subtotal</th></tr></thead>
    <tbody>{items.map(l => <tr key={l.productId} className={validation?.issues.some(issue => 'productId' in issue && issue.productId === l.productId) ? 'sale-invalid-row' : undefined}><td>{l.code} · {l.name}{l.description && <p className="product-description">{l.description}</p>}<ProductIssues validation={validation} productId={l.productId} id={`saved-issue-${l.productId}`} /></td><td>{l.quantity}</td><td>{displayPrice(l.unitPrice)}</td><td>{displayPrice(l.subtotal)}</td></tr>)}</tbody></table></div>;
}
function SaleDetail({ id, isNew, store, userId, qrEnabled }: { qrEnabled: boolean; id: string; isNew: boolean; store: SessionStore; userId: string }) {
  const [workspace] = useState(() => saleWorkspace(store));
  const [entry, setEntry] = useState(() => workspace.get(id) ?? (isNew ? workspace.edit(id, [], null) : undefined));
  const [method, setMethod] = useState<'EFECTIVO' | 'QR' | 'DEBITO' | 'CREDITO'>('EFECTIVO');
  const [sale, setSale] = useState<Sale | null>(null); const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState(''); const [accepted, setAccepted] = useState(false); const [received, setReceived] = useState(false);
  const [validation, setValidation] = useState<SaleValidation | null>(null);
  const [editing, setEditing] = useState(!!entry); const [uncertain, setUncertain] = useState(entry?.uncertain ?? false);
  const [resolutionForm, setResolutionForm] = useState<'cancel' | 'resolve' | 'refund' | 'cancel-refunded' | null>(null); const [confirmed, setConfirmed] = useState(false);
  const lock = useRef(false); const request = useRef<AbortController | null>(null);
  const [justSold, setJustSold] = useState(false);
  const [demoApprovalRecorded, setDemoApprovalRecorded] = useState(false);
  const [notice, setNotice] = useState(false);
  const pendingAction = useRef(false);
  useEffect(() => {
    if (!pendingAction.current || sale?.state !== 'CONFIRMADA' || sale.id !== id) return;
    pendingAction.current = false;
    setJustSold(true);
    setNotice(true);
  }, [id, sale]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(false), 2000);
    return () => clearTimeout(timer);
  }, [notice]);
  const paymentReviewHeading = useRef<HTMLHeadingElement | null>(null);
  const load = useCallback(async () => {
    if (lock.current) return;
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setBusy(true); setSale(null); setAccepted(false); setReceived(false); setValidation(null);
    setResolutionForm(null); setConfirmed(false);
    const result = await (workspace.get(id)?.uncertain ? requestCompleteSale(id, controller.signal) : requestSale(id, controller.signal)).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result.kind === 'data') {
      const saved = result.value; const cached = workspace.get(id);
      const lines = cached?.draft.getSnapshot().lines;
      const recovered = cached?.uncertain && saved.next === null && lines?.length === saved.items.length &&
        lines.every(line => saved.items.some(item => item.productId === line.productId && item.quantity === line.quantity));
      const restoredFromServer = cached?.revision === null && !cached.attempted && lines?.length === 0;
      if (recovered || restoredFromServer) {
        workspace.discard(id); setEntry(undefined); setEditing(false);
      } else if (cached) { cached.uncertain = false; setEditing(true); }
      setSale(saved); setMessage(''); setUncertain(false);
    }
    else if (denied(result)) store.suspend();
    else if (result.kind === 'http-error' && result.status === 404 && isNew) {
      const cached = workspace.get(id); if (cached) cached.uncertain = false;
      setMessage(''); setUncertain(false);
    }
    else setMessage(result.kind === 'http-error' && result.status === 404 ? 'Venta no encontrada.' : unavailable);
  }, [id, isNew, store, workspace]);
  useEffect(() => { void load(); return () => request.current?.abort(); }, [load]);
  async function act(action: string, body?: unknown, more = false, paymentReview = false) {
    if (lock.current) return;
    if (sale?.state === 'PENDIENTE' && ['cash-payment/receive', 'demo/approve', 'resolve', 'qr/start', 'qr/recover'].includes(action)) {
      pendingAction.current = true;
    }
    lock.current = true; setBusy(true); setMessage(''); setAccepted(false); setReceived(false);
    if (!more) { setValidation(null); entry?.draft.setValidation(null); }
    if (entry && !more) { entry.attempted = true; entry.uncertain = true; }
    setConfirmed(false);
    const controller = new AbortController(); request.current = controller;
    const result = await requestSale(id, controller.signal, action, body, more && sale?.next ? { id: sale.next, revision: sale.revisionId } : undefined).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') {
      if (more && sale && (sale.revisionId !== result.value.revisionId || result.value.items.some(l => sale.items.some(old => old.productId === l.productId)))) {
        setSale(null); setMessage('El detalle cambió. Volvé a consultar la venta completa.'); return;
      }
      if (more && sale && (sale.state !== result.value.state || sale.fixedAt !== result.value.fixedAt ||
          sale.payment?.id !== result.value.payment?.id || sale.payment?.state !== result.value.payment?.state ||
          sale.consolidation.blockedAt !== result.value.consolidation.blockedAt || sale.refund?.id !== result.value.refund?.id)) {
        setValidation(null);
      }
      setSale(more && sale ? { ...result.value, items: [...sale.items, ...result.value.items] } : result.value);
      if (!more) setEditing(false); setUncertain(false);
      if (!more) { workspace.discard(id); setEntry(undefined); }
      setResolutionForm(null);
      if (action === 'demo/approve' && result.value.paymentDemo) setDemoApprovalRecorded(true);
      if (paymentReview) workspace.paymentReviewId = id;
      if (isNew) window.location.hash = saleLink(id);
    } else if (denied(result)) store.suspend();
    else if (!more && result.kind === 'http-error' && [400, 409, 413].includes(result.status)) {
      if (entry) entry.uncertain = false;
      if (result.validation) {
        if (entry) entry.draft.setValidation(result.validation);
        else setValidation(result.validation);
      }
      if (action === 'refund' && result.status === 400) {
        setMessage('No se aceptaron los datos de devolución. Revisá fecha, motivo y referencia; los datos ingresados se conservan.'); return;
      }
      if (['cancel', 'resolve', 'refund', 'cancel-refunded'].includes(action)) {
        setUncertain(true); setResolutionForm(null);
        setMessage(`La resolución no fue aceptada. ${result.validation ? 'Revisá los motivos verificados y consultá el resultado antes de continuar.' : saleRejectionMessage(result.code)} No se fuerza stock ni se supone ausencia de cobro.`); return;
      }
      setMessage(result.validation ? 'La operación solicitada no fue aceptada. Se conserva el detalle; revisá los motivos indicados.' : saleRejectionMessage(result.code));
    } else {
      setUncertain(true);
      setMessage(more ? unavailable : 'Resultado sin confirmar. La operación puede haberse registrado. Consultá esta misma venta antes de continuar; no vuelvas a cobrar ni crees una venta sustituta.');
    }
  }
  const [qr, setQr] = useState<QrCheckout | null>(null);
  const qrPayment = sale?.payment?.channel === 'QR';
  const demo=sale?.paymentDemo??sale?.fiscalSimulation?.demo;
  const demoPending=!!demo && sale?.payment?.state==='PENDIENTE' && sale.payment.method!=='EFECTIVO';
  useEffect(()=>{
    if(!demoPending || busy || uncertain) return;
    const abort=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{
      const result=await requestSale(id,abort.signal);
      if(abort.signal.aborted) return;
      if(result.kind==='data') setSale(previous=>previous?.id===id && previous.items.length>result.value.items.length
        ? {...result.value,items:previous.items,next:previous.next}:result.value);
      if(result.kind==='http-error' && result.status===401){store.suspend();return;}
      timer=setTimeout(()=>void refresh(),1500);
    };
    timer=setTimeout(()=>void refresh(),1500);
    return ()=>{abort.abort();clearTimeout(timer);};
  },[demoPending,id,busy,uncertain,store]);
  const checkQr = qrEnabled && !demo && !!sale && !editing && !busy && !uncertain && (!sale.payment || qrPayment);
  useEffect(() => {
    setQr(null);
    if (!checkQr) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await readQrCheckout(id, controller.signal);
        if (controller.signal.aborted) return;
        if (result === 'signed-out') { store.suspend(); return; }
        setQr(result?.qr ?? null);
        if (result && qrPayment) {
          setSale(previous => previous?.id === id && previous.revisionId === result.sale.revisionId && previous.items.length > result.sale.items.length
            ? { ...result.sale, items: previous.items, next: previous.next } : result.sale);
          if (result.sale.payment?.state === 'PENDIENTE' || result.sale.payment?.external?.requiresAdministrator) timer = setTimeout(refresh, 2000);
        }
      } catch { if (!controller.signal.aborted) setQr(null); }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [checkQr, id, qrPayment, store]);
  const session=store.getSnapshot();
  const own = sale?.responsible.id === userId;
  const editorVisible = !!entry && ((isNew && !sale) || (editing && !!sale && sale.state === 'PENDIENTE' && !sale.fixedAt && own));
  const shownValidation = editorVisible ? null : validation ?? sale?.consolidation.validation ?? null;
  const complete = !!sale && sale.items.length === sale.itemCount && sale.next === null;
  const simulated = sale?.paymentDemo
    ? sale.paymentDemo.accepting && BigInt(sale.total.replace('.', '')) <= 50000000n
    : !!sale?.fiscalSimulation?.demo;
  const manageable = own && sale?.state === 'PENDIENTE' && !sale.consolidation.requiresAdministrator && !sale.payment?.external?.requiresAdministrator && !sale.refund && !uncertain && !resolutionForm;
  const verifying = store.isVerifying();
  useEffect(() => {
    if (!verifying && !isNew && !busy && !editing && manageable && !sale?.fixedAt && workspace.paymentReviewId === id && paymentReviewHeading.current) {
      workspace.paymentReviewId = null; paymentReviewHeading.current.focus();
    }
  }, [isNew, busy, editing, manageable, sale, workspace, id, verifying]);
  return <>
    {notice && <p role="status" className="sale-confirmed success">Venta confirmada</p>}
    <section className={isNew && !sale ? 'sale-reference-panel' : 'product-panel sale-review'}>{!(isNew && !sale) && <h2>Detalle de venta</h2>}{!isNew && sale && (!manageable || sale.fixedAt) && <details className="sale-reference"><summary>Referencia de la venta</summary>{id}</details>}
      <Status busy={busy} message={message} />
      {(!isNew || entry?.attempted || sale) && <div className="product-toolbar"><button className="secondary" disabled={busy} onClick={() => void load()}>Consultar resultado</button></div>}
      {uncertain && <p>Los valores visibles corresponden a la última lectura; no acreditan el estado actual.</p>}
      {sale && <>{justSold ? null : manageable && !sale.fixedAt
        ? <details className="sale-metadata"><summary>Datos administrativos</summary><p className="sale-reference">Referencia de la venta · {id}</p><SaleFacts sale={sale} /></details>
        : <SaleFacts sale={sale} />}<ValidationNotice validation={shownValidation} visibleProducts={sale.items.map(line => line.productId)} /><Lines items={sale.items} validation={shownValidation} />{(!complete || sale.itemCount > 100) && <p>{sale.items.length} de {sale.itemCount} renglones consultados.</p>}
        {manageable && !sale.fixedAt && <p className="review-total">Total <strong>{displayPrice(sale.total)}</strong></p>}
        {sale.state === 'CONFIRMADA' && <SaleTicket preview={justSold ? sale : null} id={id} store={store} disabled={busy || uncertain} />}
        {justSold && <SaleFacts sale={sale} />}
        {demoPending && <section aria-label="Proveedor simulado"><h3>{qrPayment?'Caja QR simulada':'Terminal Point simulada'}{sale.paymentDemo && !qrPayment && (sale.payment?.instrument==='CREDITO'?' · Crédito en 1 cuota':' · Débito')}</h3>
          {sale.paymentDemo && <p>Ensayo sin dinero real. Vigencia de 15 minutos. {qrPayment?'Este QR no permite pagar.':'No ingreses datos de tarjetas.'}</p>}
          {demo?.qrData && <QRCodeSVG value={demo.qrData} size={180} title="QR sintético de esta venta"/>}
          {demoApprovalRecorded
            ? <p role="status">Aprobación registrada en el simulador. La venta sigue pendiente hasta que SGCI verifique el pago. No vuelvas a cobrar.</p>
            : <p>El simulador registra la aprobación. SGCI consulta la misma orden para confirmar la venta.</p>}
          {own && <div className="product-toolbar"><button disabled={busy || demoApprovalRecorded} onClick={()=>void act('demo/approve',{})}>Aprobar pago de demostración</button>
            {demo?.retry && <button disabled={busy} onClick={()=>void act('demo/'+demo.retry,{})}>{demo.retry==='replay'?'Reenviar la misma solicitud sintética':'Enviar la orden sintética reservada'}</button>}
            <button className="secondary" disabled={busy} onClick={()=>void act('demo/recover',{})}>Consultar la misma operación simulada</button>
            {sale.payment?.external?.monitoring==='SUSPENDED' && <button disabled={busy} onClick={()=>void act('demo/resume',{})}>Reanudar seguimiento acotado</button>}</div>}
        </section>}
        {qr && qrPayment && sale.payment?.state === 'PENDIENTE' && <section aria-label="Pago con QR">
          {qr.recoveryOnly && <p role="status">{qr.created
            ? 'Orden de una autorización anterior. Podés consultar el resultado de esta misma orden.'
            : 'Orden de una autorización anterior sin identificador del proveedor. Requiere revisión.'}</p>}
          {qr.lastResult === 'UNCERTAIN' && <p role="status">El proveedor todavía no confirmó el resultado. Conservá esta orden.</p>}
          {qr.lastResult === 'RATE_LIMITED' && <p role="status">Mercado Pago limitó las consultas. Esperá la próxima comprobación.</p>}
          {qr.lastResult === 'INVALID' && <p role="alert">La respuesta no superó la verificación. Se conserva la operación para revisión.</p>}
          {qr.created && !qr.cancelRequested && qr.data && <QRCodeSVG value={qr.data} size={240} marginSize={4} title="QR dinámico de esta venta de prueba" />}
          {qr.simulated && !qr.recoveryOnly && <p role="status">Simulación local. El pago de ensayo se procesa automáticamente.</p>}
          {qr.canPresent && !qr.simulated && <p>El cartel fijo de la caja corresponde a esta orden. Usá un solo acceso con la cuenta compradora de prueba.</p>}
          {qr.cancelRequested && <p role="status">Cancelación solicitada. Esperá la consulta de la misma orden antes de volver a cobrar.</p>}
          <div className="product-toolbar">
            {qr.canDispatch && <button disabled={busy} onClick={() => void act('qr/dispatch', {})}>Enviar la orden preparada</button>}
            {qr.canReplay && <button disabled={busy} onClick={() => void act('qr/replay', {})}>Recuperar envío con la misma clave</button>}
            {qr.created && <button disabled={busy} onClick={() => void act('qr/recover', {})}>Consultar esta orden en Mercado Pago</button>}
            {qr.canResume && <button disabled={busy} onClick={() => void act('qr/resume', {})}>Reanudar seguimiento acotado</button>}
            {qr.created && qr.canCancel && sale.payment.external?.status === 'PENDING' &&
              <button className="danger" disabled={busy} onClick={() => void act('qr/cancel', {})}>Solicitar cancelación de la orden QR</button>}
          </div>
        </section>}
        {qr && sale.state === 'PENDIENTE' && sale.payment?.state === 'APROBADO' && !sale.consolidation.requiresAdministrator &&
          <button disabled={busy} onClick={() => void act('qr/recover', {})}>Recuperar confirmación de esta venta</button>}
        {qr && sale.payment?.external?.status === 'EXPIRED' && sale.payment.external.resourceOccupied && <p role="status">Orden vencida. La caja sigue ocupada hasta acreditar que admite otro cobro.</p>}
        {qr && sale.payment?.channel === 'QR' && sale.payment.state === 'CANCELADO' &&
          <button disabled={busy} onClick={() => void act('qr/recover', {})}>Consultar seguimiento de conciliación</button>}
        {qr?.canInspect && <section className="qr-reconciliation" aria-label="Conciliación QR"><h3>Revisión administrativa de esta orden</h3>
          <button disabled={busy} onClick={() => void act('qr/inspect-incident', {requestId:crypto.randomUUID()})}>Consultar evidencia de la orden</button>
          {sale.payment?.external?.requiresAdministrator && <button disabled={busy} onClick={() => void act('qr/verify-refund', {requestId:crypto.randomUUID()})}>Verificar reintegro externo total</button>}
          {qr.canResolve && <button disabled={busy} onClick={() => void act('qr/resolve-incident', {})}>Registrar resolución con reintegro verificado</button>}
        </section>}
        {sale.next && <button className="secondary" disabled={busy || uncertain} onClick={() => void act('', undefined, true)}>Más renglones</button>}
        {!own && <p>{sale.actions.cancel || sale.actions.confirm || sale.actions.recordRefund || sale.actions.cancelRefunded ? 'Venta de otro responsable. La resolución administrativa conserva su originador.' : 'Venta de otro responsable: solo consulta.'}</p>}
        {manageable && !sale.fixedAt && !editing && <div className="sale-collection review-actions">
          <h3 ref={paymentReviewHeading} tabIndex={-1}>Revisión y medio de pago</h3>
          <p>Al iniciar se verifican precios y stock. No se reservan unidades.</p>
          <div className="product-toolbar"><button className="secondary" disabled={busy || !complete} onClick={() => {
            const edited = workspace.edit(id, sale.items, sale.revisionId); edited.draft.setValidation(validation);
            setEntry(edited); setEditing(true); setValidation(null);
          }}><svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><path d="m4 16 13-13 4 4-13 13-5 1zM14 6l4 4"/></svg> Editar productos y cantidades</button>
            <button className="secondary" disabled={busy} onClick={() => void act('review', { expectedRevisionId: sale.revisionId })}>Revisar precios y disponibilidad</button>
            <button className="secondary" disabled={busy} onClick={() => void act('review', { expectedRevisionId: sale.revisionId }, false, true)}>Ir a pagar</button></div>
          <p>{sale.paymentDemo ? (sale.paymentDemo.accepting ? 'Efectivo o simulación sin dinero real. Máximo electrónico por venta de ARS 500.000 y 100 operaciones por día.' : 'Solo efectivo. Nuevos pagos simulados suspendidos.') : demo ? 'Medios de demostración: efectivo, QR y Point simulado.' : qr?.simulated ? 'Medios disponibles: efectivo y QR simulado localmente.' : qr ? 'Medios disponibles: efectivo y Mercado Pago QR de prueba.' : 'Medio disponible: Efectivo.'}</p>
          {qr?.canStart === false && <p>El cupo disponible de esta campaña QR no alcanza para esta venta.</p>}
          {simulated && <fieldset className="payment-choices" disabled={busy || !complete}><legend>Medio de pago</legend>
            {([
              ['EFECTIVO', 'Efectivo'], ['QR', 'Mercado Pago QR simulado'],
              ['DEBITO', 'Point débito simulado'], ['CREDITO', 'Point crédito simulado · 1 cuota']
            ] as const).map(([value, label]) => <label key={value}>
              <input type="radio" name="payment" checked={method === value} onChange={() => setMethod(value)} />{label}
            </label>)}
          </fieldset>}
          {sale.paymentDemo?.accepting && !simulated && <p>Este importe supera el máximo de la simulación.</p>}
          <label className="sale-check"><input type="checkbox" checked={accepted} disabled={busy || !complete} onChange={e => setAccepted(e.target.checked)} />Acepto este detalle y el total de {displayPrice(sale.total)}.</label>
          <div className="product-toolbar">
            <button className="positive" disabled={busy || !complete || !accepted || (!simulated && method !== 'EFECTIVO')}
              onClick={() => {
                const detail = { revisionId: sale.revisionId, accepted: true };
                if (method === 'EFECTIVO') void act('cash-payment', detail);
                else if (simulated) void act('demo/start', { ...detail, channel: method === 'QR' ? 'QR' : 'POINT', instrument: method === 'QR' ? null : method });
              }}>{simulated ? 'Iniciar cobro' : 'Iniciar cobro en efectivo'}</button>

            {qr && <button disabled={busy || !complete || !accepted || qr.canStart === false} onClick={() => void act('qr/start', { revisionId: sale.revisionId, accepted: true })}>Iniciar cobro QR de prueba</button>}
          </div><p><a href="#/ventas/historial">No aceptar y volver al historial</a>. Volver conserva la venta pendiente.</p>
        </div>}
        {manageable && sale.payment?.method === 'EFECTIVO' && ['PENDIENTE', 'APROBADO'].includes(sale.payment.state) && <div className="sale-collection">
          <p>{sale.payment.state === 'APROBADO' ? 'La recepción ya está registrada. Podés reiterar la misma declaración para completar su resultado, sin recibir dinero otra vez.' : `Recibí el total exacto de ${displayPrice(sale.total)} antes de declararlo. No se admiten pagos parciales.`}</p>
          <label className="sale-check"><input type="checkbox" checked={received} disabled={busy} onChange={e => setReceived(e.target.checked)} />Declaro que recibí el total de {displayPrice(sale.total)} en efectivo.</label>
          <button className="positive" disabled={busy || !received} onClick={() => void act('cash-payment/receive', { paymentId: sale.payment!.id, received: true })}>{sale.payment.state === 'APROBADO' ? 'Reiterar declaración registrada' : 'Confirmar recepción del efectivo'}</button>
        </div>}
        {!uncertain && !editing && <div className="sale-collection">
          {!resolutionForm && <div className="product-toolbar">
            {sale.actions.cancel && <button className="danger" disabled={busy || !complete} onClick={() => { setResolutionForm('cancel'); setConfirmed(false); }}>Cancelar venta</button>}
            {sale.actions.confirm && <button className="secondary" disabled={busy || !complete} onClick={() => { setResolutionForm('resolve'); setConfirmed(false); }}>Resolver confirmación</button>}
            {sale.actions.recordRefund && <button className="danger" disabled={busy || !complete} onClick={() => setResolutionForm('refund')}>Registrar devolución</button>}
            {sale.actions.cancelRefunded && <button className="danger" disabled={busy || !complete} onClick={() => setResolutionForm('cancel-refunded')}>Cerrar pendiente devuelta</button>}
          </div>}
          {(resolutionForm === 'refund' || resolutionForm === 'cancel-refunded') && <RefundForm key={resolutionForm} sale={sale}
            closing={resolutionForm === 'cancel-refunded'} busy={busy} complete={complete}
            onSubmit={body => void act(resolutionForm, body)} onDismiss={() => setResolutionForm(null)} />}
          {(resolutionForm === 'cancel' || resolutionForm === 'resolve') && <fieldset disabled={busy}><legend>{resolutionForm === 'cancel' ? 'Confirmar cancelación' : 'Confirmación administrativa'}</legend>
            <p>Venta {sale.id} · Responsable original: {sale.responsible.displayName} · Total: {displayPrice(sale.total)}.</p>
            <p>{resolutionForm === 'cancel' ? 'Se cerrará definitivamente sin restituir stock. Se conservarán venta y pago; otro intento necesitará una venta nueva. Si recibiste dinero o tenés dudas, desistí de cancelar.' : 'Se revalidarán productos y stock reales para confirmar una sola vez y descontar las cantidades históricas. No cambia el detalle pagado ni se cobra nuevamente. Si falta una condición, continuará pendiente.'}</p>
            <label className="sale-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{resolutionForm === 'cancel' ? 'Declaro que no se recibió dinero ni existe incertidumbre y confirmo el cierre de esta venta.' : 'Confirmo la resolución administrativa de esta venta con el detalle pagado.'}</label>
            <div className="product-toolbar"><button className={resolutionForm === 'cancel' ? 'danger' : undefined} disabled={!confirmed || !complete} onClick={() => void act(resolutionForm, resolutionForm === 'cancel'
              ? { revisionId: sale.revisionId, paymentId: sale.payment?.id ?? null, confirmed: true, noCashReceived: true }
              : { paymentId: sale.payment!.id, confirmed: true })}>{resolutionForm === 'cancel' ? 'Confirmar cancelación' : 'Confirmar resolución'}</button>
              <button className="secondary" onClick={() => { setResolutionForm(null); setConfirmed(false); }}>Desistir de resolver</button></div>
          </fieldset>}
        </div>}
        {sale.assistedFiscal && <FiscalDetail key={sale.id} id={sale.id} admin={session.kind==='authenticated' && session.user.role==='ADMINISTRADOR'} editable={own || (session.kind==='authenticated' && session.user.role==='ADMINISTRADOR')} onChanged={()=>void load()}/>}
        {sale.fiscalSimulation && <FiscalSimulation key={sale.id} saleId={sale.id} history={sale.fiscalSimulation} admin={session.kind==='authenticated' && session.user.role==='ADMINISTRADOR'}
          own={own} confirmed={sale.state==='CONFIRMADA'} refunded={!!sale.refund} busy={busy || uncertain}
          command={(action,body)=>void act('fiscal/'+action,body)} />}
      </>}
    </section>
    {entry && sale && (sale.fixedAt || sale.state !== 'PENDIENTE' || !own) && <section className="product-panel">
      <h2>Edición local no aplicada</h2><p role="alert">La venta ya no admite esta edición. Se conserva el detalle ingresado para revisarlo; no se guardó ni se cobrará.</p>
      <ul>{entry.draft.getSnapshot().lines.map(line => <li key={line.productId}>{line.code} · {line.name}: {line.quantity} unidades</li>)}</ul>
      {entry.draft.getSnapshot().barcode && <p>Código sin consultar: {entry.draft.getSnapshot().barcode}</p>}
      {Object.entries(entry.draft.getSnapshot().quantityEdits).map(([productId, text]) => <p key={productId}>Cantidad sin aplicar: {text}</p>)}
      {entry.draft.getSnapshot().errors.map(error => <p key={error.id}>{error.barcode}: {error.message}</p>)}
      <button className="danger" onClick={() => { workspace.discard(id); setEntry(undefined); setEditing(false); }}>Descartar edición</button>
    </section>}
    {entry && editorVisible && <SaleEditor key={id} store={store} draft={entry.draft} busy={busy || uncertain}
      onSave={(items, paymentReview) => void act(sale ? 'preparation' : 'create', sale ? { expectedRevisionId: entry.revision ?? sale.revisionId, items } : { id, items }, false, paymentReview)}
      onDismiss={() => {
        workspace.discard(id); setEntry(undefined); setEditing(false);
        if (isNew) window.location.hash = '#/ventas';
      }} />}
  </>;
}
