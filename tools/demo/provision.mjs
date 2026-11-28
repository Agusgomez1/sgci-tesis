import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDatabaseConfig } from '../../backend/src/db/config.ts';
import { createDatabasePool } from '../../backend/src/db/pool.ts';
import { applyMigrations } from '../../backend/src/db/migrations.ts';
import { createInitialAdministrator } from '../../backend/src/auth/service.ts';
import { privateDirectory } from './private-directory.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
let bootstrap, owner;
try {
  const config = readDatabaseConfig(process.env);
  const apiPort = Number(process.argv[4] ?? 3443);
  if (![4,5].includes(process.argv.length) || !Number.isInteger(apiPort) || apiPort < 1024 || apiPort > 65535 || apiPort === config.port || process.env.SGCI_DEMO_ALLOW_PREPARE !== 'yes' ||
      process.env.NODE_ENV !== 'production' || process.env.PGSSLMODE !== 'verify-full' ||
      !['localhost','127.0.0.1'].includes(config.host) || config.user !== 'sgci_demo_bootstrap' || config.database !== 'postgres') throw new Error();
  const directory = resolve(process.argv[2]); const pki = resolve(process.argv[3]);
  await readFile(join(pki,'server.crt')); await readFile(join(pki,'server.key'));
  await privateDirectory(directory);
  bootstrap = createDatabasePool(config);
  const present = await bootstrap.query("SELECT datname FROM pg_database WHERE datname='sgci_demo' UNION ALL SELECT rolname FROM pg_roles WHERE rolname IN ('sgci_demo_owner','sgci_demo_app')");
  if (present.rowCount) throw new Error();
  const ownerPassword = randomBytes(32).toString('hex'); const appPassword = randomBytes(32).toString('hex');
  const adminPassword = randomBytes(24).toString('hex');
  await bootstrap.query(`CREATE ROLE sgci_demo_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${ownerPassword}'`);
  await bootstrap.query(`CREATE ROLE sgci_demo_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${appPassword}'`);
  await bootstrap.query('CREATE DATABASE sgci_demo OWNER sgci_demo_owner');
  await bootstrap.query('REVOKE ALL ON DATABASE sgci_demo FROM PUBLIC');
  await bootstrap.query('GRANT CONNECT ON DATABASE sgci_demo TO sgci_demo_app');
  const common = `NODE_ENV=production\nPGHOST=${config.host}\nPGPORT=${config.port}\nPGDATABASE=sgci_demo\nPGSSLMODE=verify-full\n`;
  const write = (name, content) => writeFile(join(directory,name),content,{flag:'wx',mode:0o600});
  // Persist new credentials privately before proceeding; retries never recreate resources.
  await write('owner.env',common+`PGUSER=sgci_demo_owner\nPGPASSWORD=${ownerPassword}\n`);
  await write('backend.env',common+`PGUSER=sgci_demo_app\nPGPASSWORD=${appPassword}\nHOST=127.0.0.1\nPORT=${apiPort}\nAUTH_WEB_ORIGIN=https://localhost:${apiPort}\nHTTPS_CERT_FILE=${join(pki,'server.crt')}\nHTTPS_KEY_FILE=${join(pki,'server.key')}\nWEB_DIST_DIR=${join(repository,'web/dist')}\n`);
  await write('administrator.env',`SGCI_ADMIN_USERNAME=admin.demo\nSGCI_ADMIN_PASSWORD=${adminPassword}\n`);
  owner = createDatabasePool({...config,database:'sgci_demo',user:'sgci_demo_owner',password:ownerPassword});
  await applyMigrations(owner);
  const grants = await readFile(new URL('../../backend/permissions.sql',import.meta.url),'utf8');
  await owner.query(grants.replaceAll(':"app_role"','"sgci_demo_app"'));
  await createInitialAdministrator(owner,'admin.demo','Administrador de demostración',adminPassword);
  console.log('Base local de demostración preparada con TLS, roles separados y credenciales privadas nuevas.');
} catch { console.error('Preparación de base fallida. Comprobar configuración, TLS y recursos nuevos; no se reemplazan bases ni archivos existentes.'); process.exitCode=1; }
finally { await owner?.end(); await bootstrap?.end(); }
