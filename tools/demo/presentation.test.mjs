import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, writeFile, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, readInstallation, run } from './presentation.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
await mkdir(resolve(repository, '.local'), { recursive: true });
// Keep test artifacts for diagnosis. No database, listener or credential is created.
async function fixture() {
  const root = await mkdtemp(resolve(repository, '.local/presentation-test-'));
  const manifest = { version: 1, repository, directory: root, nodeExecutable: process.execPath,
    postgresBin: resolve(root, 'postgres-bin'), apiPort: 3450, databasePort: 55570 };
  await writeFile(join(root, 'installation.json'), JSON.stringify(manifest));
  await mkdir(join(root, 'config')); await mkdir(join(root, 'pki'));
  await writeFile(join(root, 'pki/ca.crt'), 'synthetic certificate placeholder');
  const env = `NODE_ENV=production\nPGHOST=localhost\nPGPORT=55570\nPGDATABASE=sgci_demo\nPGUSER=sgci_demo_app\nPGSSLMODE=verify-full\nHOST=127.0.0.1\nPORT=3450\nAUTH_WEB_ORIGIN=https://localhost:3450\nHTTPS_CERT_FILE=${join(root, 'pki/server.crt')}\nHTTPS_KEY_FILE=${join(root, 'pki/server.key')}\nWEB_DIST_DIR=${resolve(repository, 'web/dist')}\n`;
  await writeFile(join(root, 'config/backend.env'), env);
  return { root, manifest, env };
}

test('a partial preparation remains identifiable without config or certificates', async () => {
  const root = await mkdtemp(resolve(repository, '.local/presentation-test-'));
  const manifest = { version: 1, repository, directory: root, nodeExecutable: process.execPath,
    postgresBin: resolve(root, 'postgres-bin'), apiPort: 3450, databasePort: 55570 };
  await writeFile(join(root, 'installation.json'), JSON.stringify(manifest));
  assert.deepEqual((await readManifest(root)).installation, manifest);
  await assert.rejects(readInstallation(root));
});

test('only this installation in this checkout can be used', async () => {
  const { root, manifest } = await fixture();
  assert.equal((await readInstallation(root)).root, root);
  await assert.rejects(readManifest(repository));
  await assert.rejects(readManifest(resolve(repository, '.local')));
  await writeFile(join(root, 'installation.json'), JSON.stringify({ ...manifest, repository: resolve(repository, '..') }));
  await assert.rejects(readManifest(root));
});

test('external hosts, a seed renamed to another DB and mismatched ports are rejected', async () => {
  const { root, env } = await fixture();
  for (const [from, to] of [['PGHOST=localhost', 'PGHOST=example.invalid'], ['HOST=127.0.0.1', 'HOST=0.0.0.0'],
    ['PGDATABASE=sgci_demo', 'PGDATABASE=commercial'], ['PGPORT=55570', 'PGPORT=5432'], ['PGSSLMODE=verify-full', 'PGSSLMODE=disable']]) {
    await writeFile(join(root, 'config/backend.env'), env.replace(from, to));
    await assert.rejects(readInstallation(root));
  }
});

test('one shared lock blocks both mutations before any database connection', async () => {
  const { root, env } = await fixture();
  const lock = JSON.stringify({ pid: process.pid, token: 'synthetic-lock' });
  await writeFile(join(root, 'operation.lock'), lock, { flag: 'wx' });
  for (const action of ['seed', 'new-run']) await assert.rejects(run(action, root), { code: 'EEXIST' });
  await assert.rejects(run('new-run-locked', root, 'not-the-owner'));
  assert.equal(await readFile(join(root, 'operation.lock'), 'utf8'), lock);
  assert.equal(await readFile(join(root, 'config/backend.env'), 'utf8'), env);
});

test('a junction cannot redirect an installation through a different path', async () => {
  const { root } = await fixture();
  const alias = root + '-alias';
  await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(readManifest(alias));
});
