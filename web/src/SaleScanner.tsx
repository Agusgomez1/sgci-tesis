import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { RefObject } from 'react';
import type { SaleDraft } from './sale-draft.ts';

export function SaleScanner({ draft, busy, codeInput }: { draft: SaleDraft; busy: boolean; codeInput: RefObject<HTMLInputElement | null> }) {
  const { barcode, quantityEdits } = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const focused = useRef(false); const held = useRef(false); const editing = Object.keys(quantityEdits).length > 0;
  useEffect(() => {
    if (busy || focused.current) return;
    focused.current = true;
    if (!editing && !document.activeElement?.closest('.sale-editor, .sale-search-dialog')) codeInput.current?.focus();
  }, [busy, editing, codeInput]);
  return <div className="sale-code"><label htmlFor="sale-barcode">Código de barras</label>
    <input ref={codeInput} id="sale-barcode" autoComplete="off" spellCheck={false} value={barcode} disabled={busy || editing}
      aria-describedby="sale-barcode-help" onChange={event => draft.setBarcode(event.target.value)}
      onKeyUp={event => { if (event.key === 'Enter') held.current = false; }} onBlur={() => { held.current = false; }}
      onKeyDown={event => {
        if (event.key !== 'Enter') return;
        event.preventDefault(); event.stopPropagation();
        if (event.repeat || held.current || event.nativeEvent.isComposing) return;
        held.current = true;
        if (busy || editing || barcode === '') return;
        draft.setBarcode(''); void draft.scan(barcode);
      }} />
    <p id="sale-barcode-help">Leé o escribí el código y presioná Enter. Cada lectura agrega una unidad.</p>
  </div>;
}
