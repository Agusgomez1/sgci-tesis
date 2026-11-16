import { RefundFacts, RefundForm } from './SaleRefund.tsx';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { displayPrice, listProducts, lookupBarcode } from './api/products.ts';
import { SaleDraft } from './sale-draft.ts';
import type { DraftLine } from './sale-draft.ts';
import type { ProductResult } from './api/products.ts';
import { listSales, quantityInput, requestSale } from './api/sales.ts';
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
  return <>{busy && <p role="status">Consultando…</p>}{message && <p className="session-message" role="alert">{message}</p>}</>;
}
export function Sales({ route, store, userId }: { route: string; store: SessionStore; userId: string }) {
  const parts = route.split('/'); const isNew = parts[2] === 'nueva'; const id = isNew ? parts[3] : parts[2];
  if (route !== '#/ventas' && (!id || !uuidPattern.test(id) || parts.length !== (isNew ? 4 : 3))) {
    return <section className="note"><h1>Página no encontrada</h1><a href="#/ventas">Volver a ventas</a></section>;
  }
  return <>
    <div className="page-heading"><p className="eyebrow">Operaciones comerciales</p><h1>Ventas</h1><p>Prepará ventas en efectivo y consultá su historia. Los importes son precios finales en ARS, con IVA incluido.</p></div>
    <nav className="stock-tabs" aria-label="Ventas"><a href="#/ventas">Historial de ventas</a><button className="secondary" onClick={() => { window.location.hash = `#/ventas/nueva/${crypto.randomUUID()}`; }}>Nueva venta</button></nav>
    {id ? <SaleDetail id={id} isNew={isNew} store={store} userId={userId} /> : <SalesList store={store} />}
  </>;
}
function SalesList({ store }: { store: SessionStore }) {
  const [filter, setFilter] = useState<SaleFilter>({ from: todayInBuenosAires(), through: todayInBuenosAires(), state: '' });
  const [query, setQuery] = useState({ filter, after: null as string | null }); const [message, setMessage] = useState('');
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
      <button disabled={loading}>Consultar ventas</button>
    </form><Status busy={loading} message={message || error} />
    {page && <><p>Consulta aplicada: {query.filter.from} al {query.filter.through} · {query.filter.state || 'Todos los estados'}.</p>
      {!page.sales.length ? <p>No hay ventas en esta página para el período y estado consultados.</p> : <div className="table-scroll"><table className="product-table">
        <thead><tr><th>Registro (Buenos Aires)</th><th>Responsable</th><th>Estado</th><th>Total</th><th>Pago</th><th>Detalle</th></tr></thead>
        <tbody>{page.sales.map(s => <tr key={s.id}><td>{displayStockTime(s.createdAt)}</td><td>{s.responsible.displayName}</td><td>{s.state}</td><td>{displayPrice(s.total)}</td>
          <td>{s.payment ? `Efectivo · ${s.payment.state}` : 'Sin cobro iniciado'}{s.consolidation.requiresAdministrator && <p>Requiere Administrador</p>}{s.refund && <p>Devolución total registrada</p>}</td><td><a href={saleLink(s.id)}>Ver venta <span className="sale-reference">{s.id}</span></a></td></tr>)}</tbody>
      </table></div>}
      <div className="product-toolbar"><button className="secondary" disabled={loading || !query.after} onClick={() => setQuery({ ...query, after: null })}>Primera página</button><span>Hasta 100 ventas por página</span>
        <button className="secondary" disabled={loading || !page.next} onClick={() => setQuery({ ...query, after: page.next })}>Siguiente página</button></div></>}
  </section>;
}
function SaleEditor({ store, initial, busy, onSave, onDismiss }: { store: SessionStore; initial: DraftLine[]; busy: boolean; onSave: (items: SaleItem[]) => void; onDismiss?: () => void }) {
  const [draft] = useState(() => {
    const route = window.location.hash; const session = store.getSnapshot();
    return new SaleDraft(initial, lookupBarcode, () => {
      const current = store.getSnapshot();
      return window.location.hash === route && session.kind === 'authenticated' && current.kind === 'authenticated' && current.user.userId === session.user.userId;
    }, () => store.suspend());
  });
  const { lines, pending, errors } = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  useEffect(() => {
    const unsubscribe = store.subscribe(() => { if (store.getSnapshot().kind !== 'authenticated') draft.cancelPending(); });
    return () => { unsubscribe(); draft.cancelPending(); };
  }, [draft, store]);
  const [barcode, setBarcode] = useState('');
  const [after, setAfter] = useState<string | null>(null); const [productId, setProductId] = useState('');
  const [quantity, setQuantity] = useState('1'); const [message, setMessage] = useState('');
  const load = useCallback((signal: AbortSignal) => listProducts(after, signal), [after]);
  const { value: page, loading, error, refresh } = useRead(load, store);
  function add() {
    const product = page?.products.find(p => p.id === productId && p.active); const count = quantityInput(quantity);
    if (busy) return;
    if (!product || !count || !draft.add(product, count)) { setMessage('Elegí un producto activo y una cantidad entera positiva dentro del límite de unidades.'); return; }
    setMessage(''); setQuantity('1');
  }
  return <section className="product-panel"><h2>Detalle a preparar</h2><p>Agregar un producto repetido acumula sus unidades. La preparación valida precios y stock; no reserva ni descuenta existencias.</p>
    <fieldset className="sale-editor" disabled={busy}>
      <div className="product-form">
        <label htmlFor="sale-barcode">Código de barras</label>
        <input id="sale-barcode" type="text" autoComplete="off" spellCheck={false} value={barcode}
          aria-describedby="sale-barcode-help" onChange={e => setBarcode(e.target.value)} onKeyDown={e => {
            if (e.key !== 'Enter') return;
            e.preventDefault(); e.stopPropagation();
            if (busy || e.repeat || e.nativeEvent.isComposing) return;
            const value = e.currentTarget.value;
            e.currentTarget.value = ''; setBarcode(''); void draft.scan(value);
          }} />
        <p id="sale-barcode-help">Ubicá el foco aquí y escribí o leé el código con un lector en modo teclado. Enter agrega una unidad. Se conservan ceros y mayúsculas/minúsculas.</p>
      </div>
      {pending > 0 && <p role="status">Lecturas pendientes: {pending}. Esperá los resultados antes de guardar o quitar productos.</p>}
      {errors.length > 0 && <div className="session-message" role="alert"><p>Lecturas sin agregar: {errors.length}. Revisá los errores y el detalle antes de continuar.</p>
        <ul>{errors.map(error => <li key={error.id}>{error.barcode && <><code>{error.barcode}</code>: </>}{error.message}</li>)}</ul>
        <button type="button" className="secondary" disabled={pending > 0} onClick={draft.acknowledgeErrors}>Revisé los errores; continuar</button>
      </div>}
      <div className="product-form"><label htmlFor="sale-product">Producto</label><select id="sale-product" value={productId} onChange={e => setProductId(e.target.value)}>
        <option value="">Seleccionar producto de esta página</option>{page?.products.filter(p => p.active).map(p => <option key={p.id} value={p.id}>{p.code} · {p.name} · {displayPrice(p.price)} · {p.stock} unidades</option>)}</select>
        <label htmlFor="sale-quantity">Cantidad a agregar</label><input id="sale-quantity" inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} />
        <button disabled={loading || !page} onClick={add}>Agregar producto</button></div>
      <Status busy={loading} message={error} />
      {page && !page.products.some(p => p.active) && <p>No hay productos activos en esta página.</p>}
      <div className="product-toolbar"><button className="secondary" disabled={loading} onClick={() => { setProductId(''); refresh(); }}>Actualizar catálogo</button>
        <button className="secondary" disabled={loading || !after} onClick={() => { setAfter(null); setProductId(''); }}>Primeros productos</button>
        <button className="secondary" disabled={loading || !page?.next} onClick={() => { setAfter(page!.next); setProductId(''); }}>Más productos</button></div>
      {lines.length > 0 && <div className="table-scroll"><table className="product-table"><thead><tr><th>Producto</th><th>Cantidad</th><th>Acción</th></tr></thead>
        <tbody>{lines.map(l => <tr key={l.productId}><td>{l.code} · {l.name}</td><td>{l.quantity} unidades</td><td><button className="secondary" disabled={pending > 0} aria-label={`Quitar ${l.code}`} onClick={() => draft.remove(l.productId)}>Quitar</button></td></tr>)}</tbody></table></div>}
      {message && <p role="alert" className="session-message">{message}</p>}
      {barcode !== '' && <p>Hay un código sin enviar. Presioná Enter para consultarlo o vaciá el campo antes de guardar.</p>}
      <div className="product-toolbar"><button disabled={!lines.length || pending > 0 || errors.length > 0 || barcode !== ''} onClick={() => {
        const items = draft.items(); if (!busy && barcode === '' && items) onSave(items);
      }}>Guardar y revisar detalle</button>
        {onDismiss && <button className="secondary" onClick={onDismiss}>Descartar edición</button>}</div>
    </fieldset>
  </section>;
}
function SaleFacts({ sale: s }: { sale: SaleSummary }) {
  const reasons = { PRODUCT_INACTIVE: 'Producto inactivo.', INSUFFICIENT_STOCK: 'Stock insuficiente.', CONSOLIDATION_FAILED: 'No se pudo completar la confirmación comercial.' };
  return <><dl className="product-details"><dt>Estado comercial</dt><dd>{s.state}</dd><dt>Responsable original</dt><dd>{s.responsible.displayName} ({s.responsible.username})</dd>
    <dt>Registro</dt><dd>{displayStockTime(s.createdAt)} (Buenos Aires)</dd><dt>Revisión del detalle</dt><dd>{displayStockTime(s.reviewedAt)} (Buenos Aires)</dd>
    <dt>Importes fijados</dt><dd>{s.fixedAt ? `${displayStockTime(s.fixedAt)} (Buenos Aires)` : 'Todavía no se inició el cobro.'}</dd>
    <dt>Confirmación</dt><dd>{s.confirmedAt ? `${displayStockTime(s.confirmedAt)} (Buenos Aires)` : 'Sin confirmación comercial.'}</dd>
    <dt>Total final</dt><dd><strong>{displayPrice(s.total)}</strong></dd><dt>Pago</dt><dd>{s.payment ? `Efectivo · ${s.payment.state} · ${displayPrice(s.payment.amount)}` : 'Sin cobro iniciado.'}</dd>
    {s.payment && <><dt>Inicio del pago</dt><dd>{displayStockTime(s.payment.createdAt)} (Buenos Aires)</dd><dt>Recepción declarada</dt><dd>{s.payment.receivedAt ? `${displayStockTime(s.payment.receivedAt)} (Buenos Aires) · ${s.payment.responsible.displayName} (${s.payment.responsible.username})` : 'Todavía no declarada.'}</dd></>}
    <dt>Obligación fiscal</dt><dd>{s.fiscalObligation === 'PENDIENTE' ? 'PENDIENTE: la venta debe facturarse.' : 'No generada: venta sin confirmación.'}</dd>
    <dt>Comprobante</dt><dd>Sin comprobante almacenado.</dd></dl>
    {s.consolidation.requiresAdministrator && <p className="session-message" role="status">Pago aprobado, venta pendiente. {reasons[s.consolidation.reason!]} Requiere resolución del Administrador. No vuelvas a cobrar.
      {' '}Impedimento registrado el {displayStockTime(s.consolidation.blockedAt!)} (Buenos Aires).</p>}
    {s.state === 'CONFIRMADA' && <p className="session-message" role="status">Venta confirmada. El cobro y los movimientos de stock están registrados. La facturación sigue pendiente.</p>}
    {s.state === 'CANCELADA' && <p className="session-message" role="status">Venta cancelada. Se conserva su historia; no se restituyó stock. Un nuevo intento requiere una venta nueva.</p>}
    <RefundFacts sale={s} />
    {s.resolution && <section className="note"><h3>Resolución registrada</h3><p>{s.resolution.kind === 'CANCELACION' ? 'Cancelación' : 'Confirmación administrativa'} por {s.resolution.responsible.displayName} ({s.resolution.responsible.username}), el {displayStockTime(s.resolution.at)} (Buenos Aires).</p>
      {s.resolution.refundId && <p>Cierre separado por devolución registrada. Se conserva el pago aprobado.</p>}
      {s.resolution.noCashReceived && <p>Declaración conservada: no se recibió dinero y no hay incertidumbre de cobro.</p>}
      {s.resolution.previousBlocker && <p>Impedimento anterior: {reasons[s.resolution.previousBlocker]} Registrado el {displayStockTime(s.resolution.previousBlockedAt!)} (Buenos Aires).</p>}</section>}
  </>;
}
function Lines({ items }: { items: SaleLine[] }) {
  return <div className="table-scroll"><table className="product-table"><thead><tr><th>Producto histórico</th><th>Cantidad</th><th>Precio final unitario</th><th>Subtotal</th></tr></thead>
    <tbody>{items.map(l => <tr key={l.productId}><td>{l.code} · {l.name}{l.description && <p className="product-description">{l.description}</p>}</td><td>{l.quantity}</td><td>{displayPrice(l.unitPrice)}</td><td>{displayPrice(l.subtotal)}</td></tr>)}</tbody></table></div>;
}
function SaleDetail({ id, isNew, store, userId }: { id: string; isNew: boolean; store: SessionStore; userId: string }) {
  const [sale, setSale] = useState<Sale | null>(null); const [missing, setMissing] = useState(false); const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState(''); const [accepted, setAccepted] = useState(false); const [received, setReceived] = useState(false);
  const [editing, setEditing] = useState(false); const [uncertain, setUncertain] = useState(false);
  const [resolutionForm, setResolutionForm] = useState<'cancel' | 'resolve' | 'refund' | 'cancel-refunded' | null>(null); const [confirmed, setConfirmed] = useState(false);
  const lock = useRef(false); const request = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (lock.current) return;
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setBusy(true); setSale(null); setMissing(false); setAccepted(false); setReceived(false); setEditing(false);
    setResolutionForm(null); setConfirmed(false);
    const result = await requestSale(id, controller.signal).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result.kind === 'data') { setSale(result.value); setMessage(''); setUncertain(false); }
    else if (denied(result)) store.suspend();
    else if (result.kind === 'http-error' && result.status === 404 && isNew) { setMissing(true); setMessage(''); setUncertain(false); }
    else setMessage(result.kind === 'http-error' && result.status === 404 ? 'Venta no encontrada.' : unavailable);
  }, [id, isNew, store]);
  useEffect(() => { void load(); return () => request.current?.abort(); }, [load]);
  async function act(action: string, body?: unknown, more = false) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage(''); setAccepted(false); setReceived(false);
    setConfirmed(false);
    const controller = new AbortController(); request.current = controller;
    const result = await requestSale(id, controller.signal, action, body, more && sale?.next ? { id: sale.next, revision: sale.revisionId } : undefined).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') {
      if (more && sale && (sale.revisionId !== result.value.revisionId || result.value.items.some(l => sale.items.some(old => old.productId === l.productId)))) {
        setSale(null); setMessage('El detalle cambió. Volvé a consultar la venta completa.'); return;
      }
      setSale(more && sale ? { ...result.value, items: [...sale.items, ...result.value.items] } : result.value);
      setMissing(false); setEditing(false); setUncertain(false);
      setResolutionForm(null);
      if (isNew) window.location.hash = saleLink(id);
    } else if (denied(result)) store.suspend();
    else if (!more && result.kind === 'http-error' && [400, 409, 413].includes(result.status)) {
      if (action === 'refund' && result.status === 400) {
        setMessage('No se aceptaron los datos de devolución. Revisá fecha, motivo y referencia; los datos ingresados se conservan.'); return;
      }
      if (['cancel', 'resolve', 'refund', 'cancel-refunded'].includes(action)) {
        setUncertain(true); setResolutionForm(null);
        setMessage('La resolución no fue aceptada. La venta o sus condiciones pueden haber cambiado; consultá el resultado antes de continuar. No se fuerza stock ni se supone ausencia de cobro.'); return;
      }
      setMessage(result.status === 409 ? 'El detalle, precio o disponibilidad cambió. Revisá nuevamente antes de aceptar; la operación solicitada no fue aceptada.' : 'No se aceptaron los datos. Revisá cantidades y productos; el detalle ingresado se conserva.');
    } else {
      setUncertain(true);
      setMessage(more ? unavailable : 'Resultado sin confirmar. La operación puede haberse registrado. Consultá esta misma venta antes de continuar; no vuelvas a cobrar ni crees una venta sustituta.');
    }
  }
  const own = sale?.responsible.id === userId;
  const complete = !!sale && sale.items.length === sale.itemCount && sale.next === null;
  const manageable = own && sale?.state === 'PENDIENTE' && !sale.consolidation.requiresAdministrator && !sale.refund && !uncertain && !resolutionForm;
  return <>
    <section className="product-panel"><h2>{missing ? 'Nueva venta' : 'Detalle de venta'}</h2><p className="sale-reference">Referencia: {id}</p>
      <Status busy={busy} message={message} />
      <div className="product-toolbar"><button className="secondary" disabled={busy} onClick={() => void load()}>Consultar resultado</button></div>
      {uncertain && <p>Los valores visibles corresponden a la última lectura; no acreditan el estado actual.</p>}
      {sale && <><SaleFacts sale={sale} /><Lines items={sale.items} /><p>{sale.items.length} de {sale.itemCount} renglones consultados.</p>
        {sale.next && <button className="secondary" disabled={busy || uncertain} onClick={() => void act('', undefined, true)}>Más renglones</button>}
        {!own && <p>{sale.actions.cancel || sale.actions.confirm || sale.actions.recordRefund || sale.actions.cancelRefunded ? 'Venta de otro responsable. La resolución administrativa conserva su originador.' : 'Venta de otro responsable: solo consulta.'}</p>}
        {manageable && !sale.fixedAt && !editing && <div className="sale-collection">
          <p>Revisá todos los renglones y el total antes de aceptar. Al iniciar se validan nuevamente precios, productos y stock. No hay reserva de existencias.</p>
          <div className="product-toolbar"><button className="secondary" disabled={busy || !complete} onClick={() => setEditing(true)}>Editar productos y cantidades</button>
            <button className="secondary" disabled={busy} onClick={() => void act('review', { expectedRevisionId: sale.revisionId })}>Revisar precios y disponibilidad</button></div>
          <label className="sale-check"><input type="checkbox" checked={accepted} disabled={busy || !complete} onChange={e => setAccepted(e.target.checked)} />Acepto este detalle y el total de {displayPrice(sale.total)}.</label>
          <div className="product-toolbar"><button disabled={busy || !complete || !accepted} onClick={() => void act('cash-payment', { revisionId: sale.revisionId, accepted: true })}>Iniciar cobro en efectivo</button>
            <a href="#/ventas">No aceptar y volver al historial</a></div><p>Volver conserva la venta pendiente; no la cancela ni cobra. Mercado Pago y POS aún no están disponibles.</p>
        </div>}
        {manageable && sale.payment && ['PENDIENTE', 'APROBADO'].includes(sale.payment.state) && <div className="sale-collection">
          <p>{sale.payment.state === 'APROBADO' ? 'La recepción ya está registrada. Podés reiterar la misma declaración para completar su resultado, sin recibir dinero otra vez.' : `Recibí el total exacto de ${displayPrice(sale.total)} antes de declararlo. No se admiten pagos parciales.`}</p>
          <label className="sale-check"><input type="checkbox" checked={received} disabled={busy} onChange={e => setReceived(e.target.checked)} />Declaro que recibí el total de {displayPrice(sale.total)} en efectivo.</label>
          <button disabled={busy || !received} onClick={() => void act('cash-payment/receive', { paymentId: sale.payment!.id, received: true })}>{sale.payment.state === 'APROBADO' ? 'Reiterar declaración registrada' : 'Confirmar recepción del efectivo'}</button>
        </div>}
        {!uncertain && !editing && <div className="sale-collection">
          {!resolutionForm && <div className="product-toolbar">
            {sale.actions.cancel && <button className="secondary" disabled={busy || !complete} onClick={() => { setResolutionForm('cancel'); setConfirmed(false); }}>Cancelar venta</button>}
            {sale.actions.confirm && <button className="secondary" disabled={busy || !complete} onClick={() => { setResolutionForm('resolve'); setConfirmed(false); }}>Resolver confirmación</button>}
            {sale.actions.recordRefund && <button className="secondary" disabled={busy || !complete} onClick={() => setResolutionForm('refund')}>Registrar devolución</button>}
            {sale.actions.cancelRefunded && <button className="secondary" disabled={busy || !complete} onClick={() => setResolutionForm('cancel-refunded')}>Cerrar pendiente devuelta</button>}
          </div>}
          {(resolutionForm === 'refund' || resolutionForm === 'cancel-refunded') && <RefundForm key={resolutionForm} sale={sale}
            closing={resolutionForm === 'cancel-refunded'} busy={busy} complete={complete}
            onSubmit={body => void act(resolutionForm, body)} onDismiss={() => setResolutionForm(null)} />}
          {(resolutionForm === 'cancel' || resolutionForm === 'resolve') && <fieldset disabled={busy}><legend>{resolutionForm === 'cancel' ? 'Confirmar cancelación' : 'Confirmación administrativa'}</legend>
            <p>Venta {sale.id} · Responsable original: {sale.responsible.displayName} · Total: {displayPrice(sale.total)}.</p>
            <p>{resolutionForm === 'cancel' ? 'Se cerrará definitivamente sin restituir stock. Se conservarán venta y pago; otro intento necesitará una venta nueva. Si recibiste dinero o tenés dudas, desistí de cancelar.' : 'Se revalidarán productos y stock reales para confirmar una sola vez y descontar las cantidades históricas. No cambia el detalle pagado ni se cobra nuevamente. Si falta una condición, continuará pendiente.'}</p>
            <label className="sale-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{resolutionForm === 'cancel' ? 'Declaro que no se recibió dinero ni existe incertidumbre y confirmo el cierre de esta venta.' : 'Confirmo la resolución administrativa de esta venta con el detalle pagado.'}</label>
            <div className="product-toolbar"><button disabled={!confirmed || !complete} onClick={() => void act(resolutionForm, resolutionForm === 'cancel'
              ? { revisionId: sale.revisionId, paymentId: sale.payment?.id ?? null, confirmed: true, noCashReceived: true }
              : { paymentId: sale.payment!.id, confirmed: true })}>{resolutionForm === 'cancel' ? 'Confirmar cancelación' : 'Confirmar resolución'}</button>
              <button className="secondary" onClick={() => { setResolutionForm(null); setConfirmed(false); }}>Desistir de resolver</button></div>
          </fieldset>}
        </div>}
      </>}
    </section>
    {((missing && isNew) || (editing && sale && !sale.fixedAt)) && <SaleEditor store={store} initial={sale?.items ?? []} busy={busy || uncertain}
      onSave={items => void act(sale ? 'preparation' : 'create', sale ? { expectedRevisionId: sale.revisionId, items } : { id, items })}
      {...(sale ? { onDismiss: () => setEditing(false) } : {})} />}
  </>;
}
