import { useCallback, useLayoutEffect, useState } from 'react';
import type { SessionStore } from './session.ts';

// Editors are keyed by operation. Only keep explicitly selected fields.
export function useDraft<T>(store: SessionStore, key: string, initial: T) {
  const [memory] = useState(() => store.drafts);
  const [value, setValue] = useState(() => memory.has(key) ? memory.get(key) as T : initial);
  useLayoutEffect(() => { memory.set(key, value); }, [memory, key, value]);
  const clear = useCallback(() => memory.delete(key), [memory, key]);
  return [value, setValue, clear] as const;
}
