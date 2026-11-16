export type RequestResult =
  | { kind: 'data'; value: unknown }
  | { kind: 'empty' | 'offline' | 'timeout' | 'invalid-response' | 'cancelled' }
  | { kind: 'http-error'; status: number; code?: string };

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

export async function getJson(url: string, options: RequestOptions = {}): Promise<RequestResult> {
  return requestJson(url, {}, options);
}

interface RequestSettings {
  method?: 'GET' | 'POST';
  body?: unknown;
  credentials?: 'omit' | 'same-origin';
  noContent?: boolean;
  errorCodes?: readonly string[];
}

export async function requestJson(url: string, settings: RequestSettings, options: RequestOptions = {}): Promise<RequestResult> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), options.timeoutMs ?? 8000);
  const signal = AbortSignal.any([timeout.signal, ...(options.signal ? [options.signal] : [])]);
  try {
    const response = await (options.fetcher ?? fetch)(url, {
      signal, method: settings.method ?? 'GET',
      headers: { Accept: 'application/json', ...(settings.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(settings.body === undefined ? {} : { body: JSON.stringify(settings.body) }),
      cache: 'no-store', credentials: settings.credentials ?? 'omit', redirect: 'error',
    });
    if (!response.ok) {
      // Only retain explicitly requested codes; never surface provider messages or diagnostics.
      let code: string | undefined;
      if (settings.errorCodes && response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
        try {
          const body: unknown = await response.json();
          const candidate = (body as { error?: { code?: unknown } } | null)?.error?.code;
          if (typeof candidate === 'string' && settings.errorCodes.includes(candidate)) code = candidate;
        } catch { /* Preserve the HTTP rejection even when its body is malformed. */ }
      }
      return { kind: 'http-error', status: response.status, ...(code === undefined ? {} : { code }) };
    }
    if (settings.noContent) return { kind: response.status === 204 ? 'empty' : 'invalid-response' };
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
