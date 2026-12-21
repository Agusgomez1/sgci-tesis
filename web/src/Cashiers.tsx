import { useDraft } from './useDraft.ts';
import { useEffect, useRef, useState } from 'react';
import { listCashiers, saveCashier } from './api/cashiers.ts';
import type { Cashier, CashierPage, Result } from './api/cashiers.ts';
import type { SessionStore } from './session.ts';

type Editor = { mode: 'create' } | { mode: 'identity' | 'password'; cashier: Cashier };
export function Cashiers({ store }: { store: SessionStore }) {
  const [page, setPage] = useState<CashierPage | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [editor, showEditor] = useState<Editor | null>(() => store.drafts.get('cashier:editor') as Editor | undefined ?? null);
  function setEditor(next: Editor | null) {
    store.drafts.delete('cashier:username');
    store.drafts.delete('cashier:name');
    if (next && next.mode !== 'password') store.drafts.set('cashier:editor', next);
    else store.drafts.delete('cashier:editor');
    showEditor(next);
  }
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => () => { mutation.current?.abort(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setPage(null);
    void listCashiers(cursor, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') setPage(result.value);
      else if (result.kind === 'http-error' && [401, 403].includes(result.status)) store.suspend('Volvé a verificar tu acceso para administrar Cajeros.');
      else setMessage('No pudimos consultar los Cajeros. Revisá la conexión y volvé a cargar la lista.');
    });
    return () => controller.abort();
  }, [cursor, reload, store]);

  async function save(path: string, body: unknown, success: string): Promise<boolean> {
    if (lock.current) return false;
    store.drafts.delete('cashier:editor');
    lock.current = true; setBusy(true); setMessage('Guardando…');
    const controller = new AbortController();
    mutation.current = controller;
    let result: Result<Cashier>;
    try { result = await saveCashier(path, body, controller.signal); }
    catch { result = { kind: 'offline' }; }
    if (controller.signal.aborted) return false;
    lock.current = false; setBusy(false);
    if (result.kind === 'data') {
      setMessage(success); setEditor(null); setReload(value => value + 1); return true;
    }
    if (result.kind === 'http-error' && [401, 403].includes(result.status)) {
      store.suspend('Volvé a verificar tu acceso para administrar Cajeros.');
    } else if (result.kind === 'http-error' && [400, 404, 409].includes(result.status)) {
      if (editor && editor.mode !== 'password') store.drafts.set('cashier:editor', editor);
      setMessage(result.status === 409 ? 'Ese usuario ya existe. Elegí otro nombre de usuario.' :
        result.status === 404 ? 'El Cajero no está disponible. Volvé a cargar la lista.' : 'Revisá los datos: usuario válido, nombre y contraseña de 12 a 128 caracteres cuando corresponda.');
    } else {
      setEditor(null); setPage(null);
      setMessage('No pudimos confirmar el cambio. Puede haberse guardado: volvé a cargar la lista antes de continuar. Si restablecías una contraseña, verificá el acceso o asigná una nueva.');
    }
    return false;
  }
  function activate(cashier: Cashier) {
    if (cashier.active && !window.confirm(`¿Desactivar a ${cashier.displayName} (${cashier.username})? Perderá el acceso y sus sesiones Web y Mobile quedarán invalidadas. Su historial se conserva.`)) return;
    void save(`/${cashier.id}/activation`, { active: !cashier.active }, cashier.active ? 'Cajero desactivado. Sus sesiones quedaron invalidadas.' : 'Cajero habilitado. Puede iniciar una nueva sesión.');
  }
  return <>
    <div className="page-heading"><p className="eyebrow">Administración</p><h1>Cajeros</h1><p>Administrá las cuentas y el acceso de tu equipo. Las operaciones anteriores conservan su responsable.</p></div>
    <div className="cashier-toolbar">
      <button disabled={busy || loading || !page} onClick={() => { setEditor({ mode: 'create' }); setMessage(''); }}>Nuevo Cajero</button>
      <button className="secondary" disabled={busy || loading} onClick={() => { setEditor(null); setMessage(''); setReload(value => value + 1); }}>Volver a cargar la lista</button>
    </div>
    {message && <p className="session-message" role="status">{message}</p>}
    {editor && <CashierEditor store={store} key={editor.mode === 'create' ? 'create' : `${editor.cashier.id}-${editor.mode}`}
      editor={editor} busy={busy} save={save} cancel={() => setEditor(null)} />}
    {loading ? <p role="status">Cargando Cajeros…</p> : page && <section className="cashier-list" aria-label="Cuentas de Cajeros" aria-busy={busy}>
      {page.cashiers.length === 0 ? <p>No hay Cajeros en esta página.</p> : <div className="table-scroll"><table>
        <thead><tr><th scope="col">Nombre</th><th scope="col">Usuario</th><th scope="col">Estado</th><th scope="col">Acciones</th></tr></thead>
        <tbody>{page.cashiers.map(cashier => <tr key={cashier.id}>
          <td>{cashier.displayName}</td><td>{cashier.username}</td><td><span className={cashier.active ? 'label' : 'label inactive'}>{cashier.active ? 'Habilitado' : 'Desactivado'}</span></td>
          <td><div className="cashier-actions">
            <button className="secondary" disabled={busy} aria-label={`Editar ${cashier.username}`} onClick={() => { setEditor({ mode: 'identity', cashier }); setMessage(''); }}>Editar</button>
            <button className="secondary" disabled={busy} aria-label={`Restablecer contraseña de ${cashier.username}`} onClick={() => { setEditor({ mode: 'password', cashier }); setMessage(''); }}>Restablecer contraseña</button>
            <button className="secondary" disabled={busy} aria-label={`${cashier.active ? 'Desactivar' : 'Habilitar'} ${cashier.username}`} onClick={() => activate(cashier)}>{cashier.active ? 'Desactivar' : 'Habilitar'}</button>
          </div></td>
        </tr>)}</tbody></table></div>}
      <div className="cashier-toolbar"><button className="secondary" disabled={!cursor || busy} onClick={() => { setEditor(null); setCursor(null); }}>Primera página</button>
        <span>Hasta 100 cuentas por página</span><button className="secondary" disabled={!page.next || busy} onClick={() => { setEditor(null); setCursor(page.next); }}>Siguiente página</button></div>
    </section>}
  </>;
}

function CashierEditor({ store, editor, busy, save, cancel }: {
  store: SessionStore;
  editor: Editor; busy: boolean; save: (path: string, body: unknown, success: string) => Promise<boolean>; cancel: () => void;
}) {
  const [username, setUsername] = useDraft(store, 'cashier:username', editor.mode === 'create' ? '' : editor.cashier.username);
  const [displayName, setDisplayName] = useDraft(store, 'cashier:name', editor.mode === 'create' ? '' : editor.cashier.displayName);
  const [password, setPassword] = useState('');
  const firstInput = useRef<HTMLInputElement>(null);
  useEffect(() => { firstInput.current?.focus(); }, []);
  const reset = editor.mode === 'password';
  return <section className="cashier-editor" aria-labelledby="cashier-editor-title">
    <h2 id="cashier-editor-title">{editor.mode === 'create' ? 'Nuevo Cajero' : reset ? `Restablecer contraseña de ${editor.cashier.username}` : `Editar ${editor.cashier.username}`}</h2>
    {reset && <p>La nueva contraseña invalida todas sus sesiones Web y Mobile. El estado de habilitación se conserva.</p>}
    <form onSubmit={event => {
      event.preventDefault(); if (busy) return;
      const path = editor.mode === 'create' ? '' : `/${editor.cashier.id}/${reset ? 'password' : 'identity'}`;
      const body = reset ? { password } : editor.mode === 'create' ? { username, displayName, password } : { username, displayName };
      setPassword('');
      void save(path, body, reset ? 'Contraseña restablecida. Todas las sesiones anteriores quedaron invalidadas.' : editor.mode === 'create' ? 'Cajero creado y habilitado.' : 'Datos del Cajero actualizados.');
    }}>
      {!reset && <>
        <label htmlFor="cashier-username">Usuario del Cajero</label>
        <input ref={firstInput} id="cashier-username" value={username} onChange={event => setUsername(event.target.value)} required minLength={3} maxLength={64}
          pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]{2,63}" autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} aria-describedby="username-help" />
        <p id="username-help">Entre 3 y 64 caracteres: letras sin tilde, números, punto, guion o guion bajo. Comenzá con letra o número.</p>
        <label htmlFor="cashier-name">Nombre identificatorio</label>
        <input id="cashier-name" value={displayName} onChange={event => setDisplayName(event.target.value)} required maxLength={120} disabled={busy} />
      </>}
      {editor.mode !== 'identity' && <>
        <label htmlFor="cashier-password">{reset ? 'Nueva contraseña' : 'Contraseña inicial'}</label>
        <input ref={reset ? firstInput : undefined} id="cashier-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} required disabled={busy} aria-describedby="password-help" />
        <p id="password-help">Usá entre 12 y 128 caracteres. Se asignará sin conocer la contraseña anterior.</p>
      </>}
      <div className="cashier-toolbar"><button type="submit" disabled={busy}>{reset ? 'Confirmar restablecimiento' : 'Guardar Cajero'}</button><button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancelar</button></div>
    </form>
  </section>;
}
