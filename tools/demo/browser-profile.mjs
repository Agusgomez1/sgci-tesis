import assert from 'node:assert/strict';
import { X509Certificate, createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '../../web/node_modules/@playwright/test/index.mjs';
import { privateDirectory } from './private-directory.mjs';

// Chromium's per-profile CA store, never the Windows or regular browser store.
// Fail closed if the browser changes its schema. Only new .local profiles allowed.
// Schema: chromium/components/server_certificate_database/server_certificate_database.{cc,proto}
const [channel, destination, caFile, action] = process.argv.slice(2);
const origin = process.env.SGCI_DEMO_ORIGIN ?? 'https://localhost:3443';
const parsedOrigin = new URL(origin);
assert.ok(parsedOrigin.protocol === 'https:' && parsedOrigin.hostname === 'localhost' && parsedOrigin.origin === origin);
assert.ok(['chrome', 'msedge'].includes(channel));
assert.ok(action === undefined || action === '--remove');
const profile = resolve(destination); const inside = relative(resolve('.local'), profile);
assert.ok(inside && !inside.startsWith('..') && !isAbsolute(inside));
const cert = new X509Certificate(await readFile(caFile));
assert.ok(cert.ca);
const fingerprint = createHash('sha256').update(cert.raw).digest('hex');
if (action === '--remove') {
  const marker = JSON.parse(await readFile(join(profile, 'sgci-demo-profile.json'), 'utf8'));
  assert.equal(marker.channel, channel); assert.equal(marker.fingerprint, fingerprint);
  assert.equal(marker.origin ?? 'https://localhost:3443', origin);
  const db = new DatabaseSync(join(profile, 'Default/ServerCertificate'));
  try { assert.equal(db.prepare('DELETE FROM certificates WHERE sha256hash_hex=?').run(fingerprint).changes, 1); }
  finally { db.close(); }
  const context = await chromium.launchPersistentContext(profile, { channel, headless: true, chromiumSandbox: true });
  try { const page = await context.newPage(); await assert.rejects(page.goto(origin), /ERR_CERT_AUTHORITY_INVALID/); }
  finally { await context.close(); }
  console.log('CA retirada del perfil aislado; HTTPS vuelve a rechazarla. Windows no fue modificado.');
  process.exit(0);
}
assert.ok(Date.parse(cert.validFrom) <= Date.now() && Date.parse(cert.validTo) > Date.now());
await privateDirectory(profile);
const context = await chromium.launchPersistentContext(profile, { channel, headless: true, chromiumSandbox: true });
try {
  const page = await context.newPage();
  await assert.rejects(page.goto(origin), /ERR_CERT_AUTHORITY_INVALID/);
} finally { await context.close(); }
const db = new DatabaseSync(join(profile, 'Default/ServerCertificate'), { open: true });
try {
  assert.equal(Number(db.prepare("SELECT value FROM meta WHERE key='version'").get().value), 1);
  assert.deepEqual(db.prepare('PRAGMA table_info(certificates)').all().map(row => row.name), ['sha256hash_hex','der_cert','trust_settings']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM certificates').get().n, 0);
  // CertificateMetadata.trust.trust_type = TRUSTED; add explicit local name constraints.
  const dns = Buffer.from('localhost');
  const cidr = ip => Buffer.from([0x1a, 8, 0x0a, 4, ...ip, 0x10, 32]);
  const constraints = Buffer.concat([Buffer.from([0x0a,dns.length]), dns, cidr([127,0,0,1]), cidr([10,0,2,2])]);
  const metadata = Buffer.concat([Buffer.from([0x0a,2,0x08,3,0x12,constraints.length]), constraints]);
  db.prepare('INSERT INTO certificates VALUES (?,?,?)').run(fingerprint, cert.raw, metadata);
  await writeFile(join(profile, 'sgci-demo-profile.json'), JSON.stringify({ channel, fingerprint, origin, scope: ['localhost','127.0.0.1','10.0.2.2'] }), { flag: 'wx' });
} finally { db.close(); }
const trusted = await chromium.launchPersistentContext(profile, { channel, headless: true, chromiumSandbox: true });
try {
  const page = await trusted.newPage(); const response = await page.goto(origin);
  assert.equal(response.status(), 200);
  assert.equal(await page.evaluate(() => window.isSecureContext), true);
  console.log(JSON.stringify({ browser: trusted.browser().version(), caSha256: cert.fingerprint256, profile, https: 'validated' }));
} finally { await trusted.close(); }
