import { useSyncExternalStore } from 'react';
import { Availability } from './Availability.tsx';

function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}
const getRoute = () => window.location.hash || '#/';

export function App() {
  const route = useSyncExternalStore(subscribe, getRoute);
  return <div className="app-shell">
    <a className="skip-link" href="#contenido" onClick={event => {
      event.preventDefault(); document.getElementById('contenido')?.focus();
    }}>Saltar al contenido</a>
    <header className="header"><div className="header-inner">
      <a className="brand" href="#/" aria-label="SGCI, inicio"><span className="brand-mark" aria-hidden="true">S</span><span>SGCI<small>Gestión comercial</small></span></a>
      <nav aria-label="Navegación principal">
        <a href="#/" aria-current={route === '#/' ? 'page' : undefined}>Inicio</a>
        <a href="#/conexion" aria-current={route === '#/conexion' ? 'page' : undefined}>Conexión</a>
      </nav><span className="stage">Versión inicial</span>
    </div></header>
    <main id="contenido" tabIndex={-1}>
      {route === '#/' ? <>
        <div className="page-heading"><p className="eyebrow">Bienvenido a SGCI</p><h1>La base de tu gestión comercial.</h1>
          <p>Un proyecto para reunir la información y las operaciones de tu comercio en un mismo lugar.</p></div>
        <section className="welcome-panel" aria-labelledby="welcome-heading">
          <div><span className="label">Primer avance</span><h2 id="welcome-heading">Empezamos por estar conectados.</h2>
            <p>Esta versión permite consultar el estado del servicio. La gestión comercial y el acceso con usuarios se incorporarán en los próximos avances.</p>
            <a className="button-link" href="#/conexion">Comprobar conexión <span aria-hidden="true">↗</span></a></div>
          <div className="connection-art" aria-hidden="true"><span>WEB</span><i></i><span>SGCI</span></div>
        </section>
        <aside className="note"><strong>Alcance de esta versión</strong><p>No se pueden registrar ventas, modificar stock ni realizar cobros. La consulta de conexión no inicia sesión ni ejecuta operaciones comerciales.</p></aside>
      </> : route === '#/conexion' ? <Availability /> : <>
        <div className="page-heading"><p className="eyebrow">Navegación</p><h1>Página no encontrada</h1><p>Esta dirección no está disponible.</p></div>
        <a className="button-link" href="#/">Volver al inicio</a>
      </>}
    </main>
    <footer><span>SGCI · Sistema de Gestión Comercial Inteligente</span><span>Proyecto académico · En desarrollo</span></footer>
  </div>;
}
