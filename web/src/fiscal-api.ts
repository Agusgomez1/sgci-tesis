import { useEffect, useState } from 'react';
import { readSessionBase } from './api/session.ts';
import { uuidPattern } from './api/stock.ts';
import { requestJson } from './api/http.ts';

export function fiscalUrl(path: string) {
  return readSessionBase(import.meta.env.VITE_API_BASE_URL, window.location.origin) + '/fiscal' + path;
}
export async function readFiscal<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await requestJson(fiscalUrl(path), { credentials: 'same-origin' }, signal ? { signal } : {});
  if (r.kind !== 'data') throw new Error('No se pudo consultar la información fiscal.');
  return r.value as T;
}
export function useFiscal<T>(path: string | null, version: number): { data?: T; error?: string } {
  const [loaded, setLoaded] = useState<{ path: string; version: number; data?: T; error?: string }>();
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    readFiscal<T>(path, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setLoaded({ path, version, data });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setLoaded({ path, version, error: 'No se pudo consultar la información fiscal.' });
      });
    return () => controller.abort();
  }, [path, version]);
  return loaded?.path === path && loaded.version === version ? loaded : {};
}
export async function writeFiscal(path: string, body: unknown) {
  const document = path.endsWith('/documents');
  const r = await requestJson(fiscalUrl(path), {
    method: 'POST',
    body,
    credentials: 'same-origin',
    noContent: !document,
  });
  if (!document && r.kind === 'empty') return;
  if (document && r.kind === 'data' && r.value && typeof r.value === 'object' &&
      'id' in r.value && typeof r.value.id === 'string' && uuidPattern.test(r.value.id)) return;
  if (r.kind === 'http-error' && r.status === 403)
    throw new Error('Tu cuenta no puede realizar esta acción.');
  if (r.kind === 'http-error' && r.status === 400)
    throw new Error('Revisá los datos y su correspondencia con la venta.');
  if (r.kind === 'http-error' && r.status === 409)
    throw new Error('Conflicto de registro. Volvé a consultar la venta antes de continuar.');
  throw new Error('Resultado incierto. Volvé a consultar la venta antes de repetir la operación.');
}
