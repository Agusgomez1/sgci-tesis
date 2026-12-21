import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, readdir, realpath, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { privateDirectory } from '../../tools/demo/private-directory.mjs';
import { restrictedPermissions, safeRoot } from '../../tools/mercadopago/storage.mjs';

const names = ['database.dump', 'manifest.json'];
const daily = /^daily-\d{4}-\d\d-\d\d$/;
const prechange = /^prechange-\d{4}-\d\d-\d\d-[a-f0-9-]{36}$/;
const identifier = value => '"' + value.replaceAll('"', '""') + '"';
const hash = value => createHash('sha256').update(value).digest('hex');
const inside = (child, root) => {
  const path = relative(root, child);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
};
const exists = async path => {
  try { await lstat(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
};
class BackupError extends Error {}
function check(condition, reason) { if (!condition) throw new BackupError(reason); }

async function protectedDirectory(path, files = []) {
  for (const name of ['', ...files]) {
    const stat = await lstat(join(path, name));
    check(name ? stat.isFile() && stat.nlink === 1 : stat.isDirectory(), 'tipo de archivo');
    if (process.platform !== 'win32') check(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'permisos');
  }
  if (process.platform === 'win32') check(restrictedPermissions(path, files.length === 0, files), 'ACL');
}

async function checkRoot(root) {
  check(isAbsolute(root) && resolve(root) !== dirname(resolve(root)), 'destino absoluto');
  if (process.platform === 'win32') await safeRoot(root);
  for (let dir = root;; dir = dirname(dir)) {
    check(!await exists(join(dir, '.git')), 'destino en Git');
    if (await exists(dir)) check((await lstat(dir)).isDirectory(), 'enlace en destino');
    if (dirname(dir) === dir) break;
  }
}

// Operator tools are local-only. A source or restore target is never taken from an archive command line.
function environment(database) {
  const e = process.env;
  check(e.PGHOST === '127.0.0.1' && /^\d+$/.test(e.PGPORT ?? '') &&
    /^[a-z][a-z0-9_]{0,62}$/.test(database) && e.PGUSER && (e.PGPASSWORD || e.PGPASSFILE), 'configuración PostgreSQL');
  return { host: e.PGHOST, port: Number(e.PGPORT), database, user: e.PGUSER, password: e.PGPASSWORD };
}

async function connect(database) {
  const client = new pg.Client(environment(database));
  await client.connect();
  return client;
}

function utility(name, args, db) {
  const bin = process.env.SGCI_PG_BIN;
  check(bin && isAbsolute(bin), 'directorio binario');
  const e = process.env;
  const env = Object.fromEntries(['SystemRoot','WINDIR','PATH','LD_LIBRARY_PATH','TMP','TEMP','LANG','PGPASSWORD','PGPASSFILE'].filter(k => e[k]).map(k => [k,e[k]]));
  Object.assign(env, { PGHOST:'127.0.0.1', PGPORT:e.PGPORT, PGDATABASE:db, PGUSER:e.PGUSER });
  try { execFileSync(join(bin, name), args, { env, windowsHide:true, stdio:'ignore' }); }
  catch { throw new BackupError(name + ' incompleto'); }
}

async function digest(path) {
  const value = createHash('sha256');
  for await (const chunk of createReadStream(path)) value.update(chunk);
  return value.digest('hex');
}

// Only fixed-size digests and counts leave PostgreSQL. Stable ordering includes duplicate rows.
export async function inventory(client) {
  await client.query("SET LOCAL TIME ZONE 'UTC'");
  const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='sgci' ORDER BY tablename");
  check(rows.some(r => r.tablename === 'sales') && rows.some(r => r.tablename === 'sessions'), 'esquema SGCI');
  const tables = {};
  for (const {tablename} of rows) {
    if (tablename === 'sessions') continue;
    const result = await client.query(`
      WITH row_hashes AS (
        SELECT encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex') AS h
        FROM sgci.${identifier(tablename)} AS t
      )
      SELECT count(*)::text AS rows,
        encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), ''), 'UTF8')), 'hex') AS digest
      FROM row_hashes
    `);
    tables[tablename] = result.rows[0];
  }
  const relations = await client.query(`
    SELECT c.relname, k.conname, k.contype, k.convalidated, k.conenforced, k.connoinherit,
      pg_get_constraintdef(k.oid) definition, pg_get_expr(k.conbin,k.conrelid) expression
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='sgci' ORDER BY c.relname,k.conname
  `);
  const constraints = {};
  for (const rule of relations.rows) {
    let definition = rule.definition;
    if (rule.contype === 'c') {
      // A dumped CHECK containing BETWEEN and AND can reparse with different parentheses.
      // Compare PostgreSQL's normalized expression, without reading or evaluating any table row.
      const plan = await client.query('EXPLAIN (VERBOSE, COSTS OFF, FORMAT JSON) SELECT (' +
        rule.expression + ') FROM ONLY sgci.' + identifier(rule.relname));
      const output = plan.rows[0]['QUERY PLAN'][0].Plan.Output;
      check(Array.isArray(output) && output.length === 1, 'expresión CHECK');
      definition = output[0];
    }
    constraints[rule.relname + '.' + rule.conname] = hash(JSON.stringify([
      rule.contype, definition, rule.convalidated, rule.conenforced, rule.connoinherit
    ]));
  }
  return { tables, constraints };
}

export function expiredDaily(entries) {
  return entries.filter(name => daily.test(name)).sort().slice(0, -7);
}

async function verified(root, name, source) {
  check(daily.test(name) || prechange.test(name), 'nombre de copia');
  const dir = join(root,name);
  await protectedDirectory(dir,names);
  const manifest = JSON.parse(await readFile(join(dir,names[1]),'utf8'));
  check(manifest.version === 1 && manifest.source === source && manifest.name === name &&
    manifest.sha256 === await digest(join(dir,names[0])), 'integridad o procedencia');
  utility('pg_restore',['--list',join(dir,names[0])],process.env.PGDATABASE);
  return manifest;
}

// Read the newest actual daily snapshot even when the source PostgreSQL service is stopped.
export async function latestDaily(root, now = Date.now()) {
  environment(process.env.PGDATABASE);
  await checkRoot(root);
  if (!await exists(root)) return {fresh:false, snapshot:null};
  await protectedDirectory(root);
  const name=(await readdir(root)).filter(n=>daily.test(n)).sort().at(-1);
  if (!name) return {fresh:false, snapshot:null};
  const source=hash(JSON.stringify([process.env.PGHOST,process.env.PGPORT,process.env.PGDATABASE]));
  const {snapshot}=await verified(root,name,source);
  const ageMs=now-Date.parse(snapshot);
  check(Number.isFinite(ageMs) && ageMs>=0 && name==='daily-'+snapshot.slice(0,10),'fecha del snapshot');
  return {name,snapshot,ageMs,fresh:ageMs<=86400000};
}

async function removeBundle(dir) {
  for (const file of names) if (await exists(join(dir,file))) await unlink(join(dir,file));
  await rmdir(dir);
}

export async function operate(command, directory, backupName, now = new Date()) {
  const started = performance.now();
  check(['daily','prechange','verify','restore'].includes(command), 'operación');
  const db = process.env.PGDATABASE;
  environment(db);
  const root = resolve(directory);
  check(isAbsolute(directory), 'destino absoluto');
  await checkRoot(root);
  const backup = command === 'daily' || command === 'prechange';
  // Verification and disaster recovery do not require the source database to be online.
  const client = await connect(backup ? db : 'postgres');
  let lock;
  let staging;
  let createdTarget;
  try {
    const pgdata = (await client.query('SHOW data_directory')).rows[0].data_directory;
    const active = await realpath(pgdata);
    check(!inside(root,active) && !inside(active,root), 'separación de PGDATA');
    if (backup && !await exists(root)) await privateDirectory(root);
    await protectedDirectory(root);
    lock = await open(join(root,'.backup.lock'),'wx',0o600);
    const source = hash(JSON.stringify([process.env.PGHOST,process.env.PGPORT,db]));
    if (!backup) {
      const manifest = await verified(root,backupName,source);
      if (command === 'verify') return { verified:true, snapshot:manifest.snapshot };
      const target = 'sgci_restore_' + randomUUID().replaceAll('-','');
      await client.query('CREATE DATABASE ' + target + ' TEMPLATE template0 ALLOW_CONNECTIONS false');
      createdTarget = target;
      await client.query('REVOKE ALL ON DATABASE ' + target + ' FROM PUBLIC');
      await client.query("ALTER DATABASE " + target + " SET sgci.restore_quarantine = 'on'");
      await client.query('ALTER DATABASE ' + target + ' ALLOW_CONNECTIONS true');
      utility('pg_restore',['--no-password','--exit-on-error','--single-transaction','--dbname',target,join(root,backupName,names[0])],target);
      const copy = await connect(target);
      try {
        await copy.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const summary = await inventory(copy);
        check(JSON.stringify(Object.keys(summary.tables)) === JSON.stringify(Object.keys(manifest.inventory.tables)), 'conjunto de tablas');
        for (const [table,entry] of Object.entries(summary.tables)) {
          check(JSON.stringify(entry) === JSON.stringify(manifest.inventory.tables[table]), 'inventario de ' + table);
        }
        const expected = manifest.inventory.constraints;
        const differing = [...new Set([...Object.keys(expected),...Object.keys(summary.constraints)])]
          .filter(key => expected[key] !== summary.constraints[key]);
        check(differing.length === 0, 'restricciones diferentes (' + differing.slice(0,4).join(', ') + ')');
        check((await copy.query('SELECT count(*)::int n FROM sgci.sessions')).rows[0].n === 0, 'sesiones restauradas');
        return { target, quarantined:true, sessions:0, comparedTables:Object.keys(summary.tables).length, snapshot:manifest.snapshot, ms:Math.round(performance.now()-started) };
      } finally { await copy.end(); }
    }
    const day = now.toISOString().slice(0,10);
    const name = command === 'daily' ? 'daily-' + day : 'prechange-' + day + '-' + randomUUID();
    if (await exists(join(root,name))) {
      await verified(root,name,source);
    } else {
      staging = join(root,'.partial-' + randomUUID());
      await privateDirectory(staging);
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const snapshot = (await client.query("SELECT pg_export_snapshot() id, transaction_timestamp() at, current_setting('sgci.restore_quarantine',true) quarantine")).rows[0];
      check(snapshot.quarantine !== 'on','base en cuarentena');
      const summary = await inventory(client);
      const archive = join(staging,names[0]);
      // pg_dump may inherit a permissive umask; pre-create its output with private file mode.
      await (await open(archive,'wx',0o600)).close();
      utility('pg_dump',['--no-password','--lock-wait-timeout=10s','--format=custom','--schema=sgci','--exclude-table-data=sgci.sessions','--snapshot='+snapshot.id,'--file',archive],db);
      await client.query('COMMIT');
      utility('pg_restore',['--list',archive],db);
      await writeFile(join(staging,names[1]),JSON.stringify({version:1,name,source,snapshot:snapshot.at,inventory:summary,sha256:await digest(archive)}),{mode:0o600,flag:'wx',flush:true});
      await protectedDirectory(staging,names);
      await rename(staging,join(root,name));
      staging = undefined;
    }
    if (command === 'daily') {
      const entries = await readdir(root);
      const expired = expiredDaily(entries);
      if (expired.length) {
        for (const entry of entries.filter(n => daily.test(n))) await verified(root,entry,source);
        for (const entry of expired) await removeBundle(join(root,entry));
      }
    }
    return { name, ms:Math.round(performance.now()-started) };
  } catch (error) {
    if (createdTarget) throw new BackupError('restauración incompleta en ' + createdTarget +
      (error instanceof BackupError ? ' (' + error.message + ')' : ''));
    throw error;
  } finally {
    try { if (staging && await exists(staging)) await removeBundle(staging); }
    finally {
      await client.end();
      if (lock) { await lock.close(); await unlink(join(root,'.backup.lock')); }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  try {
    const [command,root,name,...extra] = process.argv.slice(2);
    check(root && !extra.length && Boolean(name) === ['verify','restore'].includes(command), 'argumentos');
    console.log(JSON.stringify(await operate(command,root,name)));
  }
  catch (error) {
    console.error(error instanceof BackupError ? error.message : 'Operación incompleta. Revisar conexión, permisos, espacio y roles.');
    process.exitCode=1;
  }
}
