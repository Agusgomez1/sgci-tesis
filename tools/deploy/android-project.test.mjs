import assert from 'node:assert/strict';
import test from 'node:test';
import { remoteApi } from './android-project.mjs';

test('APK remoto exige HTTPS público exacto y excluye la demo local', () => {
  assert.equal(remoteApi({ EXPO_PUBLIC_API_URL: 'https://sgci.onrender.com/api' }), 'https://sgci.onrender.com/api');
  for (const value of [undefined, '', 'http://sgci.onrender.com/api', 'https://127.0.0.1/api',
    'https://10.0.2.2/api', 'https://localhost/api', 'https://localhost./api', 'https://sgci.local/api',
    'https://[::1]/api', 'https://[::ffff:192.0.2.1]/api',
    'https://u:p@sgci.onrender.com/api', 'https://sgci.onrender.com/api?secret=a',
    'https://sgci.onrender.com/api#x', 'https://sgci.onrender.com/api/', 'https://sgci.onrender.com/other']) {
    assert.throws(() => remoteApi({ EXPO_PUBLIC_API_URL: value }));
  }
  assert.throws(() => remoteApi({ EXPO_PUBLIC_API_URL: 'https://sgci.onrender.com/api', SGCI_DEMO_CA_FILE: '/private/ca.crt' }));
});
