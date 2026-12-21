import { validObservations } from '../../backend/src/shared/expense-observations.ts';
import { useDraft } from './useDraft.ts';
import { useEffect, useRef, useState } from 'react';
import { expenseInput, expenseTable, requestExpense } from './api/expenses.ts';
import type { Expense, ExpenseFilter, ExpenseInput, ExpenseTablePage } from './api/expenses.ts';
import { displayPrice } from './api/products.ts';
import { displayStockTime, todayInBuenosAires, uuidPattern, validPeriod } from './api/stock.ts';
import type { SessionStore } from './session.ts';
import { TableControls, TablePages, useTableCriteria } from './TableControls.tsx';
import type { TableCriteria } from './table-criteria.ts';

const newExpense = () => { window.location.hash = `#/gastos/nuevo/${crypto.randomUUID()}`; };
const displayDay = (value: string) => value.split('-').reverse().join('/');
const accessMessage = 'Volvé a verificar tu acceso para administrar gastos.';
export function Expenses({ route, store }: { route: string; store: SessionStore }) {
  if (route === '#/gastos') return <ExpenseList store={store} />;
  const match = /^#\/gastos\/(nuevo\/)?([^/]+)$/.exec(route);
  if (!match || !uuidPattern.test(match[2]!)) return <section className="note"><h1>Gasto no disponible</h1><a href="#/gastos">Volver a gastos</a></section>;
  return <ExpenseRecord id={match[2]!} isNew={!!match[1]} store={store} />;
}
function ExpenseList({ store }: { store: SessionStore }) {
  const { criteria, setCriteria, waiting, valid } = useTableCriteria(store, 'expenses',
    () => ({ q: '', limit: 25, after: null, from: todayInBuenosAires().slice(0, 8) + '01', through: todayInBuenosAires(), state: '' }));
  const periodValid = validPeriod(criteria.from ?? '', criteria.through ?? '');
  const [received, setReceived] = useState<{ criteria: TableCriteria; page: ExpenseTablePage } | null>(null);
  const page = received?.criteria === criteria && valid && periodValid && !waiting ? received.page : null;
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController(); setReceived(null); setMessage('');
    if (!valid || !periodValid || waiting) { setLoading(false); return () => controller.abort(); }
    setLoading(true);
    void expenseTable(criteria, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setLoading(false);
      if (result.kind === 'data') setReceived({ criteria, page: result.value });
      else if (result.kind === 'http-error' && [401, 403].includes(result.status)) store.suspend(accessMessage);
      else setMessage('No pudimos actualizar los gastos. No se muestran resultados anteriores como actuales. Volvé a consultar.');
    });
    return () => controller.abort();
  }, [criteria, store, waiting, valid, periodValid, reload]);
  return <>
    <div className="page-heading"><p className="eyebrow">Administración</p><h1>Gastos</h1><p>Registrá gastos y consultá su historia. Para corregir un gasto, dalo de baja y, si corresponde, realizá una nueva carga.</p></div>
    <button onClick={newExpense}>Nuevo gasto</button>
    <form className="stock-filters" noValidate onSubmit={event => { event.preventDefault(); setReload(value => value + 1); }}>
      <label>Desde<input type="date" required min="0001-01-01" max="9999-12-31" value={criteria.from} onChange={event => setCriteria({ ...criteria, from: event.target.value, after: null })} /></label>
      <label>Hasta<input type="date" required min="0001-01-01" max="9999-12-31" value={criteria.through} onChange={event => setCriteria({ ...criteria, through: event.target.value, after: null })} /></label>
      <div className="sale-filter"><label htmlFor="expense-state">Estado</label><select id="expense-state" value={criteria.state} onChange={event => setCriteria({ ...criteria, state: event.target.value as ExpenseFilter['state'], after: null })}>
        <option value="">Todos</option><option value="VIGENTE">Vigentes</option><option value="BAJA">Dados de baja</option>
      </select></div>{message && <button type="submit" className="secondary" disabled={loading}>Reintentar</button>}
    </form>
    <TableControls criteria={criteria} change={setCriteria} help="Concepto, nombre o usuario del responsable original. Se combina con fecha del gasto y estado." />
    {!periodValid && <p role="alert" className="session-message">Revisá el período: fechas válidas y desde no posterior a hasta.</p>}
    {message && <p role="alert" className="session-message">{message}</p>}
    {valid && periodValid && (loading || waiting) ? <p className="read-loading" role="status">Consultando gastos…</p> : page && <section className="product-panel" aria-label="Resultados de gastos">
      <p>Fecha del gasto: {displayDay(criteria.from!)} al {displayDay(criteria.through!)}, ambos días incluidos. Estado: {criteria.state === 'BAJA' ? 'dados de baja' : criteria.state === 'VIGENTE' ? 'vigentes' : 'todos'}.</p>
      {page.expenses.length === 0 ? <p>No hay gastos para esta búsqueda, período y estado.</p> : <div className="table-scroll" tabIndex={0} role="region" aria-label="Filas de gastos"><table className="product-table filtered-product-table">
        <thead><tr><th scope="col">Fecha del gasto</th><th scope="col">Concepto</th><th scope="col">Importe</th><th scope="col">Responsable</th><th scope="col">Estado</th><th scope="col">Acciones</th></tr></thead>
        <tbody>{page.expenses.map(expense => <tr key={expense.id}><td>{displayDay(expense.spentOn)}</td><td>{expense.concept}</td>
          <td className="product-price">{displayPrice(expense.amount)}</td><td>{expense.responsible.displayName} ({expense.responsible.username})</td><td><span className={expense.state === 'BAJA' ? 'label record-inactive' : 'label record-active'}>{expense.state === 'BAJA' ? 'Dado de baja' : 'Vigente'}</span></td>
          <td><a className="button-link secondary" href={`#/gastos/${expense.id}`} aria-label={`Ver gasto ${expense.concept}`}>Ver detalle</a></td></tr>)}</tbody>
      </table></div>}
      <TablePages criteria={criteria} change={setCriteria} page={page} length={page.expenses.length} />
    </section>}
  </>;
}
function ExpenseRecord({ id, isNew, store }: { id: string; isNew: boolean; store: SessionStore }) {
  const [fields, setFields, clearDraft] = useDraft<ExpenseInput>(store, 'expense:' + id, { id, spentOn: todayInBuenosAires(), concept: '', amount: '' });
  const notes = fields.observations ?? '';
  const notesValid = validObservations(notes);
  const [expense, setExpense] = useState<Expense | null>(null);
  const [stage, setStage] = useState<'loading' | 'form' | 'detail' | 'uncertain' | 'error' | 'missing'>('loading');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const lock = useRef(false);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController(); setStage('loading'); setExpense(null); setReview(false); setConfirmed(false);
    void requestExpense(id, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.kind === 'data') { clearDraft(); setExpense(result.value); setStage('detail'); setMessage(''); }
      else if (result.kind === 'http-error' && [401, 403].includes(result.status)) store.suspend(accessMessage);
      else if (result.kind === 'http-error' && result.status === 404) {
        setStage(isNew ? 'form' : 'missing'); setMessage(isNew ? 'Esta carga todavía no está registrada.' : 'No se encontró este gasto.');
      } else { setStage('error'); setMessage('No pudimos consultar este gasto. Revisá la conexión y volvé a consultar antes de continuar.'); }
    });
    return () => controller.abort();
  }, [id, isNew, reload, store, clearDraft]);
  async function save(body: ExpenseInput | { confirmed: true }) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage('Guardando…');
    const controller = new AbortController(); mutation.current = controller;
    const result = await requestExpense(id, controller.signal, body);
    if (controller.signal.aborted) return;
    lock.current = false; setBusy(false); setReview(false); setConfirmed(false);
    if (result.kind === 'data') {
      clearDraft(); setExpense(result.value); setStage('detail');
      setMessage(result.value.state === 'BAJA' ? 'Baja registrada. El original se conserva y queda excluido de los gastos vigentes.' : 'Gasto registrado.');
    } else if (result.kind === 'http-error' && [401, 403].includes(result.status)) store.suspend(accessMessage);
    else if (result.kind === 'http-error' && result.status === 400 && 'spentOn' in body) {
      setMessage('No se aceptaron los datos. Revisá fecha, concepto e importe; se conservan los valores ingresados.');
    } else {
      setStage('uncertain'); setExpense(null);
      setMessage('Resultado sin confirmar. Consultá esta misma referencia antes de continuar; la operación puede haberse guardado. No realices otra carga para reintentar.');
    }
  }
  return <>
    <div className="page-heading"><p className="eyebrow">Administración</p><h1>{stage === 'form' ? 'Nuevo gasto' : 'Detalle del gasto'}</h1>
      <a className="button-link secondary" href="#/gastos">Volver a gastos</a>
      {stage !== 'form' && stage !== 'loading' && <span className="sale-reference">Referencia de la carga: {id}</span>}</div>
    {message && <p className="session-message" role="status">{message}</p>}
    {stage === 'loading' && <p className="read-loading" role="status">Consultando gasto…</p>}
    {['uncertain', 'error', 'missing'].includes(stage) && <button className="secondary" onClick={() => setReload(value => value + 1)}>Consultar resultado</button>}
    {stage === 'form' && <section className="product-panel"><form className="product-form" onSubmit={event => {
      event.preventDefault(); if (busy) return;
      if (!notesValid) return;
      const input = expenseInput(fields);
      if (!input) { setMessage('Revisá fecha, concepto de hasta 500 caracteres sin controles e importe ARS positivo con hasta dos decimales.'); return; }
      void save(input);
    }}>
      <label htmlFor="expense-date">Fecha del gasto</label><input id="expense-date" type="date" required min="0001-01-01" max="9999-12-31" disabled={busy} value={fields.spentOn} onChange={event => setFields({ ...fields, spentOn: event.target.value })} />
      <label htmlFor="expense-concept">Concepto</label><input id="expense-concept" required disabled={busy} value={fields.concept} onChange={event => setFields({ ...fields, concept: event.target.value })} />
      <label htmlFor="expense-amount">Importe (ARS)</label><input id="expense-amount" inputMode="decimal" required maxLength={100} disabled={busy} value={fields.amount} onChange={event => setFields({ ...fields, amount: event.target.value })} aria-describedby="expense-amount-help" />
      <p id="expense-amount-help">Importe positivo, con hasta dos decimales. Podés usar coma o punto decimal, sin separadores de miles.</p>
      <label htmlFor="expense-notes">Observaciones (opcional)</label>
      <input id="expense-notes" value={notes} disabled={busy} aria-describedby="expense-notes-help" aria-invalid={!notesValid}
        onChange={event => setFields({ ...fields, observations: event.target.value })} />
      <p id="expense-notes-help" role={notesValid ? undefined : 'alert'}>{notesValid
        ? `${[...notes].length} de 500 caracteres. Solo se muestran en el detalle.`
        : 'Usá hasta 500 caracteres sin caracteres de control.'}</p>
      <div className="product-toolbar"><button type="submit" disabled={busy || !notesValid}>Registrar gasto</button><button type="button" className="secondary" disabled={busy} onClick={() => { clearDraft(); window.location.hash = '#/gastos'; }}>Desistir de la carga</button></div>
    </form></section>}
    {stage === 'detail' && expense && <section className="product-panel" aria-label="Gasto registrado">
      <h2>{expense.concept}</h2><dl className="product-details">
        <dt>Observaciones</dt><dd className="product-description">{expense.observations ?? 'Sin observaciones'}</dd>
        <dt>Fecha del gasto</dt><dd>{displayDay(expense.spentOn)}</dd><dt>Importe histórico</dt><dd>{displayPrice(expense.amount)}</dd>
        <dt>Estado</dt><dd className={expense.state === 'BAJA' ? 'label record-inactive' : 'label record-active'}>{expense.state === 'BAJA' ? 'Dado de baja' : 'Vigente'}</dd>
        <dt>Registrado por</dt><dd>{expense.responsible.displayName} ({expense.responsible.username})</dd>
        <dt>Fecha de registro</dt><dd>{displayStockTime(expense.registeredAt)} (Buenos Aires)</dd>
        {expense.void && <><dt>Baja registrada por</dt><dd>{expense.void.responsible.displayName} ({expense.void.responsible.username})</dd>
          <dt>Fecha de baja</dt><dd>{displayStockTime(expense.void.registeredAt)} (Buenos Aires)</dd></>}
      </dl>
      {expense.state === 'BAJA' ? <aside className="note"><p>Este gasto queda excluido de los gastos vigentes. La baja es definitiva; su importe y responsables se conservan. Si corresponde, realizá una nueva carga independiente. Desistir o interrumpir esa carga no revierte esta baja.</p>
        <div className="product-toolbar"><button onClick={newExpense}>Nueva carga independiente</button></div></aside> : !review ?
        <div className="product-toolbar"><button className="secondary" disabled={busy} onClick={() => { setReview(true); setConfirmed(false); }}>Revisar baja</button></div> :
        <section className="note" aria-labelledby="expense-void-title"><h2 id="expense-void-title">Confirmar baja del gasto</h2>
          <p>Se dará de baja «{expense.concept}», del {displayDay(expense.spentOn)}, por {displayPrice(expense.amount)}. Quedará excluido de los gastos vigentes; su historia se conserva y no podrá reactivarse. No se crea un reemplazo automáticamente.</p>
          <label className="sale-check"><input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />Confirmo la baja definitiva de este gasto.</label>
          <div className="product-toolbar"><button disabled={busy || !confirmed} onClick={() => { if (confirmed) void save({ confirmed: true }); }}>Confirmar baja</button>
            <button className="secondary" disabled={busy} onClick={() => { setReview(false); setConfirmed(false); }}>Desistir de la baja</button></div>
        </section>}
    </section>}
  </>;
}
