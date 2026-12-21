import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { TLSSocket } from 'node:tls';
import { Client, type Pool } from 'pg';
import { assertClientTls, verifyPoolTls } from '../src/db/tls.ts';

const host = 'ep-test.us-east-1.aws.neon.tech';
const endpoint = createHash('sha256').update(host).digest('hex');

// Model only the negotiated socket. Node checks the certificate SAN against the expected host.
function connection({ encrypted = true, authorized = true, servername = host, san = host, destroyed = false } = {}) {
  const client = new Client({ host, ssl: { rejectUnauthorized: true } });
  const socket = Object.create(TLSSocket.prototype, {
    encrypted: { value: encrypted }, authorized: { value: authorized },
    destroyed: { value: destroyed }, servername: { value: servername },
    getPeerCertificate: { value: () => ({ subjectaltname: 'DNS:' + san }) },
  });
  Object.defineProperty(client.connection, 'stream', { value: socket });
  return client;
}

test('TLS autenticado al endpoint directo no depende del tramo observado por PostgreSQL', async () => {
  const client = connection();
  const releases: boolean[] = [];
  const pool = { connect: async () => Object.assign(client, {
    release: (discard: boolean) => releases.push(discard),
  }) } as unknown as Pool;
  await verifyPoolTls(pool, host, endpoint);
  await assert.rejects(verifyPoolTls(pool, host, 'b'.repeat(64)), /TLS/);
  assert.deepEqual(releases, [false, true]);
});

test('la configuración sola, un socket cerrado o una conexión sin autenticar no bastan', () => {
  const plain = new Client({ host, ssl: { rejectUnauthorized: true } });
  for (const client of [plain, connection({ encrypted: false }), connection({ authorized: false }),
    connection({ destroyed: true }), connection({ servername: 'otro.example' }), connection({ san: 'otro.example' })]) {
    assert.throws(() => assertClientTls(client, host, endpoint), /TLS/);
  }
});

test('rechaza TLS sin verify-full y destinos distintos aun con certificado autorizado', () => {
  const client = connection();
  assert.throws(() => assertClientTls(client, undefined, endpoint), /TLS/);
  assert.throws(() => assertClientTls(client, 'otro.example'), /TLS/);
  assert.throws(() => assertClientTls(client, host, 'a'.repeat(64)), /TLS/);
  Object.defineProperty(client, 'ssl', { value: true });
  assert.throws(() => assertClientTls(client, host, endpoint), /TLS/);
});
