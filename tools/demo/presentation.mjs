import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { readFile, writeFile, realpath, mkdir, rename, lstat, open, unlink } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { connect } from 'node:net';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { AuthService } from '../../backend/src/auth/service.ts';
import { readAuthConfig } from '../../backend/src/auth/config.ts';
import { CashierService } from '../../backend/src/cashiers/service.ts';
import { ProductService } from '../../backend/src/products/service.ts';
import { StockService } from '../../backend/src/stock/service.ts';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const tables = ['schema_migrations','users','sessions','login_limits','products','stock_adjustments','stock_movements','sales','sale_revisions','sale_lines','payments','refunds','expenses'];
export const products = Object.freeze([
  { code:'CAF250', name:'Café molido 250 g', barcode:'000001', price:'2500.00', minimumStock:8, stock:10, active:true },
  { code:'AGUA500', name:'Agua mineral 500 ml', barcode:'000002', price:'1200.00', minimumStock:2, stock:6, active:true },
  { code:'CHOC100', name:'Chocolate 100 g', barcode:'000003', price:'900.00', minimumStock:2, stock:0, active:true },
  { code:'JUGO1L', name:'Jugo naranja 1 L', barcode:'000004', price:'1800.00', minimumStock:2, stock:3, active:false },
]);
const samePath = (a,b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
export async function readManifest(directory) {
  const root = resolve(directory); const inside = relative(resolve(repository,'.local'),root);
  assert.ok(inside && !inside.startsWith('..') && !isAbsolute(inside));
  for(let path=root; !samePath(path,repository); path=dirname(path)) assert.equal((await lstat(path)).isSymbolicLink(),false);
  assert.ok(samePath(await realpath(root),root));
  const installation = JSON.parse(await readFile(join(root,'installation.json'),'utf8'));
  assert.equal(installation.version,1); assert.ok(samePath(installation.repository,repository)); assert.ok(samePath(installation.directory,root));
  for(const port of [installation.apiPort,installation.databasePort]) assert.ok(Number.isInteger(port) && port>=1024 && port<=65535);
  assert.notEqual(installation.apiPort,installation.databasePort);
  for(const path of [installation.nodeExecutable,installation.postgresBin]) assert.ok(typeof path==='string' && isAbsolute(path));
  return {root,installation};
}
export async function readInstallation(directory) {
  const {root,installation}=await readManifest(directory);
  const env = parseEnv(await readFile(join(root,'config/backend.env'),'utf8'));
  assert.equal(env.NODE_ENV,'production'); assert.equal(env.PGHOST,'localhost'); assert.equal(env.PGUSER,'sgci_demo_app'); assert.equal(env.PGSSLMODE,'verify-full');
  assert.equal(env.HOST,'127.0.0.1'); assert.equal(env.AUTH_WEB_ORIGIN,`https://localhost:${installation.apiPort}`);
  assert.equal(env.PORT,String(installation.apiPort)); assert.equal(env.PGPORT,String(installation.databasePort));
  assert.match(env.PGDATABASE,/^(sgci_demo|demo_run_[a-f0-9]{24})$/);
  for(const [key,path] of [['HTTPS_CERT_FILE','pki/server.crt'],['HTTPS_KEY_FILE','pki/server.key']]) assert.ok(samePath(env[key],join(root,path)));
  assert.ok(samePath(env.WEB_DIST_DIR,join(repository,'web/dist')));
  const ca=await readFile(join(root,'pki/ca.crt'));
  return { root, installation, env, ca };
}
async function poolFor(context,database='postgres',app=false) {
  const config=readDatabaseConfig(context.env);
  const password=app ? config.password : (await readFile(join(context.root,'bootstrap-password.txt'),'utf8')).trim();
  const pool=createDatabasePool({...config,database,user:app?config.user:'sgci_demo_bootstrap',password,ssl:{rejectUnauthorized:true,ca:context.ca}});
  if(!app) {
    try {assert.ok(samePath((await pool.query("SELECT current_setting('data_directory') AS path")).rows[0].path,join(context.root,'pgdata')));}
    catch(error){await pool.end();throw error;}
  }
  return pool;
}
async function apiStopped(context) {
  const listening=await new Promise((resolve,reject)=>{
    const socket=connect({host:'127.0.0.1',port:context.installation.apiPort});
    socket.once('connect',()=>{socket.destroy();resolve(true);});
    socket.once('error',error=>error.code==='ECONNREFUSED'?resolve(false):reject(error));
    socket.setTimeout(2000,()=>{socket.destroy();reject(new Error('No se confirmó el estado API'));});
  });
  assert.equal(listening,false);
}
export async function snapshot(pool) {
  const state={};
  for(const table of tables){
    const rows=(await pool.query(`SELECT to_jsonb(t) AS value FROM sgci.${table} t ORDER BY to_jsonb(t)::text`)).rows;
    state[table]={count:rows.length,hash:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
  }
  return state;
}
async function seed(context) {
  await apiStopped(context); assert.equal(context.env.PGDATABASE,'sgci_demo');
  const bootstrap=await poolFor(context,'sgci_demo');
  try {
    const initial=await snapshot(bootstrap);
    assert.equal(initial.users.count,1);
    for(const table of tables.filter(x=>!['users','schema_migrations'].includes(x))) assert.equal(initial[table].count,0);
  } finally {await bootstrap.end();}
  // wx is a one-shot guard, including interrupted/partially prepared installations.
  await writeFile(join(context.root,'presentation-started.json'),JSON.stringify({at:new Date().toISOString()}),{flag:'wx',mode:0o600});
  const password=randomBytes(18).toString('hex');
  await writeFile(join(context.root,'config/cashier.env'),`SGCI_CASHIER_USERNAME=caja.demo\nSGCI_CASHIER_PASSWORD=${password}\n`,{flag:'wx',mode:0o600});
  const admin=parseEnv(await readFile(join(context.root,'config/administrator.env'),'utf8'));
  const pool=await poolFor(context,'sgci_demo',true);const auth=new AuthService(pool,readAuthConfig(context.env));let login;
  try {
    login=await auth.login(admin.SGCI_ADMIN_USERNAME,admin.SGCI_ADMIN_PASSWORD,'127.0.0.1','WEB');
    assert.equal(login.principal.role,'ADMINISTRADOR');
    await new CashierService(pool).create({username:'caja.demo',displayName:'Camila Demo',password});
    const catalog=new ProductService(pool);const stock=new StockService(pool);const created=[];
    for(const {stock:count,active,...product} of products){
      const row=await catalog.create(login.principal,{...product,description:'Producto ficticio para presentación académica'});
      if(count){const review=await stock.review(login.principal,row.id,{count,reason:'Carga inicial ficticia de demostración'});await stock.confirm(login.principal,review.id,{confirmed:true});}
      if(!active)await catalog.setActive(login.principal,row.id,{active:false});
      created.push({id:row.id,...product,stock:count,active});
    }
    await writeFile(join(context.root,'config/presentation.json'),JSON.stringify({products:created},null,2),{flag:'wx',mode:0o600});
  }finally{try{if(login)await auth.authenticate(login.token,'WEB',true);}finally{await pool.end();}}
  const baseline=await poolFor(context,'sgci_demo');
  try {await writeFile(join(context.root,'config/baseline.json'),JSON.stringify(await snapshot(baseline),null,2),{flag:'wx',mode:0o600});}
  finally{await baseline.end();}
  console.log('Semilla propia preparada: admin.demo, caja.demo, cuatro productos y tres conteos; sin ventas ni gastos. Contraseñas solo en config/administrator.env y config/cashier.env.');
}
async function newRun(context) {
  await apiStopped(context);
  const template=await poolFor(context,'sgci_demo');
  try {
    assert.deepEqual(await snapshot(template),JSON.parse(await readFile(join(context.root,'config/baseline.json'),'utf8')));
    assert.equal((await template.query('SELECT count(*) AS n FROM sgci.sessions WHERE revoked_at IS NULL')).rows[0].n,'0');
  }
  finally {await template.end();}
  const pool=await poolFor(context); const database='demo_run_'+randomBytes(12).toString('hex');
  try {
    assert.equal((await pool.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname='sgci_demo'")).rows[0].n,'0');
    await pool.query(`CREATE DATABASE "${database}" WITH TEMPLATE sgci_demo OWNER sgci_demo_owner`);
    await pool.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
    await pool.query(`GRANT CONNECT ON DATABASE "${database}" TO sgci_demo_app`);
    const config=join(context.root,'config/backend.env');const previous=await readFile(config,'utf8');
    const updated=previous.replace(/^PGDATABASE=.*$/m,'PGDATABASE='+database);assert.equal(parseEnv(updated).PGDATABASE,database);
    const runs=join(context.root,'runs');await mkdir(runs,{recursive:true});
    await writeFile(join(runs,database+'-previous.env'),previous,{flag:'wx',mode:0o600});
    await writeFile(join(runs,database+'.json'),JSON.stringify({database,createdAt:new Date().toISOString(),previous:context.env.PGDATABASE}),{flag:'wx',mode:0o600});
    await writeFile(config+'.next',updated,{flag:'wx',mode:0o600});await rename(config+'.next',config);
    console.log('Ensayo nuevo preparado; semilla y ensayos anteriores conservados.');
  }finally{await pool.end();}
}
export async function run(action,directory,lockToken) {
  if(action==='manifest'){console.log(JSON.stringify((await readManifest(directory)).installation));return;}
  const context=await readInstallation(directory);
  if(action==='settings') {
    console.log(JSON.stringify({...context.installation,database:context.env.PGDATABASE}));return;
  }
  if(action==='new-run-locked') {
    const lock=JSON.parse(await readFile(join(context.root,'operation.lock'),'utf8'));
    assert.equal(lock.pid,process.ppid);assert.equal(lock.token,lockToken);assert.match(lockToken,/^[a-f0-9]{32}$/);
    return newRun(await readInstallation(directory));
  }
  if(['seed','new-run'].includes(action)) {
    const path=join(context.root,'operation.lock');const lock=await open(path,'wx',0o600);
    await lock.writeFile(JSON.stringify({pid:process.pid,token:randomBytes(16).toString('hex')}));
    try{const current=await readInstallation(directory);return await (action==='seed'?seed(current):newRun(current));}
    finally{await lock.close();await unlink(path);}
  }
  if(action==='check') {
    assert.notEqual(context.env.PGDATABASE,'sgci_demo');const pool=await poolFor(context,context.env.PGDATABASE);
    try {assert.deepEqual(await snapshot(pool),JSON.parse(await readFile(join(context.root,'config/baseline.json'),'utf8')));}
    finally {await pool.end();}
    console.log('El ensayo coincide íntegramente con la semilla.');return;
  }
  throw new Error('Acción desconocida');
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{assert.equal(process.argv.length,process.argv[2]==='new-run-locked'?5:4);await run(process.argv[2],process.argv[3],process.argv[4]);}
  catch{console.error('Demostración no confirmada. Revisar instalación propia, operation.lock, API detenida, configuración y semilla. Se conservan recursos/archivos parciales; no repetir seed ni borrar evidencias.');process.exitCode=1;}
}
