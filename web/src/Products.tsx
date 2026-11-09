import { useEffect, useRef, useState } from 'react';
import { displayPrice, listProducts, productInput, requestProduct } from './api/products.ts';
import type { Product, ProductInput, ProductPage, ProductResult } from './api/products.ts';
import type { SessionStore } from './session.ts';

type View = { kind: 'list'; after: string | null } | { kind: 'detail'; id: string } | { kind: 'new' };
const permissionError = (result: ProductResult<unknown>) => result.kind === 'http-error' && [401, 403].includes(result.status);

export function Products({ store, admin }: { store: SessionStore; admin: boolean }) {
  const [view, setView] = useState<View>({ kind: 'list', after: null });
  const [page, setPage] = useState<ProductPage | null>(null);
  const [product, setProduct] = useState<Product | null>(null);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState('');
  const [readError, setReadError] = useState('');
  const [revision, setRevision] = useState(0);
  const mutation = useRef<AbortController | null>(null);
  const lock = useRef(false);

  useEffect(() => () => { mutation.current?.abort(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setPage(null); setProduct(null); setReadError(''); setLoading(view.kind !== 'new');
    if (view.kind === 'new') return () => controller.abort();
    const read = view.kind === 'list' ? listProducts(view.after, controller.signal) : requestProduct(view.id, controller.signal);
    void read.catch(() => ({ kind: 'offline' as const })).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') {
        if ('products' in result.value) setPage(result.value); else setProduct(result.value);
      } else if (permissionError(result)) store.suspend('Volvé a verificar tu acceso al catálogo.');
      else setReadError(result.kind === 'http-error' && result.status === 404
        ? 'El producto no está disponible para tu cuenta. Volvé al catálogo para consultar los productos disponibles.'
        : 'No pudimos consultar los productos. Revisá la conexión y volvé a consultar; los datos anteriores no se muestran como actuales.');
    });
    return () => controller.abort();
  }, [view, revision, store]);

  function navigate(next: View) {
    setEditing(false); setUncertain(false); setMessage(''); setView(next);
  }
  async function save(body: ProductInput | { active: boolean }) {
    if (!admin || lock.current || uncertain) return;
    lock.current = true; setBusy(true); setMessage('Guardando producto…');
    const controller = new AbortController(); mutation.current = controller;
    const id = view.kind === 'detail' ? view.id : null;
    let result: ProductResult<Product>;
    try { result = await requestProduct(id, controller.signal, body); }
    catch { result = { kind: 'offline' }; }
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') {
      setEditing(false); setProduct(result.value);
      setView({ kind: 'detail', id: result.value.id });
      setMessage('active' in body ? body.active ? 'Producto activado.' : 'Producto desactivado. Su saldo e historial se conservan.' : id ? 'Datos del producto actualizados.' : 'Producto creado con stock inicial cero.');
    } else if (permissionError(result)) store.suspend('Volvé a verificar tu acceso al catálogo.');
    else if (result.kind === 'http-error' && [400, 409].includes(result.status)) {
      setMessage(result.status === 409 ? 'Ese código ya está registrado, incluso si el producto está inactivo. Elegí otro código.' : 'Revisá los datos: código y nombre obligatorios, precio positivo con hasta dos decimales y mínimo entero no negativo.');
    } else {
      setUncertain(true); setPage(null); setProduct(null);
      setMessage('No pudimos confirmar el cambio. Puede haberse guardado. Consultá el estado actual antes de realizar otra modificación; no se reintentó automáticamente.');
    }
  }
  function changeActivity(current: Product) {
    if (current.active && !window.confirm(`¿Desactivar ${current.name} (${current.code})? Dejará de estar disponible para nuevas ventas. Su stock de ${current.stock} unidades y su historial se conservan.`)) return;
    void save({ active: !current.active });
  }
  const available = !loading && !busy && !uncertain;
  return <>
    <div className="page-heading"><p className="eyebrow">Catálogo</p><h1>Productos</h1>
      <p>{admin ? 'Consultá y mantené los productos activos e inactivos.' : 'Consultá los productos activos y su disponibilidad.'} Precios finales en ARS, con IVA 21% incluido.</p></div>
    <div className="product-toolbar">
      {view.kind !== 'list' && <button className="secondary" disabled={busy} onClick={() => navigate({ kind: 'list', after: null })}>Volver al catálogo</button>}
      {view.kind === 'list' && admin && <button disabled={!available || !page} onClick={() => navigate({ kind: 'new' })}>Nuevo producto</button>}
      {view.kind !== 'new' && <button className="secondary" disabled={busy || loading} onClick={() => { setEditing(false); setUncertain(false); setMessage(''); setRevision(value => value + 1); }}>Volver a consultar</button>}
    </div>
    {message && <p className="session-message" role="status">{message}</p>}
    {readError && <p className="session-message" role="alert">{readError}</p>}
    {loading && <p role="status">Consultando productos…</p>}
    {uncertain && <button className="secondary" onClick={() => navigate({ kind: 'list', after: null })}>Consultar estado en el catálogo</button>}
    {!loading && !uncertain && admin && (view.kind === 'new' || (editing && product)) && <ProductEditor
      key={view.kind === 'new' ? 'new' : product!.id} product={view.kind === 'new' ? null : product} busy={busy}
      save={save} cancel={() => view.kind === 'new' ? navigate({ kind: 'list', after: null }) : setEditing(false)} />}
    {!loading && view.kind === 'list' && page && <section className="product-panel" aria-label="Catálogo de productos">
      {page.products.length === 0 ? <p>No hay productos disponibles en esta página.</p> : <div className="table-scroll"><table className="product-table">
        <thead><tr><th scope="col">Código</th><th scope="col">Nombre</th><th scope="col">Precio final</th><th scope="col">Stock global</th><th scope="col">Estado</th><th scope="col">Detalle</th></tr></thead>
        <tbody>{page.products.map(row => <tr key={row.id}>
          <td>{row.code}</td><td>{row.name}</td><td className="product-price">{displayPrice(row.price)}</td><td>{row.stock} unidades</td>
          <td><span className={row.active ? 'label' : 'label inactive'}>{row.active ? 'Activo' : 'Inactivo'}</span></td>
          <td><button className="secondary" onClick={() => navigate({ kind: 'detail', id: row.id })} aria-label={`Ver detalle de ${row.code}`}>Ver detalle</button></td>
        </tr>)}</tbody>
      </table></div>}
      <div className="product-toolbar"><button className="secondary" disabled={!view.after} onClick={() => navigate({ kind: 'list', after: null })}>Primera página</button>
        <span>Hasta 100 productos por página</span><button className="secondary" disabled={!page.next} onClick={() => navigate({ kind: 'list', after: page.next })}>Siguiente página</button></div>
    </section>}
    {!loading && view.kind === 'detail' && product && !editing && <section className="product-panel" aria-labelledby="product-detail-title">
      <p className="eyebrow">Detalle del producto</p><h2 id="product-detail-title">{product.name}</h2>
      <dl className="product-details"><dt>Código</dt><dd>{product.code}</dd><dt>Descripción</dt><dd className="product-description">{product.description || 'Sin descripción.'}</dd>
        <dt>Precio final</dt><dd>{displayPrice(product.price)} · IVA 21% incluido</dd><dt>Stock global</dt><dd>{product.stock} unidades</dd>
        <dt>Stock mínimo</dt><dd>{product.minimumStock} unidades</dd><dt>Estado</dt><dd>{product.active ? 'Activo' : 'Inactivo'}</dd></dl>
      {admin && <div className="product-toolbar"><button disabled={busy} onClick={() => { setMessage(''); setEditing(true); }}>Editar producto</button>
        {!busy && <a className="button-link secondary" href={`#/stock/${product.id}`}>Ajustar o consultar stock</a>}
        <button className="secondary" disabled={busy} onClick={() => changeActivity(product)}>{product.active ? 'Desactivar producto' : 'Activar producto'}</button></div>}
    </section>}
  </>;
}

function ProductEditor({ product, busy, save, cancel }: {
  product: Product | null; busy: boolean; save: (body: ProductInput) => Promise<void>; cancel: () => void;
}) {
  const [fields, setFields] = useState({ code: product?.code ?? '', name: product?.name ?? '', description: product?.description ?? '',
    price: product?.price.replace('.', ',') ?? '', minimumStock: String(product?.minimumStock ?? 0) });
  const [error, setError] = useState('');
  const firstInput = useRef<HTMLInputElement>(null);
  useEffect(() => { firstInput.current?.focus(); }, []);
  const change = (field: keyof typeof fields, value: string) => setFields(current => ({ ...current, [field]: value }));
  return <section className="product-panel" aria-labelledby="product-editor-title"><h2 id="product-editor-title">{product ? `Editar ${product.code}` : 'Nuevo producto'}</h2>
    <p>{product ? 'El catálogo conserva el saldo y la historia del producto.' : 'El producto se crea activo y con stock cero.'}</p>
    {error && <p className="session-message" role="alert">{error}</p>}
    <form className="product-form" onSubmit={event => {
      event.preventDefault(); if (busy) return;
      const body = productInput(fields);
      if (!body) { setError('Revisá código, nombre, descripción, precio positivo y stock mínimo entero no negativo. El precio admite hasta dos decimales, sin separadores de miles.'); return; }
      setError(''); void save(body);
    }}>
      <label htmlFor="product-code">Código del producto</label><input ref={firstInput} id="product-code" required value={fields.code} onChange={event => change('code', event.target.value)} disabled={busy} aria-describedby="product-code-help" />
      <p id="product-code-help">Código único de hasta 64 caracteres. Distingue mayúsculas y minúsculas.</p>
      <label htmlFor="product-name">Nombre del producto</label><input id="product-name" required value={fields.name} onChange={event => change('name', event.target.value)} disabled={busy} aria-describedby="product-name-help" />
      <p id="product-name-help">Hasta 120 caracteres.</p>
      <label htmlFor="product-description">Descripción</label><textarea id="product-description" rows={3} value={fields.description} onChange={event => change('description', event.target.value)} disabled={busy} aria-describedby="product-description-help" />
      <p id="product-description-help">Opcional, hasta 2000 caracteres.</p>
      <label htmlFor="product-price">Precio final (ARS)</label><input id="product-price" inputMode="decimal" required value={fields.price} onChange={event => change('price', event.target.value)} disabled={busy} aria-describedby="product-price-help" />
      <p id="product-price-help">IVA 21% incluido. Mayor que cero, hasta dos decimales con coma o punto, sin separadores de miles.</p>
      <label htmlFor="product-minimum">Stock mínimo (unidades)</label><input id="product-minimum" inputMode="numeric" required value={fields.minimumStock} onChange={event => change('minimumStock', event.target.value)} disabled={busy} aria-describedby="product-minimum-help" />
      <p id="product-minimum-help">Entero entre 0 y 2147483647. No modifica el stock global.</p>
      <div className="product-toolbar"><button type="submit" disabled={busy}>Guardar producto</button><button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancelar</button></div>
    </form>
  </section>;
}
