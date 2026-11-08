import assert from 'node:assert/strict';
import test from 'node:test';
import { getJson } from '../src/api/http.ts';

const url = 'https://example.test/api/health';
const jsonHeaders = { 'content-type': 'application/json' };

test('consulta JSON sin caché, credenciales ni redirecciones automáticas', async () => {
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(input, url);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    return new Response('{"status":"ok"}', { headers: jsonHeaders });
  };
  assert.deepEqual(await getJson(url, { fetcher }), { kind: 'data', value: { status: 'ok' } });
});

test('HTTP fallido, vacío, HTML y JSON inválido nunca se interpretan como éxito', async () => {
  const cases: [Response, object][] = [
    [new Response('detalle-interno-privado', { status: 503 }), { kind: 'http-error', status: 503 }],
    [new Response(null, { status: 204 }), { kind: 'empty' }],
    [new Response('  '), { kind: 'empty' }],
    [new Response('<html>error</html>', { headers: { 'content-type': 'text/html' } }), { kind: 'invalid-response' }],
    [new Response('{invalido', { headers: jsonHeaders }), { kind: 'invalid-response' }],
  ];
  for (const [response, expected] of cases) {
    assert.deepEqual(await getJson(url, { fetcher: async () => response }), expected);
  }
});

test('distingue red, tiempo agotado y cancelación sin reflejar diagnósticos internos', async () => {
  assert.deepEqual(await getJson(url, { fetcher: async () => { throw new Error('detalle-privado'); } }), { kind: 'offline' });
  const pending: typeof fetch = async (_url, init) => new Promise((_resolve, reject) => {
    if (init?.signal?.aborted) reject(new Error('aborted'));
    else init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  assert.deepEqual(await getJson(url, { fetcher: pending, timeoutMs: 10 }), { kind: 'timeout' });
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await getJson(url, { fetcher: pending, signal: controller.signal }), { kind: 'cancelled' });
});
