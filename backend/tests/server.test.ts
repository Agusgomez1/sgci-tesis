import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const serverFile = fileURLToPath(new URL('../src/server.ts', import.meta.url));

function environment(overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_ENV;
  delete env.HOST;
  delete env.PORT;
  return { ...env, ...overrides };
}

test('el proceso falla antes de escuchar ante configuración ausente o inválida', () => {
  for (const overrides of [{}, { NODE_ENV: 'valor-privado-de-prueba', HOST: '127.0.0.1', PORT: '3000' }]) {
    const result = spawnSync(process.execPath, [serverFile], {
      env: environment(overrides), encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^Configuración ausente o inválida:/);
    assert.doesNotMatch(result.stderr, /valor-privado-de-prueba|stack|node_modules/);
  }
});

test('inicia el proceso real y atiende HTTP con la configuración indicada', { timeout: 10000 }, async t => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = (probe.address() as AddressInfo).port;
  const closed = once(probe, 'close');
  probe.close();
  await closed;
  const child = spawn(process.execPath, [serverFile], {
    env: environment({ NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port) }),
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  });
  const [output] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => { throw new Error('El servidor terminó antes del arranque.'); }),
  ]);
  assert.match(String(output), /Servidor HTTP iniciado\./);
  const response = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('un puerto ocupado produce un fallo de arranque controlado', async t => {
  const occupied = createServer().listen(0, '127.0.0.1');
  t.after(() => occupied.close());
  await once(occupied, 'listening');
  const port = (occupied.address() as AddressInfo).port;
  const result = spawnSync(process.execPath, [serverFile], {
    env: environment({ NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port) }),
    encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'No se pudo iniciar el servidor HTTP.');
});
