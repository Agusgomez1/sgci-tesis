import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Router } from 'express';
import { createApp } from '../src/app.ts';
import type { ErrorReporter } from '../src/http/errors.ts';
import { HttpError } from '../src/http/errors.ts';
import type { SaleValidation } from '../src/shared/sale-validation.ts';

async function serve(t: TestContext, routes?: Router, reportError?: ErrorReporter) {
  const server = createApp(routes, reportError).listen(0, '127.0.0.1');
  t.after(async () => {
    const closed = once(server, 'close');
    server.closeAllConnections();
    server.close();
    await closed;
  });
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('HTTP conserva el contrato anterior y solo agrega validación comercial segura en códigos permitidos', async t => {
  const validation: SaleValidation = { phase: 'PREPARE', revisionId: null, observedAt: '2026-11-23T15:00:00.000Z',
    issues: [{ reason: 'INSUFFICIENT_STOCK', productId: 'abcdef00-0000-0000-0000-000000000001', requested: 5, available: 3 }] };
  const routes = Router();
  for (const code of ['SALE_UNAVAILABLE', 'FORBIDDEN', 'NOT_FOUND', 'UNAUTHENTICATED', 'INTERNAL_ERROR'] as const) {
    routes.get(`/${code}`, () => { throw new HttpError(code, validation); });
  }
  routes.get('/legacy', () => { throw new HttpError('SALE_UNAVAILABLE'); });
  const url = await serve(t, routes, () => undefined);
  assert.deepEqual((await (await fetch(`${url}/api/SALE_UNAVAILABLE`)).json()).error.validation, validation);
  for (const path of ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHENTICATED', 'INTERNAL_ERROR', 'legacy']) {
    const response = await fetch(`${url}/api/${path}`); const body = await response.json();
    assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message', 'requestId']);
  }
});

test('disponibilidad HTTP mínima, sin configuración, caché ni versión del framework', async t => {
  const url = await serve(t);
  const response = await fetch(`${url}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.equal(response.headers.get('etag'), null);
});

test('404 usa JSON y correlación propia sin reflejar ruta, consulta ni cabeceras recibidas', async t => {
  const url = await serve(t);
  const response = await fetch(`${url}/api/no-existe?token=secreto-de-prueba`, {
    headers: { 'X-Request-Id': 'id-controlado-por-cliente' },
  });
  const requestId = response.headers.get('x-request-id');
  assert.match(requestId ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: { code: 'NOT_FOUND', message: 'Recurso no encontrado.', requestId },
  });
});

test('rechaza JSON mal formado, primitivos, exceso de tamaño y codificaciones no admitidas', async t => {
  const url = await serve(t);
  const cases = [
    { body: '{"secreto-de-prueba":', type: 'application/json', status: 400, code: 'INVALID_JSON' },
    { body: '42', type: 'application/json', status: 400, code: 'INVALID_JSON' },
    { body: JSON.stringify({ value: 'x'.repeat(102401) }), type: 'application/json', status: 413, code: 'PAYLOAD_TOO_LARGE' },
    { body: '{}', type: 'application/json; charset=iso-8859-1', status: 415, code: 'UNSUPPORTED_ENCODING' },
  ];
  for (const item of cases) {
    const response = await fetch(`${url}/api/health`, {
      method: 'POST', headers: { 'Content-Type': item.type }, body: item.body,
    });
    const body = await response.text();
    assert.equal(response.status, item.status);
    assert.equal(JSON.parse(body).error.code, item.code);
    assert.equal(JSON.parse(body).error.requestId, response.headers.get('x-request-id'));
    assert.doesNotMatch(body, /secreto-de-prueba|SyntaxError|stack|node_modules/);
  }
});

test('fallos síncronos y asíncronos devuelven 500 genérico y diagnóstico sin secretos', async t => {
  const routes = Router();
  const reported: string[] = [];
  routes.get('/fallo', () => { throw new Error('credencial-privada-de-prueba'); });
  routes.get('/fallo-async', async () => { await Promise.reject(new Error('credencial-privada-de-prueba')); });
  const url = await serve(t, routes, requestId => reported.push(requestId));
  for (const path of ['/fallo', '/fallo-async']) {
    const response = await fetch(`${url}/api${path}`);
    assert.equal(response.status, 500);
    const requestId = response.headers.get('x-request-id');
    assert.deepEqual(await response.json(), {
      error: { code: 'INTERNAL_ERROR', message: 'Ocurrió un error interno.', requestId },
    });
    assert.equal(reported.at(-1), requestId);
  }
  assert.equal(reported.length, 2);
});
