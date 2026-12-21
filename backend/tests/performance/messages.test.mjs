import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { messages } from './messages.mjs';
import { exercise } from './load.mjs';

test('CP-18 coordina las ventanas en dos extremos y transfiere la métrica del mismo request',async()=>{
  assert.equal(typeof exercise,'function');
  const a=new PassThrough(), b=new PassThrough();
  const vm=messages(a,b), generator=messages(b,a);
  try {
    await generator.send({kind:'begin'}); await vm.next('begin');
    await vm.send({kind:'measuring'}); await generator.next('measuring');
    await generator.send({kind:'end'}); await vm.next('end');
    await vm.send({kind:'complete',metrics:[['request',{cpuUs:42,rss:1024}]],postgres:{temp_bytes:0}});
    assert.deepEqual((await generator.next('complete')).metrics,[['request',{cpuUs:42,rss:1024}]]);
    await vm.send({kind:'wrong'}); await assert.rejects(generator.next('complete'),/inesperada/);
    a.end(); await assert.rejects(vm.next('end'),/desconectó/);
  } finally {vm.close();generator.close();}
});