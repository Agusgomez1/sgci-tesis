import {FiscalDesk} from './FiscalDesk.tsx';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Availability } from './Availability.tsx';
import { SessionPanel, useSession } from './Session.tsx';
import { Cashiers } from './Cashiers.tsx';
import { Products } from './Products.tsx';
import { Stock } from './Stock.tsx';
import { Sales } from './Sales.tsx';
import { Expenses } from './Expenses.tsx';
import { Summary } from './Summary.tsx';
import { Home } from './Home.tsx';

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
const getRoute = () => window.location.hash || '#/';

export function App({ qrEnabled = true, environment }: { qrEnabled?: boolean; environment?: string | undefined }) {
  const route = useSyncExternalStore(subscribe, getRoute);
  const { store, state } = useSession();
  const focusedBeforeCheck = useRef<HTMLElement | null>(null);
  const verifying = !!store?.isVerifying();
  // Record focus before rendering inert, including native dialogs mounted in portals.
  useLayoutEffect(() => store?.subscribe(() => {
    if (store.isVerifying() && document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body) focusedBeforeCheck.current = document.activeElement;
  }), [store]);
  useLayoutEffect(() => {
    if (verifying) return;
    const focused = focusedBeforeCheck.current;
    focusedBeforeCheck.current = null;
    if (focused?.isConnected && store?.getSnapshot().kind === 'authenticated' &&
        document.activeElement === document.body) focused.focus({ preventScroll: true });
  }, [verifying, store]);

  return <><div className="app-shell" inert={verifying}>
    <a className="skip-link" href="#contenido" onClick={event => {
      event.preventDefault(); document.getElementById('contenido')?.focus();
    }}>Saltar al contenido</a>
    <header className="header"><div className={route.startsWith('#/ventas') && state?.kind === 'checking' ? 'header-inner sales-session-check' : 'header-inner'}>
      <div className="brand-row">
        <a className="brand" href="#/" aria-label="SGCI, inicio"><span className="brand-mark" aria-hidden="true">S</span><span>SGCI<small>Gestión comercial</small></span></a>
        {environment && <aside className="environment"><strong>{environment}</strong>
          <span>Datos sintéticos sin validez fiscal{environment === 'DEMOSTRACIÓN' && ' · Sin operaciones oficiales'}</span>
        </aside>}
      </div>
      <nav aria-label="Navegación principal">
        <a href="#/" aria-current={route === '#/' ? 'page' : undefined}>Inicio</a>
        {state?.kind === 'authenticated' && <a href="#/productos" aria-current={route === '#/productos' ? 'page' : undefined}>Productos</a>}
        {state?.kind === 'authenticated' && <a href="#/ventas" aria-current={route.startsWith('#/ventas') ? 'page' : undefined}>Ventas</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/stock" aria-current={route.startsWith('#/stock') ? 'page' : undefined}>Stock</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/gastos" aria-current={route.startsWith('#/gastos') ? 'page' : undefined}>Gastos</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/cajeros" aria-current={route === '#/cajeros' ? 'page' : undefined}>Cajeros</a>}
        {import.meta.env.VITE_FISCAL_ASISTIDA==='1' && state?.kind==='authenticated' && state.user.role==='ADMINISTRADOR' && <a href="#/fiscal" aria-current={route==='#/fiscal'?'page':undefined}>Fiscal</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/resumen" aria-current={route === '#/resumen' ? 'page' : undefined}>Resumen</a>}
        <a href="#/conexion" aria-current={route === '#/conexion' ? 'page' : undefined}>Conexión</a>
      </nav>{state?.kind === 'authenticated' ? <div className="session-identity">
        <span><strong>{state.user.displayName}</strong><small>{state.user.role === 'ADMINISTRADOR' ? 'Administrador' : 'Cajero'}</small></span>
        <button className="secondary" onClick={() => { window.location.hash = '#/'; void store?.logout(); }}>Cerrar sesión</button>
      </div> : <span className="stage">Gestión comercial</span>}
    </div></header>
    <main key={state?.kind === 'authenticated' ? JSON.stringify([state.user.userId, state.user.role, state.user.expiresAt]) : 'public'} id="contenido" tabIndex={-1}>
      {route === '#/' && state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : route === '#/' && state?.kind === 'authenticated' ? <Home admin={state.user.role === 'ADMINISTRADOR'} /> : route === '#/productos' ? state?.kind === 'authenticated' && store ? <Products store={store} admin={state.user.role === 'ADMINISTRADOR'} /> : <SessionPanel store={store} state={state} />
        : route === '#/ventas' || route.startsWith('#/ventas/') ? state?.kind === 'authenticated' && store ? <Sales qrEnabled={qrEnabled} key={route} route={route} store={store} userId={state.user.userId} /> : <SessionPanel store={store} state={state} />
        : route === '#/stock' || route.startsWith('#/stock/') ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Stock key={route} route={route} store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>Los ajustes, el historial y el bajo stock requieren una cuenta de Administrador.</p><a href="#/productos">Volver a productos</a></section>
        : route === '#/cajeros' ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Cashiers store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>La gestión de Cajeros requiere una cuenta de Administrador.</p><a href="#/">Volver al inicio</a></section>
        : route === '#/gastos' || route.startsWith('#/gastos/') ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Expenses key={route} route={route} store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>Los gastos requieren una cuenta de Administrador.</p><a href="#/">Volver al inicio</a></section>
        : route === '#/resumen' ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Summary store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>El resumen comercial requiere una cuenta de Administrador.</p><a href="#/">Volver al inicio</a></section>
        : route === '#/fiscal' && import.meta.env.VITE_FISCAL_ASISTIDA==='1' ? state?.kind!=='authenticated'? <SessionPanel store={store} state={state}/> : state.user.role==='ADMINISTRADOR'? <FiscalDesk store={store!}/>:<p role="alert">Fiscal requiere una cuenta de Administrador.</p>
        : route === '#/conexion' ? <Availability /> : <>
        <div className="page-heading"><p className="eyebrow">Navegación</p><h1>Página no encontrada</h1><p>Esta dirección no está disponible.</p></div>
        <a className="button-link" href="#/">Volver al inicio</a>
      </>}
    </main>
    <footer><span>SGCI · Sistema de Gestión Comercial Inteligente</span></footer>
  </div>{verifying && <span className="session-verifying" role="status">Verificando sesión…</span>}</>;
}
