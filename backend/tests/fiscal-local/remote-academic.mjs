import assert from 'node:assert/strict';
import {setAcademicPayments} from '../../../tools/deploy/academic-payments.ts';
import {verifyPaymentUpgrade} from './payment-upgrade.mjs';
import {verifyElectronic} from './academic-payments.mjs';
import pg from 'pg';
import { applyMigrations } from '../../src/db/migrations.ts';
import { verifyAcademicDatabase, verifyRuntimeRole } from '../../src/remote-config.ts';
import { createInitialAdministrator } from '../../src/auth/service.ts';
import { migrateDatabase } from '../../../tools/deploy/migrate.ts';
import { confirmTestSale } from '../../../tools/demo/assisted-fixtures.mjs';

// Same disposable cluster as the external regression. No provider, production connection or remote user.
export async function verifyRemoteUpgrade(config, bootstrap, password, baseline) {
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 55659);
  assert.match(password, /^[a-f0-9]{48}$/);
  for (const role of ['sgci_migrator', 'sgci_app']) {
    await bootstrap.query('CREATE ROLE ' + role + " LOGIN NOINHERIT PASSWORD '" + password + "'");
  }
  // The disposable runner can be invoked without NODE_ENV. Only the local fixture uses this branch.
  const unset = process.env.NODE_ENV === undefined;
  if (unset) process.env.NODE_ENV = 'test';
  try {
    await verifyPaymentUpgrade(config, bootstrap, password, baseline);
  } finally {
    if (unset) delete process.env.NODE_ENV;
  }
  await bootstrap.query('CREATE DATABASE sgci_academic OWNER sgci_migrator');
  await bootstrap.query('REVOKE ALL ON DATABASE sgci_academic FROM PUBLIC');
  await bootstrap.query('GRANT CONNECT ON DATABASE sgci_academic TO sgci_app');
  const db = { ...config, database: 'sgci_academic', password };
  const owner = new pg.Pool({ ...db, user: 'sgci_migrator' });
  const app = new pg.Pool({ ...db, user: 'sgci_app' });
  try {
    assert.equal((await applyMigrations(owner, baseline)).length, 22);
    await createInitialAdministrator(owner, 'admin.demo', 'Admin de ensayo', password);
    const actor = (await owner.query('SELECT id FROM sgci.users')).rows[0].id;
    const product = (await owner.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      VALUES(gen_random_uuid(),'TEST','Ensayo','',121,0,10) RETURNING id`)).rows[0].id;
    const prior = await confirmTestSale(owner, actor, product, 1);
    const endpoint = 'a'.repeat(64);
    assert.equal((await migrateDatabase(owner, true, endpoint)).length, 3);
    await verifyRuntimeRole(app);
    await verifyAcademicDatabase(app, endpoint);
    await assert.rejects(verifyAcademicDatabase(app, 'b'.repeat(64)));
    await assert.rejects(verifyAcademicDatabase(owner, endpoint));
    assert.equal((await app.query('SELECT count(*) FROM sgci.assisted_sales')).rows[0].count, '0');
    assert.equal((await app.query('SELECT state FROM sgci.sales WHERE id=$1', [prior.id])).rows[0].state, 'CONFIRMADA');
    await assert.rejects(app.query('UPDATE sgci.assisted_installation SET training=false'), { code:'42501' });
    await assert.rejects(owner.query('UPDATE sgci.assisted_installation SET training=false'), { code:'23514' });
    await assert.rejects(migrateDatabase(owner, true, 'b'.repeat(64)));
    await assert.rejects(migrateDatabase(owner, true));
    await assert.rejects(migrateDatabase(owner, false));
    const sale = await confirmTestSale(app, actor, product, 1);
    const recipient = { name: 'Comprador de ensayo', identity: '00000001', condition: 'CF' };
    await app.query('SELECT sgci.assisted_set_recipient($1,$2,$3)', [actor, sale.id, recipient]);
    const register = (kind, original, cae = null) => app.query(`SELECT sgci.assisted_register($1,$2,$3,'B',1,1,
      (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,$4,121,'00000000000','00000001',$5,$6,NULL,NULL) id`,
      [actor,sale.id,kind,cae,sale.revision,original]);
    await assert.rejects(register('FACTURA', null, '0'.repeat(14)), { code:'P2001' });
    const invoice = (await register('FACTURA', null)).rows[0].id;
    await app.query(`SELECT sgci.record_refund($1,$2,$3,121,(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
      'Ensayo académico',true,NULL,NULL)`, [actor,sale.id,sale.payment]);
    await register('NC', invoice);
    await app.query('SELECT sgci.assisted_annul($1,$2)', [actor,sale.id]);
    assert.deepEqual(await migrateDatabase(owner, true, endpoint), []);
    assert.equal((await app.query('SELECT stock FROM sgci.products WHERE id=$1',[product])).rows[0].stock, 9);
    assert.equal((await app.query('SELECT count(*) FROM sgci.assisted_documents WHERE training AND cae IS NULL')).rows[0].count, '2');
    await assert.rejects(setAcademicPayments(owner,'b'.repeat(64),'enable'));
    await setAcademicPayments(owner,endpoint,'enable');
    await verifyAcademicDatabase(app,endpoint,'simulated');
    await assert.rejects(verifyAcademicDatabase(app,endpoint));
    await assert.rejects(migrateDatabase(owner,true,endpoint));
    await assert.rejects(app.query('DELETE FROM rehearsal.daily'), {code:'42501'});
    await assert.rejects(app.query('UPDATE rehearsal.profile SET accepting=false'), {code:'42501'});
    await setAcademicPayments(owner,endpoint,'recover');
    await verifyAcademicDatabase(app,endpoint,'recovery');
    await assert.rejects(verifyAcademicDatabase(app,endpoint,'simulated'));
    await setAcademicPayments(owner,endpoint,'enable');
    await verifyElectronic(db,owner,endpoint,product,prior);
    console.log('Candidato académico aislado: actualización, roles, procedencia, efectivo, factura, NC y restitución conformes.');
  } finally {
    await Promise.all([owner.end(), app.end()]);
  }
}
