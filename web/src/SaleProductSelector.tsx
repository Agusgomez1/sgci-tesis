import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { displayPrice, searchProducts } from './api/products.ts';
import type { Product, ProductSearchPage } from './api/products.ts';
import type { SessionStore } from './session.ts';

export function SaleProductSelector({ store, busy, onAdd, returnToCode }: { store: SessionStore; busy: boolean; onAdd: (product: Product, quantity: number) => boolean; returnToCode: () => void }) {
  const [open, setOpen] = useState(false); const [term, setTerm] = useState('');
  const [query, setQuery] = useState({ term: '', after: null as string | null });
  const [page, setPage] = useState<ProductSearchPage | null>(null); const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null); const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const close = () => { restoreFocus.current = true; dialog.current?.close(); setOpen(false); };
  useEffect(() => {
    if (open) { dialog.current?.showModal(); input.current?.focus(); }
    else if (restoreFocus.current) { restoreFocus.current = false; returnToCode(); }
  }, [open, returnToCode]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setPage(null); setLoading(true); setError('');
    const timer = setTimeout(() => {
      if ([...query.term].length > 120 || /[\r\n\0]/.test(query.term)) {
        setLoading(false); setError('La búsqueda admite hasta 120 caracteres, sin saltos de línea.'); return;
      }
      void searchProducts(query.term, query.after, controller.signal).catch(() => ({ kind: 'offline' as const })).then(result => {
        if (controller.signal.aborted) return;
        setLoading(false);
        if (result.kind === 'data') setPage(result.value);
        else if (result.kind === 'http-error' && [401,403].includes(result.status)) store.suspend();
        else setError('No pudimos buscar productos. Revisá la conexión y reintentá; se conserva la compra.');
      });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, store, open]);
  const visible = page?.query === term.trim() ? page : null;
  const move = (delta: number) => {
    const buttons = Array.from(results.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const index = buttons.findIndex(button => button === document.activeElement);
    if (buttons.length) buttons[index < 0 ? (delta > 0 ? 0 : buttons.length - 1) : (index + delta + buttons.length) % buttons.length]?.focus();
  };
  return <><div className="manual-lookup"><span>Búsqueda manual</span>
      <button type="button" className="secondary sale-search-trigger" disabled={busy} onClick={() => { setTerm(''); setPage(null); setQuery({ term: '', after: null }); setOpen(true); }}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg> Buscar producto</button></div>
    {open && createPortal(<dialog inert={store.isVerifying()} ref={dialog} className="sale-search-dialog" aria-labelledby="sale-search-title"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}
      onCancel={event => { event.preventDefault(); if (!store.isVerifying()) close(); }}>
      <div className="sale-search-heading"><h2 id="sale-search-title">Buscar producto</h2><button type="button" className="secondary" onClick={close}>Cerrar búsqueda</button></div>
      <label htmlFor="sale-search">Nombre o código interno, código de barras o descripción</label>
      <input ref={input} id="sale-search" type="search" value={term} autoComplete="off" aria-describedby="sale-search-help" onChange={event => {
        setTerm(event.target.value); setPage(null); setLoading(true); setQuery({ term: event.target.value.trim(), after: null });
      }} onKeyDown={event => {
        if (event.key === 'Enter') event.preventDefault();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1); }
      }} />
      <p id="sale-search-help">Seleccioná un resultado para agregar una unidad. Usá las flechas y Enter, o Escape para salir.</p>
      {loading && <p role="status">Buscando productos…</p>}
      {error && <div role="alert" className="session-message">{error} <button type="button" className="secondary" onClick={() => setQuery({ ...query })}>Reintentar búsqueda</button></div>}
      {visible && !loading && <><p role="status">{visible.products.length} resultados en esta página.</p>
        {!visible.products.length && <p>No hay productos activos para esta búsqueda.</p>}
        <div ref={results} className="sale-search-results" onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); move(event.key === 'ArrowDown' ? 1 : -1); }
        }}>{visible.products.map(product => <button key={product.id} type="button" className="sale-search-result" disabled={busy}
          aria-label={`Seleccionar ${product.code} · ${product.name}`} onClick={() => {
            if (busy || !onAdd(product, 1)) { setError('No se agregó: revisá la cantidad y las ediciones de la compra.'); return; } close();
          }}><span><strong>{product.code}</strong> · {product.name}</span><span>{displayPrice(product.price)}</span></button>)}</div>
        <div className="product-toolbar"><button type="button" className="secondary" disabled={!query.after} onClick={() => { setPage(null); setLoading(true); setQuery({ ...query, after: null }); }}>Primeros productos</button>
          <button type="button" className="secondary" disabled={!visible.next} onClick={() => { setPage(null); setLoading(true); setQuery({ ...query, after: visible.next }); }}>Más productos</button></div>
      </>}
    </dialog>, document.body)}
  </>;
}
