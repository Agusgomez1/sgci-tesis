import { useEffect, useId, useState } from 'react';
import type { SessionStore } from './session.ts';
import { initialTableCriteria, tableCriteriaMemory, tableRange, validTableText } from './table-criteria.ts';
import type { TableCriteria, TableMetadata } from './table-criteria.ts';

export function useSearchPending(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 150);
    return () => clearTimeout(timer);
  }, [text]);
  return settled !== text;
}

export function useTableCriteria(store: SessionStore, key: string, initial = initialTableCriteria) {
  const memory = tableCriteriaMemory(store);
  const [criteria, update] = useState(() => memory.get(key, initial()));
  const waiting = useSearchPending(criteria.q);
  const setCriteria = (next: TableCriteria) => { memory.set(key, next); update(next); };
  return { criteria, setCriteria, waiting, valid: validTableText(criteria.q) };
}
export function TableControls({ criteria, change, help }: {
  criteria: TableCriteria; change: (value: TableCriteria) => void; help: string;
}) {
  const id = useId();
  return <div className="table-controls">
    <div className="table-search"><label htmlFor={`${id}-q`}>Buscar en esta tabla</label>
      <input id={`${id}-q`} type="search" value={criteria.q} autoComplete="off" aria-invalid={!validTableText(criteria.q)} aria-describedby={`${id}-help${validTableText(criteria.q) ? '' : ` ${id}-error`}`}
        onChange={event => change({ ...criteria, q: event.target.value, after: null })} />
      <p id={`${id}-help`}>{help} Hasta 120 caracteres.</p>
      {!validTableText(criteria.q) && <p id={`${id}-error`} role="alert">Usá hasta 120 caracteres, sin caracteres de control.</p>}
      <button type="button" className="secondary" disabled={!criteria.q} onClick={() => change({ ...criteria, q: '', after: null })}>Borrar búsqueda</button></div>
    <div><label htmlFor={`${id}-size`}>Registros por página</label><select id={`${id}-size`} value={criteria.limit}
      onChange={event => change({ ...criteria, limit: Number(event.target.value), after: null })}>
      {[10,25,50,100].map(limit => <option key={limit} value={limit}>{limit}</option>)}</select></div>
  </div>;
}
export function TablePages({ criteria, change, page, length, disabled = false }: {
  criteria: TableCriteria; change: (value: TableCriteria) => void; page: TableMetadata; length: number; disabled?: boolean;
}) {
  return <div className="product-toolbar"><button type="button" className="secondary" disabled={!criteria.after || disabled}
    onClick={() => change({ ...criteria, after: null })}>Primera página</button>
    <span role="status">{tableRange(page, length)}</span>
    <button type="button" className="secondary" disabled={!page.next || disabled} onClick={() => change({ ...criteria, after: page.next })}>Siguiente página</button></div>;
}
