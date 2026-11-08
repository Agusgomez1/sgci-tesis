export type RequestResult =
  | { kind: 'data'; value: unknown }
  | { kind: 'empty' | 'offline' | 'timeout' | 'invalid-response' | 'cancelled' }
  | { kind: 'http-error'; status: number };

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

export async function getJson(url: string, options: RequestOptions = {}): Promise<RequestResult> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), options.timeoutMs ?? 8000);
  const signal = AbortSignal.any([timeout.signal, ...(options.signal ? [options.signal] : [])]);
  try {
    const response = await (options.fetcher ?? fetch)(url, {
      signal, method: 'GET', headers: { Accept: 'application/json' },
      cache: 'no-store', credentials: 'omit', redirect: 'error',
    });
    if (!response.ok) return { kind: 'http-error', status: response.status };
    if (response.status === 204) return { kind: 'empty' };
    const text = await response.text();
    if (!text.trim()) return { kind: 'empty' };
    if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
      return { kind: 'invalid-response' };
    }
    try { return { kind: 'data', value: JSON.parse(text) }; }
    catch { return { kind: 'invalid-response' }; }
  } catch {
    if (options.signal?.aborted) return { kind: 'cancelled' };
    return { kind: timeout.signal.aborted ? 'timeout' : 'offline' };
  } finally {
    clearTimeout(timer);
  }
}
