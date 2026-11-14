import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';

// Deliberate certificate faults, isolated loopback only. Never an application server.
assert.equal(process.env.SGCI_DEMO_TLS_FAULT, 'yes');
const [directory, mode] = process.argv.slice(2);
const fixtures = JSON.parse(await readFile(join(directory,'fixtures.json'),'utf8'));
const fixture = fixtures.find(item => item.name === mode); assert.ok(fixture);
let requests = 0;
const report = () => writeFile(join(directory,`${mode}-requests.json`),JSON.stringify({ requests }));
await report();
createServer({ cert: await readFile(fixture.cert), key: await readFile(fixture.key), minVersion: 'TLSv1.2' }, (_req,res) => {
  requests++; void report(); res.end('TLS fixture');
}).listen(3443,'127.0.0.1',() => console.log('Fixture TLS local iniciada.'));
