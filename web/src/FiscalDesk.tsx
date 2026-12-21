import type { SessionStore } from './session.ts';
import { useDraft } from './useDraft.ts';
import { useLayoutEffect, useRef, useState } from 'react';
import { businessDate } from '../../backend/src/shared/dates.ts';
import { FiscalDetail } from './FiscalDetail.tsx';
import { fiscalUrl, useFiscal, writeFiscal } from './fiscal-api.ts';
import { displayPrice } from './api/products.ts';
import { useSearchPending } from './TableControls.tsx';
import './fiscal.css';

const date = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' });
const labels: Record<string, string> = {
  POR_FACTURAR: 'Factura pendiente',
  FACTURADA: 'Factura registrada',
  NC_PENDIENTE: 'NC pendiente',
  NC_REGISTRADA: 'NC registrada',
};
interface Journal {
  training: boolean;
  issuer: { name: string; identity: string } | null;
  total: number;
  indicators: { pending: number; invoices: number; credits: number };
  rows: { id: string; confirmedAt: string; state: string; status: string; total: string }[];
}
export function FiscalDesk({ store }: { store: SessionStore }) {
  const today = businessDate(new Date());
  const [from, setFrom] = useDraft(store, 'fiscal:from', today.slice(0, 7) + '-01'),
    [through, setThrough] = useDraft(store, 'fiscal:through', today),
    [search, setSearch] = useDraft(store, 'fiscal:search', ''),
    [status, setStatus] = useDraft(store, 'fiscal:status', '');
  const [size, setSize] = useDraft(store, 'fiscal:size', 25),
    [page, setPage] = useDraft(store, 'fiscal:page', 1),
    [selected, select] = useDraft(store, 'fiscal:selected', ''),
    [version, refresh] = useState(0);
  const [issuerEdit, setIssuerEdit] = useState(false),
    [message, setMessage] = useState('');
  const period = new URLSearchParams({ from, through }),
    query = new URLSearchParams({ from, through, search, status, size: String(size), page: String(page) });
  const waiting = useSearchPending(search);
  const { data, error } = useFiscal<Journal>(waiting ? null : '?' + query, version);
  const change = (f: () => void) => {
    f();
    setPage(1);
    select('');
  };
  const [savingDetail, setSavingDetail] = useState(false);
  const [savingIssuer, setSavingIssuer] = useState(false);
  const saving = savingDetail || savingIssuer;
  const list = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const focusDetail = () => {
    const target = panel.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  };
  useLayoutEffect(() => {
    if (selected) focusDetail();
  }, [selected]);
  useLayoutEffect(() => {
    // The refreshed page may no longer contain the sale under the active filter.
    const button = selectedButton.current;
    if (data && button && list.current?.offsetTop === panel.current?.offsetTop) {
      button.scrollIntoView({ block: 'nearest' });
    }
  }, [data]);
  return (
    <section className="fiscal-desk">
      <div className="page-heading">
        <h1>Fiscal</h1>
        {data?.training && <p className="fiscal-training">Datos sintéticos sin validez fiscal</p>}
        <div className="fiscal-actions">
          <button className="secondary" disabled={!data || saving} aria-expanded={issuerEdit}
            onClick={() => { setIssuerEdit(!issuerEdit); setMessage(''); }}>Emisor fiscal</button>
          <a className="button-link" download href={data ? fiscalUrl('/export?' + period) : undefined}
            aria-disabled={!data}>Exportar Excel por período</a>
        </div>
      </div>
      {issuerEdit && data && (
        <form className="product-panel fiscal-filters" onSubmit={async (e) => {
          e.preventDefault();
          if (saving) return;
          const form = new FormData(e.currentTarget);
          setSavingIssuer(true);
          setMessage('');
          try {
            await writeFiscal('/issuer', { name: form.get('name'), identity: form.get('identity'), condition: 'RI' });
            setIssuerEdit(false);
            refresh((n) => n + 1);
            setMessage('Emisor guardado para futuras confirmaciones.');
          } catch (e) {
            setMessage(e instanceof Error ? e.message : 'Revisá el emisor fiscal.');
          } finally { setSavingIssuer(false); }
        }}>
          <label>Razón social<input required name="name" maxLength={100} defaultValue={data.issuer?.name} /></label>
          <label>CUIT del emisor<input required pattern="[0-9]{11}" name="identity" defaultValue={data.issuer?.identity} /></label>
          <button disabled={saving}>{savingIssuer ? 'Guardando…' : 'Guardar emisor'}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => setIssuerEdit(false)}>Cancelar</button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
      <div className="fiscal-indicators">
        {[
          ['Ventas por facturar', data?.indicators.pending],
          ['Facturas registradas', data?.indicators.invoices],
          ['NC pendientes', data?.indicators.credits],
        ].map(([label, n]) => (
          <div key={label}><span>{label}</span><strong>{n ?? '—'}</strong></div>
        ))}
      </div>
      <fieldset className="product-panel fiscal-filters" aria-label="Filtros fiscales" disabled={saving}>
          <label>
            Desde
            <input type="date" value={from} onChange={(e) => change(() => setFrom(e.target.value))} />
          </label>
          <label>
            Hasta
            <input type="date" value={through} onChange={(e) => change(() => setThrough(e.target.value))} />
          </label>
          <label>
            Buscar venta o comprobante
            <input
              type="search"
              placeholder="Referencia o número"
              maxLength={120}
              value={search}
              onChange={(e) => change(() => setSearch(e.target.value))}
            />
          </label>
          <label>
            Estado fiscal
            <select value={status} onChange={(e) => change(() => setStatus(e.target.value))}>
              <option value="">Todos</option>
              {Object.entries(labels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            Por página
            <select value={size} onChange={(e) => change(() => setSize(Number(e.target.value)))}>
              {[10, 25, 50, 100].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
      </fieldset>
      <div className="fiscal-workspace">
        <section className="product-panel fiscal-list" ref={list} tabIndex={-1} aria-label="Ventas del período">
          <header>
            <h2>Ventas</h2>
            {data && <span role="status">{data.rows.length
              ? 'Mostrando ' + ((page - 1) * size + 1) + '–' + Math.min(page * size, data.total) + ' de ' + data.total
              : data.total + ' resultados'}</span>}
          </header>
          {!data ? error ? (
            <p role="alert">{error} <button onClick={() => refresh((n) => n + 1)}>Reintentar</button></p>
          ) : <p role="status">Consultando…</p> : !data.rows.length ? (
            <p>{data.total ? 'No quedan ventas en esta página. Volvé a la anterior.' : 'No hay ventas para estos filtros.'}</p>
          ) : (
            <div className="fiscal-table" role="region" aria-label="Situación fiscal de las ventas" tabIndex={0}>
              <table className="product-table">
                <thead>
                  <tr><th>Venta</th><th>Confirmación</th><th>Total</th><th>Situación fiscal</th><th>Detalle</th></tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => {
                    const current = row.id === selected;
                    return (
                      <tr key={row.id} className={current ? 'fiscal-current' : undefined}>
                        <td title={row.id}><strong>{row.id.slice(0, 8)}</strong>
                          <small>{row.state === 'ANULADA' ? 'Anulada' : 'Confirmada'}</small>
                        </td>
                        <td>{date.format(new Date(row.confirmedAt))}</td>
                        <td className="product-price">{displayPrice(row.total)}</td>
                        <td><span className={'fiscal-status ' + (row.status === 'NC_PENDIENTE' || row.status === 'POR_FACTURAR' ? 'warning' : 'success')}>{labels[row.status]}</span></td>
                        <td>
                          <button ref={current ? selectedButton : null} className="secondary" disabled={saving}
                            aria-label={'Ver detalle de venta ' + row.id.slice(0, 8)}
                            aria-controls="fiscal-panel" aria-pressed={current}
                            onClick={() => current ? focusDetail() : select(row.id)}>
                            Ver detalle
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="fiscal-pages">
            <button className="secondary" disabled={!data || page === 1 || saving}
              onClick={() => { setPage((n) => n - 1); select(''); }}>Anterior</button>
            <span>Página {page}</span>
            <button className="secondary" disabled={!data || page * size >= data.total || saving}
              onClick={() => { setPage((n) => n + 1); select(''); }}>Siguiente</button>
          </div>
        </section>
        <div id="fiscal-panel" inert={savingIssuer} ref={panel} tabIndex={-1} role="region" aria-label="Detalle fiscal de la venta">
          {selected ? (
            <FiscalDetail key={selected} id={selected} admin editable
              onChanged={() => refresh((n) => n + 1)} onSaving={setSavingDetail}
              onBack={() => (selectedButton.current ?? list.current)?.focus()} />
          ) : (
            <div className="product-panel fiscal-empty">
              <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 21V3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2Z M8 9h8m-8 4h5" />
              </svg>
              <h2>Seleccioná una venta</h2>
              <p>Usá «Ver detalle» para revisar los datos fiscales y registrar comprobantes.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
