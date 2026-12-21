// Windows rehearsal only. No provider credentials, accounts or external network.
import { installLocalQr } from './demo/qr-rehearsal.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, appendFile, access, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { privateDirectory } from './demo/private-directory.mjs';
import { applyMigrations } from '../backend/src/db/migrations.ts';
import { createInitialAdministrator } from '../backend/src/auth/service.ts';
import { CashierService } from '../backend/src/cashiers/service.ts';

const root = fileURLToPath(new URL('../',import.meta.url));
const dir = resolve(root,'.local/qr-general');
const data = join(dir,'data');
const pg = process.env.SGCI_PG_BIN || 'C:/Program Files/PostgreSQL/18/bin';
const db = 'sgci_qr_local_test', owner = 'sgci_qr_owner', runtime = 'sgci_qr_runtime';
const options = {stdio:'ignore',windowsHide:true};
const file = name => join(dir,name);
const read = name => readFile(file(name),'utf8');
const save = (name,value) => writeFile(file(name),value,{mode:0o600});
const secret = () => randomBytes(24).toString('hex');
const { Pool } = createRequire(new URL('../backend/package.json',import.meta.url))('pg');
const executable = (name,args) => execFileSync(join(pg,name+'.exe'),args,options);
function startDatabase() {
  const status = spawnSync(join(pg,'pg_ctl.exe'),['-D',data,'status'],options);
  if (status.status === 3) executable('pg_ctl',['-D',data,'-l',file('postgres.log'),'-w','start']);
  else if (status.status !== 0) throw Error('PostgreSQL local no disponible');
}
async function connect(database) {
  return new Pool({host:'127.0.0.1',port:55587,user:owner,password:(await read('owner.pw')).trim(),database});
}

async function install() {
  await access(resolve(root,'web/dist/qr-local/index.html'));
  await privateDirectory(dir);
  const password = secret(), admin = secret(), cashier = secret();
  await save('owner.pw',secret()+'\n');
  executable('initdb',['-D',data,'-U',owner,'--pwfile='+file('owner.pw'),'-A','scram-sha-256','-E','UTF8','--locale=C']);
  await appendFile(join(data,'postgresql.conf'),"\nport=55587\nlisten_addresses='127.0.0.1'\n");
  startDatabase();
  const bootstrap = await connect('postgres');
  try {
    await bootstrap.query("CREATE ROLE sgci_qr_runtime LOGIN PASSWORD '"+password+"'");
    await bootstrap.query('CREATE DATABASE sgci_qr_local_test');
  } finally { await bootstrap.end(); }
  const pool = await connect(db);
  try {
    await applyMigrations(pool);
    const script = name => readFile(resolve(root,'backend',name),'utf8');
    await pool.query((await script('permissions.sql')).replaceAll(':"app_role"','"sgci_qr_runtime"'));
    await installLocalQr(pool);
    await createInitialAdministrator(pool,'qr.admin','Administración de ensayo',admin);
    await new CashierService(pool).create({username:'qr.caja',displayName:'Caja de ensayo',password:cashier});
    await pool.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES
      (gen_random_uuid(),'QR-LIB','Libreta de ensayo','',125.50,0,60),(gen_random_uuid(),'QR-LAP','Lápiz de ensayo','',37.25,0,100)`);
    await save('accesos.txt','qr.caja '+cashier+'\nqr.admin '+admin+'\n');
    await save('backend.env',['NODE_ENV=test','HOST=127.0.0.1','PORT=3197','PGHOST=127.0.0.1','PGPORT=55587',
      'PGDATABASE='+db,'PGUSER='+runtime,'PGPASSWORD='+password,'PGSSLMODE=disable','AUTH_WEB_ORIGIN=http://127.0.0.1:3197'].join('\n')+'\n');
  } finally { await pool.end(); }
}
async function authorize() {
  startDatabase();
  const from = Date.now();
  const grant = {campaignId:randomUUID(),maxOrders:20,maxTotalAmount:'20000.00',accountId:'1001',applicationId:'1002',
    resourceId:'CAJA_LOCAL',allowCancellation:true,authorizedFrom:new Date(from).toISOString(),authorizedUntil:new Date(from+3600000).toISOString()};
  const pool = await connect(db);
  try {
    // The exclusion constraint also serializes competing authorizations in different processes.
    await pool.query('INSERT INTO sgci.qr_campaigns(id,manifest) VALUES($1,$2) ON CONFLICT DO NOTHING',[grant.campaignId,grant]);
    const active = await pool.query('SELECT manifest FROM sgci.qr_campaigns WHERE period @> clock_timestamp()');
    if (active.rowCount !== 1) throw Error('Ventana no disponible');
    const temporary = 'campana-'+randomUUID()+'.tmp';
    await save(temporary,JSON.stringify(active.rows[0].manifest));
    await rename(file(temporary),file('campana.json'));
  } finally { await pool.end(); }
}
try {
  switch (process.argv[2]) {
    case 'instalar': await install(); break;
    case 'autorizar': await authorize(); break;
    case 'iniciar': {
      startDatabase();
      const run = spawnSync(process.execPath,['--env-file='+file('backend.env'),'src/server.ts','--qr-local',file('campana.json')],
        {cwd:resolve(root,'backend'),stdio:'inherit',windowsHide:true});
      process.exitCode = run.status ?? 1;
      break;
    }
    case 'detener-base': executable('pg_ctl',['-D',data,'-m','fast','-w','stop']); break;
    default: throw Error('Acción desconocida');
  }
} catch (e) {
  console.error(e.code === '23P01' ? 'Ya hay una ventana vigente. Usá iniciar para conservar su presupuesto.' :
    'No se pudo completar la acción local. Revisá la instalación, los puertos y la vigencia de la autorización.');
  process.exitCode=1;
}
