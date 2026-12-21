// Operator-run exercise. Creates new databases only; all payment evidence is synthetic.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { appendFile, readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { inventory, operate } from './backup.mjs';
import { applyMigrations } from '../src/db/migrations.ts';
import { createInitialAdministrator, AuthService } from '../src/auth/service.ts';
import { readAuthConfig } from '../src/auth/config.ts';
import { SaleService } from '../src/sales/service.ts';
import { ExternalPaymentService } from '../src/sales/external.ts';
import { PaymentCommands } from '../src/payments/commands.ts';
import { OrdersProvider } from '../src/payments/orders-provider.ts';
import { openLocalPaymentScope } from '../src/payments/local-scope.ts';
import { grantLocalPayments } from '../tests/fixtures/local-payments.ts';
import { response } from '../tests/fixtures/orders.ts';
import { createSessionApi as mobileClient } from '../../mobile/src/api.ts';
import { createSessionApi as webClient } from '../../web/src/api/session.ts';

process.umask(0o077);
const e = process.env;
assert.equal(e.NODE_ENV,'test'); assert.equal(e.PGHOST,'127.0.0.1'); assert.equal(e.SGCI_TEST_ALLOW_RESET,'yes');
const role = e.SGCI_TEST_APP_USER;
assert.match(role,/^sgci_[a-z0-9_]+$/);
const id = randomUUID().replaceAll('-','');
const root = join(process.argv[2], 'recovery-' + id);
const db = 'sgci_rnf_'+id+'_test';
const admin = new pg.Pool({database:'postgres'});
const owner = new pg.Pool({database:db});
const runtime = {database:db,user:role,password:e.SGCI_TEST_APP_PASSWORD};
let app = new pg.Pool(runtime);
let child;
const childEnv = (database, operator = false) => ({
  ...Object.fromEntries(['SystemRoot','WINDIR','PATH','TEMP','TMP'].filter(k => e[k]).map(k=>[k,e[k]])),
  NODE_ENV:'test',HOST:'127.0.0.1',PORT:port,PGHOST:'127.0.0.1',PGPORT:e.PGPORT,PGDATABASE:database,
  PGUSER:operator ? e.PGUSER : role, PGPASSWORD:operator ? e.PGPASSWORD : runtime.password,PGSSLMODE:'disable',AUTH_WEB_ORIGIN:origin
});
const start = (database,operator) => spawn(process.execPath,[fileURLToPath(new URL('../src/server.ts',import.meta.url))],
  {env:childEnv(database,operator),stdio:['ignore','pipe','pipe'],windowsHide:true});
const stop = async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = once(child,'close'); child.kill('SIGKILL'); await done;
  }
};
const listener=createServer().listen(0,'127.0.0.1'); await once(listener,'listening');
const port=String(listener.address().port); await new Promise(resolve=>listener.close(resolve));
const origin='http://127.0.0.1:'+port, api=origin+'/api';
async function boot() {
  child=start(db,false);
  const until=Date.now()+15000;
  while (Date.now()<until && child.exitCode === null) {
    if (await fetch(api+'/ready',{signal:AbortSignal.timeout(500)}).then(r=>r.status===200,()=>false)) {
      assert.equal((await fetch(api+'/health')).status,200); return;
    }
    await delay(50);
  }
  throw Error('El proceso de ensayo no quedó disponible.');
}
const state = async (pool, sale, product) => (await pool.query(`SELECT s.state sale,p.state payment,
  (SELECT stock FROM sgci.products WHERE id=$2) stock,
  (SELECT count(*)::int FROM sgci.stock_movements WHERE sale_id=s.id) movements,
  (SELECT count(*)::int FROM sgci.external_orders WHERE payment_id=p.id) orders
  FROM sgci.sales s JOIN sgci.payments p ON p.sale_id=s.id WHERE s.id=$1`,[sale,product])).rows;
const pending=[{sale:'PENDIENTE',payment:'PENDIENTE',stock:2,movements:0,orders:1}];
const confirmed=[{sale:'CONFIRMADA',payment:'APROBADO',stock:1,movements:1,orders:1}];
try {
  await admin.query('CREATE DATABASE '+db+' TEMPLATE template0');
  e.PGDATABASE=db;
  await applyMigrations(owner);
  await owner.query((await readFile(new URL('../permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"','"'+role+'"'));
  await grantLocalPayments(owner,role);
  const username='admin.drill', password=randomUUID();
  await createInitialAdministrator(owner,username,'Administrador sintético',password);
  await boot();
  let cookie;
  const web=webClient(api,{fetcher:async (url,options)=>{
    const headers=new Headers(options.headers);
    headers.set('Origin',origin); if (cookie) headers.set('Cookie',cookie);
    const res=await fetch(url,{...options,headers});
    if(res.headers.has('set-cookie')) cookie=res.headers.get('set-cookie').split(';')[0];
    return res;
  }});
  const mobile=mobileClient(api);
  const signal=new AbortController().signal;
  const login=await web.login(username,password,signal);
  const mobileLogin=await mobile.login(username,password);
  assert.equal(login.kind,'authenticated'); assert.equal(mobileLogin.kind,'session');
  const principal=login.user;
  const product=randomUUID();
  await owner.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES($1,'DRILL','Sintético','',100,0,2)",[product]);
  const sale=await new SaleService(app).create(principal,{id:randomUUID(),items:[{productId:product,quantity:1}]});
  const resource={channel:'QR',environment:'test',accountId:'123',applicationId:'456',resourceId:'DRILL'};
  let scope=await openLocalPaymentScope(app);
  const core=new ExternalPaymentService(app,scope);
  const order=await core.prepare(principal,sale.id,{revisionId:sale.revisionId,accepted:true,instrument:null},resource);
  let reply, posts=0, gets=0;
  const transport={send:async request=>{
    if(request.method==='POST'){assert.equal(request.path,'/v1/orders'); assert.equal(++posts,1);}
    else {assert.equal(request.method,'GET'); assert.equal(request.path,'/v1/orders/'+reply.id); gets++;}
    return {authenticated:true,status:request.method==='POST'?201:200,body:reply};
  }};
  let provider=new OrdersProvider(app,scope,resource,transport,Date.now);
  reply=response(await core.operation(order,provider)); reply.created_date=new Date().toISOString();
  assert.equal((await new PaymentCommands(app,scope).execute(order,'CREATE',provider,principal)).status,'VERIFIED');
  assert.deepEqual(await state(owner,sale.id,product),pending);
  const backup=await operate('prechange',root);
  // The business event and the revocation both happen AFTER the exported snapshot.
  const p=reply.transactions.payments[0];
  reply.status=reply.status_detail=p.status='processed'; p.status_detail='accredited';
  reply.total_paid_amount=p.paid_amount='100.00'; p.payment_method={type:'account_money',id:'account_money'};

  const lock=await owner.connect();
  let started;
  try {
    await lock.query('BEGIN'); await lock.query('LOCK sgci.sales IN ACCESS EXCLUSIVE MODE');
    const inFlight=fetch(api+'/sales/'+sale.id,{headers:{cookie},signal:AbortSignal.timeout(8000)}).then(r=>r.status,()=>0);
    let blocked=false;
    for(let i=0;i<100 && !blocked;i++) {
      blocked=(await lock.query('SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) blocked')).rows[0].blocked;
      if(!blocked) await delay(25);
    }
    assert.ok(blocked);
    started=performance.now(); await stop(); assert.equal(await inFlight,0);
  } finally {await lock.query('ROLLBACK');lock.release();}
  assert.equal((await web.verify(signal)).kind,'offline');
  assert.equal((await mobile.verify(mobileLogin.token)).kind,'unavailable');
  await app.end(); app=new pg.Pool(runtime); scope=await openLocalPaymentScope(app);
  await boot();
  assert.equal((await web.verify(signal)).kind,'authenticated');
  assert.equal((await mobile.verify(mobileLogin.token)).kind,'session');
  for(const headers of [{cookie},{Authorization:'Bearer '+mobileLogin.token}]) {
    const res=await fetch(api+'/sales/'+sale.id,{headers}); assert.equal(res.status,200);
    assert.equal((await res.json()).sale.state,'PENDIENTE');
  }
  const clientRecoveryMs=Math.round(performance.now()-started);
  assert.deepEqual(await state(owner,sale.id,product),pending);
  provider=new OrdersProvider(app,scope,resource,transport,Date.now);
  const recovered=await new PaymentCommands(app,scope).execute(order,'QUERY',provider,principal);
  assert.equal(recovered.status,'VERIFIED');
  assert.deepEqual(await state(owner,sale.id,product),confirmed);
  const qrRecoveryMs=Math.round(performance.now()-started);
  assert.ok(qrRecoveryMs <= 900000);
  assert.equal(posts,1); assert.equal(gets,1);
  assert.equal((await mobile.logout(mobileLogin.token)).kind,'empty');
  assert.equal((await mobile.verify(mobileLogin.token)).status,401);
  const snapshotAgeMs = Date.now() - Date.parse((await operate('verify',root,backup.name)).snapshot);
  assert.ok(snapshotAgeMs >= 0 && snapshotAgeMs <= 86400000);
  const restore=await operate('restore',root,backup.name);
  assert.ok(restore.ms <= 3600000 && clientRecoveryMs <= 900000);
  const copy=new pg.Pool({database:restore.target});
  try {
    assert.deepEqual(await state(copy,sale.id,product),pending);
    assert.deepEqual(await state(owner,sale.id,product),confirmed);
    // Equal rows do not prove equal rules. Change a CHECK only on the disposable copy and roll it back.
    const inspector=await copy.connect();
    try {
      await inspector.query('BEGIN');
      const saved=JSON.parse(await readFile(join(root,backup.name,'manifest.json'),'utf8')).inventory;
      await inspector.query(`ALTER TABLE sgci.expenses DROP CONSTRAINT expenses_concept_check,
        ADD CONSTRAINT expenses_concept_check CHECK (length(btrim(concept)) BETWEEN 1 AND 499 AND concept !~ '[[:cntrl:]]')`);
      const altered=await inventory(inspector);
      assert.deepEqual(altered.tables,saved.tables);
      const rule='expenses.expenses_concept_check';
      assert.notEqual(altered.constraints[rule],saved.constraints[rule]);
    } finally {await inspector.query('ROLLBACK');inspector.release();}
    const auth=new AuthService(copy,readAuthConfig({NODE_ENV:'test',AUTH_WEB_ORIGIN:origin}));
    await assert.rejects(auth.authenticate(mobileLogin.token,'MOBILE',false),{code:'UNAUTHENTICATED'});
    assert.equal((await copy.query("SELECT has_database_privilege($1,current_database(),'CONNECT') allowed",[role])).rows[0].allowed,false);
    await stop();
    child=start(restore.target,true);
    let failure=''; child.stderr.on('data',s=>{failure+=s;});
    const [exit]=await once(child,'close'); assert.equal(exit,1); assert.match(failure,/RESTORE_QUARANTINE/);
  } finally { await copy.end(); }
  console.log(JSON.stringify({clientRecoveryMs,qrRecoveryMs,snapshotAgeMs,backup,restore,syntheticPosts:posts,correlatedGets:gets,
    restoredPending:true,originalConfirmed:true,revokedDenied:true,webMobileClientsReconnected:true}));

  for(let day=1;day<=8;day++) await operate('daily',root,undefined,new Date(Date.UTC(2020,0,day)));
  const entries=await readdir(root);
  assert.deepEqual(entries.filter(n=>n.startsWith('daily-')).sort(),Array.from({length:7},(_,i)=>'daily-2020-01-0'+(i+2)));
  assert.ok(entries.includes(backup.name));
  await operate('daily',root,undefined,new Date(Date.UTC(2020,0,8)));
  // Damage only an expendable synthetic copy. Verify that corruption prevents pruning.
  await appendFile(join(root,'daily-2020-01-08','database.dump'),'synthetic-corruption');
  await assert.rejects(operate('verify',root,'daily-2020-01-08'),/integridad/);
  await assert.rejects(operate('restore',root,'daily-2020-01-08'),/integridad/);
  await assert.rejects(operate('daily',root,undefined,new Date(Date.UTC(2020,0,9))),/integridad/);
  assert.ok((await readdir(root)).includes('daily-2020-01-02'));
  console.log(JSON.stringify({simulatedDays:8,dailyRetained:7,prechangeRetained:true,corruptionBlocked:true}));
} finally {
  await stop();
  await Promise.all([owner.end(),app.end(),admin.end()]);
}
