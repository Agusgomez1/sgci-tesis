import { useEffect, useState } from 'react';
import { requestSummary } from './api/summary.ts';
import type { CommercialSummary, SummaryPeriod } from './api/summary.ts';
import { displayPrice } from './api/products.ts';
import { todayInBuenosAires, validPeriod } from './api/stock.ts';
import type { SessionStore } from './session.ts';

const displayDay = (value: string) => value.split('-').reverse().join('/');
export function Summary({ store }: { store: SessionStore }) {
  const [draft, setDraft] = useState<SummaryPeriod>(() => {
    const today = todayInBuenosAires(); return { from: today.slice(0, 8) + '01', through: today };
  });
  const [query, setQuery] = useState<SummaryPeriod | null>(draft);
  const [summary, setSummary] = useState<CommercialSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController(); setLoading(true); setSummary(null); setMessage('');
    void requestSummary(query, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') setSummary(result.value);
      else if (result.kind === 'http-error' && [401, 403].includes(result.status)) store.suspend('Volvé a verificar tu acceso al resumen comercial.');
      else setMessage('No pudimos consultar el resumen. No se muestran resultados anteriores como actuales. Revisá el período y la conexión y volvé a consultar.');
    });
    return () => controller.abort();
  }, [query, store]);
  function edit(period: SummaryPeriod) {
    setDraft(period); setQuery(null); setSummary(null); setLoading(false); setMessage('');
  }
  return <>
    <div className="page-heading"><p className="eyebrow">Administración</p><h1>Resumen comercial</h1>
      <p>Consultá las ventas confirmadas y los gastos vigentes de un período.</p></div>
    <form className="stock-filters" onSubmit={event => {
      event.preventDefault(); setSummary(null);
      if (!validPeriod(draft.from, draft.through)) { setQuery(null); setLoading(false); setMessage('Revisá el período: fechas válidas y desde no posterior a hasta.'); return; }
      setQuery({ ...draft });
    }}>
      <label>Desde<input type="date" required min="0001-01-01" max="9999-12-31" value={draft.from} onChange={event => edit({ ...draft, from: event.target.value })} /></label>
      <label>Hasta<input type="date" required min="0001-01-01" max="9999-12-31" value={draft.through} onChange={event => edit({ ...draft, through: event.target.value })} /></label>
      <button type="submit" disabled={loading}>Consultar resumen</button>
    </form>
    <p>Días completos, incluidos desde y hasta, en la zona horaria de Buenos Aires (America/Argentina/Buenos_Aires).</p>
    {loading && <p role="status">Consultando resumen…</p>}
    {message && <p role="alert" className="session-message">{message}</p>}
    {!query && !message && <p role="status">Consultá el período seleccionado para ver sus resultados.</p>}
    {query && summary && <section className="product-panel" aria-labelledby="summary-result">
      <h2 id="summary-result">Resultados del período</h2>
      <p>Del {displayDay(summary.from)} al {displayDay(summary.through)}, ambos días incluidos.</p>
      <dl className="summary-values">
        <div><dt>Cantidad de ventas confirmadas</dt><dd>{summary.salesCount}</dd></div>
        <div><dt>Total vendido</dt><dd>{displayPrice(summary.salesTotal)}</dd></div>
        <div><dt>Gastos vigentes</dt><dd>{displayPrice(summary.expensesTotal)}</dd></div>
        <div><dt>Diferencia (ventas − gastos)</dt><dd>{displayPrice(summary.difference)}</dd></div>
      </dl>
      {summary.salesCount === '0' && summary.expensesTotal === '0.00' && <p>No hay ventas confirmadas ni gastos vigentes en este período.</p>}
      <p>La diferencia no representa ganancia. La cantidad cuenta ventas, no unidades de productos.</p>
      <p>Ventas que siguen confirmadas, por fecha de confirmación; gastos vigentes, por fecha del gasto. Una devolución no excluye la venta hasta completar su anulación.</p>
    </section>}
    <aside className="note" aria-labelledby="summary-stock"><h2 id="summary-stock">Bajo stock actual</h2>
      <p>Productos activos con saldo actual menor o igual al mínimo. Esta consulta es independiente del período del resumen.</p>
      <div className="product-toolbar"><a className="button-link secondary" href="#/stock/bajo">Consultar bajo stock actual</a></div>
    </aside>
  </>;
}
