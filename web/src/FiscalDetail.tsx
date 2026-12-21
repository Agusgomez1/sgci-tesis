import { displayPrice } from './api/products.ts';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AssistedSale,
  ExternalDocument,
  ExternalHistory,
  FiscalParty,
} from '../../backend/src/shared/assisted-fiscal.ts';
import { assistedOrigin } from '../../backend/src/shared/assisted-fiscal.ts';
import { readFiscal, useFiscal, writeFiscal } from './fiscal-api.ts';
import './fiscal.css';

const party = (p: FiscalParty | null) =>
  p ? [p.name, p.identity, p.condition].join(' · ') : 'Datos pendientes';
const numberOf = (d: ExternalDocument) =>
  d.kind + ' ' + d.class + ' ' + String(d.point).padStart(5, '0') + '-' + String(d.number).padStart(8, '0');
const lineText = (l: AssistedSale['lines'][number]) =>
  [l.code, l.name, l.quantity + ' × ' + l.price, 'Base ' + l.base, 'IVA ' + l.vat, 'ARS ' + l.gross].join(
    ' · ',
  );
type Action = { kind: 'FACTURA' | 'NC'; previous?: ExternalDocument } | { kind: 'recipient' };
type Props = { id: string; admin: boolean; editable: boolean; onChanged: () => void; onSaving?: (saving: boolean) => void; onBack?: () => void };
export function FiscalDetail({ id, admin, editable, onChanged, onSaving, onBack }: Props) {
  const path = '/sales/' + id;
  const [version, refresh] = useState(0),
    [offset, setOffset] = useState(''),
    [cursor, setCursor] = useState('');
  const panel = useRef<HTMLElement>(null);
  const saving = useRef(false);
  const [failure, setFailure] = useState('');
  const [message, notify] = useState(''),
    [busy, setBusy] = useState(false),
    [action, setAction] = useState<Action | null>(null);
  const { data: s, error } = useFiscal<AssistedSale>(path + (offset ? '?after=' + offset : ''), version);
  const history = useFiscal<ExternalHistory>(path + '/history' + (cursor ? '?after=' + cursor : ''), version);
  const invoice = s?.documents.find((d) => d.kind === 'FACTURA'),
    nc = s?.documents.find((d) => d.kind === 'NC');
  const canPrepare = editable && s?.issuer && !invoice && s.state === 'CONFIRMADA';
  const formTitle = action?.kind === 'recipient'
    ? 'Preparar receptor' : action?.previous ? 'Corregir transcripción'
      : action?.kind === 'FACTURA' ? 'Registrar factura' : 'Registrar NC total';

  useLayoutEffect(() => {
    if (action) {
      panel.current?.scrollIntoView({ block: 'nearest' });
      panel.current?.querySelector<HTMLElement>('.fiscal-editor [name]')?.focus({ preventScroll: true });
    }
  }, [action]);

  function edit(next: Action | null) {
    setFailure('');
    notify('');
    setAction(next);
    if (!next) panel.current?.focus({ preventScroll: true });
  }
  async function save(url: string, body: unknown) {
    if (saving.current) return;
    saving.current = true;
    onSaving?.(true);
    setFailure('');
    notify('');
    setBusy(true);
    try {
      await writeFiscal(path + url, body);
      edit(null);
      setCursor('');
      refresh((n) => n + 1);
      onChanged();
      notify(url === '/recipient' ? 'Receptor guardado.' : url === '/annul' ? 'Venta anulada.' : 'Registro guardado.');
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'No se pudo confirmar el registro. Consultá la venta.');
    } finally {
      saving.current = false;
      setBusy(false);
      onSaving?.(false);
    }
  }
  async function copy() {
    if (!s) return;
    try {
      const first = offset ? await readFiscal<AssistedSale>(path) : s;
      let current = first;
      const lines = [...current.lines];
      while (current.next) {
        current = await readFiscal<AssistedSale>(path + '?after=' + current.next);
        if (current.revision !== first.revision || current.id !== id) throw Error();
        lines.push(...current.lines);
      }
      if (lines.length !== first.count) throw Error();
      await navigator.clipboard.writeText(
        [
          s.training ? 'Datos sintéticos sin validez fiscal' : 'Datos fiscales preparados',
          'Venta ' + id,
          'Emisor ' + party(first.issuer),
          'Receptor ' + party(first.recipient),
          ...lines.map(lineText),
          'Base ' + s.amounts.base + ' · IVA ' + s.amounts.vat + ' · Total ARS ' + s.total,
        ].join('\n'),
      );
      notify('Datos fiscales copiados.');
    } catch {
      notify('No se pudieron copiar todos los datos fiscales.');
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!s || !action) return;
    const f = new FormData(e.currentTarget);
    if (action.kind === 'recipient') {
      void save('/recipient', Object.fromEntries(f));
      return;
    }
    void save('/documents', {
      kind: action.kind,
      class: f.get('class'),
      point: Number(f.get('point')),
      number: Number(f.get('number')),
      date: f.get('date'),
      cae: s.training ? null : f.get('cae'),
      currency: 'ARS',
      amount: String(f.get('amount')).replace(',', '.'),
      issuer: f.get('issuer'),
      recipient: f.get('recipient'),
      revision: s.revision,
      original: action.kind === 'NC' ? invoice?.id : null,
      previous: action.previous?.id ?? null,
      reason: action.previous ? f.get('reason') : null,
      confirmed: f.has('confirm'),
    });
  }

  return (
    <section className="product-panel fiscal-detail" ref={panel} tabIndex={-1} aria-label="Venta seleccionada">
      <header>
        <div className="fiscal-heading">
          <h2>{action ? formTitle : 'Detalle fiscal de la venta'}</h2>
          {s && <strong>{displayPrice(s.total)}</strong>}
        </div>
        <div className="fiscal-heading">
          <small>Venta · {id}</small>
          {onBack && !action && <button className="secondary fiscal-back" onClick={onBack}>Volver al listado</button>}
        </div>
        {s?.training && <div className="fiscal-training">Ensayo sintético sin validez fiscal</div>}
      </header>
      {!s ? (
        <div className="fiscal-body">
          {message && <p role="status">{message}</p>}
          {error ? <p role="alert">{error} <button onClick={() => refresh(n => n + 1)}>Reintentar</button></p>
            : <p role="status">Consultando…</p>}
        </div>
      ) : action ? (
        <form className="fiscal-editor" onSubmit={submit}>
          <div className="fiscal-body">
            <fieldset className="fiscal-fields" disabled={busy} aria-label={formTitle}>
              {action.kind === 'recipient' ? (
                <>
                <label className="fiscal-wide">
                  Nombre o razón social
                  <input required name="name" maxLength={100} defaultValue={s.recipient?.name} />
                </label>
                <label>
                  Identificación
                  <input
                    required
                    name="identity"
                    pattern="[0-9]{7,11}"
                    defaultValue={s.recipient?.identity}
                  />
                </label>
                <label>
                  Condición del receptor
                  <select name="condition" defaultValue={s.recipient?.condition ?? 'CF'}>
                    <option value="CF">Consumidor final</option>
                    <option value="RI">Responsable inscripto</option>
                  </select>
                </label>
                </>
              ) : (
                <>
                  {action.previous && <strong className="fiscal-wide">Corrige · {numberOf(action.previous)}</strong>}
                  {action.kind === 'NC' && invoice && <strong className="fiscal-wide">Factura original · {numberOf(invoice)}</strong>}
                  <label className="fiscal-third">
                    Clase
                    <select name="class" defaultValue={s.recipient?.condition === 'RI' ? 'A' : 'B'}>
                      <option>A</option>
                      <option>B</option>
                    </select>
                  </label>
                  <label className="fiscal-third">
                    Punto de venta
                    <input
                      name="point"
                      required
                      type="number"
                      min="1"
                      max="99999"
                      defaultValue={action.previous?.point}
                    />
                  </label>
                  <label className="fiscal-third">
                    Número
                    <input
                      name="number"
                      required
                      type="number"
                      min="1"
                      max="99999999"
                      defaultValue={action.previous?.number}
                    />
                  </label>
                  <label>
                    Fecha de emisión
                    <input name="date" required type="date" defaultValue={action.previous?.date} />
                  </label>
                  <label>
                    Importe total (ARS)
                    <input
                      required
                      name="amount"
                      inputMode="decimal"
                      pattern="[0-9]+[.,][0-9]{2}"
                      placeholder="0,00"
                    />
                  </label>
                  <label>
                    CUIT del emisor
                    <input required name="issuer" pattern="[0-9]{11}" defaultValue={s.issuer?.identity} />
                  </label>
                  <label>
                    Identificación del receptor
                    <input required name="recipient" defaultValue={s.recipient?.identity} />
                  </label>
                  {!s.training && (
                    <label className="fiscal-wide">
                      CAE del comprobante
                      <input
                        required
                        name="cae"
                        pattern="[0-9]{14}"
                        defaultValue={action.previous?.cae ?? ''}
                      />
                    </label>
                  )}
                  {action.previous && (
                    <label className="fiscal-wide">
                      Motivo de corrección
                      <input required name="reason" maxLength={300} />
                    </label>
                  )}
                  <label className="fiscal-wide fiscal-confirm">
                    <input type="checkbox" name="confirm" required /> Revisé el comprobante, las partes, la
                    moneda ARS y el total de esta venta.
                  </label>
                </>
              )}
            </fieldset>
          </div>
          <footer>
            {failure && <p role="alert">{failure}</p>}
            <div className="fiscal-actions">
              <button disabled={busy}>
                {busy ? 'Guardando…' : action.kind === 'recipient' ? 'Guardar receptor' : 'Guardar registro'}
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => {
                edit(null);
                if (failure) { setCursor(''); refresh(n => n + 1); onChanged(); }
              }}>Cancelar</button>
            </div>
          </footer>
        </form>
      ) : (
        <div className="fiscal-body">
          {message && <p role="status">{message}</p>}
          {failure && <p role="alert">{failure}</p>}
          <strong>{s.state === 'ANULADA' ? 'Anulada' : 'Confirmada'} · {nc ? 'NC registrada' :
            s.refunded ? (invoice ? 'NC pendiente' : 'Factura y NC pendientes') : invoice ? 'Factura registrada' : 'Factura pendiente'}</strong>
          {!s.issuer ? (
            <p className="note">Falta el emisor histórico de esta venta. La obligación sigue pendiente.
              Los renglones y el total se conservan para consulta.</p>
          ) : !s.recipient && <p className="note">Falta completar el receptor para registrar la factura.</p>}
          <div className="fiscal-actions">
            {admin && !invoice && s.issuer && s.recipient && (
              <button disabled={busy} onClick={() => edit({ kind: 'FACTURA' })}>Registrar factura</button>
            )}
            {admin && invoice && !nc && (
              <button disabled={busy} onClick={() => edit({ kind: 'NC' })}>Registrar nota de crédito total</button>
            )}
            {canPrepare && (
              <button className={s.recipient ? 'secondary' : undefined} onClick={() => edit({ kind: 'recipient' })}>
                {s.recipient ? 'Editar receptor' : 'Preparar receptor'}
              </button>
            )}
          </div>
          <dl className="fiscal-parties">
            <dt>Emisor</dt><dd>{party(s.issuer)}</dd>
            <dt>Receptor</dt><dd>{party(s.recipient)}</dd>
          </dl>
          <div className="fiscal-amounts">
            <span>Base<strong>{displayPrice(s.amounts.base)}</strong></span>
            <span>IVA 21%<strong>{displayPrice(s.amounts.vat)}</strong></span>
            <span>Total<strong>{displayPrice(s.total)}</strong></span>
          </div>
          <details open={!s.issuer || !!offset}>
            <summary>Renglones de la venta ({s.count})</summary>
            <ul>{s.lines.map((l) => <li key={l.product}>{lineText(l)}</li>)}</ul>
            {offset && <button onClick={() => setOffset('')}>Primeros renglones</button>}
            {s.next && <button onClick={() => setOffset(s.next!)}>Más renglones</button>}
          </details>
          {admin && (
            <div className="fiscal-actions">
              <button className="secondary" onClick={() => void copy()}>Copiar datos fiscales</button>
              <a className="button-link secondary" target="_blank" rel="noreferrer" href="https://www.arca.gob.ar/">
                Abrir ARCA
              </a>
            </div>
          )}
          <h3>Historial de comprobantes</h3>
          {history.error && <p role="alert">{history.error}</p>}
          {history.data?.documents.length === 0 && <p>Sin comprobantes registrados.</p>}
          {history.data?.documents.map((d) => (
            <div className="fiscal-document" key={d.id}>
              <strong>{numberOf(d)}</strong> · {displayPrice(d.amount)} · Emisión {d.date}
              <p>
                {assistedOrigin(d.training)} · {d.actor} · {new Date(d.registeredAt).toLocaleString('es-AR')}
                {d.cae && ' · CAE ' + d.cae}
              </p>
              {d.original && <p>Factura vinculada · {d.original}</p>}
              {d.previous && (
                <p>
                  Corrige {d.previous} · {d.reason}
                </p>
              )}
              {admin && s.state === 'CONFIRMADA' && (d.id === nc?.id || (!nc && d.id === invoice?.id)) && (
                <button className="secondary" onClick={() => edit({ kind: d.kind, previous: d })}>
                  Corregir transcripción
                </button>
              )}
            </div>
          ))}
          <div className="fiscal-actions">
          {cursor && <button onClick={() => setCursor('')}>Inicio del historial</button>}
          {history.data?.next && (
            <button onClick={() => setCursor(history.data!.next!)}>Más comprobantes</button>
          )}
          </div>
          {admin && s.state === 'CONFIRMADA' && (
            <>
              {!s.refunded && (
                <a className="button-link secondary" href={'#/ventas/' + id}>Ir a Ventas para registrar la devolución</a>
              )}
              {s.refunded && invoice && nc && (
                <form className="fiscal-annul"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save('/annul', { confirmed: true });
                  }}
                >
                  <label>
                    <input type="checkbox" required /> Confirmo la anulación total y la restitución del stock.
                  </label>
                  <button className="danger" disabled={busy}>Anular venta</button>
                </form>
              )}
            </>
          )}

        </div>
      )}
    </section>
  );
}
