import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { chromium } from '../../web/node_modules/@playwright/test/index.mjs';
import { createCertificates } from './certificates.mjs';
import { privateDirectory } from './private-directory.mjs';

const [pkiArg, newDirectory, chromeProfile, edgeProfile] = process.argv.slice(2);
const pki = resolve(pkiArg); const directory = resolve(newDirectory);
await privateDirectory(directory);
await createCertificates(join(directory, 'untrusted'));
await writeFile(join(directory, 'name.cnf'), '[server]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n');
const run = args => execFileSync(process.env.SGCI_OPENSSL_BIN ?? 'openssl', args, { windowsHide: true, stdio: 'pipe' });
run(['x509','-req','-in',join(pki,'server.csr'),'-CA',join(pki,'ca.crt'),'-CAkey',join(pki,'ca.key'),
  '-set_serial','0x'+randomBytes(16).toString('hex'),'-days','7','-extfile',join(directory,'name.cnf'),'-extensions','server','-out',join(directory,'wrong-name.crt')]);
const cases = [
  { name: 'untrusted', cert: join(directory,'untrusted/server.crt'), key: join(directory,'untrusted/server.key'), host: 'localhost', error: /ERR_CERT_AUTHORITY_INVALID/ },
  { name: 'wrong-name', cert: join(directory,'wrong-name.crt'), key: join(pki,'server.key'), host: '127.0.0.1', error: /ERR_CERT_COMMON_NAME_INVALID/ },
];
await writeFile(join(directory,'fixtures.json'),JSON.stringify(cases.map(({name,cert,key}) => ({name,cert,key}))));
for (const scenario of cases) {
  let requests = 0;
  const server = createServer({ cert: await readFile(scenario.cert), key: await readFile(scenario.key), minVersion: 'TLSv1.2' }, (_req,res) => {
    requests++; res.end('TLS fixture');
  });
  server.listen(3444,'127.0.0.1'); await once(server,'listening');
  try {
    for (const [channel,profile] of [['chrome',chromeProfile],['msedge',edgeProfile]]) {
      const context = await chromium.launchPersistentContext(resolve(profile), { channel, headless: true, chromiumSandbox: true });
      try { const page = await context.newPage(); await assert.rejects(page.goto(`https://${scenario.host}:3444`), scenario.error); }
      finally { await context.close(); }
    }
    assert.equal(requests,0);
    console.log(`Chrome/Edge: ${scenario.name} rechazado, cero solicitudes HTTP.`);
  } finally { await new Promise(resolve => server.close(resolve)); }
}
