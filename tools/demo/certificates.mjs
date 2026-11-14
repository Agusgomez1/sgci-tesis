import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { privateDirectory } from './private-directory.mjs';

// Creates new, private local material. Never reuses a public/shared private key.
// Trust installation is deliberately a separate, explicit operation.
export async function createCertificates(directory, openssl = process.env.SGCI_OPENSSL_BIN ?? 'openssl') {
  const root = resolve(directory);
  await privateDirectory(root);
  const write = (name, text) => writeFile(join(root, name), text, { flag: 'wx', mode: 0o600 });
  const run = args => execFileSync(openssl, args, { cwd: root, windowsHide: true, stdio: 'pipe' });
  await write('ca.cnf', `[req]
distinguished_name=dn
x509_extensions=ca
prompt=no
[dn]
CN=SGCI local demo CA
[ca]
basicConstraints=critical,CA:true,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid:always
nameConstraints=critical,permitted;DNS:localhost,permitted;IP:127.0.0.1/255.255.255.255,permitted;IP:10.0.2.2/255.255.255.255
`);
  await write('server.cnf', `[req]
distinguished_name=dn
prompt=no
[dn]
CN=localhost
[server]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,IP:127.0.0.1,IP:10.0.2.2
`);
  try {
    run(['req', '-x509', '-newkey', 'rsa:3072', '-noenc', '-days', '30', '-config', 'ca.cnf', '-keyout', 'ca.key', '-out', 'ca.crt']);
    for (const name of ['server', 'database']) {
      run(['req', '-new', '-newkey', 'rsa:3072', '-noenc', '-config', 'server.cnf', '-keyout', name + '.key', '-out', name + '.csr']);
      run(['x509', '-req', '-in', name + '.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-set_serial', '0x' + randomBytes(16).toString('hex'),
        '-days', '14', '-extfile', 'server.cnf', '-extensions', 'server', '-out', name + '.crt']);
      run(['verify', '-CAfile', 'ca.crt', '-purpose', 'sslserver', '-verify_hostname', 'localhost', name + '.crt']);
    }
  } catch { throw new Error('No se pudieron generar o verificar los certificados locales. Revisar OpenSSL y el directorio privado.'); }
  const ca = new X509Certificate(await readFile(join(root, 'ca.crt')));
  return { directory: root, caSha256: ca.fingerprint256, caValidUntil: ca.validTo };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Indicar un directorio nuevo para los certificados.');
    console.log(JSON.stringify(await createCertificates(process.argv[2])));
  } catch { console.error('Preparación de certificados fallida; no se reemplazan directorios existentes.'); process.exitCode = 1; }
}
