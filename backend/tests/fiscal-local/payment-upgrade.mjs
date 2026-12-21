import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { createInitialAdministrator } from '../../src/auth/service.ts';
import { applyMigrations, verifyMigrations } from '../../src/db/migrations.ts';
import { installAssistedSchema } from '../../src/db/assisted-schema.ts';
import { verifyAcademicDatabase, verifyRuntimeRole } from '../../src/remote-config.ts';
import { migrateDatabase } from '../../../tools/deploy/migrate.ts';
import { confirmTestSale } from '../../../tools/demo/assisted-fixtures.mjs';

const endpoint = 'a'.repeat(64);
const src = new URL('../../',import.meta.url);
const next = '0025_expense_observations.sql';
const sql = file => readFile(new URL(file,src),'utf8');

// The two copies start with exactly the same pending operation. Only the mode differs.
export async function verifyPaymentUpgrade(config,bootstrap,password,baseline) {
  assert.equal(config.host,'127.0.0.1');
  assert.equal(config.port,55659);
  assert.equal(config.database,'sgci_fiscal_asistida_test');
  const dir = new URL('../schema-24/',baseline);
  await mkdir(dir);
  const files = (await readdir(new URL('migrations/',src))).filter(f=>f.endsWith('.sql')).sort();
  for (const name of files.slice(0,24)) await copyFile(new URL('migrations/'+name,src),new URL(name,dir));
  await bootstrap.query('CREATE DATABASE sgci_prior_test OWNER sgci_migrator');
  const connect = (database,user='sgci_migrator') => new pg.Pool({...config,database,password,user,max:1});
  const prior = connect('sgci_prior_test');
  const sale = randomUUID(), expense = randomUUID();
  let actor;
  try {
    assert.equal((await applyMigrations(prior,dir)).length,24);
    const permissions = (await sql('permissions.sql')).replaceAll(':"app_role"','sgci_app');
    await prior.query(permissions.split('\n').filter(l=>!l.includes('record_expense(uuid, uuid, date, text, numeric, text)')).join('\n'));
    await installAssistedSchema(prior,'sgci_app','ENSAYO',endpoint);
    await prior.query(await sql('fiscal-assisted/04-academic-payments.sql'));
    await createInitialAdministrator(prior,'admin.demo','Ensayo',password);
    actor = (await prior.query('SELECT id FROM sgci.users')).rows[0].id;
    await prior.query("SELECT sgci.record_expense($1,$2,current_date-1,'Previo',12.50)",[actor,expense]);
    const product = (await prior.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      VALUES(gen_random_uuid(),'TEST','Ensayo','',121,0,10) RETURNING id`)).rows[0].id;
    await confirmTestSale(prior,actor,product,1);
    const items = JSON.stringify([{productId:product,quantity:1}]);
    const revision = (await prior.query('SELECT sgci.prepare_sale($1,$2,NULL,$3) id',[actor,sale,items])).rows[0].id;
    await prior.query("SELECT sgci.start_external_payment($1,$2,$3,'QR','1001','1002','test','DEMO_CAJA',NULL)",[actor,sale,revision]);
    await assert.rejects(migrateDatabase(prior,true,endpoint,'simulated'));
  } finally { await prior.end(); }

  for (const mode of ['simulated','recovery']) {
    await bootstrap.query('CREATE DATABASE sgci_academic WITH TEMPLATE sgci_prior_test OWNER sgci_migrator');
    await bootstrap.query('REVOKE ALL ON DATABASE sgci_academic FROM PUBLIC');
    await bootstrap.query('GRANT CONNECT ON DATABASE sgci_academic TO sgci_app');
    const owner=connect('sgci_academic'), app=connect('sgci_academic','sgci_app');
    const upgrade=()=>migrateDatabase(owner,true,endpoint,mode);
    const snapshot=async()=>{
      const rows={};
      for(const table of ['sgci.sales','sgci.payments','sgci.stock_movements','sgci.assisted_sales','sgci.external_orders',
        'sgci.external_dispatch','sgci.external_occupancy','sgci.external_poll_schedule','rehearsal.profile','rehearsal.orders','rehearsal.daily']) {
        rows[table]=(await owner.query('SELECT * FROM '+table+' t ORDER BY to_jsonb(t)')).rows;
      }
      return rows;
    };
    try {
      if(mode==='recovery') await owner.query('UPDATE rehearsal.profile SET accepting=false');
      const before=await snapshot();
      assert.equal(before['sgci.payments'].length,2);
      assert.equal(before['sgci.external_occupancy'].length,1);
      assert.equal(before['rehearsal.daily'][0].used,1);
      assert.equal(before['rehearsal.orders'][0].reference,sale);
      await assert.rejects(migrateDatabase(owner,true,endpoint));
      await assert.rejects(migrateDatabase(owner,false,endpoint,mode));
      await assert.rejects(migrateDatabase(app,true,endpoint,mode));
      await assert.rejects(migrateDatabase(owner,true,'b'.repeat(64),mode));
      await assert.rejects(migrateDatabase(owner,true,endpoint,mode==='simulated'?'recovery':'simulated'));
      async function incompatible(change,restore) {
        await owner.query(change);
        try { await assert.rejects(upgrade()); } finally { await owner.query(restore); }
      }
      await incompatible("SET sgci.restore_quarantine='on'","RESET sgci.restore_quarantine");
      await incompatible("UPDATE sgci.assisted_installation SET academic_host=repeat('b',64)",
        "UPDATE sgci.assisted_installation SET academic_host=repeat('a',64)");
      await incompatible("CREATE TABLE sgci.qr_campaigns (id uuid)", "DROP TABLE sgci.qr_campaigns");
      await incompatible('GRANT UPDATE ON rehearsal.daily TO sgci_app','REVOKE UPDATE ON rehearsal.daily FROM sgci_app');
      await incompatible('GRANT UPDATE(used) ON rehearsal.daily TO sgci_app','REVOKE UPDATE(used) ON rehearsal.daily FROM sgci_app');
      await incompatible('REVOKE SELECT ON rehearsal.orders FROM sgci_app','GRANT SELECT ON rehearsal.orders TO sgci_app');
      await incompatible('ALTER TABLE rehearsal.orders DISABLE TRIGGER academic_approval','ALTER TABLE rehearsal.orders ENABLE TRIGGER academic_approval');
      await incompatible('ALTER TABLE rehearsal.profile DROP CONSTRAINT profile_version_check; UPDATE rehearsal.profile SET version=2',
        'UPDATE rehearsal.profile SET version=1; ALTER TABLE rehearsal.profile ADD CHECK(version=1)');
      const digest=(await owner.query('SELECT checksum FROM sgci.schema_migrations ORDER BY name LIMIT 1')).rows[0].checksum;
      await incompatible("UPDATE sgci.schema_migrations SET checksum='invalid' WHERE name LIKE '0001%'",
        {text:"UPDATE sgci.schema_migrations SET checksum=$1 WHERE name LIKE '0001%'",values:[digest]});
      // Force failure after the DDL but before committing migration history.
      await incompatible("ALTER TABLE sgci.schema_migrations ADD CONSTRAINT stop_25 CHECK(name NOT LIKE '0025%')",
        'ALTER TABLE sgci.schema_migrations DROP CONSTRAINT stop_25');
      assert.equal((await owner.query("SELECT FROM pg_attribute WHERE attrelid='sgci.expenses'::regclass AND attname='observations'")).rowCount,0);
      assert.equal((await owner.query('SELECT * FROM sgci.schema_migrations')).rowCount,24);
      assert.deepEqual(await upgrade(),[next]);
      assert.deepEqual(await upgrade(),[]);
      await verifyMigrations(app);
      await verifyRuntimeRole(app);
      await verifyAcademicDatabase(app,endpoint,mode);
      assert.deepEqual(await snapshot(),before);
      const existing=(await app.query('SELECT amount,observations FROM sgci.expenses WHERE id=$1',[expense])).rows;
      assert.deepEqual(existing,[{amount:'12.50',observations:null}]);
      const id=randomUUID();
      await app.query("SELECT sgci.record_expense($1,$2,current_date-1,'Nuevo',6.50,'Ensayo de actualización')",[actor,id]);
      assert.equal((await app.query('SELECT observations FROM sgci.expenses WHERE id=$1',[id])).rows[0].observations,'Ensayo de actualización');
      await app.query("SELECT sgci.record_expense($1,$2,current_date-1,'Previo',12.50)",[actor,expense]);
      await assert.rejects(app.query("SELECT sgci.record_expense($1,$2,current_date-1,'Nuevo',6.50,'Otra observación')",[actor,id]),{code:'P2301'});
      await assert.rejects(app.query('UPDATE sgci.expenses SET observations=NULL'),{code:'42501'});
      console.log('Extensión v1 '+mode+' · 24→25 una vez, roles y gastos verificados, historial y ocupación idénticos.');
    } finally {await Promise.all([owner.end(),app.end()]);}
    // Free the fixed database name for the next fixture in this disposable cluster.
    await bootstrap.query('ALTER DATABASE sgci_academic RENAME TO sgci_checked_'+mode);
  }
}
