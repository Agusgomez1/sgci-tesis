import { useSyncExternalStore } from 'react';
import { Availability } from './Availability.tsx';
import { SessionPanel, useSession } from './Session.tsx';
import { Cashiers } from './Cashiers.tsx';
import { Products } from './Products.tsx';
import { Stock } from './Stock.tsx';
import { Sales } from './Sales.tsx';
import { Expenses } from './Expenses.tsx';
import { Summary } from './Summary.tsx';

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
const getRoute = () => window.location.hash || '#/';

export function App() {
  const route = useSyncExternalStore(subscribe, getRoute);
  const { store, state } = useSession();
  return <div className="app-shell">
    <a className="skip-link" href="#contenido" onClick={event => {
      event.preventDefault(); document.getElementById('contenido')?.focus();
    }}>Saltar al contenido</a>
    <header className="header"><div className="header-inner">
      <a className="brand" href="#/" aria-label="SGCI, inicio"><span className="brand-mark" aria-hidden="true">S</span><span>SGCI<small>Gestión comercial</small></span></a>
      <nav aria-label="Navegación principal">
        <a href="#/" aria-current={route === '#/' ? 'page' : undefined}>Inicio</a>
        <a href="#/conexion" aria-current={route === '#/conexion' ? 'page' : undefined}>Conexión</a>
        {state?.kind === 'authenticated' && <a href="#/productos" aria-current={route === '#/productos' ? 'page' : undefined}>Productos</a>}
        {state?.kind === 'authenticated' && <a href="#/ventas" aria-current={route.startsWith('#/ventas') ? 'page' : undefined}>Ventas</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/stock" aria-current={route.startsWith('#/stock') ? 'page' : undefined}>Stock</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/cajeros" aria-current={route === '#/cajeros' ? 'page' : undefined}>Cajeros</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/gastos" aria-current={route.startsWith('#/gastos') ? 'page' : undefined}>Gastos</a>}
        {state?.kind === 'authenticated' && state.user.role === 'ADMINISTRADOR' && <a href="#/resumen" aria-current={route === '#/resumen' ? 'page' : undefined}>Resumen</a>}
      </nav>{state?.kind === 'authenticated' ? <div className="session-identity">
        <span><strong>{state.user.displayName}</strong><small>{state.user.role === 'ADMINISTRADOR' ? 'Administrador' : 'Cajero'}</small></span>
        <button className="secondary" onClick={() => { window.location.hash = '#/'; void store?.logout(); }}>Cerrar sesión</button>
      </div> : <span className="stage">Versión inicial</span>}
    </div></header>
    <main id="contenido" tabIndex={-1}>
      {route === '#/' && state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : route === '#/' ? <>
        <div className="page-heading"><p className="eyebrow">Bienvenido a SGCI</p><h1>La base de tu gestión comercial.</h1>
          <p>Un proyecto para reunir la información y las operaciones de tu comercio en un mismo lugar.</p></div>
        <section className="welcome-panel" aria-labelledby="welcome-heading">
          <div><span className="label">Primer avance</span><h2 id="welcome-heading">Empezamos por estar conectados.</h2>
            <p>Tu sesión está verificada. Consultá el catálogo y la disponibilidad de productos. La navegación ofrece las opciones disponibles para tu rol.</p>
            <a className="button-link" href="#/conexion">Comprobar conexión <span aria-hidden="true">↗</span></a></div>
          <div className="connection-art" aria-hidden="true"><span>WEB</span><i></i><span>SGCI</span></div>
        </section>
        <aside className="note"><strong>Alcance de esta versión</strong><p>Podés preparar y cobrar tus ventas en efectivo y consultar el historial comercial. La facturación y los cobros por Mercado Pago y POS siguen pendientes.</p></aside>
      </> : route === '#/productos' ? state?.kind === 'authenticated' && store ? <Products store={store} admin={state.user.role === 'ADMINISTRADOR'} /> : <SessionPanel store={store} state={state} />
        : route === '#/ventas' || route.startsWith('#/ventas/') ? state?.kind === 'authenticated' && store ? <Sales key={route} route={route} store={store} userId={state.user.userId} /> : <SessionPanel store={store} state={state} />
        : route === '#/stock' || route.startsWith('#/stock/') ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Stock key={route} route={route} store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>Los ajustes, el historial y el bajo stock requieren una cuenta de Administrador.</p><a href="#/productos">Volver a productos</a></section>
        : route === '#/cajeros' ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Cashiers store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>La gestión de Cajeros requiere una cuenta de Administrador.</p><a href="#/">Volver al inicio</a></section>
        : route === '#/gastos' || route.startsWith('#/gastos/') ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Expenses key={route} route={route} store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>Los gastos requieren una cuenta de Administrador.</p><a href="#/">Volver al inicio</a></section>
        : route === '#/resumen' ? state?.kind !== 'authenticated' ? <SessionPanel store={store} state={state} /> : state.user.role === 'ADMINISTRADOR' && store ? <Summary store={store} /> :
        <section className="note" role="alert"><h1>Acceso no autorizado</h1><p>El resumen comercial requiere una cuenta de Administrador.</p><a href="#/">Volver al inicio</a></section>
        : route === '#/conexion' ? <Availability /> : <>
        <div className="page-heading"><p className="eyebrow">Navegación</p><h1>Página no encontrada</h1><p>Esta dirección no está disponible.</p></div>
        <a className="button-link" href="#/">Volver al inicio</a>
      </>}
    </main>
    <footer><span>SGCI · Sistema de Gestión Comercial Inteligente</span><span>Proyecto académico · En desarrollo</span></footer>
  </div>;
}
