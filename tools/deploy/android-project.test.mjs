import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareAndroid, remoteApi } from './android-project.mjs';

test('APK remoto exige HTTPS público exacto y excluye la demo local', () => {
  assert.equal(remoteApi({ EXPO_PUBLIC_API_URL: 'https://sgci.onrender.com/api' }), 'https://sgci.onrender.com/api');
  for (const value of [undefined, '', 'http://sgci.onrender.com/api', 'https://127.0.0.1/api',
    'https://10.0.2.2/api', 'https://localhost/api', 'https://localhost./api', 'https://sgci.local/api',
    'https://[::1]/api', 'https://[::ffff:192.0.2.1]/api',
    'https://u:p@sgci.onrender.com/api', 'https://sgci.onrender.com/api?secret=a',
    'https://sgci.onrender.com/api#x', 'https://sgci.onrender.com/api/', 'https://sgci.onrender.com/other']) {
    assert.throws(() => remoteApi({ EXPO_PUBLIC_API_URL: value }));
  }
  assert.throws(() => remoteApi({ EXPO_PUBLIC_API_URL: 'https://sgci.onrender.com/api', EXPO_PUBLIC_DEMO_UNIFICADA: '1' }));
  assert.throws(() => remoteApi({ EXPO_PUBLIC_API_URL: 'https://sgci.onrender.com/api', SGCI_DEMO_CA_FILE: '/private/ca.crt' }));
});

test('la copia autónoma carga Gastos y conserva la identidad de SGCI sin TLS local', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sgci-icon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, 'mobile');
  await prepareAndroid(target, { EXPO_PUBLIC_API_URL: 'https://sgci-academico.onrender.com/api' });
  const { expo } = JSON.parse(await readFile(join(target, 'app.json'), 'utf8'));
  assert.equal(expo.android.adaptiveIcon.backgroundColor, '#075DCC');
  assert.ok(expo.plugins.includes('./sgci-start.cjs'));
  for (const asset of [expo.icon, expo.android.adaptiveIcon.foregroundImage, 'sgci-start.cjs']) {
    const bytes = await readFile(join(target, asset));
    assert.deepEqual(bytes, await readFile(new URL('../../mobile/' + asset, import.meta.url)));
    if (asset.endsWith('.png')) assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1024, 1024]);
  }
  const client = await readFile(join(target,'src','config.ts'),'utf8');
  assert.ok(client.includes("from '../shared/payments.ts'"));
  assert.doesNotMatch(client, /backend\/src/);
  const { parseExpense } = await import(pathToFileURL(join(target, 'src', 'administration.ts')));
  assert.equal(typeof parseExpense, 'function');
  assert.deepEqual(await readFile(join(target, 'shared', 'expense-observations.ts')),
    await readFile(new URL('../../backend/src/shared/expense-observations.ts', import.meta.url)));
  const config = await readFile(join(target, 'app.config.cjs'), 'utf8');
  assert.match(config, /ar\.edu\.davinci\.sgci\.academico/);
  assert.match(config, /version: '0\.2\.3'/);
  assert.match(config, /versionCode: 5/);
  assert.doesNotMatch(config, /local-demo-tls/);
});
