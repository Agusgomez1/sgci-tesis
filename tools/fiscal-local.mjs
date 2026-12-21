// A separate loopback cluster per rehearsal or test run; never connect to a configured application DB.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { privateDirectory } from './demo/private-directory.mjs';
import { installAssistedSchema } from '../backend/src/db/assisted-schema.ts';
import { applyMigrations } from '../backend/src/db/migrations.ts';
import { createInitialAdministrator } from '../backend/src/auth/service.ts';
import { CashierService } from '../backend/src/cashiers/service.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const [action, flag]=process.argv.slice(2);
const unified=flag==='--demo-unificada';
const academic=flag==='--academica';
const assisted=academic || flag==='--fiscal-asistida';
if (process.argv.length>4 || (flag!==undefined && !unified && !assisted) ||
    (!['instalar','probar','iniciar','detener-base'].includes(action) && !(action==='demo' && unified))) {
  throw Error('Acción, perfil o argumentos no admitidos');
}
const testing=action==='probar';
const qrTest=academic && testing;
const profile=academic?'academica':assisted?'fiscal-asistida':unified?'demo-unificada':'fiscal-local';
const httpPort=qrTest?3503:academic?3502:assisted?(testing?3501:3499):unified?3498:3497;
const testRoot=process.platform==='win32'?process.env.LOCALAPPDATA:tmpdir();
const dir=testing?join(testRoot,'sgci-'+profile+'-'+randomUUID()):join(root,'.local',profile);
const port=qrTest?55661:academic?55660:assisted?(testing?55659:55658):unified?(testing?55657:55656):(testing?55655:55654), data=join(dir,'data');
const bin=process.env.SGCI_PG_BIN || 'C:/Program Files/PostgreSQL/18/bin';
const pg=(name,args)=>execFileSync(join(bin,name),args,{stdio:'ignore',windowsHide:true});
const db=qrTest?'sgci_qr_local_test':assisted?'sgci_fiscal_asistida_test':unified?'sgci_demo_unificada_test':'sgci_fiscal_local_test';
const owner=assisted?'sgci_asistida_owner':unified?'sgci_demo_owner':'sgci_fiscal_owner', runtime=qrTest?'sgci_qr_runtime':assisted?'sgci_asistida_runtime':unified?'sgci_demo_runtime':'sgci_fiscal_runtime';
const {Pool}=createRequire(new URL('../backend/package.json',import.meta.url))('pg');
const secret=()=>randomBytes(24).toString('hex');
const write=(name,s)=>writeFile(join(dir,name),s,{flag:'wx',mode:0o600});
const local={host:'127.0.0.1',port,ssl:false};
let ownsCluster=false;
function start(){
  const status=spawnSync(join(bin,'pg_ctl'),['-D',data,'status'],{stdio:'ignore',windowsHide:true}).status;
  if(status===3) {pg('pg_ctl',['-D',data,'-l',join(dir,'postgres.log'),'-w','start']);ownsCluster=true;}
  else if((assisted || unified) && status===0) throw Error('La base de demostración ya está en uso');
  else if(status!==0) throw Error('Estado desconocido del clúster fiscal');
}
const stop=()=>{pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);ownsCluster=false;};
async function install(){
  if (academic && !testing) {
    const dirTls=process.env.SGCI_ACADEMIC_TLS;
    if (!dirTls || /[\r\n#]/.test(dirTls) || !['server.crt','server.key'].every(f=>existsSync(join(dirTls,f)))) {
      throw Error('Se requieren certificado y clave TLS locales');
    }
  }
  if(!testing)await mkdir(dirname(dir),{recursive:true});
  await privateDirectory(dir);
  const ownerPass=secret(),password=secret(),admin=secret(),cashier=secret();
  await write('owner.pw',ownerPass+'\n');
  pg('initdb',['-D',data,'-U',owner,'--pwfile='+join(dir,'owner.pw'),'-A','scram-sha-256','-E','UTF8','--locale=C']);
  await appendFile(join(data,'postgresql.conf'),"\nlisten_addresses='127.0.0.1'\nport="+port+"\n"+(process.platform==='win32'?'':"unix_socket_directories=''\n"));
  start();
  const bootstrap=new Pool({...local,database:'postgres',user:owner,password:ownerPass});
  try{
    await bootstrap.query("CREATE ROLE "+runtime+" LOGIN PASSWORD '"+password+"'");
    await bootstrap.query('CREATE DATABASE '+db);
    await bootstrap.query('REVOKE ALL ON DATABASE '+db+' FROM PUBLIC');
    await bootstrap.query('GRANT CONNECT ON DATABASE '+db+' TO '+runtime);
  } finally {await bootstrap.end();}
  const pool=new Pool({...local,database:db,user:owner,password:ownerPass});
  try {
    await applyMigrations(pool);
    const sql=path=>readFile(join(root,'backend',path),'utf8');
    await pool.query((await sql('permissions.sql')).replaceAll(':"app_role"',runtime));
    if (assisted) {
      await installAssistedSchema(pool,runtime,'ENSAYO');
    } else {
      await pool.query(await sql('fiscal-common/amounts.sql'));
      for(const file of (await readdir(join(root,'backend/fiscal-local'))).filter(f=>f.endsWith('.sql')).sort()){
        const schema=await sql('fiscal-local/'+file);
        await pool.query(schema.replaceAll('sgci_fiscal_local_test',db).replaceAll('sgci_fiscal_owner',owner).replaceAll('sgci_fiscal_runtime',runtime));
      }
      await pool.query(await sql('fiscal-common/closure.sql'));
    }
    if(qrTest) {
      const { installLocalQr } = await import('./demo/qr-rehearsal.mjs');
      await installLocalQr(pool);
      const now=Date.now();
      const grant={campaignId:randomUUID(),maxOrders:1,maxTotalAmount:'121.00',accountId:'1001',applicationId:'1002',
        resourceId:'CAJA_LOCAL',authorizedFrom:new Date(now).toISOString(),authorizedUntil:new Date(now+600000).toISOString()};
      await pool.query('INSERT INTO sgci.qr_campaigns(id,manifest) VALUES($1,$2)',[grant.campaignId,grant]);
      await write('campana.json',JSON.stringify(grant));
    }
    if(unified) await pool.query(await sql('fiscal-local/demo-profile.sql.inc'));
    await createInitialAdministrator(pool,'fiscal.admin','Administración de ensayo',admin);
    await new CashierService(pool).create({username:'fiscal.caja',displayName:'Caja de ensayo',password:cashier});
    await pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES(gen_random_uuid(),'F-121','Cuaderno de ensayo','',121.00,0,40),(gen_random_uuid(),'F-CENT','Unidad de redondeo','',0.03,0,50)");
    if(assisted && !testing) await (await import('./demo/assisted-fixtures.mjs')).seedAssisted(pool);
    if (academic) {
      await pool.query("UPDATE sgci.products SET barcode=CASE code WHEN 'F-121' THEN '000001' ELSE '000002' END");
      await pool.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,barcode) VALUES(gen_random_uuid(),'F-REP','Repuesto de ensayo','',242.00,5,2,'Ab-09.X_7')");
    }
    const tls = academic && !testing ? process.env.SGCI_ACADEMIC_TLS : undefined;
    await write('accesos.txt','fiscal.admin '+admin+'\nfiscal.caja '+cashier+'\n');
    await write('backend.env',['NODE_ENV=test','HOST=127.0.0.1','PORT='+httpPort,'PGHOST=127.0.0.1','PGPORT='+port,
      'PGDATABASE='+db,'PGUSER='+runtime,'PGPASSWORD='+password,'PGSSLMODE=disable','AUTH_WEB_ORIGIN='+(tls?'https':'http')+'://127.0.0.1:'+httpPort,
      ...(tls?['HTTPS_CERT_FILE='+join(tls,'server.crt'),'HTTPS_KEY_FILE='+join(tls,'server.key')]:[])].join('\n')+'\n');
    return {ownerPass,password};
  } finally {await pool.end();}
}
try {
  if(action==='instalar'){await install();stop();}
  else if(testing){
    const credentials=await install();
    try {
      const {verify}=assisted?await import('../backend/tests/fiscal-local/assisted.mjs'):unified?await import('../backend/tests/fiscal-local/unified.mjs'):await import('../backend/tests/fiscal-local/verify.mjs');
      await verify({...local,database:db},credentials,dir);
    } finally {stop();}
    const actual=await realpath(dir);
    if(dirname(actual)!==await realpath(testRoot) || basename(actual)!==basename(dir)) throw Error('Directorio de ensayo inesperado');
    await rm(actual,{recursive:true}); // Only this successful run's new private fixture.
  } else if(action==='iniciar' || (action==='demo' && unified)){
    if(action==='demo'){
      execFileSync(process.execPath,['node_modules/vite/bin/vite.js','build','--outDir','dist/demo-unificada'],{
        cwd:join(root,'web'),env:{...process.env,VITE_API_BASE_URL:'/api',VITE_DEMO_UNIFICADA:'1'},stdio:'inherit'});
      if(!existsSync(dir)){await install();stop();}
      console.log('Demo sintética: http://127.0.0.1:3498 · Accesos privados en .local/demo-unificada/accesos.txt');
    }
    start();
    try {
      const child=spawn(process.execPath,['--env-file='+join(dir,'backend.env'),'src/server.ts',assisted?'--fiscal-asistida':unified?'--demo-unificada':'--fiscal-local'],
        {cwd:join(root,'backend'),stdio:'inherit',windowsHide:true,...((unified||assisted)&&{env:Object.fromEntries(
          Object.entries(process.env).filter(([key])=>['path','systemroot','temp','tmp','home','userprofile','windir'].includes(key.toLowerCase())))})});
      const finished=once(child,'exit');
      const interrupt=()=>{if(child.exitCode===null && !child.killed) child.kill();};
      process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
      try{const [status,signal]=await finished;process.exitCode=status??(signal?0:1);}
      finally{process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);}
    } finally {stop();}
  } else if(action==='detener-base') stop();
} catch(error) {
  if(ownsCluster)stop();
  console.error('Ensayo fiscal interrumpido:',error.code??error.name);
  if(testing && !error.cmd) console.error(error.message);
  process.exitCode=1;
}
