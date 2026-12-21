import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { DatabaseError } from 'pg';
import { createApp } from '../src/app.ts';
import { createRoutes } from '../src/http/routes.ts';

test('readiness shares a probe; HTTP diagnostics use route templates and a server-generated ID', async t => {
  let calls = 0;
  let rejectProbe!: () => void;
  const routes = createRoutes(() => {
    calls++;
    return new Promise((_resolve,reject) => { rejectProbe = () => reject(Error('private-marker')); });
  });
  routes.post('/fixture/:id', () => { throw new DatabaseError('private-marker',0,'error'); });
  const messages: string[] = [];
  t.mock.method(console,'info',(line: string) => messages.push(line));
  const server = createApp(routes,() => {},undefined,undefined,true).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise<void>(resolve => server.close(()=>resolve())));
  const base = 'http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api';
  const health = await fetch(base+'/health');
  assert.equal(health.status,200);
  assert.equal(calls,0);
  const results = [fetch(base+'/ready'),fetch(base+'/ready')];
  await t.waitFor(() => assert.ok(rejectProbe));
  rejectProbe();
  for (const r of await Promise.all(results)) {
    assert.equal(r.status,503);
    assert.deepEqual(await r.json(),{database:'unavailable'});
  }
  assert.equal(calls,1);
  const failed = await fetch(base+'/fixture/private-marker?q=private-marker',{method:'POST',
    headers:{'X-Request-Id':'private-marker',Cookie:'private-marker',Authorization:'private-marker','Content-Type':'application/json'},
    body:'{"value":"private-marker"}'});
  assert.equal(failed.status,500);
  const id = failed.headers.get('x-request-id');
  assert.equal((await failed.json()).error.requestId,id);
  assert.doesNotMatch(messages.join(''),/private-marker/);
  const event = messages.map(s=>JSON.parse(s)).find(x=>x.requestId===id);
  assert.equal(event.route,'/fixture/:id');
  assert.equal(event.result,'PERSISTENCE_ERROR');
  assert.equal(event.status,500);
  assert.ok(event.durationMs>=0);
});
