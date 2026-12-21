import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { execFileSync } from 'node:child_process';
import { exercise } from './load.mjs';
import { messages } from './messages.mjs';
import { createDatabasePool } from '../../src/db/pool.ts';
import { readDatabaseConfig } from '../../src/db/config.ts';
import { prepare } from './corpus.mjs';

const [profile, output, revision] = process.argv.slice(2);
assert.ok(['base','ampliada'].includes(profile) && output);
const users = profile === 'base' ? 2 : 5;
const products = profile === 'base' ? 1000 : 2000;
const counts = { products, sales: products*10, expenses: products };
const config = readDatabaseConfig(process.env);
assert.equal(process.env.NODE_ENV,'test');
assert.equal(config.host,'127.0.0.1');
assert.match(config.database, new RegExp('^sgci_cp18_'+profile+'_[a-z0-9_]*test$'));
const owner = createDatabasePool(config);
const origin='http://127.0.0.1:3194';
const password = randomBytes(24).toString('hex');
const distributed = output === '--serve';
let wire;
let reference;
if (distributed) {
  // The test VM contains BOTH services; its fixed host allocation is checked by the operator.
  assert.equal(process.platform,'linux');
  assert.equal(cpus().length,2); assert.equal(availableParallelism(),2);
  const [peer,,local]=String(process.env.SSH_CONNECTION ?? '').split(' ');
  assert.ok(peer && local && peer!==local && !peer.startsWith('127.') && peer!=='::1','Se requiere SSH desde otro equipo de la LAN');
  assert.ok(totalmem() >= 3.5 * 2**30 && totalmem() <= 4 * 2**30, 'Memoria visible incompatible con la VM de 4096 MiB');
  const head = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  assert.equal(head,revision);
  assert.equal(execFileSync('git',['status','--porcelain','--','backend'],{encoding:'utf8'}).trim(),'');
  assert.equal(process.version,'v24.16.0');
  reference={commit:head,serverNode:process.version,guestCpu:availableParallelism(),guestRamBytes:totalmem(),transport:'ssh-lan'};
  assert.ok(!process.stdin.isTTY && !process.stdout.isTTY, 'Usar el generador desde la segunda computadora');
  wire=messages(process.stdin,process.stdout);
  await wire.next('generator');
}
const serverMetrics = new Map();
let server;
const dbStats = async () => (await owner.query(`SELECT blks_read::float8, blks_hit::float8, temp_bytes::float8, deadlocks::float8
  FROM pg_stat_database WHERE datname=current_database()`)).rows[0];

try {
  await prepare(owner,users,products,counts.sales,counts.expenses,password,process.env.SGCI_TEST_APP_USER);
  const today=(await owner.query("SELECT (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date d")).rows[0].d;
  const period='from='+today+'&through='+today;
  const env={ NODE_ENV:'test',PGHOST:config.host,PGPORT:String(config.port),PGDATABASE:config.database,
    PGUSER:process.env.SGCI_TEST_APP_USER,PGPASSWORD:process.env.SGCI_TEST_APP_PASSWORD,
    PGSSLMODE:'disable',HOST:'127.0.0.1',PORT:'3194',AUTH_WEB_ORIGIN:origin };
  for(const key of ['SystemRoot','PATH','TEMP','TMP']) if(process.env[key]) env[key]=process.env[key];
  server=fork(new URL('../../src/server.ts',import.meta.url),[],{env,execArgv:['--import',new URL('./sample-process.mjs',import.meta.url).href],silent:true});
  server.on('message',m=>serverMetrics.set(m.id,m));
  server.stderr.resume();
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('API no disponible');})]);
  server.stdout.resume();
  assert.equal((await fetch(origin+'/api/ready')).status,200);
  const setup={profile,users,counts,period,password,origin};
  let before;
  async function begin() { serverMetrics.clear(); before=await dbStats(); }
  async function end() {
    await pause(1100);
    const after=await dbStats();
    return {metrics:[...serverMetrics],postgres:Object.fromEntries(Object.keys(before).map(k=>[k,after[k]-before[k]]))};
  }
  if (wire) {
    await wire.send({kind:'setup',setup,reference});
    await wire.next('begin');
    await begin();
    await wire.send({kind:'measuring'});
    await wire.next('end');
    await wire.send({kind:'complete',...await end()});
  } else {
    await exercise(setup,begin,end,output);
  }
} finally {
  wire?.close();
  if(server && server.exitCode===null && server.signalCode===null) { const ended=once(server,'exit');server.kill();await ended; }
  await owner.end();
}
