import { useDraft } from './useDraft.ts';
import { useEffect, useRef, useState } from 'react';
import { displayPrice, productTable, productInput, requestProduct, validBarcode } from './api/products.ts';
import type { Product, ProductInput, ProductTablePage, ProductResult } from './api/products.ts';
import type { SessionStore } from './session.ts';
import { TableControls, TablePages, useTableCriteria } from './TableControls.tsx';
import type { TableCriteria } from './table-criteria.ts';

type View = { kind: 'list' } | { kind: 'detail'; id: string } | { kind: 'new' };
const permissionError = (result: ProductResult<unknown>) => result.kind === 'http-error' && [401, 403].includes(result.status);

export function Products({ store, admin }: { store: SessionStore; admin: boolean }) {
  const draft = store.drafts;
  const resume = draft.get('catalog-editor') as View | undefined;
  const [view, setView] = useState<View>(resume ?? { kind: 'list' });
  function forgetEditor() {
    for (const key of ['catalog-editor', 'catalog-fields', 'catalog-version', 'catalog-focus']) draft.delete(key);
  }
  const { criteria, setCriteria, waiting, valid } = useTableCriteria(store, 'catalog');
  const [received, setPage] = useState<{ criteria: TableCriteria; page: ProductTablePage } | null>(null);
  const page = received?.criteria === criteria && !waiting && valid ? received.page : null;
  const [product, setProduct] = useState<Product | null>(null);
  const [editing, setEditing] = useState(resume?.kind === 'detail');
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
    if (view.kind === 'list' && !valid) { setLoading(false); return () => controller.abort(); }
    if (view.kind === 'list' && waiting) return () => controller.abort();
    const read = view.kind === 'list' ? productTable(criteria, controller.signal, admin) : requestProduct(view.id, controller.signal);
    void read.catch(() => ({ kind: 'offline' as const })).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') {
        if ('products' in result.value) setPage({ criteria, page: result.value }); else setProduct(result.value);
      } else if (permissionError(result)) store.suspend('Volvé a verificar tu acceso al catálogo.');
      else setReadError(result.kind === 'http-error' && result.status === 404
        ? 'El producto no está disponible para tu cuenta. Volvé al catálogo para consultar los productos disponibles.'
        : 'No pudimos consultar los productos. Revisá la conexión y volvé a consultar; los datos anteriores no se muestran como actuales.');
    });
    return () => controller.abort();
  }, [view, revision, store, criteria, waiting, valid, admin]);

  function navigate(next: View) {
    forgetEditor();
    if (next.kind === 'new') draft.set('catalog-editor', next);
    setEditing(false); setUncertain(false); setMessage(''); setView(next);
  }
  async function save(body: ProductInput | { active: boolean }) {
    if (!admin || lock.current || uncertain) return;
    draft.delete('catalog-editor');
    lock.current = true; setBusy(true); setMessage('Guardando producto…');
    const controller = new AbortController(); mutation.current = controller;
    const id = view.kind === 'detail' ? view.id : null;
    let result: ProductResult<Product>;
    try { result = await requestProduct(id, controller.signal, body); }
    catch { result = { kind: 'offline' }; }
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') {
      forgetEditor(); setEditing(false); setProduct(result.value);
      setView({ kind: 'detail', id: result.value.id });
      setMessage('active' in body ? body.active ? 'Producto activado.' : 'Producto desactivado. Su saldo e historial se conservan.' : id ? 'Datos del producto actualizados.' : 'Producto creado con stock inicial cero.');
    } else if (permissionError(result)) store.suspend('Volvé a verificar tu acceso al catálogo.');
    else if (result.kind === 'http-error' && [400, 409].includes(result.status)) {
      if ('code' in body) draft.set('catalog-editor', view);
      setMessage(result.status === 400 ? 'Revisá los datos: código y nombre obligatorios, código de barras válido u opcional, precio positivo con hasta dos decimales y mínimo entero no negativo.'
        : result.code === 'PRODUCT_BARCODE_CHANGED' ? 'El código de barras cambió desde tu lectura. No se guardó ningún dato. Consultá y revisá el código vigente antes de guardar.'
        : result.code === 'PRODUCT_BARCODE_TAKEN' ? 'Ese código de barras ya está asignado, incluso si el producto está inactivo. Elegí otro código de barras o dejalo vacío.'
        : result.code === 'PRODUCT_CODE_TAKEN' ? 'Ese código ya está registrado, incluso si el producto está inactivo. Elegí otro código interno.'
        : 'No se pudieron guardar los datos por un conflicto. Consultá el estado actual antes de volver a guardar.');
    } else {
      setUncertain(true); setPage(null); setProduct(null);
      setMessage('No pudimos confirmar el cambio. Puede haberse guardado. Consultá el estado actual antes de realizar otra modificación; no se reintentó automáticamente.');
    }
    return result;
  }
  async function reviewBarcode(signal: AbortSignal) {
    const result = await requestProduct(view.kind === 'detail' ? view.id : null, signal);
    if (!signal.aborted && permissionError(result)) store.suspend('Volvé a verificar tu acceso al catálogo.');
    return result;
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
      {view.kind !== 'list' && <button className="secondary" disabled={busy} onClick={() => navigate({ kind: 'list' })}>Volver al catálogo</button>}
      {view.kind === 'list' && admin && <button disabled={!available || !page} onClick={() => navigate({ kind: 'new' })}>Nuevo producto</button>}
      {(readError || (uncertain && view.kind === 'detail')) && <button className="secondary" disabled={busy || loading} onClick={() => { setEditing(false); setUncertain(false); setMessage(''); setRevision(value => value + 1); }}>Volver a consultar</button>}
    </div>
    {view.kind === 'list' && <TableControls criteria={criteria} change={setCriteria} help="Nombre, código interno, código de barras o descripción." />}
    {message && <p className="session-message" role="status">{message}</p>}
    {readError && <p className="session-message" role="alert">{readError}</p>}
    {loading && <p className="read-loading" role="status">Consultando productos…</p>}
    {uncertain && <button className="secondary" onClick={() => navigate({ kind: 'list' })}>Consultar estado en el catálogo</button>}
    {!loading && !uncertain && admin && (view.kind === 'new' || (editing && product)) && <ProductEditor store={store}
      key={view.kind === 'new' ? 'new' : product!.id} product={view.kind === 'new' ? null : product} busy={busy}
      save={save} reviewBarcode={reviewBarcode} cancel={() => { forgetEditor(); if (view.kind === 'new') navigate({ kind: 'list' }); else setEditing(false); }} />}
    {!loading && view.kind === 'list' && page && <section className="product-panel" aria-label="Catálogo de productos">
      {page.products.length === 0 ? <p>No hay productos disponibles en esta página.</p> : <div className="table-scroll" tabIndex={0} role="region" aria-label="Filas del catálogo"><table className="product-table filtered-product-table">
        <thead><tr><th scope="col">Código</th><th scope="col">Nombre</th><th scope="col">Precio final</th><th scope="col">Stock global</th><th scope="col">Estado</th><th scope="col">Detalle</th></tr></thead>
        <tbody>{page.products.map(row => <tr key={row.id}>
          <td>{row.code}</td><td>{row.name}</td><td className="product-price">{displayPrice(row.price)}</td><td>{row.stock} unidades</td>
          <td><span className={row.active ? 'label record-active' : 'label record-inactive'}>{row.active ? 'Activo' : 'Inactivo'}</span></td>
          <td><button className="secondary" onClick={() => navigate({ kind: 'detail', id: row.id })} aria-label={`Ver detalle de ${row.code}`}>Ver detalle</button></td>
        </tr>)}</tbody>
      </table></div>}
      <TablePages criteria={criteria} change={setCriteria} page={page} length={page.products.length} />
    </section>}
    {!loading && view.kind === 'detail' && product && !editing && <section className="product-panel" aria-labelledby="product-detail-title">
      <p className="eyebrow">Detalle del producto</p><h2 id="product-detail-title">{product.name}</h2>
      <dl className="product-details"><dt>Código interno</dt><dd>{product.code}</dd><dt>Código de barras</dt><dd>{product.barcode ?? 'Sin código de barras.'}</dd><dt>Descripción</dt><dd className="product-description">{product.description || 'Sin descripción.'}</dd>
        <dt>Precio final</dt><dd>{displayPrice(product.price)} · IVA 21% incluido</dd><dt>Stock global</dt><dd>{product.stock} unidades</dd>
        <dt>Stock mínimo</dt><dd>{product.minimumStock} unidades</dd><dt>Estado</dt><dd className={product.active ? 'label record-active' : 'label record-inactive'}>{product.active ? 'Activo' : 'Inactivo'}</dd></dl>
      {admin && <div className="product-toolbar"><button disabled={busy} onClick={() => { draft.set('catalog-editor', view); setMessage(''); setEditing(true); }}>Editar producto</button>
        {!busy && <a className="button-link secondary" href={`#/stock/${product.id}`}>Ajustar o consultar stock</a>}
        <button className="secondary" disabled={busy} onClick={() => changeActivity(product)}>{product.active ? 'Desactivar producto' : 'Activar producto'}</button></div>}
    </section>}
  </>;
}

function ProductEditor({ store, product, busy, save, reviewBarcode, cancel }: {
  store: SessionStore;
  product: Product | null; busy: boolean; save: (body: ProductInput) => Promise<ProductResult<Product> | undefined>;
  reviewBarcode: (signal: AbortSignal) => Promise<ProductResult<Product>>; cancel: () => void;
}) {
  const [fields, setFields] = useDraft(store, 'catalog-fields', { code: product?.code ?? '', name: product?.name ?? '', description: product?.description ?? '',
    price: product?.price.replace('.', ',') ?? '', minimumStock: String(product?.minimumStock ?? 0), barcode: product?.barcode ?? '' });
  const [error, setError] = useState('');
  const [expectedVersion, setExpectedVersion] = useDraft(store, 'catalog-version', product?.barcodeVersion);
  const [conflict, setConflict] = useState(expectedVersion !== product?.barcodeVersion);
  const [review, setReview] = useState<Product | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const read = useRef<AbortController | null>(null);
  const firstInput = useRef<HTMLInputElement>(null);
  const restored = useRef(false);
  const verifying = store.isVerifying();
  useEffect(() => {
    if (verifying) return;
    const memory = store.drafts;
    const saved = memory.get('catalog-focus') as { id: string; y: number } | undefined;
    const target = saved && document.getElementById(saved.id);
    if (!restored.current) {
      restored.current = true;
      if (target) { target.focus({ preventScroll: true }); window.scrollTo(0, saved.y); }
      else firstInput.current?.focus();
    }
    function remember() {
      const field = document.activeElement;
      if (field?.id.startsWith('product-') && memory.has('catalog-editor')) {
        memory.set('catalog-focus', { id: field.id, y: window.scrollY });
      }
    }
    document.addEventListener('focusin', remember);
    window.addEventListener('scroll', remember);
    return () => {
      document.removeEventListener('focusin', remember);
      window.removeEventListener('scroll', remember);
    };
  }, [store, verifying]);
  useEffect(() => () => read.current?.abort(), []);
  const change = (field: keyof typeof fields, value: string) => setFields(current => ({ ...current, [field]: value }));
  async function consultBarcode() {
    if (reviewing) return;
    const controller = new AbortController(); read.current = controller;
    setReviewing(true); setReview(null); setError('');
    const result = await reviewBarcode(controller.signal).catch(() => ({ kind: 'offline' as const }));
    if (controller.signal.aborted) return;
    setReviewing(false);
    if (result.kind === 'data') setReview(result.value);
    else setError('No pudimos consultar el código vigente. Tu propuesta se conserva; volvé a consultar antes de guardar.');
  }
  return <section className="product-panel" aria-labelledby="product-editor-title"><h2 id="product-editor-title">{product ? `Editar ${product.code}` : 'Nuevo producto'}</h2>
    <p>{product ? 'El catálogo conserva el saldo y la historia del producto.' : 'El producto se crea activo y con stock cero.'}</p>
    {error && <p className="session-message" role="alert">{error}</p>}
    <form className="product-form" onSubmit={async event => {
      event.preventDefault(); if (busy || conflict) return;
      if (fields.barcode !== '' && !validBarcode(fields.barcode)) { setError('El código de barras admite de 1 a 64 caracteres: letras A-Z y a-z, números, guion, guion bajo y punto, sin espacios. Dejalo vacío para no asignarlo.'); return; }
      const body = productInput(fields, expectedVersion);
      if (!body) { setError('Revisá código, nombre, descripción, precio positivo y stock mínimo entero no negativo. El precio admite hasta dos decimales, sin separadores de miles.'); return; }
      setError('');
      const result = await save(body);
      if (result?.kind === 'http-error' && result.code === 'PRODUCT_BARCODE_CHANGED') { setConflict(true); setReview(null); }
    }}>
      <label htmlFor="product-code">Código del producto</label><input ref={firstInput} id="product-code" required value={fields.code} onChange={event => change('code', event.target.value)} disabled={busy} aria-describedby="product-code-help" />
      <p id="product-code-help">Código interno único de hasta 64 caracteres, independiente del código de barras. Distingue mayúsculas y minúsculas.</p>
      <label htmlFor="product-barcode">Código de barras (opcional)</label><input id="product-barcode" value={fields.barcode} onChange={event => change('barcode', event.target.value)} disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="product-barcode-help product-barcode-removal" />
      <p id="product-barcode-help">De 1 a 64 caracteres: letras A-Z y a-z, números, guion, guion bajo y punto, sin espacios. Conserva ceros iniciales y distingue mayúsculas y minúsculas.</p>
      <p id="product-barcode-removal">{product?.barcode && fields.barcode === '' ? 'Al guardar se quitará el código de barras y quedará disponible para otro producto.' : 'Opcional. Dejarlo vacío al guardar quita su asignación; desactivar el producto la conserva.'}</p>
      {fields.barcode !== '' && <button type="button" className="secondary" disabled={busy} onClick={() => change('barcode', '')}>Quitar código de barras</button>}
      {conflict && <section className="barcode-review" aria-label="Revisión del código de barras">
        <p>Tu propuesta y los demás campos se conservan. Consultá el código vigente y revisá tu propuesta antes de volver a guardar.</p>
        <button type="button" className="secondary" disabled={reviewing} onClick={() => { void consultBarcode(); }}>{reviewing ? 'Consultando código vigente…' : 'Consultar código vigente'}</button>
        {review && <><p>Código de barras vigente: <strong>{review.barcode ?? 'Sin código de barras.'}</strong></p>
          <p>Tu propuesta: <strong>{fields.barcode || 'Quitar el código de barras.'}</strong></p>
          <button type="button" className="secondary" disabled={reviewing} onClick={() => { setExpectedVersion(review.barcodeVersion); setConflict(false); setReview(null); setError(''); }}>Revisé el código vigente; continuar editando</button></>}
      </section>}
      <label htmlFor="product-name">Nombre del producto</label><input id="product-name" required value={fields.name} onChange={event => change('name', event.target.value)} disabled={busy} aria-describedby="product-name-help" />
      <p id="product-name-help">Hasta 120 caracteres.</p>
      <label htmlFor="product-description">Descripción</label><textarea id="product-description" rows={3} value={fields.description} onChange={event => change('description', event.target.value)} disabled={busy} aria-describedby="product-description-help" />
      <p id="product-description-help">Opcional, hasta 2000 caracteres.</p>
      <label htmlFor="product-price">Precio final (ARS)</label><input id="product-price" inputMode="decimal" required value={fields.price} onChange={event => change('price', event.target.value)} disabled={busy} aria-describedby="product-price-help" />
      <p id="product-price-help">IVA 21% incluido. Mayor que cero, hasta dos decimales con coma o punto, sin separadores de miles.</p>
      <label htmlFor="product-minimum">Stock mínimo (unidades)</label><input id="product-minimum" inputMode="numeric" required value={fields.minimumStock} onChange={event => change('minimumStock', event.target.value)} disabled={busy} aria-describedby="product-minimum-help" />
      <p id="product-minimum-help">Entero entre 0 y 2147483647. No modifica el stock global.</p>
      <div className="product-toolbar"><button type="submit" disabled={busy || conflict}>Guardar producto</button><button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancelar</button></div>
    </form>
  </section>;
}
