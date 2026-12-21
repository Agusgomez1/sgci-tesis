// Dedicated synthetic P4 installation. Runs against its own stopped cluster only.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { open, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { operate, latestDaily } from './backup.mjs';

const [command, root]=process.argv.slice(2);
assert.ok(['run','status'].includes(command));
const data=join(root,'data'), vault=join(root,'daily');
assert.equal(process.env.PGDATABASE,'sgci_defensa_p4_test');
assert.equal(process.env.PGHOST,'127.0.0.1');
assert.equal(process.env.PGUSER,'sgci_p4_reader');
const ctl=join(process.env.SGCI_PG_BIN,'pg_ctl.exe');
const options={windowsHide:true,stdio:'ignore'};

async function run() {
  const lock=await open(join(root,'job.lock'),'wx');
  let started=false;
  try {
    const before=await latestDaily(vault);
    assert.equal(spawnSync(ctl,['-D',data,'status'],options).status,3,'El clúster debe estar detenido');
    execFileSync(ctl,['-D',data,'-l',join(root,'postgres.log'),'-w','-t','30','start'],options);
    started=true;
    const client=new pg.Client();
    await client.connect();
    try {
      const {rows}=await client.query('SHOW data_directory');
      assert.equal(await realpath(rows[0].data_directory),await realpath(data));
    } finally {await client.end();}
    const copy=await operate('daily',vault);
    const after=await latestDaily(vault);
    assert.ok(after.fresh && after.name===copy.name);
    const evidence={snapshot:after.snapshot,verifiedAt:new Date().toISOString(),name:after.name,
      previousSnapshot:before.snapshot,previousAgeMs:before.ageMs??null,backupMs:copy.ms};
    const receipt=join(root,'evidence',after.name+'.json');
    try {await writeFile(receipt,JSON.stringify(evidence),{flag:'wx',mode:0o600,flush:true});}
    catch(error) {
      if(error.code!=='EEXIST') throw error;
      assert.equal(JSON.parse(await readFile(receipt,'utf8')).snapshot,after.snapshot);
    }
    return after;
  } finally {
    try {if(started) execFileSync(ctl,['-D',data,'-m','smart','-w','-t','30','stop'],options);}
    finally {await lock.close();await unlink(join(root,'job.lock'));}
  }
}
try {
  const result=command==='run'?await run():await latestDaily(vault);
  console.log(JSON.stringify(result));
  if(!result.fresh) process.exitCode=2;
} catch {
  console.error('P4 incompleto: revisar estado del clúster aislado, edad, permisos e integridad.');
  process.exitCode=1;
}
