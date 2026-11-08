import { useEffect, useState } from 'react';
import { queryAvailability } from './api/availability.ts';
import type { AvailabilityResult } from './api/availability.ts';
import { readApiBase } from './config.ts';

type State = AvailabilityResult | { kind: 'loading' | 'configuration-error' };
const messages = {
  loading: ['Comprobando conexión', 'Estamos consultando el servicio. Esperá un momento.'],
  available: ['Servicio disponible', 'El servicio respondió correctamente a esta consulta.'],
  empty: ['Sin datos de disponibilidad', 'El servicio respondió sin información. No se pudo confirmar su disponibilidad.'],
  offline: ['Sin conexión', 'No pudimos comunicarnos con el servicio. Revisá la conexión y volvé a intentar.'],
  timeout: ['Tiempo de espera agotado', 'El servicio no respondió a tiempo. Podés volver a consultar.'],
  'invalid-response': ['Respuesta inesperada', 'La respuesta no permite confirmar la disponibilidad. Volvé a intentar.'],
  'http-error': ['Servicio no disponible', 'El servicio no pudo completar la consulta. Volvé a intentar.'],
  'configuration-error': ['Configuración inválida', 'La dirección del servicio no está configurada correctamente. Consultá las instrucciones de instalación.'],
  cancelled: ['Consulta interrumpida', 'Podés volver a consultar.'],
} as const;

export function Availability() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [request, setRequest] = useState(0);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let base: string;
    try { base = readApiBase(import.meta.env.VITE_API_BASE_URL); }
    catch {
      setState({ kind: 'configuration-error' });
      return;
    }
    void queryAvailability(base, controller.signal).then(result => {
      if (controller.signal.aborted || result.kind === 'cancelled') return;
      setState(result);
      setCheckedAt(new Date());
    });
    return () => controller.abort();
  }, [request]);

  const [title, description] = messages[state.kind];
  const busy = state.kind === 'loading';
  const success = state.kind === 'available';
  return <>
    <div className="page-heading"><p className="eyebrow">Conexión</p><h1>Estado del servicio</h1>
      <p>Comprobá si SGCI puede comunicarse con el servicio compartido.</p></div>
    <section className="status-panel" aria-labelledby="status-heading">
      <div className={`status-symbol ${success ? 'success' : busy ? 'loading' : 'warning'}`} aria-hidden="true">
        {success ? '✓' : busy ? '↻' : '!'}
      </div>
      <div className="status-copy" role="status" aria-live="polite" aria-atomic="true">
        <p className="eyebrow">Disponibilidad</p><h2 id="status-heading">{title}</h2><p>{description}</p>
        {state.kind === 'http-error' && <p className="detail">Código HTTP: {state.status}</p>}
      </div>
      <button disabled={busy || state.kind === 'configuration-error'} onClick={() => {
        setState({ kind: 'loading' }); setCheckedAt(null); setRequest(value => value + 1);
      }}>{busy ? 'Consultando…' : 'Volver a consultar'}</button>
      <p className="checked-at">{checkedAt ? `Última consulta: ${new Intl.DateTimeFormat('es-AR', {
        dateStyle: 'short', timeStyle: 'medium', timeZone: 'America/Argentina/Buenos_Aires',
      }).format(checkedAt)}` : 'Todavía no hay una consulta finalizada.'}</p>
    </section>
    <aside className="note"><strong>Qué indica este estado</strong><p>Informa el resultado de la última consulta al servicio. No confirma la disponibilidad de pagos, facturación ni otras funciones todavía pendientes.</p></aside>
  </>;
}
