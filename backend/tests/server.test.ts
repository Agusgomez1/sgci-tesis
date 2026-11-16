import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const serverFile = fileURLToPath(new URL('../src/server.ts', import.meta.url));

function environment(overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_ENV;
  delete env.HOST;
  delete env.PORT;
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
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

test('el proceso no arranca sin configuración de PostgreSQL', () => {
  const result = spawnSync(process.execPath, [serverFile], {
    env: environment({ NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000' }),
    encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Configuración ausente o inválida: PG/);
});
