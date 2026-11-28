import assert from 'node:assert/strict';
import test from 'node:test';
import { getJson, requestJson } from '../src/api/http.ts';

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

test('solo expone los códigos solicitados, sin mensajes privados ni éxito ante errores malformados', async () => {
  const codes = ['PRODUCT_CODE_TAKEN', 'PRODUCT_BARCODE_TAKEN', 'PRODUCT_BARCODE_CHANGED'];
  for (const code of codes) {
    const fetcher = async () => new Response(JSON.stringify({ error: { code, message: 'detalle privado', requestId: 'interno' } }), { status: 409, headers: jsonHeaders });
    assert.deepEqual(await requestJson(url, { errorCodes: codes }, { fetcher }), { kind: 'http-error', status: 409, code });
    assert.deepEqual(await getJson(url, { fetcher }), { kind: 'http-error', status: 409 });
  }
  for (const body of ['null', '{}', '{', '{"error":null}', '{"error":{"code":"NO_PERMITIDO","message":"privado"}}']) {
    assert.deepEqual(await requestJson(url, { errorCodes: codes }, { fetcher: async () => new Response(body, { status: 409, headers: jsonHeaders }) }), { kind: 'http-error', status: 409 });
  }
  assert.deepEqual(await requestJson(url, { errorCodes: codes }, { fetcher: async () => new Response('{"error":{"code":"PRODUCT_BARCODE_CHANGED"}}', { status: 409, headers: { 'content-type': 'text/html' } }) }), { kind: 'http-error', status: 409 });
});

test('errores de Ventas conservan solo diagnósticos tipados solicitados, nunca texto interno', async () => {
  const validation = { phase: 'PREPARE', observedAt: '2026-11-23T15:00:00.000Z', revisionId: null,
    issues: [{ reason: 'INSUFFICIENT_STOCK', productId: '00000000-0000-0000-0000-000000000001', requested: 5, available: 3 }] };
  const settings = { errorCodes: ['SALE_UNAVAILABLE'], saleValidation: true };
  const response = (value: unknown, status = 409) => async () => new Response(JSON.stringify({ error: { code: 'SALE_UNAVAILABLE', message: 'SQL privado', validation: value } }), { status, headers: jsonHeaders });
  assert.deepEqual(await requestJson(url, settings, { fetcher: response(validation) }), { kind: 'http-error', status: 409, code: 'SALE_UNAVAILABLE', validation });
  assert.deepEqual(await getJson(url, { fetcher: response(validation) }), { kind: 'http-error', status: 409 });
  for (const value of [null, { ...validation, phase: { toString: 'x' } }, { ...validation, issues: [{ reason: 'SQL privado' }] }]) {
    assert.deepEqual(await requestJson(url, settings, { fetcher: response(value) }), { kind: 'http-error', status: 409, code: 'SALE_UNAVAILABLE' });
  }
  for (const status of [401, 403, 404, 500]) {
    const result = await requestJson(url, settings, { fetcher: response(validation, status) });
    assert.ok(result.kind === 'http-error'); assert.equal(result.validation, undefined);
  }
});
