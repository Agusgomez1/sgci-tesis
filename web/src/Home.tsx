const shortcuts = [
  { route: 'productos', title: 'Productos', description: 'Consultá el catálogo, los precios y la disponibilidad.', icon: 'M12 3 3 8v9l9 5 9-5V8L12 3Zm0 9L3 8m9 4 9-4m-9 4v10M7.5 5.5l9 5', admin: false },
  { route: 'ventas', title: 'Ventas', description: 'Prepará ventas y consultá su historial.', icon: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6m-6 4h3', admin: false },
  { route: 'stock', title: 'Stock', description: 'Revisá existencias, conteos y movimientos.', icon: 'M3 21V3m0 18h18M7 17v-5h3v5m3 0V8h3v9m3 0V4h3v13', admin: true },
  { route: 'gastos', title: 'Gastos', description: 'Registrá gastos y consultá su historial por período.', icon: 'M3 5h16v4H3V5Zm0 4v11h18V9H3Zm12 4h6v4h-6v-4Z', admin: true },
  { route: 'cajeros', title: 'Cajeros', description: 'Administrá las cuentas y los accesos de tu equipo.', icon: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87M15 3.13a4 4 0 0 1 0 7.75M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z', admin: true },
  ...(import.meta.env.VITE_FISCAL_ASISTIDA === '1' ? [{
    route: 'fiscal', title: 'Fiscal', description: 'Prepará datos, registrá comprobantes y consultá pendientes.',
    icon: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7', admin: true,
  }] : []),
  { route: 'resumen', title: 'Resumen', description: 'Consultá ventas, gastos y su diferencia por período.', icon: 'M4 3h16v18H4V3Zm4 5h8m-8 4h3m2 0h3m-8 4h3m2 0h3', admin: true },
];

export function Home({ admin }: { admin: boolean }) {
  return <>
    <div className="home-heading">
      <div><p className="eyebrow">Bienvenido a SGCI</p><h1>Panel principal</h1>
      </div>
      <span className="home-emblem" aria-hidden="true">SGCI<span>Gestión comercial</span></span>
    </div>
    <section className="home-shortcuts" aria-labelledby="shortcuts-heading">
      <div className="home-section-heading"><h2 id="shortcuts-heading">Accesos rápidos</h2></div>
      <div className="shortcut-grid">
        {shortcuts.filter(item => !item.admin || admin).map(item => <a className="shortcut-card" href={`#/${item.route}`} key={item.route} aria-label={`Ir a ${item.title}`}>
          <span className="shortcut-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={item.icon} /></svg></span>
          <h3 id={`shortcut-${item.route}`}>{item.title}<span aria-hidden="true">↗</span></h3>
          <p>{admin && item.route === 'productos' ? 'Dar de alta productos, consultar el catálogo, precios y disponibilidad.' : item.description}</p>
        </a>)}
      </div>
    </section>
  </>;
}
