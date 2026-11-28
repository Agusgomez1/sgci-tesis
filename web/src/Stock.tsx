import { useCallback, useEffect, useRef, useState } from 'react';
import { productTable, requestProduct } from './api/products.ts';
import type { ProductResult } from './api/products.ts';
import { countInput, displayStockTime, movementTable, stockReview, todayInBuenosAires, uuidPattern, validPeriod } from './api/stock.ts';
import type { StockReview } from './api/stock.ts';
import type { SessionStore } from './session.ts';
import { TableControls, TablePages, useTableCriteria } from './TableControls.tsx';

const reviewLink = (r: StockReview) => `#/stock/${r.product.id}/revision/${r.id}`;
const denied = (r: ProductResult<unknown>) => r.kind === 'http-error' && [401, 403].includes(r.status);
const readMessage = 'No pudimos consultar. Revisá la conexión y volvé a intentar; no se muestran datos anteriores como actuales.';

function useRead<T>(load: ((signal: AbortSignal) => Promise<ProductResult<T>>) | null, store: SessionStore) {
  const [current, setCurrent] = useState<{ load: typeof load; value: T } | null>(null);
  const [loading, setLoading] = useState(!!load);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [previous, setPrevious] = useState<{ load: typeof load; value: T } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setCurrent(null); setError(''); setLoading(!!load);
    if (load) void load(controller.signal).catch(() => ({ kind: 'offline' as const })).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') { setCurrent({ load, value: result.value }); setPrevious({ load, value: result.value }); }
      else if (denied(result)) store.suspend('Volvé a verificar tu acceso a stock.');
      else setError(result.kind === 'http-error' && result.status === 404 ? 'El recurso no está disponible. Volvé a seleccionar un producto.' : readMessage);
    });
    return () => controller.abort();
  }, [load, store, attempt]);
  return { value: current?.load === load ? current.value : null, previous: previous?.load === load ? previous.value : null,
    loading, error, refresh: () => { setCurrent(null); setLoading(!!load); setAttempt(n => n + 1); } };
}
function ReadStatus({ loading, error }: { loading: boolean; error: string }) {
  return <>{loading && <p role="status">Consultando…</p>}{error && <p className="session-message" role="alert">{error}</p>}</>;
}

export function Stock({ route, store }: { route: string; store: SessionStore }) {
  const parts = route.split('/');
  const id = parts[2]; const reviewId = parts[4];
  const valid = route === '#/stock' || route === '#/stock/bajo' || (id && uuidPattern.test(id) &&
    (parts.length === 3 || (parts.length === 5 && parts[3] === 'revision' && reviewId && uuidPattern.test(reviewId))));
  if (!valid) return <section className="note" role="alert"><h1>Página no encontrada</h1><a href="#/stock">Volver a stock</a></section>;
  return <>
    <div className="page-heading"><p className="eyebrow">Inventario</p><h1>Stock</h1><p>Revisá conteos físicos, consultá movimientos y verificá los productos con bajo stock.</p></div>
    <nav className="stock-tabs" aria-label="Consultas de stock"><a href="#/stock" aria-current={route === '#/stock' ? 'page' : undefined}>Todos los productos</a>
      <a href="#/stock/bajo" aria-current={route === '#/stock/bajo' ? 'page' : undefined}>Bajo stock</a></nav>
    {!id || id === 'bajo' ? <StockList store={store} low={id === 'bajo'} /> : reviewId ? <Review store={store} productId={id} reviewId={reviewId} /> : <StockProduct store={store} id={id} />}
  </>;
}
function StockList({ store, low }: { store: SessionStore; low: boolean }) {
  const { criteria, setCriteria, waiting, valid } = useTableCriteria(store, low ? 'stock-low' : 'stock-all');
  const load = useCallback((signal: AbortSignal) => productTable(criteria, signal, true, low), [low, criteria]);
  const { value, previous, loading, error, refresh } = useRead(waiting || !valid ? null : load, store);
  const page = value ?? previous; const stale = !value && !!previous;
  return <section className="product-panel" aria-label={low ? 'Productos con bajo stock' : 'Seleccionar producto'}>
    <h2>{low ? 'Bajo stock actual' : 'Seleccionar producto'}</h2>
    <p>{low ? 'Productos activos cuyo saldo actual es menor o igual al mínimo. Esta consulta no usa un período histórico.' : 'Elegí un producto activo o inactivo para revisar su conteo o consultar su historial.'}</p>
    <TableControls criteria={criteria} change={setCriteria} help="Nombre, código interno, código de barras o descripción." />
    <div className="product-toolbar"><button className="secondary" disabled={loading} onClick={refresh}>{error ? 'Reintentar' : 'Actualizar'}</button></div>
    <ReadStatus loading={valid && (loading || waiting)} error={error} />
    {stale && <p role="status">Datos de la consulta anterior, sin actualizar. Reintentá antes de gestionar stock o cambiar de página.</p>}
    {page && <>{page.products.length === 0 ? <p>{low ? 'No hay productos con bajo stock en esta página.' : 'No hay productos disponibles en esta página.'}</p> : <div className="table-scroll" tabIndex={0} role="region" aria-label="Filas de stock"><table className="product-table filtered-product-table">
      <thead><tr><th>Código</th><th>Producto</th><th>Saldo global</th><th>Mínimo</th><th>Estado</th><th>Acciones</th></tr></thead>
      <tbody>{page.products.map(p => <tr key={p.id}><td>{p.code}</td><td>{p.name}</td><td>{p.stock} unidades</td><td>{p.minimumStock} unidades</td>
        <td>{p.active ? 'Activo' : 'Inactivo'}</td><td>{stale ? 'Consulta anterior' : <a className="button-link secondary" href={`#/stock/${p.id}`} aria-label={`Gestionar stock de ${p.code}`}>Ver stock</a>}</td></tr>)}</tbody>
    </table></div>}
    <TablePages criteria={criteria} change={setCriteria} page={page} length={page.products.length} disabled={loading || stale} /></>}
  </section>;
}
function StockProduct({ store, id }: { store: SessionStore; id: string }) {
  const load = useCallback((signal: AbortSignal) => requestProduct(id, signal), [id]);
  const { value: product, loading, error, refresh } = useRead(load, store);
  const [count, setCount] = useState(''); const [reason, setReason] = useState(''); const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false); const lock = useRef(false); const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function review() {
    if (lock.current) return;
    const input = countInput(count, reason);
    if (!input) { setMessage('Ingresá un conteo entero entre 0 y 2147483647 y un motivo de 1 a 1000 caracteres.'); return; }
    lock.current = true; setBusy(true); setMessage('');
    const controller = new AbortController(); request.current = controller;
    const result = await stockReview(id, null, controller.signal, input).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') window.location.hash = reviewLink(result.value);
    else if (denied(result)) store.suspend('Volvé a verificar tu acceso a stock.');
    else setMessage(result.kind === 'http-error' && result.status === 400 ? 'Revisá el conteo y el motivo; los datos ingresados se conservan.' :
      'No pudimos obtener la revisión. Este paso no modifica el saldo. Volvé a revisar cuando recuperes la conexión.');
  }
  return <>
    <ReadStatus loading={loading} error={error} />
    {error && <button className="secondary" onClick={refresh}>Reintentar</button>}
    {product && <>
      <section className="product-panel" aria-labelledby="stock-product"><p className="eyebrow">{product.code} · {product.active ? 'Activo' : 'Inactivo'}</p><h2 id="stock-product">{product.name}</h2>
        <p>Saldo consultado: <strong>{product.stock} unidades</strong>. Mínimo: {product.minimumStock} unidades.</p>
        {!product.active && <p>El producto permanecerá inactivo aunque se ajuste su saldo.</p>}
        <form className="product-form" noValidate onSubmit={event => { event.preventDefault(); void review(); }}>
          <h3>Ajustar por conteo físico</h3><p>Ingresá las unidades que contaste. Antes de confirmar se mostrará la diferencia contra el saldo registrado.</p>
          <label htmlFor="stock-count">Conteo físico (unidades)</label><input id="stock-count" inputMode="numeric" value={count} disabled={busy} onChange={e => setCount(e.target.value)} />
          <label htmlFor="stock-reason">Motivo del ajuste</label><textarea id="stock-reason" rows={3} maxLength={1000} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} />
          {message && <p className="session-message" role="alert">{message}</p>}
          <div className="product-toolbar"><button disabled={busy} type="submit">{busy ? 'Revisando…' : 'Revisar ajuste'}</button></div>
        </form>
      </section>
      <History store={store} productId={id} />
    </>}
  </>;
}
function Review({ store, productId, reviewId }: { store: SessionStore; productId: string; reviewId: string }) {
  const load = useCallback((signal: AbortSignal) => stockReview(productId, reviewId, signal), [productId, reviewId]);
  const { value, loading, error, refresh } = useRead(load, store);
  const [saved, setSaved] = useState<StockReview | null>(null);
  const [busy, setBusy] = useState(false); const [uncertain, setUncertain] = useState(false); const [stale, setStale] = useState(false); const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null); const lock = useRef(false);
  useEffect(() => () => request.current?.abort(), []);
  const review = saved ?? value;
  async function act(renew = false) {
    if (lock.current || !review || (!renew && (uncertain || stale || review.result !== 'REVIEWED'))) return;
    lock.current = true; setBusy(true); setMessage('');
    const controller = new AbortController(); request.current = controller;
    const result = await stockReview(productId, renew ? null : reviewId, controller.signal,
      renew ? { count: review.count, reason: review.reason } : { confirmed: true }).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') {
      if (renew) window.location.hash = reviewLink(result.value); else setSaved(result.value);
    } else if (denied(result)) store.suspend('Volvé a verificar tu acceso a stock.');
    else if (result.kind === 'http-error' && result.status === 409) {
      setStale(true); setMessage('El saldo cambió desde la revisión. Este ajuste no se aplicó. Revisá nuevamente el conteo y la diferencia antes de confirmar.');
    } else if (renew) setMessage('No pudimos obtener una nueva revisión. No se confirmó ningún ajuste nuevo. Volvé a revisar.');
    else {
      setUncertain(true); setMessage('No pudimos confirmar el resultado. El ajuste puede haberse aplicado. Consultá esta misma revisión; no se enviará un ajuste nuevo.');
    }
  }
  return <section className="product-panel" aria-labelledby="review-title"><h2 id="review-title">Revisión del ajuste</h2>
    <ReadStatus loading={loading} error={error} />
    {message && <p className="session-message" role="alert">{message}</p>}
    {review && <><h3>{review.product.name} · {review.product.code}</h3>
      <p>Revisión del {displayStockTime(review.reviewedAt)} (Buenos Aires). Estos valores describen esta operación.</p>
      <dl className="product-details"><dt>Saldo anterior</dt><dd>{review.previousStock} unidades</dd><dt>Conteo físico</dt><dd>{review.count} unidades</dd>
        <dt>Diferencia</dt><dd>{review.difference > 0 ? '+' : ''}{review.difference} unidades</dd>
        <dt>Efecto</dt><dd>{review.difference === 0 ? 'Sin cambio de saldo ni movimiento.' : `${review.difference > 0 ? 'Aumenta' : 'Reduce'} el saldo a ${review.count} unidades.`}</dd>
        <dt>Responsable</dt><dd>{review.responsible.displayName} ({review.responsible.username})</dd><dt>Motivo</dt><dd className="product-description">{review.reason}</dd></dl>
      {review.result !== 'REVIEWED' ? <p className="session-message" role="status">{review.result === 'ADJUSTED' ? 'Ajuste confirmado. Se registró un único movimiento.' : 'Conteo confirmado sin cambios. No se generó movimiento.'} Fecha: {displayStockTime(review.confirmedAt!)} (Buenos Aires).</p> :
        <div className="product-toolbar">{!stale && <button disabled={busy || uncertain || loading} onClick={() => void act()}>Confirmar ajuste</button>}
          {stale && <button disabled={busy} onClick={() => void act(true)}>Revisar nuevamente</button>}
          {!busy && !uncertain && <a className="button-link secondary" href={`#/stock/${productId}`}>Desistir</a>}</div>}
      <details className="stock-origin"><summary>Referencia del ajuste</summary><p>{review.id}</p></details>
    </>}
    {(error || uncertain) && <button className="secondary" disabled={busy || loading} onClick={() => { setSaved(null); setUncertain(false); setMessage(''); refresh(); }}>Consultar resultado</button>}
    {review?.result !== 'REVIEWED' && !busy && <div className="product-toolbar"><a className="button-link secondary" href={`#/stock/${productId}`}>Volver al producto</a></div>}
  </section>;
}
function History({ store, productId }: { store: SessionStore; productId: string }) {
  const { criteria, setCriteria, waiting, valid } = useTableCriteria(store, `movements:${productId}`,
    () => ({ q: '', limit: 25, after: null, from: todayInBuenosAires(), through: todayInBuenosAires() }));
  const periodValid = validPeriod(criteria.from ?? '', criteria.through ?? '');
  const load = useCallback((signal: AbortSignal) => movementTable(productId, criteria, signal), [productId, criteria]);
  const { value: page, loading, error, refresh } = useRead(valid && periodValid && !waiting ? load : null, store);
  return <section className="product-panel" aria-labelledby="history-title"><h2 id="history-title">Historial de movimientos</h2><p>Días completos e inclusivos en Buenos Aires. Consulta de solo lectura.</p>
    <form className="stock-filters" noValidate onSubmit={e => { e.preventDefault(); refresh(); }}>
      <label>Desde<input type="date" value={criteria.from} onChange={e => setCriteria({ ...criteria, from: e.target.value, after: null })} /></label>
      <label>Hasta<input type="date" value={criteria.through} onChange={e => setCriteria({ ...criteria, through: e.target.value, after: null })} /></label>
      <button disabled={loading} type="submit">Consultar movimientos</button>
    </form>
    <TableControls criteria={criteria} change={setCriteria} help="Motivo, tipo de movimiento, nombre o usuario del responsable histórico." />
    {!periodValid && <p className="session-message" role="alert">Ingresá fechas válidas y un inicio que no sea posterior al fin.</p>}
    <ReadStatus loading={valid && periodValid && (loading || waiting)} error={error} />
    {page && <>{page.movements.length === 0 ? <p>No hay movimientos para este producto y período.</p> : <div className="table-scroll" tabIndex={0} role="region" aria-label="Filas de movimientos"><table className="product-table stock-history">
      <caption>Movimientos del {criteria.from} al {criteria.through} · Buenos Aires</caption><thead><tr><th>Fecha</th><th>Producto histórico</th><th>Anterior</th><th>Diferencia</th><th>Posterior</th><th>Responsable</th><th>Motivo y origen</th></tr></thead>
      <tbody>{page.movements.map(m => <tr key={m.id}><td>{displayStockTime(m.occurredAt)}</td><td>{m.product.code}<br />{m.product.name}</td><td>{m.previousStock}</td><td>{m.difference > 0 ? '+' : ''}{m.difference}</td><td>{m.stock}</td>
        <td>{m.responsible.displayName}<br />{m.responsible.username}</td><td><span className="product-description">{m.reason}</span><br />{m.type === 'AJUSTE'
          ? <a href={`#/stock/${productId}/revision/${m.id}`}>Ver ajuste de origen</a>
          : <span className="product-description">Venta de origen: {m.saleId}</span>}</td></tr>)}</tbody>
    </table></div>}
    <TablePages criteria={criteria} change={setCriteria} page={page} length={page.movements.length} disabled={loading} /></>}
  </section>;
}
