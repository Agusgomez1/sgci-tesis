// Run on the OTHER physical computer. Only OpenSSH, Git and Node are required here.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { lstat } from 'node:fs/promises';
import { exercise } from './load.mjs';
import { messages } from './messages.mjs';

const [alias,profile,output]=process.argv.slice(2);
assert.ok(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(alias ?? '') && ['base','ampliada'].includes(profile) && output);
assert.equal(process.version,'v24.16.0');
await lstat(output).then(()=>{throw Error('El informe ya existe.');},e=>{if(e.code!=='ENOENT')throw e;});
const revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.match(revision,/^[a-f0-9]{40}$/);
assert.equal(execFileSync('git',['status','--porcelain','--','backend/tests/performance'],{encoding:'utf8'}).trim(),'');
const remote='cd "$HOME/sgci-cp18" && exec node --env-file="$HOME/.sgci-cp18-'+profile+
  '.env" backend/tests/performance/cp18.mjs '+profile+' --serve '+revision;
const ssh=spawn('ssh',['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ExitOnForwardFailure=yes',
  '-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3','-L','127.0.0.1:3194:127.0.0.1:3194',alias,remote],
  {stdio:['pipe','pipe','inherit'],windowsHide:true});
const closed=once(ssh,'close');
const wire=messages(ssh.stdout,ssh.stdin);
try {
  await wire.send({kind:'generator'});
  const {setup,reference}=await wire.next('setup');
  assert.equal(setup.origin,'http://127.0.0.1:3194'); assert.equal(setup.profile,profile);
  assert.equal(reference.commit,revision);
  await exercise(setup,async()=>{await wire.send({kind:'begin'}); await wire.next('measuring');},
    async()=>{await wire.send({kind:'end'}); return wire.next('complete');},output,reference);
  ssh.stdin.end(); assert.equal((await closed)[0],0);
} finally {
  wire.close(); ssh.stdin.end(); if(ssh.exitCode===null && ssh.signalCode===null) ssh.kill();
}
