import { useEffect, useState, useSyncExternalStore } from 'react';
import { createSessionApi, readSessionBase } from './api/session.ts';
import { SessionStore } from './session.ts';
import type { SessionState } from './session.ts';

export function useSession() {
  const [store] = useState(() => {
    try { return new SessionStore(createSessionApi(readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin))); }
    catch { return null; }
  });
  const state = useSyncExternalStore(store?.subscribe ?? (() => () => {}), store?.getSnapshot ?? (() => null));
  useEffect(() => {
    if (!store) return;
    void store.verify();
    const offline = () => store.suspend();
    const visible = () => { if (document.visibilityState === 'visible') store.onVisible(); else store.onHidden(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) void store.verify(); };
    window.addEventListener('offline', offline);
    window.addEventListener('focus', store.refresh);
    window.addEventListener('hashchange', store.refresh);
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', visible);
    return () => {
      store.dispose();
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', store.refresh);
      window.removeEventListener('hashchange', store.refresh);
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [store]);
  return { store, state };
}

export function SessionPanel({ store, state }: { store: SessionStore | null; state: SessionState | null }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => { if (state?.kind !== 'anonymous') setPassword(''); }, [state?.kind]);
  if (!store || !state) return <section className="note" role="alert"><h1>Acceso sin configurar</h1><p>La sesión requiere una API válida en el mismo origen de la Web. Consultá al responsable de la configuración.</p></section>;
  const busy = ['checking', 'submitting', 'closing'].includes(state.kind);
  return <section className="login-panel" aria-labelledby="login-title">
    <p className="eyebrow">Acceso al sistema</p><h1 id="login-title">Iniciar sesión</h1>
    <p>Ingresá con tu cuenta de SGCI.</p>
    {busy ? <p className="session-message loading-check" role="status">{state.kind === 'closing' ? 'Cerrando sesión…' : state.kind === 'submitting' ? 'Verificando credenciales…' : 'Comprobando sesión…'}</p> : null}
    {state.kind === 'anonymous' && state.message ? <p className="session-message" role="status">{state.message}</p> : null}
    {state.kind === 'uncertain' ? <div className="session-message" role="alert"><p>{state.message}</p><div className="session-actions">
      <button onClick={() => { void (state.closing ? store.logout() : store.verify()); }}>{state.closing ? 'Reintentar cierre' : 'Verificar sesión'}</button>
      {!state.closing && <button className="secondary" onClick={() => { void store.logout(); }}>Cerrar sesión</button>}
    </div></div> : <form onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      const submittedPassword = password;
      setPassword('');
      void store.login(username, submittedPassword);
    }}>
      <label htmlFor="username">Usuario</label>
      <input id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={64}
        value={username} onChange={event => setUsername(event.target.value)} disabled={busy} />
      <label htmlFor="password">Contraseña</label>
      <input id="password" name="password" type="password" autoComplete="current-password" required
        value={password} onChange={event => setPassword(event.target.value)} disabled={busy} />
      <button type="submit" disabled={busy}>Ingresar</button>
    </form>}
  </section>;
}
